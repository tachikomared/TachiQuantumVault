// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Test} from "forge-std/Test.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {IShrincsVerifierV4, ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";
import {MockERC20} from "./mocks/Mocks.sol";

/// F1, F2: against the REAL verifier on a Base mainnet fork. Skipped unless BASE_RPC_URL is set.
/// Nothing is broadcast; the fork is local.
contract ForkTest is Test {
    address constant VERIFIER = 0xF2f9E6D692da41b089c3c261c41509669eEc5567;
    address constant SIBLING = 0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864;
    bytes32 constant VERIFIER_CODEHASH = 0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426;
    bytes32 constant SIBLING_CODEHASH = 0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954;

    function _fork() internal {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        vm.skip(bytes(rpc).length == 0);
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 8453, "not Base mainnet");
    }

    function test_F1_verifierAndSiblingPinnedOnBase() public {
        _fork();
        assertGt(VERIFIER.code.length, 0, "verifier has no code");
        assertGt(SIBLING.code.length, 0, "sibling has no code");
        assertEq(VERIFIER.codehash, VERIFIER_CODEHASH, "verifier codehash");
        assertEq(SIBLING.codehash, SIBLING_CODEHASH, "sibling codehash");
        assertEq(IShrincsVerifierV4(VERIFIER).PROFILE_TAG(), keccak256("shrincs-256s-keccak"));
        assertEq(IShrincsVerifierV4(VERIFIER).VERSION_TAG(), keccak256("quip.shrincs-verifier.v4"));
    }

    function test_F2_fullFlowOnBaseFork() public {
        _fork();
        // Not makeAddr("alice"): well-known test addresses can carry EIP-7702 sweeper code on mainnet.
        address alice = address(uint160(uint256(keccak256("tqv-fork-recipient-v1"))));
        assertEq(alice.code.length, 0, "recipient has code on fork");
        assertEq(alice.balance, 0, "recipient pre-funded on fork");
        TachiQuantumVaultFactory f = new TachiQuantumVaultFactory(VERIFIER);
        TQVTestLib.Key memory a = TQVTestLib.fullKey("tqv-fork-a (TEST ONLY)", 4);
        address p = f.predictCell(a.commitment);
        vm.deal(p, 1 ether);
        MockERC20 t = new MockERC20();
        t.mint(p, 100);
        TachiQuantumCell c = TachiQuantumCell(payable(f.createCell(a.pk.statefulPublicKey, a.sk.pkSeed, a.sk.hypertreeRoot)));
        assertEq(address(c), p);
        uint64 d = uint64(block.timestamp + 1 hours);

        assertTrue(c.withdraw(address(0), alice, 0.4 ether, 200_000, d, a.pk, TQVTestLib.sign(a, 1, c.withdrawDigest(address(0), alice, 0.4 ether, 200_000, d))));
        assertTrue(c.withdraw(address(t), alice, 60, 200_000, d, a.pk, TQVTestLib.sign(a, 2, c.withdrawDigest(address(t), alice, 60, 200_000, d))));

        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-fork-n", 4), a);
        c.rotateKey(n.pk.statefulPublicKey, d, a.pk, TQVTestLib.sign(a, 3, c.rotateDigest(n.pk.statefulPublicKey, d)));
        assertEq(c.commitment(), n.commitment);
        assertTrue(c.withdraw(address(0), alice, 0.1 ether, 200_000, d, n.pk, TQVTestLib.sign(n, 1, c.withdrawDigest(address(0), alice, 0.1 ether, 200_000, d))));

        // recovery signed by the stateless half carried through the rotation (grafted bundle)
        TQVTestLib.Key memory r = TQVTestLib.liteKey("tqv-fork-r", 4);
        bytes memory env = TQVTestLib.signStateless(n, c.recoverDigest(r.pk.statefulPublicKey, r.sk.pkSeed, r.sk.hypertreeRoot, d));
        c.recover(r.pk.statefulPublicKey, r.sk.pkSeed, r.sk.hypertreeRoot, d, env);
        assertEq(c.commitment(), r.commitment);
        assertEq(c.recoveryCount(), 1);
        assertEq(c.epoch(), 3);
        assertTrue(c.withdraw(address(t), alice, 40, 200_000, d, r.pk, TQVTestLib.sign(r, 1, c.withdrawDigest(address(t), alice, 40, 200_000, d))));

        assertEq(alice.balance, 0.5 ether);
        assertEq(t.balanceOf(alice), 100);
        assertEq(c.nonce(), 6);
    }
}
