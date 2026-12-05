// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// A1 (SPEC v0.2): the registry is keyed on public SEEDS, in one set for both roles.
/// Keys come from Quip's real keygen (SHRINCSTestSigner.keygen) where the property depends on it.
contract SeedRegistryTest is Base {
    function test_A1_sameSeedAtBudgets16And32_rotateRecoverCrossRoleAndAfterRecovery() public {
        TQVTestLib.Key memory a16 = TQVTestLib.fullKey("tqv-a1 seed (TEST ONLY)", 16);
        TQVTestLib.Key memory a32 = TQVTestLib.fullKey("tqv-a1 seed (TEST ONLY)", 32);
        // what real keygen does with one seed and two budgets
        assertEq(a32.sk.statefulPkSeed, a16.sk.statefulPkSeed, "same statefulPkSeed");
        assertEq(a32.sk.statefulSkSeed, a16.sk.statefulSkSeed, "same leaf secrets");
        assertTrue(a32.sk.statefulRoot != a16.sk.statefulRoot, "different root");
        assertTrue(
            keccak256(abi.encodePacked(a32.sk.statefulPkSeed, a32.sk.statefulRoot))
                != keccak256(abi.encodePacked(a16.sk.statefulPkSeed, a16.sk.statefulRoot)),
            "the v0.1 tree id (seed||root) would NOT have caught this"
        );
        assertEq(a32.sk.pkSeed, a16.sk.pkSeed, "same stateless half");

        TachiQuantumCell c = create(a16);
        vm.deal(address(c), 1 ether);
        uint64 d = dl();

        // 1. rotateKey to the same seed at budget 32, with a VALID signature of the current key
        TQVTestLib.Key memory r32 = TQVTestLib.graft(a32, a16);
        ShrincsTypes.Signature memory rs = signR(c, a16, 1, r32, d);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(r32.pk.statefulPublicKey, d, a16.pk, rs);

        // 2. recover to the same stateful seed at budget 32 plus a fresh stateless half, VALID stateless signature
        TQVTestLib.Key memory fresh = TQVTestLib.liteKey("tqv-a1-fresh", 16);
        bytes memory env = TQVTestLib.signStateless(
            a16, c.recoverDigest(a32.pk.statefulPublicKey, fresh.sk.pkSeed, fresh.sk.hypertreeRoot, d)
        );
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.recover(a32.pk.statefulPublicKey, fresh.sk.pkSeed, fresh.sk.hypertreeRoot, d, env);

        // 3. old stateful seed offered as the new STATELESS half. The registry check runs before the
        // verifier: an empty envelope (which the verifier rejects by reverting with no data) still
        // gives SeedAlreadySeen.
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.recover(fresh.pk.statefulPublicKey, a16.sk.statefulPkSeed, fresh.sk.hypertreeRoot, d, "");
        // and the old stateless seed offered as the new STATEFUL seed, valid signature
        bytes memory crossKey = abi.encodePacked(a16.sk.pkSeed, a16.sk.hypertreeRoot, uint32(16));
        rs = TQVTestLib.sign(a16, 2, c.rotateDigest(crossKey, d));
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(crossKey, d, a16.pk, rs);

        assertEq(c.nonce(), 0, "nothing consumed");
        assertFalse(c.isLeafUsed(1, 1));
        assertFalse(c.isLeafUsed(1, 2));
        assertEq(c.commitment(), a16.commitment);

        // 4. a valid recovery a16 -> b; afterwards the old, non-current stateless tree cannot come back
        TQVTestLib.Key memory b = TQVTestLib.liteKey("tqv-a1-b", 16);
        env = TQVTestLib.signStateless(a16, c.recoverDigest(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d));
        c.recover(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, env);
        assertEq(c.recoveryCount(), 1);
        assertEq(c.commitment(), b.commitment);
        assertTrue(c.seedSeen(a16.sk.pkSeed), "old stateless seed stays registered");

        TQVTestLib.Key memory b2 = TQVTestLib.liteKey("tqv-a1-b2", 16);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.recover(b2.pk.statefulPublicKey, a16.sk.pkSeed, a16.sk.hypertreeRoot, d, "");
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector); // same old seed, any root
        c.recover(b2.pk.statefulPublicKey, a16.sk.pkSeed, keccak256("another root"), d, "");

        // the original stateful seed, at budget 16 or 32, via rotateKey under the new key (valid signatures)
        TQVTestLib.Key memory back16 = TQVTestLib.graft(a16, b);
        TQVTestLib.Key memory back32 = TQVTestLib.graft(a32, b);
        rs = signR(c, b, 1, back16, d);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(back16.pk.statefulPublicKey, d, b.pk, rs);
        rs = signR(c, b, 2, back32, d);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(back32.pk.statefulPublicKey, d, b.pk, rs);
        // and via recover
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.recover(a32.pk.statefulPublicKey, b2.sk.pkSeed, b2.sk.hypertreeRoot, d, "");

        assertEq(c.nonce(), 1);
        assertEq(c.epoch(), 2);
        assertFalse(c.isLeafUsed(2, 1));
        assertFalse(c.isLeafUsed(2, 2));
    }
}
