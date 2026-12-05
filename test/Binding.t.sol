// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Vm} from "forge-std/Vm.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// B2: binding of a signature to the nonce, independence from msg.sender, no state change from
/// unsigned calls (any caller, including the factory), and digests recomputed from the literal
/// typehash strings.
contract BindingTest is Base {
    // keccak256 of the literal strings, computed OUTSIDE Solidity (viem keccak256) and pinned here.
    bytes32 internal constant WT_PINNED = 0x51b809e796f2757be3e014f1e8dafe4329727e35ac8d9fd712136efe4b0119e8;
    bytes32 internal constant RT_PINNED = 0xc906e88463749ccb6cd1ec6868888e0c225d5e6a961ef7f3a220f5bdded79c2d;
    bytes32 internal constant VT_PINNED = 0x18901760ae4472d362a55cac562cc32299170cec0d74f6b32fce3e226c79b7ed;
    bytes32 internal constant TAG_PINNED = 0x85c816636f8ca30830721b92d824cf0408b415fc06e46c9e83aabdcf659938e8;

    uint64 internal constant D = 1_000_000; // fixed deadline: the shared signature is made once in setUp

    TQVTestLib.Key internal k;
    TachiQuantumCell internal c;
    ShrincsTypes.Signature internal fixedSig;
    address internal bob = makeAddr("bob");

    function setUp() public override {
        super.setUp();
        TQVTestLib.Key memory m = TQVTestLib.liteKey("tqv-binding", 4);
        k = m;
        c = create(m);
        vm.deal(address(c), 10 ether);
        ShrincsTypes.Signature memory s = TQVTestLib.sign(m, 1, c.withdrawDigest(address(0), bob, 1 ether, 200_000, D));
        fixedSig = s;
    }

    // ------------------------------------------------------------------ nonce
    function test_B2_signatureForNonceNFailsAfterAnotherActionInSameEpoch() public {
        TQVTestLib.Key memory m = k;
        uint64 d = dl();
        // all three signed while nonce == 0, epoch == 1
        ShrincsTypes.Signature memory sA = signW(c, m, 1, address(0), alice, 1 ether, d);
        ShrincsTypes.Signature memory sB = signW(c, m, 2, address(0), alice, 2 ether, d);
        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-binding-next", 4), m);
        ShrincsTypes.Signature memory sR = signR(c, m, 3, n, d);

        assertTrue(c.withdraw(address(0), alice, 2 ether, 200_000, d, m.pk, sB));
        assertEq(c.epoch(), 1, "same epoch");
        assertEq(c.nonce(), 1);

        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1 ether, 200_000, d, m.pk, sA);
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.rotateKey(n.pk.statefulPublicKey, d, m.pk, sR);

        assertFalse(c.isLeafUsed(1, 1), "stale withdraw consumed nothing");
        assertFalse(c.isLeafUsed(1, 3), "stale rotate consumed nothing");
        assertEq(c.nonce(), 1);
        assertEq(c.commitment(), m.commitment);
        assertEq(alice.balance, 2 ether);
    }

    // ------------------------------------------------------------------ sender independence
    struct Outcome {
        bool ok;
        bytes ret;
        bytes32 logsHash;
        uint64 nonce;
        bool leaf;
        uint256 bobBal;
        uint256 cellBal;
    }

    function _submitFrom(address sender) internal returns (Outcome memory o) {
        TQVTestLib.Key memory m = k;
        ShrincsTypes.Signature memory s = fixedSig;
        bytes memory data = abi.encodeCall(TachiQuantumCell.withdraw, (address(0), bob, 1 ether, 200_000, D, m.pk, s));
        uint256 snap = vm.snapshotState();
        vm.recordLogs();
        vm.prank(sender);
        (o.ok, o.ret) = address(c).call(data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        o.logsHash = keccak256(abi.encode(logs));
        o.nonce = c.nonce();
        o.leaf = c.isLeafUsed(1, 1);
        o.bobBal = bob.balance;
        o.cellBal = address(c).balance;
        vm.revertToState(snap);
    }

    function _same(Outcome memory a, Outcome memory b) internal pure {
        assertEq(a.ok, b.ok, "ok");
        assertEq(a.ret, b.ret, "return data");
        assertEq(a.logsHash, b.logsHash, "events");
        assertEq(a.nonce, b.nonce, "nonce");
        assertEq(a.leaf, b.leaf, "leaf");
        assertEq(a.bobBal, b.bobBal, "recipient balance");
        assertEq(a.cellBal, b.cellBal, "cell balance");
    }

    function testFuzz_B2_sameSignedActionSameResultFromAnySender(address s1, address s2) public {
        assumeNotForgeAddress(s1);
        assumeNotForgeAddress(s2);
        Outcome memory a = _submitFrom(s1);
        Outcome memory b = _submitFrom(s2);
        Outcome memory f = _submitFrom(address(factory));
        Outcome memory self = _submitFrom(address(c));
        assertTrue(a.ok, "accepted");
        assertTrue(abi.decode(a.ret, (bool)), "paid");
        assertEq(a.nonce, 1);
        assertTrue(a.leaf);
        assertEq(a.bobBal, 1 ether);
        _same(a, b);
        _same(a, f);
        _same(a, self);
    }

    // ------------------------------------------------------------------ unsigned calls
    function _snap() internal view returns (bytes32[13] memory s) {
        (bytes32 cm, uint64 ep, uint64 n, uint32 maxS, uint64 rc) = c.state();
        s[0] = cm;
        s[1] = bytes32(uint256(ep));
        s[2] = bytes32(uint256(n));
        s[3] = bytes32(uint256(maxS));
        s[4] = bytes32(uint256(rc));
        s[5] = c.statelessPkSeed();
        s[6] = c.statelessRoot();
        s[7] = bytes32(address(c).balance);
        s[8] = bytes32(alice.balance);
        for (uint32 l = 1; l <= 4; l++) {
            s[8 + l] = c.isLeafUsed(1, l) ? bytes32(uint256(1)) : bytes32(0);
        }
    }

    function _expectFail(bytes memory data, bytes4 sel) internal {
        (bool ok, bytes memory ret) = address(c).call(data);
        assertFalse(ok, "unsigned call accepted");
        assertGe(ret.length, 4, "named error");
        // casting to bytes4 is safe because ret.length >= 4 is asserted above
        // forge-lint: disable-next-line(unsafe-typecast)
        assertEq(bytes4(ret), sel, "expected selector");
    }

    function testFuzz_B2_noUnsignedCallChangesState(address caller, uint8 which, bytes32 r, uint32 ctr, uint256 amt)
        public
    {
        assumeNotForgeAddress(caller);
        if (which % 5 == 0) caller = address(factory);
        TQVTestLib.Key memory m = k;
        bytes32[13] memory before = _snap();

        ShrincsTypes.Signature memory s;
        s.randomizer = r;
        s.counter = ctr;
        s.chains = new bytes32[](64);
        for (uint256 i; i < 64; i++) {
            s.chains[i] = keccak256(abi.encode(r, i));
        }
        s.authPath = new bytes32[](1 + (uint256(which) % 4));
        bytes memory newKey =
            abi.encodePacked(keccak256(abi.encode("nk", r)), keccak256(abi.encode("nr", r)), uint32(4));
        uint64 d = dl();

        vm.startPrank(caller);
        _expectFail(
            abi.encodeCall(TachiQuantumCell.withdraw, (address(0), alice, amt, 200_000, d, m.pk, s)),
            TachiQuantumCell.InvalidSignature.selector
        );
        _expectFail(
            abi.encodeCall(TachiQuantumCell.rotateKey, (newKey, d, m.pk, s)), TachiQuantumCell.InvalidSignature.selector
        );
        _expectFail(
            abi.encodeCall(
                TachiQuantumCell.recover,
                (newKey, keccak256(abi.encode("ps", r)), keccak256(abi.encode("pr", r)), d, hex"00")
            ),
            TachiQuantumCell.InvalidSignature.selector
        );
        _expectFail(
            abi.encodeCall(TachiQuantumCell.initialize, (newKey, r, r)),
            caller == address(factory) ? TachiQuantumCell.AlreadyInitialized.selector : TachiQuantumCell.NotFactory.selector
        );
        vm.stopPrank();

        bytes32[13] memory afterwards = _snap();
        for (uint256 i; i < 13; i++) {
            assertEq(afterwards[i], before[i], "state changed by an unsigned call");
        }
    }

    // ------------------------------------------------------------------ digests
    function test_B2_digestsMatchLiteralTypehashStrings() public {
        bytes32 wt = keccak256(
            "Withdraw(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,address token,address to,uint256 amount,uint32 minPayoutGas,uint64 deadline)"
        );
        bytes32 rt =
            keccak256("Rotate(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)");
        bytes32 vt =
            keccak256("Recover(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)");
        bytes32 tag = keccak256("TachiQuantumVault.Cell.v1");
        assertEq(wt, WT_PINNED, "withdraw typehash vs off-chain value");
        assertEq(rt, RT_PINNED, "rotate typehash vs off-chain value");
        assertEq(vt, VT_PINNED, "recover typehash vs off-chain value");
        assertEq(tag, TAG_PINNED, "domain tag vs off-chain value");
        assertEq(c.WITHDRAW_TYPEHASH(), wt);
        assertEq(c.ROTATE_TYPEHASH(), rt);
        assertEq(c.RECOVER_TYPEHASH(), vt);
        assertEq(c.DOMAIN_TAG(), tag);

        bytes32 dom = keccak256(abi.encode(tag, uint256(31337), address(c)));
        assertEq(c.domainSeparator(), dom, "domain");

        address token = address(0x1234);
        uint256 amount = 777;
        uint32 mpg = 250_000;
        uint64 d = 4242;
        assertEq(
            c.withdrawDigest(token, alice, amount, mpg, d),
            keccak256(abi.encode(wt, dom, k.commitment, uint64(1), uint64(0), token, alice, amount, mpg, d)),
            "withdraw digest"
        );
        bytes memory spk = abi.encodePacked(bytes32(uint256(11)), bytes32(uint256(22)), uint32(9));
        bytes32 nextR =
            keccak256(abi.encodePacked("shrincs-public-key/shrincs-256s-keccak", spk, k.sk.pkSeed, k.sk.hypertreeRoot));
        assertEq(
            c.rotateDigest(spk, d),
            keccak256(abi.encode(rt, dom, k.commitment, uint64(1), uint64(0), nextR, d)),
            "rotate digest"
        );
        bytes32 ps = bytes32(uint256(33));
        bytes32 pr = bytes32(uint256(44));
        bytes32 nextV = keccak256(abi.encodePacked("shrincs-public-key/shrincs-256s-keccak", spk, ps, pr));
        assertEq(
            c.recoverDigest(spk, ps, pr, d),
            keccak256(abi.encode(vt, dom, k.commitment, uint64(1), uint64(0), nextV, d)),
            "recover digest"
        );

        // after one consumed signature the digest binds nonce 1
        TQVTestLib.Key memory m = k;
        ShrincsTypes.Signature memory s = fixedSig;
        assertTrue(c.withdraw(address(0), bob, 1 ether, 200_000, D, m.pk, s));
        assertEq(
            c.withdrawDigest(token, alice, amount, mpg, d),
            keccak256(abi.encode(wt, dom, k.commitment, uint64(1), uint64(1), token, alice, amount, mpg, d)),
            "withdraw digest at nonce 1"
        );
    }
}
