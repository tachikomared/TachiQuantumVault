// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Test} from "forge-std/Test.sol";
import {TachiQuantumCell} from "../../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../../src/interfaces/IShrincsVerifierV4.sol";
import {TQVTestLib} from "./TQVTestLib.sol";

/// Local setup: etch the PRODUCTION runtime bytecode of the verifier and its stateless
/// sibling (read from Base mainnet, codehashes asserted) at their pinned addresses, so the
/// code under test is byte-identical to what a mainnet Cell would call.
abstract contract Base is Test {
    address internal constant VERIFIER = 0xF2f9E6D692da41b089c3c261c41509669eEc5567;
    address internal constant SIBLING = 0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864;
    bytes32 internal constant VERIFIER_CODEHASH = 0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426;
    bytes32 internal constant SIBLING_CODEHASH = 0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954;

    TachiQuantumVaultFactory internal factory;
    address internal alice = makeAddr("alice");

    function setUp() public virtual {
        etchVerifier();
        factory = new TachiQuantumVaultFactory(VERIFIER);
    }

    function etchVerifier() internal {
        vm.etch(VERIFIER, vm.parseBytes(vm.readFile("test/fixtures/verifier.runtime.hex")));
        vm.etch(SIBLING, vm.parseBytes(vm.readFile("test/fixtures/sibling.runtime.hex")));
        assertEq(VERIFIER.codehash, VERIFIER_CODEHASH, "verifier codehash");
        assertEq(SIBLING.codehash, SIBLING_CODEHASH, "sibling codehash");
    }

    function create(TQVTestLib.Key memory k) internal returns (TachiQuantumCell) {
        return TachiQuantumCell(payable(factory.createCell(k.pk.statefulPublicKey, k.sk.pkSeed, k.sk.hypertreeRoot)));
    }

    function dl() internal view returns (uint64) {
        return uint64(block.timestamp + 1 hours);
    }

    function signW(
        TachiQuantumCell c,
        TQVTestLib.Key memory k,
        uint32 leaf,
        address token,
        address to,
        uint256 amount,
        uint64 d
    ) internal view returns (ShrincsTypes.Signature memory) {
        return TQVTestLib.sign(k, leaf, c.withdrawDigest(token, to, amount, 200_000, d));
    }

    function signR(TachiQuantumCell c, TQVTestLib.Key memory k, uint32 leaf, TQVTestLib.Key memory next, uint64 d)
        internal
        view
        returns (ShrincsTypes.Signature memory)
    {
        return TQVTestLib.sign(k, leaf, c.rotateDigest(next.pk.statefulPublicKey, d));
    }
}
