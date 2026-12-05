// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {console2} from "forge-std/Test.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// Smart-wallet stand-in: refuses ETH unless it receives at least `need` gas, then burns most of it.
contract GasHungryReceiver {
    uint256 public immutable need;
    uint256 public seen;

    constructor(uint256 need_) {
        need = need_;
    }

    receive() external payable {
        uint256 g = gasleft();
        require(g >= need, "wallet needs more gas");
        seen = g;
        while (g - gasleft() < need - 40_000) {}
    }
}

/// Token whose transfer needs at least `need` gas.
contract GasHungryToken {
    uint256 public immutable need;
    uint256 public seen;
    mapping(address => uint256) public balanceOf;

    constructor(uint256 need_) {
        need = need_;
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        uint256 g = gasleft();
        require(g >= need, "token needs more gas");
        seen = g;
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        while (g - gasleft() < need - 60_000) {}
        return true;
    }
}

/// Q1 option 2 (SPEC change): signed minPayoutGas.
contract PayoutGasTest is Base {
    TQVTestLib.Key internal k;
    TachiQuantumCell internal c;

    function setUp() public override {
        super.setUp();
        k = TQVTestLib.liteKey("tqv-payout-gas", 16);
        c = create(k);
        vm.deal(address(c), 10 ether);
    }

    struct Attempt {
        bool ok;
        bool paid;
        bool insufficientGas;
        uint256 seen;
        bool consumedOnRevert;
    }

    function _attempt(bytes memory data, uint256 g, address probe) internal returns (Attempt memory a) {
        uint256 snap = vm.snapshotState();
        (bool ok, bytes memory ret) = address(c).call{gas: g}(data);
        a.ok = ok;
        if (ok) {
            a.paid = abi.decode(ret, (bool));
            if (probe != address(0)) a.seen = GasHungryReceiver(payable(probe)).seen();
        } else {
            // casting to bytes4 is safe because ret.length >= 4 is checked first
            // forge-lint: disable-next-line(unsafe-typecast)
            a.insufficientGas = ret.length >= 4 && bytes4(ret) == TachiQuantumCell.InsufficientGas.selector;
            a.consumedOnRevert = c.nonce() != 0 || c.isLeafUsed(1, 1);
        }
        vm.revertToState(snap);
    }

    /// Smallest gas limit at which the call does not revert (binary search, state restored each try).
    function _minGas(bytes memory data, address probe) internal returns (uint256 lo) {
        lo = 300_000;
        uint256 hi = 8_000_000;
        assertFalse(_attempt(data, lo, probe).ok, "lo must fail");
        assertTrue(_attempt(data, hi, probe).ok, "hi must succeed");
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            if (_attempt(data, mid, probe).ok) hi = mid;
            else lo = mid;
        }
        lo = hi;
    }

    function _checkBoundary(bytes memory data, address probe, uint32 minPayoutGas) internal {
        uint256 gMin = _minGas(data, probe);
        Attempt memory below = _attempt(data, gMin - 1, probe);
        assertFalse(below.ok);
        assertTrue(below.insufficientGas, "just below: InsufficientGas");
        assertFalse(below.consumedOnRevert, "under-gassed call consumes nothing");
        uint256[9] memory extra = [uint256(0), 1, 2, 5, 10, 100, 1_000, 10_000, 100_000];
        for (uint256 i; i < extra.length; i++) {
            Attempt memory a = _attempt(data, gMin + extra[i], probe);
            assertTrue(a.ok);
            assertTrue(a.paid, "payout succeeds at every accepted gas limit");
            // only a probe contract can report the gas it received; an EOA payout is checked via `paid`
            if (probe != address(0)) {
                assertGe(a.seen, minPayoutGas, "payout received >= minPayoutGas");
                if (i == 0) console2.log("min gas limit / gas seen by payout / slack:", gMin, a.seen, a.seen - minPayoutGas);
            } else if (i == 0) {
                console2.log("min gas limit (EOA payout):", gMin);
            }
        }
    }

    function _w(address token, address to, uint256 amt, uint32 mpg) internal view returns (bytes memory) {
        uint64 d = dl();
        ShrincsTypes.Signature memory s = TQVTestLib.sign(k, 1, c.withdrawDigest(token, to, amt, mpg, d));
        return abi.encodeCall(TachiQuantumCell.withdraw, (token, to, amt, mpg, d, k.pk, s));
    }

    /// Smart wallet needing 350k gas: succeeds at EVERY accepted gas limit when minPayoutGas = 360k;
    /// one gas below the threshold the call reverts InsufficientGas and consumes nothing.
    function test_Q1_smartWalletAbove200kSucceedsWithSignedMinPayoutGas() public {
        GasHungryReceiver w = new GasHungryReceiver(350_000);
        _checkBoundary(_w(address(0), address(w), 1 ether, 360_000), address(w), 360_000);
        // and for real: one submission at a generous limit
        bytes memory data = _w(address(0), address(w), 1 ether, 360_000);
        (bool ok, bytes memory ret) = address(c).call{gas: 3_000_000}(data);
        assertTrue(ok && abi.decode(ret, (bool)));
        assertEq(address(w).balance, 1 ether);
    }

    function test_Q1_gasHungryTokenSucceedsWithSignedMinPayoutGas() public {
        GasHungryToken t = new GasHungryToken(300_000);
        t.mint(address(c), 100);
        _checkBoundary(_w(address(t), alice, 7, 310_000), address(t), 310_000);
    }

    /// Minimum-floor boundary, plain EOA recipient.
    function test_Q1_floorBoundaryEoa() public {
        _checkBoundary(_w(address(0), alice, 1, 200_000), address(0), 200_000);
    }

    /// Documents the residual risk: if the SIGNER under-specifies minPayoutGas, a submitter can
    /// still make a gas-hungry payout fail and burn the leaf. Funds stay in the Cell.
    function test_Q1_underSpecifiedMinPayoutGasCanStillBeGriefed() public {
        GasHungryReceiver w = new GasHungryReceiver(350_000);
        bytes memory data = _w(address(0), address(w), 1 ether, 200_000);
        uint256 gMin = _minGas(data, address(0));
        Attempt memory a = _attempt(data, gMin, address(0));
        assertTrue(a.ok);
        assertFalse(a.paid, "payout starved when signer bound too little gas");
    }

    function test_Q1_minPayoutGasBounds() public {
        uint64 d = dl();
        uint32 floor_ = uint32(c.PAYOUT_GAS_FLOOR());
        uint32 cap = uint32(c.MAX_PAYOUT_GAS());
        ShrincsTypes.Signature memory s1 = TQVTestLib.sign(k, 1, c.withdrawDigest(address(0), alice, 1, floor_ - 1, d));
        vm.expectRevert(TachiQuantumCell.BadPayoutGas.selector);
        c.withdraw(address(0), alice, 1, floor_ - 1, d, k.pk, s1);
        ShrincsTypes.Signature memory s2 = TQVTestLib.sign(k, 1, c.withdrawDigest(address(0), alice, 1, cap + 1, d));
        vm.expectRevert(TachiQuantumCell.BadPayoutGas.selector);
        c.withdraw(address(0), alice, 1, cap + 1, d, k.pk, s2);
        // minPayoutGas is signed: same signature with a different value is invalid
        ShrincsTypes.Signature memory s3 = TQVTestLib.sign(k, 1, c.withdrawDigest(address(0), alice, 1, 300_000, d));
        vm.expectRevert(TachiQuantumCell.InvalidSignature.selector);
        c.withdraw(address(0), alice, 1, 200_000, d, k.pk, s3);
        assertTrue(c.withdraw{gas: 4_000_000}(address(0), alice, 1, 300_000, d, k.pk, s3));
        // cap itself is accepted when enough gas is supplied
        ShrincsTypes.Signature memory s4 = TQVTestLib.sign(k, 2, c.withdrawDigest(address(0), alice, 1, cap, d));
        assertTrue(c.withdraw{gas: 7_000_000}(address(0), alice, 1, cap, d, k.pk, s4));
    }
}
