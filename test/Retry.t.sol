// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/ProofBeforePayout.sol";

/// @notice v3 retry-flow tests: one self-repair round, then final verdict.
contract RetryTest is Test {
    ProofBeforePayout escrow;

    address customer = address(0xC0FFEE);
    address worker = address(0xBEEF);
    address verifier = address(0xABCD);

    uint256 constant AMOUNT = 10 ether;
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

    function _deliveredTask() internal returns (uint256 id) {
        vm.prank(customer);
        id = escrow.createTask{value: AMOUNT}(payable(worker), verifier, deadline, verificationDeadline, RETRY_WINDOW, RULESET);
        vm.prank(worker);
        escrow.submitArtifact(id, ARTIFACT);
    }

    // v3: failed first attempt -> RETRYABLE -> repaired second attempt passes -> release
    function testRetryThenPassReleases() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.RETRYABLE));
        bytes32 artifact2 = keccak256("solution-v2.py");
        vm.prank(worker);
        escrow.submitArtifact(id, artifact2);
        assertEq(uint256(escrow.getRetry(id).attemptCount), 2);
        vm.prank(verifier);
        escrow.verify(id, true, artifact2, RULESET, keccak256("T01:P,T02:P,T03:P,T04:P,T05:P"), 2, [uint256(5), uint256(55), uint256(610)]);
        uint256 before = worker.balance;
        escrow.settle(id);
        assertEq(worker.balance, before + AMOUNT);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.RELEASED));
    }

    // v3: failed second attempt is final -> refund
    function testRetryThenFailRefunds() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        vm.prank(worker);
        escrow.submitArtifact(id, keccak256("solution-v2.py"));
        vm.prank(verifier);
        escrow.verify(id, false, keccak256("solution-v2.py"), RULESET, keccak256("T05:F"), 2, [uint256(5), uint256(55), uint256(610)]);
        uint256 before = customer.balance;
        escrow.settle(id);
        assertEq(customer.balance, before + AMOUNT);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.REFUNDED));
    }

    // v3: RETRYABLE past retryDeadline -> expired -> refundable
    function testRetryTimeoutRefunds() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        vm.warp(escrow.getRetry(id).retryDeadline + 1);
        escrow.expire(id);
        vm.prank(customer);
        escrow.claimRefund(id);
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.REFUNDED));
        assertEq(address(escrow).balance, 0);
    }

    // v3: stale attempt number replays are rejected
    function testVerifyRejectsStaleAttempt() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        vm.prank(worker);
        escrow.submitArtifact(id, keccak256("solution-v2.py"));
        vm.prank(verifier);
        vm.expectRevert(ProofBeforePayout.AttemptMismatch.selector);
        escrow.verify(id, true, keccak256("solution-v2.py"), RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
    }

    // v3: no third submission exists
    function testNoThirdAttempt() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        vm.prank(worker);
        escrow.submitArtifact(id, keccak256("solution-v2.py"));
        vm.prank(worker);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProofBeforePayout.WrongStatus.selector,
                ProofBeforePayout.Status.FUNDED,
                ProofBeforePayout.Status.DELIVERED
            )
        );
        escrow.submitArtifact(id, keccak256("solution-v3.py"));
    }

    // v3: RETRYABLE cannot be expired before its deadline
    function testCannotExpireRetryableEarly() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        escrow.verify(id, false, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(610)]);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProofBeforePayout.WrongStatus.selector,
                ProofBeforePayout.Status.EXPIRED,
                ProofBeforePayout.Status.RETRYABLE
            )
        );
        escrow.expire(id);
    }


    // v3.1: on-chain sample assertion rejects wrong fib outputs
    function testVerifyRejectsWrongSample() public {
        uint256 id = _deliveredTask();
        vm.prank(verifier);
        vm.expectRevert(ProofBeforePayout.SampleMismatch.selector);
        escrow.verify(id, true, ARTIFACT, RULESET, RESULT, 1, [uint256(5), uint256(55), uint256(611)]);
    }
}
