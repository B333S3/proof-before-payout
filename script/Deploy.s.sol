// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/ProofBeforePayout.sol";

/// @notice Deploy ProofBeforePayout to Hedera testnet via Hashio relay.
/// Key comes from env OPERATOR_KEY_HEX (never on the command line).
contract Deploy is Script {
    function run() external returns (ProofBeforePayout escrow) {
        uint256 key = vm.envUint("OPERATOR_KEY_HEX");
        vm.startBroadcast(key);
        escrow = new ProofBeforePayout();
        vm.stopBroadcast();
        console.log("ProofBeforePayout deployed at:", address(escrow));
    }
}
