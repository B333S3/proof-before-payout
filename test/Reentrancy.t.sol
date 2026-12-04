// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/ProofBeforePayout.sol";

/// @notice A malicious receiver that tries to re-enter settle() from its fallback.
/// The reentrant call must not extract funds twice.
contract ReentrantReceiver {
    ProofBeforePayout public escrow;
    uint256 public taskId;

    constructor(ProofBeforePayout _escrow) {
        escrow = _escrow;
    }

    function setTask(uint256 _taskId) external {
        taskId = _taskId;
    }

    receive() external payable {
        // Try to settle the same task again while the first settle is mid-flight.
        try escrow.settle(taskId) {} catch {}
    }
}

contract ReentrancyTest is Test {
    ProofBeforePayout escrow;
    address customer = address(0xC0FFEE);
    address verifier = address(0xABCD);
    bytes32 constant RULESET = keccak256("fib(0)=0;fib(1)=1;fib(10)=55;fib(20)=6765;fib(-1) raises ValueError");

    function testReentrantWorkerCannotDoublePay() public {
        escrow = new ProofBeforePayout();
        vm.deal(customer, 100 ether);
        vm.deal(verifier, 1 ether);
        ReentrantReceiver attacker = new ReentrantReceiver(escrow);
        uint256 deadline = block.timestamp + 1 hours;
        vm.prank(customer);
        uint256 id = escrow.createTask{value: 10 ether}(
            payable(address(attacker)), verifier, deadline, deadline + 1 hours, 600, RULESET
        );
        attacker.setTask(id);
        vm.prank(address(attacker));
        escrow.submitArtifact(id, keccak256("x"));
        vm.prank(verifier);
        escrow.verify(id, true, keccak256("x"), RULESET, keccak256("results"), 1, [uint256(5), uint256(55), uint256(610)]);
        // The attacker's fallback re-enters settle(); the inner call must fail
        // and the outer settle must still pay exactly once (or the tx reverts
        // with funds intact — either way, no double payment).
        uint256 escrowBefore = address(escrow).balance;
        uint256 attackerBefore = address(attacker).balance;
        try escrow.settle(id) {
            // If settle succeeded, exactly one payout happened.
            assertEq(address(attacker).balance, attackerBefore + 10 ether);
            assertEq(address(escrow).balance, escrowBefore - 10 ether);
        } catch {
            // If the malicious fallback broke the payout, funds must be intact.
            assertEq(address(escrow).balance, escrowBefore);
            assertEq(uint256(escrow.getTask(id).status), uint256(ProofBeforePayout.Status.VERIFIED));
        }
    }
}
