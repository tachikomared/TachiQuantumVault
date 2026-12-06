// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {
    MockERC20,
    FeeOnTransferToken,
    NoReturnToken,
    RevertingToken,
    FalseToken,
    ReturnBombToken,
    RevertBombToken,
    ReentrantToken,
    ReentrantReceiver,
    RejectingReceiver
} from "./mocks/Mocks.sol";

/// Unit tests U1-U10, U12-U18 of SPEC section 9 (U11 recover: Recover.t.sol, U19: Invariants.t.sol).
contract CellTest is Base {
    TQVTestLib.Key internal k;
    TachiQuantumCell internal c;
    MockERC20 internal token;
    address internal bob = makeAddr("bob");

    function setUp() public override {
        super.setUp();
        TQVTestLib.Key memory m = TQVTestLib.liteKey("tqv-cell-test", 16);
        k = m;
        c = create(m);
        vm.deal(address(c), 10 ether);
        token = new MockERC20();
        token.mint(address(c), 1000e18);
    }

    function key() internal view returns (TQVTestLib.Key memory) {
        return k;
    }

    // ------------------------------------------------------------------ U1
    function test_U1_withdrawEthAndErc20HappyPath() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        vm.expectEmit(true, true, false, true, address(c));
        emit TachiQuantumCell.Withdrawn(address(0), alice, 1 ether, 1, 0);
        assertTrue(c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s));
        assertEq(alice.balance, 1 ether);
        assertEq(address(c).balance, 9 ether);

        s = signW(c, m, 5, address(token), alice, 100e18, d);
        vm.expectEmit(true, true, false, true, address(c));
        emit TachiQuantumCell.Withdrawn(address(token), alice, 100e18, 5, 1);
        assertTrue(c.withdraw(address(token), alice, 100e18, 200_000, d, m.pk, s));
        assertEq(token.balanceOf(alice), 100e18);

        (bytes32 cm, uint64 ep, uint64 n, uint32 maxS, uint64 rc) = c.state();
        assertEq(cm, m.commitment);
        assertEq(ep, 1);
        assertEq(n, 2);
        assertEq(maxS, 16);
        assertEq(rc, 0);
        assertTrue(c.isLeafUsed(1, 1));
        assertTrue(c.isLeafUsed(1, 5));
        assertFalse(c.isLeafUsed(1, 2));
    }

    // ------------------------------------------------------------------ U2
    function test_U2_replaySameSignatureFails() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        vm.expectRevert(TachiQuantumCell.LeafUsed.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        assertEq(c.nonce(), 1);
    }

    // ------------------------------------------------------------------ U3
    function test_U3_secondMessageAtUsedLeafFails() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 3, address(0), alice, 1 ether, d);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        ShrincsTypes.Signature memory s2 = signW(c, m, 3, address(0), bob, 2 ether, d);
        vm.expectRevert(TachiQuantumCell.LeafUsed.selector);
        c.withdraw(address(0), bob, 2 ether, 200_000, d, m.pk, s2);
    }

    // ------------------------------------------------------------------ U4
    function test_U4_changingAnyFieldInvalidates() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(token), alice, 1 ether, 200_000, d, m.pk, s);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), bob, 1 ether, 200_000, d, m.pk, s);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1 ether + 1, 200_000, d, m.pk, s);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d + 1, m.pk, s);
        assertFalse(c.isLeafUsed(1, 1));
        assertTrue(c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s));
    }

    // ------------------------------------------------------------------ U5
    function test_U5_signatureBoundToCellAndChain() public {
        TQVTestLib.Key memory m = key();
        // Same key in a second factory -> same commitment, different Cell address.
        TachiQuantumVaultFactory f2 = new TachiQuantumVaultFactory(VERIFIER);
        TachiQuantumCell c2 =
            TachiQuantumCell(payable(f2.createCell(m.pk.statefulPublicKey, m.sk.pkSeed, m.sk.hypertreeRoot)));
        vm.deal(address(c2), 1 ether);
        assertEq(c2.commitment(), c.commitment());
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c2.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);

        // Constant, not block.chainid: via_ir may hoist/cache block.chainid reads across cheatcodes.
        uint256 id = 31337;
        assertEq(block.chainid, id);
        vm.chainId(id + 1);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        vm.chainId(id);
        assertTrue(c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s));
    }

    // ------------------------------------------------------------------ U6
    function test_U6_deadlineAndRecipientChecks() public {
        TQVTestLib.Key memory m = key();
        uint64 d = uint64(block.timestamp + 10);
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        vm.expectRevert(TachiQuantumCell.Expired.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, 0, m.pk, s);
        vm.expectRevert(TachiQuantumCell.BadRecipient.selector);
        c.withdraw(address(0), address(0), 1 ether, 200_000, d, m.pk, s);
        vm.expectRevert(TachiQuantumCell.BadRecipient.selector);
        c.withdraw(address(0), address(c), 1 ether, 200_000, d, m.pk, s);
        vm.warp(block.timestamp + 11);
        vm.expectRevert(TachiQuantumCell.Expired.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        // rotate and recover enforce the same deadline rule
        vm.expectRevert(TachiQuantumCell.Expired.selector);
        c.rotateKey(m.pk.statefulPublicKey, 0, m.pk, s);
        vm.expectRevert(TachiQuantumCell.Expired.selector);
        c.recover(m.pk.statefulPublicKey, bytes32(0), bytes32(0), d, "");
    }

    // ------------------------------------------------------------------ U7
    function test_U7_leafZeroAndAboveBudgetRevert() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        s.authPath = new bytes32[](0);
        vm.expectRevert(TachiQuantumCell.BadLeaf.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        s.authPath = new bytes32[](17);
        vm.expectRevert(TachiQuantumCell.BadLeaf.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s);
        // the last in-budget leaf is fine
        s = signW(c, m, 16, address(0), alice, 1 ether, d);
        assertTrue(c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, s));
    }

    // ------------------------------------------------------------------ U8
    function test_U8_createCellRejectsBadKeys() public {
        bytes32 a = keccak256("u8a");
        bytes32 b = keccak256("u8b");
        vm.expectRevert(TachiQuantumCell.BadBudget.selector);
        factory.createCell(abi.encodePacked(a, b, uint32(257)), a, b);
        vm.expectRevert(TachiQuantumCell.BadBudget.selector);
        factory.createCell(abi.encodePacked(a, b, uint32(0)), a, b);
        vm.expectRevert(TachiQuantumCell.BadKeyLength.selector);
        factory.createCell(abi.encodePacked(a, b, bytes3(0x000001)), a, b);
        vm.expectRevert(TachiQuantumCell.BadKeyLength.selector);
        factory.createCell(abi.encodePacked(a, b, uint32(1), uint8(0)), a, b);
        // stateful tree id == stateless tree id is refused
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        factory.createCell(abi.encodePacked(a, b, uint32(4)), a, b);
        // budget exactly MAX_BUDGET is accepted
        address cell = factory.createCell(abi.encodePacked(a, b, uint32(256)), b, a);
        assertEq(TachiQuantumCell(payable(cell)).maxSignatures(), 256);
    }

    // ------------------------------------------------------------------ U9
    function test_U9_rotateKey() public {
        TQVTestLib.Key memory m = key();
        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-cell-next", 8), m);
        uint64 d = dl();
        ShrincsTypes.Signature memory preSig = signW(c, m, 2, address(0), alice, 1 ether, d);
        ShrincsTypes.Signature memory rs = signR(c, m, 1, n, d);
        // captured before the rotation, for the replay checks below
        TQVTestLib.Key memory fresh = TQVTestLib.graft(TQVTestLib.liteKey("tqv-cell-fresh", 8), m);
        bytes32 staleDg = c.rotateDigest(fresh.pk.statefulPublicKey, d);
        vm.expectEmit(true, true, false, true, address(c));
        emit TachiQuantumCell.KeyRotated(m.commitment, n.commitment, 2);
        c.rotateKey(n.pk.statefulPublicKey, d, m.pk, rs);

        (bytes32 cm, uint64 ep, uint64 nn, uint32 maxS,) = c.state();
        assertEq(cm, n.commitment);
        assertEq(ep, 2);
        assertEq(nn, 1);
        assertEq(maxS, 8);
        assertEq(c.statelessPkSeed(), m.sk.pkSeed, "stateless half carried forward");
        assertTrue(c.isLeafUsed(1, 1));
        assertFalse(c.isLeafUsed(2, 1), "fresh bitmap");
        assertTrue(c.seedSeen(n.sk.statefulPkSeed));

        // Replays toward a FRESH tree (so the seed registry passes), always with the CURRENT pk (n), so the
        // verifier checks against the current commitment and leaf 1 of epoch 2 is unused.
        // (a) The old rotate signature rs: rejected by the verifier (InvalidSignature), nothing consumed.
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.rotateKey(fresh.pk.statefulPublicKey, d, n.pk, rs);
        // (b) Isolates the digest binding: the CURRENT key signs, at an unused leaf, the digest the Cell
        // computed before the rotation (epoch 1, nonce 0, commitment m). Key, leaf and seed are all valid;
        // only the bound commitment / epoch / nonce differ from the live digest, and it is rejected.
        ShrincsTypes.Signature memory staleSig = TQVTestLib.sign(n, 1, staleDg);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.rotateKey(fresh.pk.statefulPublicKey, d, n.pk, staleSig);
        assertEq(c.nonce(), 1, "replay consumed nothing");
        assertFalse(c.isLeafUsed(2, 1), "replay used no leaf");

        // signature made before the rotation fails
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, preSig);
        // old key over the new digest fails
        ShrincsTypes.Signature memory oldKey = signW(c, m, 3, address(0), alice, 1 ether, d);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, oldKey);
        // new key works, starting at leaf 1
        ShrincsTypes.Signature memory s = signW(c, n, 1, address(0), alice, 1 ether, d);
        assertTrue(c.withdraw(address(0), alice, 1 ether, 200_000, d, n.pk, s));
        // exact replay: n's seed is installed, so the registry fires first
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(n.pk.statefulPublicKey, d, m.pk, rs);
        // toward a fresh tree after leaf 1 of epoch 2 was used: rejected by the leaf bitmap
        vm.expectRevert(TachiQuantumCell.LeafUsed.selector);
        c.rotateKey(fresh.pk.statefulPublicKey, d, m.pk, rs);
    }

    function test_U9b_rotateRejectsBadNewKey() public {
        TQVTestLib.Key memory m = key();
        ShrincsTypes.Signature memory z;
        uint64 d = dl();
        vm.expectRevert(TachiQuantumCell.BadBudget.selector);
        c.rotateKey(abi.encodePacked(keccak256("x"), keccak256("y"), uint32(257)), d, m.pk, z);
        vm.expectRevert(TachiQuantumCell.BadBudget.selector);
        c.rotateKey(abi.encodePacked(keccak256("x"), keccak256("y"), uint32(0)), d, m.pk, z);
        vm.expectRevert(TachiQuantumCell.BadKeyLength.selector);
        c.rotateKey(abi.encodePacked(keccak256("x"), keccak256("y")), d, m.pk, z);
        vm.expectRevert(TachiQuantumCell.BadKeyLength.selector);
        c.rotateDigest(abi.encodePacked(keccak256("x")), d);
        vm.expectRevert(TachiQuantumCell.BadKeyLength.selector);
        c.recoverDigest(abi.encodePacked(keccak256("x")), bytes32(0), bytes32(0), d);
        // a valid new key with a bad signature
        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-cell-next", 8), m);
        ShrincsTypes.Signature memory wrong = signW(c, m, 1, address(0), alice, 1, d);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.rotateKey(n.pk.statefulPublicKey, d, m.pk, wrong);
        // leaf checks apply to rotate too
        wrong.authPath = new bytes32[](0);
        vm.expectRevert(TachiQuantumCell.BadLeaf.selector);
        c.rotateKey(n.pk.statefulPublicKey, d, m.pk, wrong);
    }

    // ----------------------------------------------------------------- U10
    function test_U10_rotateBackToSeenTreeReverts() public {
        TQVTestLib.Key memory m = key();
        ShrincsTypes.Signature memory z;
        uint64 d = dl();
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(m.pk.statefulPublicKey, d, m.pk, z);
        // same seed || root, different maxSignatures
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(abi.encodePacked(m.sk.statefulPkSeed, m.sk.statefulRoot, uint32(5)), d, m.pk, z);

        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-cell-next", 8), m);
        c.rotateKey(n.pk.statefulPublicKey, d, m.pk, signR(c, m, 1, n, d));
        // after rotating away, the first tree still cannot come back, in any budget
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(m.pk.statefulPublicKey, d, n.pk, z);
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(abi.encodePacked(m.sk.statefulPkSeed, m.sk.statefulRoot, uint32(256)), d, n.pk, z);
        // nor the current one
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(n.pk.statefulPublicKey, d, n.pk, z);
        // the stateless tree's (seed, root) pair cannot be installed as a stateful tree either
        vm.expectRevert(TachiQuantumCell.SeedAlreadySeen.selector);
        c.rotateKey(abi.encodePacked(m.sk.pkSeed, m.sk.hypertreeRoot, uint32(4)), d, n.pk, z);
    }

    // ----------------------------------------------------------------- U12
    function _consume(address tok, address to, uint256 amt, uint32 leaf, bool expectPaid) internal returns (bool) {
        TQVTestLib.Key memory m = key();
        uint64 n0 = c.nonce();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, leaf, tok, to, amt, d);
        vm.expectEmit(true, true, false, true, address(c));
        if (expectPaid) emit TachiQuantumCell.Withdrawn(tok, to, amt, leaf, n0);
        else emit TachiQuantumCell.WithdrawFailed(tok, to, amt, leaf, n0);
        bool paid = c.withdraw(tok, to, amt, 200_000, d, m.pk, s);
        assertEq(paid, expectPaid, "paid");
        assertTrue(c.isLeafUsed(1, leaf), "leaf consumed");
        assertEq(c.nonce(), n0 + 1, "nonce advanced");
        return paid;
    }

    function test_U12_tokenEdgeCases() public {
        _consume(address(new RevertingToken()), alice, 1, 1, false);
        _consume(address(new FalseToken()), alice, 1, 2, false);

        NoReturnToken usdt = new NoReturnToken();
        usdt.mint(address(c), 50);
        _consume(address(usdt), alice, 50, 3, true);
        assertEq(usdt.balanceOf(alice), 50);

        FeeOnTransferToken fot = new FeeOnTransferToken();
        fot.mint(address(c), 100);
        _consume(address(fot), alice, 100, 4, true);
        assertEq(fot.balanceOf(alice), 90);

        _consume(address(0xBEEF), alice, 1, 5, false); // not a contract
        _consume(address(new ReturnBombToken()), alice, 1, 6, false);
        _consume(address(new RevertBombToken()), alice, 1, 7, false);
        _consume(address(token), alice, 2000e18, 8, false); // insufficient balance -> token reverts

        _consume(address(0), address(new RejectingReceiver()), 1 ether, 9, false);
        _consume(address(0), alice, 100 ether, 10, false); // more ETH than the Cell holds
        assertEq(address(c).balance, 10 ether);
        // Cell keeps working after failures
        _consume(address(0), alice, 1 ether, 11, true);
    }

    // ----------------------------------------------------------------- U13
    function test_U13_reentrancyFromEthRecipientBlocked() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ReentrantReceiver r = new ReentrantReceiver();
        ShrincsTypes.Signature memory inner = signW(c, m, 2, address(0), address(r), 1 ether, d);
        r.arm(address(c), abi.encodeCall(TachiQuantumCell.withdraw, (address(0), address(r), 1 ether, 200_000, d, m.pk, inner)));
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), address(r), 1 ether, d);
        assertTrue(c.withdraw(address(0), address(r), 1 ether, 200_000, d, m.pk, s));
        assertTrue(r.attempted());
        assertFalse(r.reentered());
        assertEq(bytes4(r.reentryRevert()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(address(r).balance, 1 ether);
        assertEq(c.nonce(), 1);
        assertFalse(c.isLeafUsed(1, 2));
    }

    function test_U13_reentrancyFromTokenBlocked() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ReentrantToken rt = new ReentrantToken();
        rt.mint(address(c), 10);
        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-cell-next", 8), m);
        ShrincsTypes.Signature memory rs = signR(c, m, 2, n, d);
        rt.arm(address(c), abi.encodeCall(TachiQuantumCell.rotateKey, (n.pk.statefulPublicKey, d, m.pk, rs)));
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(rt), alice, 10, d);
        assertTrue(c.withdraw(address(rt), alice, 10, 200_000, d, m.pk, s));
        assertTrue(rt.attempted());
        assertFalse(rt.reentered());
        assertEq(bytes4(rt.reentryRevert()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(c.commitment(), m.commitment);
        assertEq(rt.balanceOf(alice), 10);
    }

    function test_U13_reentrancyIntoRecoverBlocked() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ReentrantReceiver r = new ReentrantReceiver();
        r.arm(
            address(c),
            abi.encodeCall(TachiQuantumCell.recover, (m.pk.statefulPublicKey, bytes32(0), bytes32(0), d, bytes("")))
        );
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), address(r), 1, d);
        assertTrue(c.withdraw(address(0), address(r), 1, 200_000, d, m.pk, s));
        assertEq(bytes4(r.reentryRevert()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
    }

    // ----------------------------------------------------------------- U14
    function test_U14_gasFloor() public {
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        ShrincsTypes.Signature memory s = signW(c, m, 1, address(0), alice, 1 ether, d);
        bytes memory data = abi.encodeCall(TachiQuantumCell.withdraw, (address(0), alice, 1 ether, 200_000, d, m.pk, s));
        bool sawFloor;
        bool done;
        for (uint256 g = 300_000; g < 3_000_000; g += 10_000) {
            (bool ok, bytes memory ret) = address(c).call{gas: g}(data);
            if (ok) {
                done = true;
                break;
            }
            // casting to bytes4 is safe because ret.length >= 4 is checked first
            // forge-lint: disable-next-line(unsafe-typecast)
            if (ret.length >= 4 && bytes4(ret) == TachiQuantumCell.InsufficientGas.selector) sawFloor = true;
            // an under-gassed call consumes nothing
            assertEq(c.nonce(), 0);
            assertFalse(c.isLeafUsed(1, 1));
            assertEq(alice.balance, 0);
        }
        assertTrue(sawFloor, "InsufficientGas branch reached");
        assertTrue(done, "same signature later succeeds");
        assertEq(alice.balance, 1 ether);
        assertTrue(c.isLeafUsed(1, 1));
    }

    // ----------------------------------------------------------------- U15
    function test_U15_factory() public {
        TQVTestLib.Key memory x = TQVTestLib.liteKey("tqv-u15", 4);
        assertEq(factory.commitmentOf(x.pk.statefulPublicKey, x.sk.pkSeed, x.sk.hypertreeRoot), x.commitment);
        address p = factory.predictCell(x.commitment);
        assertEq(p.code.length, 0);
        // funds sent before creation
        vm.deal(p, 1 ether);
        token.mint(p, 50);

        vm.expectEmit(true, true, false, false, address(factory));
        emit TachiQuantumVaultFactory.CellCreated(p, x.commitment);
        address cell = factory.createCell(x.pk.statefulPublicKey, x.sk.pkSeed, x.sk.hypertreeRoot);
        assertEq(cell, p);
        vm.expectRevert(TachiQuantumVaultFactory.CellAlreadyExists.selector);
        factory.createCell(x.pk.statefulPublicKey, x.sk.pkSeed, x.sk.hypertreeRoot);

        bytes32 other = factory.commitmentOf(x.pk.statefulPublicKey, x.sk.pkSeed ^ bytes32(uint256(1)), x.sk.hypertreeRoot);
        assertTrue(factory.predictCell(other) != p);

        TachiQuantumCell xc = TachiQuantumCell(payable(cell));
        (bytes32 cm, uint64 ep, uint64 n, uint32 maxS, uint64 rc) = xc.state();
        assertEq(cm, x.commitment);
        assertEq(ep, 1);
        assertEq(n, 0);
        assertEq(maxS, 4);
        assertEq(rc, 0);
        assertTrue(xc.seedSeen(x.sk.statefulPkSeed));
        assertTrue(xc.seedSeen(x.sk.pkSeed));

        uint64 d = dl();
        assertTrue(xc.withdraw(address(0), alice, 1 ether, 200_000, d, x.pk, signW(xc, x, 1, address(0), alice, 1 ether, d)));
        assertTrue(xc.withdraw(address(token), alice, 50, 200_000, d, x.pk, signW(xc, x, 2, address(token), alice, 50, d)));
        assertEq(alice.balance, 1 ether);
        assertEq(token.balanceOf(alice), 50);

        // the Cell cannot be re-initialized
        vm.prank(address(this));
        vm.expectRevert(TachiQuantumCell.NotFactory.selector);
        xc.initialize(x.pk.statefulPublicKey, x.sk.pkSeed, x.sk.hypertreeRoot);
        vm.prank(address(factory));
        vm.expectRevert(TachiQuantumCell.AlreadyInitialized.selector);
        xc.initialize(x.pk.statefulPublicKey, x.sk.pkSeed, x.sk.hypertreeRoot);
    }

    // ----------------------------------------------------------------- U16
    function test_U16_constructorRejectsWrongVerifier() public {
        vm.expectRevert(TachiQuantumCell.BadVerifier.selector);
        new TachiQuantumCell(address(0xdead)); // no code
        vm.expectRevert(TachiQuantumCell.BadVerifier.selector);
        new TachiQuantumCell(address(token)); // wrong codehash
        vm.expectRevert(TachiQuantumCell.BadVerifier.selector);
        new TachiQuantumVaultFactory(address(token));
        // right codehash, wrong profile tag
        vm.mockCall(VERIFIER, abi.encodeWithSignature("PROFILE_TAG()"), abi.encode(keccak256("shrincs-128s-keccak")));
        vm.expectRevert(TachiQuantumCell.BadVerifier.selector);
        new TachiQuantumCell(VERIFIER);
        vm.clearMockedCalls();
        TachiQuantumCell impl = new TachiQuantumCell(VERIFIER);
        assertEq(impl.VERIFIER(), VERIFIER);
        assertEq(impl.FACTORY(), address(this));
    }

    // ----------------------------------------------------------------- U17
    function test_U17_implementationIsLocked() public {
        TQVTestLib.Key memory m = key();
        TachiQuantumCell impl = TachiQuantumCell(payable(factory.implementation()));
        vm.prank(address(factory));
        vm.expectRevert(TachiQuantumCell.AlreadyInitialized.selector);
        impl.initialize(m.pk.statefulPublicKey, keccak256("p"), keccak256("q"));
        vm.expectRevert(TachiQuantumCell.NotFactory.selector);
        impl.initialize(m.pk.statefulPublicKey, keccak256("p"), keccak256("q"));
        ShrincsTypes.Signature memory z;
        uint64 d = dl();
        vm.expectRevert(TachiQuantumCell.NotInitialized.selector);
        impl.withdraw(address(0), alice, 0, 200_000, d, m.pk, z);
        vm.expectRevert(TachiQuantumCell.NotInitialized.selector);
        impl.rotateKey(m.pk.statefulPublicKey, d, m.pk, z);
        vm.expectRevert(TachiQuantumCell.NotInitialized.selector);
        impl.recover(m.pk.statefulPublicKey, bytes32(0), bytes32(0), d, "");
        (bytes32 cm,,,,) = impl.state();
        assertEq(cm, bytes32(0));
    }

    // ----------------------------------------------------------------- U18
    function testFuzz_U18_amountsAndRecipients(uint256 amt, address to) public {
        vm.assume(to != address(0) && to != address(c));
        amt = bound(amt, 0, 1000e18);
        TQVTestLib.Key memory m = key();
        uint64 d = dl();
        uint256 before = token.balanceOf(to);
        assertTrue(c.withdraw(address(token), to, amt, 200_000, d, m.pk, signW(c, m, 1, address(token), to, amt, d)));
        assertEq(token.balanceOf(to), before + amt);
        assertEq(c.nonce(), 1);
    }

    function testFuzz_U18_leafOrder(uint256 seed) public {
        TQVTestLib.Key memory x = TQVTestLib.liteKey("tqv-u18-order", 6);
        TachiQuantumCell xc = create(x);
        vm.deal(address(xc), 1 ether);
        uint32[6] memory order = [uint32(1), 2, 3, 4, 5, 6];
        for (uint256 i = 5; i > 0; i--) {
            uint256 j = uint256(keccak256(abi.encode(seed, i))) % (i + 1);
            (order[i], order[j]) = (order[j], order[i]);
        }
        uint64 d = dl();
        for (uint256 i; i < 6; i++) {
            assertTrue(xc.withdraw(address(0), bob, 1, 200_000, d, x.pk, signW(xc, x, order[i], address(0), bob, 1, d)));
            assertEq(xc.nonce(), i + 1);
        }
        for (uint32 l = 1; l <= 6; l++) {
            assertTrue(xc.isLeafUsed(1, l));
        }
    }

    // ------------------------------------------------- SPEC 5 items 8 and 9
    /// Invariant 8: the implementation's runtime code has no DELEGATECALL, CALLCODE or SELFDESTRUCT.
    /// (The EIP-1167 clone itself delegatecalls into the implementation; that is the proxy mechanism.)
    function test_INV8_noDelegatecallOrSelfdestructOpcodes() public view {
        bytes memory code = factory.implementation().code;
        assertGt(code.length, 0);
        for (uint256 i; i < code.length; i++) {
            uint8 op = uint8(code[i]);
            assertTrue(op != 0xf4 && op != 0xf2 && op != 0xff, "forbidden opcode");
            if (op >= 0x60 && op <= 0x7f) i += op - 0x5f; // skip PUSH data
        }
    }

    function test_domainSeparatorAndDigestViews() public view {
        assertEq(c.domainSeparator(), keccak256(abi.encode(c.DOMAIN_TAG(), block.chainid, address(c))));
        uint64 d = 1234;
        bytes32 expected = keccak256(
            abi.encode(
                c.WITHDRAW_TYPEHASH(), c.domainSeparator(), c.commitment(), uint64(1), uint64(0), address(0), alice, 5, uint32(200_000), d
            )
        );
        assertEq(c.withdrawDigest(address(0), alice, 5, 200_000, d), expected);
    }

    function test_receiveEth() public {
        (bool ok,) = address(c).call{value: 1}("");
        assertTrue(ok);
    }
}
