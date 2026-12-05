// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Script, console2} from "forge-std/Script.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";

/// @notice Deploys TachiQuantumVaultFactory on Base mainnet with the pinned verifier.
/// WRITTEN, NOT EXECUTED. Mainnet deployment requires explicit owner approval after
/// independent review. No key is read from this repo; pass a signer on the command line
/// (e.g. --ledger or --account), never a raw private key in a file.
///
/// Dry run against a fork (no broadcast):
///   forge script script/Deploy.s.sol --rpc-url $BASE_RPC_URL
contract Deploy is Script {
    address internal constant VERIFIER = 0xF2f9E6D692da41b089c3c261c41509669eEc5567;
    address internal constant SIBLING = 0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864;
    bytes32 internal constant VERIFIER_CODEHASH = 0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426;
    bytes32 internal constant SIBLING_CODEHASH = 0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954;

    error WrongChain();
    error PinMismatch();

    function run() external returns (TachiQuantumVaultFactory factory) {
        if (block.chainid != 8453) revert WrongChain();
        if (VERIFIER.codehash != VERIFIER_CODEHASH || SIBLING.codehash != SIBLING_CODEHASH) revert PinMismatch();
        vm.startBroadcast();
        factory = new TachiQuantumVaultFactory(VERIFIER);
        vm.stopBroadcast();
        console2.log("factory", address(factory));
        console2.log("implementation", factory.implementation());
    }
}
