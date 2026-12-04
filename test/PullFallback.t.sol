// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/ProofBeforePayout.sol";

/// @notice A payee whose receive hook reverts while `blocked` is set — the
///         exact failure that used to lock v3.1 settlements forever.
contract ToggleReceiver {
    bool public blocked = true;

    function setBlocked(bool b) external {
        blocked = b;
    }

    receive() external payable {
        if (blocked) revert("cannot receive right now");
    }
}

/// @notice A parked payee that tries to re-enter withdraw() from its hook.
contract ReentrantWithdrawer {
    ProofBeforePayout public escrow;
    bool public blocked = true;

    constructor(ProofBeforePayout _escrow) {
        escrow = _escrow;
    }

    function setBlocked(bool b) external {
        blocked = b;
    }

    receive() external payable {
        if (blocked) revert("cannot receive right now");
        try escrow.withdraw() {} catch {}
    }
}

/// @notice P2 Pull-fallback invariants:
/// PF-01 settlement is final even when the payee cannot receive (no lock-up)
/// PF-02 parked amount is exact and stays in the contract until pulled
/// PF-03 the payee — and only the payee — can pull the parked amount, once
/// PF-04 withdraw() cannot be re-entered or double-drawn
/// PF-05 a parked payout never disturbs other tasks (funds conservation)
contract PullFallbackTest is Test {
    ProofBeforePayout escrow;

    address customer = address(0xC0FFEE);
    address worker = address(0xBEEF);
    address verifier = address(0xABCD);
    address stranger = address(0x9999);

    uint256 constant AMOUNT = 10 ether;
    uint256 deadline;
    uint256 verificationDeadline;
    uint256 constant RETRY_WINDOW = 600;
    bytes32 constant RULESET = keccak256("fib(0)=0;fib(1)=1;fib(10)=55;fib(20)=6765;fib(-1) raises ValueError");
    bytes32 constant ARTIFACT = keccak256("solution.py");
    bytes32 constant RESULT = keccak256("T01:P,T02:P,T03:P,T04:P,T05:P");
    uint256[3] SAMPLES = [uint256(5), uint256(55), uint256(610)];

    function setUp() public {
        escrow = new ProofBeforePayout();
        vm.deal(customer, 100 ether);
        vm.deal(worker, 1 ether);
        vm.deal(verifier, 1 ether);
        vm.deal(stranger, 1 ether);
        deadline = block.timestamp + 1 hours;
        verificationDeadline = deadline + 1 hours;
    }

    function _taskWith(address cust, address payable work, bool passed) internal returns (uint256 id) {
        vm.deal(cust, 100 ether);
        vm.prank(cust);
        id = escrow.createTask{value: AMOUNT}(work, verifier, deadline, verificationDeadline, RETRY_WINDOW, RULESET);
        vm.prank(work);
        escrow.submitArtifact(id, ARTIFACT);
        vm.prank(verifier);
        escrow.verify(id, passed, ARTIFACT, RULESET, RESULT, 1, SAMPLES);
    }

    // PF-01/PF-02/PF-03: worker cannot receive -> settle parks, worker pulls later
    function testSettleParksForBlockedWorkerThenWithdraw() public {
        ToggleReceiver w = new ToggleReceiver();
        uint256 id = _taskWith(customer, payable(address(w)), true);
        escrow.settle(id); // must NOT revert even though the worker rejects HBAR
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.RELEASED));
        assertEq(escrow.pendingWithdrawals(address(w)), AMOUNT);
        assertEq(address(escrow).balance, AMOUNT); // funds conserved in contract
        assertEq(address(w).balance, 0);
        // only the payee can pull
        vm.prank(stranger);
        vm.expectRevert(ProofBeforePayout.NothingToWithdraw.selector);
        escrow.withdraw();
        // payee pulls after unblocking
        w.setBlocked(false);
        vm.prank(address(w));
        escrow.withdraw();
        assertEq(address(w).balance, AMOUNT);
        assertEq(escrow.pendingWithdrawals(address(w)), 0);
        assertEq(address(escrow).balance, 0);
        // and only once (PF-03)
        vm.prank(address(w));
        vm.expectRevert(ProofBeforePayout.NothingToWithdraw.selector);
        escrow.withdraw();
    }

    // PF-01: failed verdict + blocked customer -> refund parks, settle still final
    function testSettleParksRefundForBlockedCustomer() public {
        ToggleReceiver c = new ToggleReceiver();
        uint256 id = _taskWith(address(c), payable(worker), false);
        // first failure is RETRYABLE; drive the second attempt to a final fail
        // (the helper verified attempt 1 as failed already -> task is RETRYABLE)
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.RETRYABLE));
        vm.prank(worker);
        escrow.submitArtifact(id, keccak256("solution-v2.py"));
        vm.prank(verifier);
        escrow.verify(id, false, keccak256("solution-v2.py"), RULESET, RESULT, 2, SAMPLES);
        escrow.settle(id); // refund push reverts at the customer -> parked
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.REFUNDED));
        assertEq(escrow.pendingWithdrawals(address(c)), AMOUNT);
        assertEq(address(escrow).balance, AMOUNT);
        c.setBlocked(false);
        vm.prank(address(c));
        escrow.withdraw();
        assertEq(address(c).balance, 100 ether); // dealt 100, locked 10, pulled 10 back
        assertEq(address(escrow).balance, 0);
    }

    // PF-01: claimRefund path parks too (EXPIRED -> blocked customer)
    function testClaimRefundParksForBlockedCustomer() public {
        ToggleReceiver c = new ToggleReceiver();
        vm.deal(address(c), 100 ether);
        vm.prank(address(c));
        uint256 id = escrow.createTask{value: AMOUNT}(
            payable(worker), verifier, deadline, verificationDeadline, RETRY_WINDOW, RULESET
        );
        vm.warp(deadline + 1);
        escrow.expire(id);
        vm.prank(address(c));
        escrow.claimRefund(id); // push reverts -> parked, status still REFUNDED
        assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.REFUNDED));
        assertEq(escrow.pendingWithdrawals(address(c)), AMOUNT);
        c.setBlocked(false);
        vm.prank(address(c));
        escrow.withdraw();
        assertEq(address(c).balance, 100 ether);
    }

    // PF-04: re-entering withdraw() from the receive hook pays exactly once
    function testWithdrawCannotBeReentered() public {
        ReentrantWithdrawer w = new ReentrantWithdrawer(escrow);
        uint256 id = _taskWith(customer, payable(address(w)), true);
        escrow.settle(id); // parked: receiver still blocked
        assertEq(escrow.pendingWithdrawals(address(w)), AMOUNT);
        w.setBlocked(false);
        vm.prank(address(w));
        escrow.withdraw(); // hook re-enters withdraw(); inner call must fail
        assertEq(address(w).balance, AMOUNT); // paid exactly once
        assertEq(escrow.pendingWithdrawals(address(w)), 0);
        assertEq(address(escrow).balance, 0);
    }

    // PF-05: one task's parked payout does not disturb another task's settlement
    function testParkedPayoutDoesNotBlockOtherTasks() public {
        ToggleReceiver w = new ToggleReceiver();
        uint256 id1 = _taskWith(customer, payable(address(w)), true);
        escrow.settle(id1); // parks AMOUNT for the blocked worker
        uint256 id2 = _taskWith(customer, payable(worker), true);
        uint256 before = worker.balance;
        escrow.settle(id2); // normal push payout still works
        assertEq(worker.balance, before + AMOUNT);
        assertEq(address(escrow).balance, AMOUNT); // only the parked amount remains
        assertEq(escrow.pendingWithdrawals(address(w)), AMOUNT);
    }

    // withdraw() with nothing parked reverts for a plain EOA too
    function testWithdrawEmptyReverts() public {
        vm.prank(stranger);
        vm.expectRevert(ProofBeforePayout.NothingToWithdraw.selector);
        escrow.withdraw();
    }
}
