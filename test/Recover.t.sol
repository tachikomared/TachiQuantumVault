// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// U11: stateless recovery, with real SPHINCS+C signatures from Quip's in-Solidity signer,
/// verified by the etched production sibling verifier.
contract RecoverTest is Base {
    function test_U11_recover() public {
        TQVTestLib.Key memory a = TQVTestLib.fullKey("tqv-recover-a (TEST ONLY)", 4);
        TachiQuantumCell c = create(a);
        vm.deal(address(c), 1 ether);
        TQVTestLib.Key memory b = TQVTestLib.liteKey("tqv-recover-b", 4);
        uint64 d = dl();
        ShrincsTypes.Signature memory oldSig = signW(c, a, 1, address(0), alice, 1, d);

        bytes32 dg = c.recoverDigest(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d);
        bytes memory env = TQVTestLib.signStateless(a, dg);

        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.recover(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d + 1, env);
        // 1-byte envelope: the verifier does not return MAGIC, the Cell reverts InvalidSignature (observed)
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.recover(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, hex"00");
        // empty envelope: the verifier itself reverts with no data, which bubbles up unchanged (observed)
        vm.expectRevert(bytes(""));
        c.recover(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, "");
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector); // reuse current stateless tree
        c.recover(b.pk.statefulPublicKey, a.sk.pkSeed, a.sk.hypertreeRoot, d, env);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector); // reuse current stateful tree
        c.recover(a.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, env);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector); // new stateful id == new stateless id
        c.recover(abi.encodePacked(b.sk.pkSeed, b.sk.hypertreeRoot, uint32(4)), b.sk.pkSeed, b.sk.hypertreeRoot, d, env);
        vm.expectRevert(TachiQuantumCell.BadBudget.selector);
        c.recover(abi.encodePacked(b.sk.statefulPkSeed, b.sk.statefulRoot, uint32(257)), b.sk.pkSeed, b.sk.hypertreeRoot, d, env);

        vm.expectEmit(true, true, false, true, address(c));
        emit TachiQuantumCell.Recovered(a.commitment, b.commitment, 2);
        c.recover(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, env);

        (bytes32 cm, uint64 ep, uint64 n, uint32 maxS, uint64 rc) = c.state();
        assertEq(cm, b.commitment);
        assertEq(ep, 2);
        assertEq(n, 1);
        assertEq(maxS, 4);
        assertEq(rc, 1);
        assertEq(c.statelessPkSeed(), b.sk.pkSeed);
        assertEq(c.statelessRoot(), b.sk.hypertreeRoot);
        assertTrue(c.seedSeen(b.sk.statefulPkSeed));
        assertTrue(c.seedSeen(b.sk.pkSeed));
        assertTrue(c.seedSeen(a.sk.pkSeed), "registry is append-only");

        // replaying the same recovery fails
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.recover(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, env);
        // the same envelope toward another fresh bundle fails (commitment/nonce changed)
        TQVTestLib.Key memory b2 = TQVTestLib.liteKey("tqv-recover-b2", 4);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.recover(b2.pk.statefulPublicKey, b2.sk.pkSeed, b2.sk.hypertreeRoot, d, env);
        // old stateful signatures fail
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1, 200_000, d, a.pk, oldSig);
        // new key works from leaf 1
        assertTrue(c.withdraw(address(0), alice, 1, 200_000, d, b.pk, signW(c, b, 1, address(0), alice, 1, d)));
    }
}
