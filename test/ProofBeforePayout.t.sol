// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/ProofBeforePayout.sol";

/// @notice Security invariants (frozen scope: "invariant tests", not formal verification)
/// I-01 no release without verification pass
/// I-02 no payment above the locked amount, ever (exact 10 HBAR asserted)
/// I-03 no refund before a recorded outcome / expiry
/// I-04 expiry can only refund, never release — including DELIVERED timeout (v2)
/// I-05 a task settles at most once
/// I-06 worker key cannot release funds; customer key cannot change the verdict
/// I-07 verifier key cannot change payee or amount; verdict bound to artifact + ruleset + result hash (v2)
contract ProofBeforePayoutTest is Test {
    ProofBeforePayout escrow;

    address customer = address(0xC0FFEE);
    address worker = address(0xBEEF);
    address verifier = address(0xABCD);
    address stranger = address(0x9999);

    uint256 constant AMOUNT = 10 ether; // 10 HBAR in relay wei (1 HBAR = 1e18)
    uint256 deadline;
    uint256 verificationDeadline;
    uint256 constant RETRY_WINDOW = 600;
    bytes32 constant RULESET = keccak256("fib(0)=0;fib(1)=1;fib(10)=55;fib(20)=6765;fib(-1) raises ValueError");
    bytes32 constant ARTIFACT = keccak256("solution.py");
    bytes32 constant RESULT = keccak256("T01:P,T02:P,T03:P,T04:P,T05:P");

    function setUp() public {
        escrow = new ProofBeforePayout();
        vm.deal(customer, 100 ether);
        vm.deal(worker, 1 ether);
        vm.deal(verifier, 1 ether);
        deadline = block.timestamp + 1 hours;
        verificationDeadline = deadline + 1 hours;
    }

    function _fundedTask() internal returns (uint256 id) {
        vm.prank(customer);
        id = escrow.createTask{value: AMOUNT}(payable(worker), verifier, deadline, verificationDeadline, RETRY_WINDOW, RULESET);
    }

    function _deliveredTask() internal returns (uint256 id) {
        id = _fundedTask();
        vm.prank(worker);
        escrow.submitArtifact(id, ARTIFACT);
    }

    function _verifiedTask(bool passed) internal returns (uint256 id) {
        id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, passed, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
    }

    // --- happy path: 5/5 pass -> worker paid exactly 10 HBAR ---
    function testReleaseOnPass() public {
        uint256 id = _verifiedTask(true);
        assertEq(address(escrow).balance, AMOUNT); // exact lock, I-02
        uint256 before = worker.balance;
        escrow.settle(id);
        assertEq(worker.balance, before + AMOUNT); // exact payout, I-02
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.RELEASED));
        assertEq(address(escrow).balance, 0);
    }

    // --- fail path: two failed attempts -> customer refunded exactly ---
    function testRefundOnFail() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.RETRYABLE));
        vm.prank(worker);
        escrow.submitArtifact(id, keccak256("solution-v2.py"));
        vm.prank(verifier);
        escrow.verify(id, false, keccak256("solution-v2.py"), RULESET, RESULT, 2, [uint256(5), uint256(55), uint256(610)]);
        uint256 before = customer.balance;
        escrow.settle(id);
        assertEq(customer.balance, before + AMOUNT);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.REFUNDED));
        assertEq(address(escrow).balance, 0);
    }

    // I-05: single settlement
    function testCannotSettleTwice() public {
        uint256 id = _verifiedTask(true);
        escrow.settle(id);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProofBeforePayout.WrongStatus.selector,
                ProofBeforePayout.Status.VERIFIED,
                ProofBeforePayout.Status.RELEASED
            )
        );
        escrow.settle(id);
    }

    // I-01: no settle before verification
    function testCannotSettleBeforeVerify() public {
        uint256 id = _deliveredTask();
        vm.expectRevert(
            abi.encodeWithSelector(
                ProofBeforePayout.WrongStatus.selector,
                ProofBeforePayout.Status.VERIFIED,
                ProofBeforePayout.Status.DELIVERED
            )
        );
        escrow.settle(id);
    }

    // I-06: worker/customer cannot verify
    function testRolesCannotVerify() public {
        uint256 id = _deliveredTask();
        vm.prank(worker);
        vm.expectRevert(ProofBeforePayout.OnlyVerifier.selector);
        escrow.verify(id, true, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        vm.prank(customer);
        vm.expectRevert(ProofBeforePayout.OnlyVerifier.selector);
        escrow.verify(id, true, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
    }

    // I-06/I-07: only the designated worker may submit
    function testOnlyWorkerSubmits() public {
        uint256 id = _fundedTask();
        vm.prank(verifier);
        vm.expectRevert(ProofBeforePayout.OnlyWorker.selector);
        escrow.submitArtifact(id, ARTIFACT);
        vm.prank(stranger);
        vm.expectRevert(ProofBeforePayout.OnlyWorker.selector);
        escrow.submitArtifact(id, ARTIFACT);
    }

    // I-04: expiry refunds, never releases (no delivery)
    function testExpiryRefundsOnly() public {
        uint256 id = _fundedTask();
        vm.warp(deadline + 1);
        escrow.expire(id);
        uint256 before = customer.balance;
        vm.prank(customer);
        escrow.claimRefund(id);
        assertEq(customer.balance, before + AMOUNT);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.REFUNDED));
        assertEq(address(escrow).balance, 0);
    }

    // v2: DELIVERED + verifier silent past verificationDeadline -> refundable
    function testDeliveredTimeoutRefunds() public {
        uint256 id = _deliveredTask();
        vm.warp(verificationDeadline + 1);
        escrow.expire(id); // anyone may mark it expired
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.EXPIRED));
        uint256 before = customer.balance;
        vm.prank(customer);
        escrow.claimRefund(id);
        assertEq(customer.balance, before + AMOUNT);
        assertEq(address(escrow).balance, 0);
    }

    // v2: cannot expire a DELIVERED task before the verification deadline
    function testCannotExpireDeliveredEarly() public {
        uint256 id = _deliveredTask();
        vm.warp(deadline + 1); // past delivery deadline, inside verification window
        vm.expectRevert(
            abi.encodeWithSelector(
                ProofBeforePayout.WrongStatus.selector,
                ProofBeforePayout.Status.EXPIRED,
                ProofBeforePayout.Status.DELIVERED
            )
        );
        escrow.expire(id);
    }

    // v2: verify binds the exact artifact hash
    function testVerifyRejectsWrongArtifact() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        vm.expectRevert(ProofBeforePayout.ArtifactMismatch.selector);
        escrow.verify(id, true, keccak256("other.py"), RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
    }

    // v2: verify binds the frozen ruleset
    function testVerifyRejectsWrongRuleset() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        vm.expectRevert(ProofBeforePayout.RulesetMismatch.selector);
        escrow.verify(id, true, ARTIFACT, keccak256("other rules"), RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
    }

    // v2: verify rejects an empty result hash
    function testVerifyRejectsEmptyResultHash() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        vm.expectRevert(ProofBeforePayout.ResultHashEmpty.selector);
        escrow.verify(id, true, ARTIFACT, RULESET, bytes32(0), 1, [uint256(5), uint256(55), uint256(610)]);
    }

    // v2: unknown task ids fail loudly everywhere
    function testUnknownTaskReverts() public {
        vm.expectRevert(ProofBeforePayout.TaskNotFound.selector);
        escrow.settle(99);
        vm.prank(worker);
        vm.expectRevert(ProofBeforePayout.TaskNotFound.selector);
        escrow.submitArtifact(99, ARTIFACT);
        vm.expectRevert(ProofBeforePayout.TaskNotFound.selector);
        escrow.expire(99);
    }

    // I-03: cannot claim refund before expiry
    function testCannotRefundEarly() public {
        uint256 id = _fundedTask();
        vm.prank(customer);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProofBeforePayout.WrongStatus.selector,
                ProofBeforePayout.Status.EXPIRED,
                ProofBeforePayout.Status.FUNDED
            )
        );
        escrow.claimRefund(id);
    }

    // I-02: contract never pays out more than it holds
    function testContractNeverOverpays() public {
        uint256 id = _verifiedTask(true);
        assertEq(address(escrow).balance, AMOUNT);
        escrow.settle(id);
        assertEq(address(escrow).balance, 0);
    }

    // Duplicate roles rejected at creation
    function testDuplicateRolesRejected() public {
        vm.prank(customer);
        vm.expectRevert(ProofBeforePayout.DuplicateRole.selector);
        escrow.createTask{value: AMOUNT}(payable(customer), verifier, deadline, verificationDeadline, RETRY_WINDOW, RULESET);
    }

    // v2: verification deadline must be after delivery deadline
    function testVerificationDeadlineMustFollow() public {
        vm.prank(customer);
        vm.expectRevert(ProofBeforePayout.VerificationDeadlineAfterDelivery.selector);
        escrow.createTask{value: AMOUNT}(payable(worker), verifier, deadline, deadline, RETRY_WINDOW, RULESET);
    }
}
