// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/Test.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// Recipient that burns every unit of gas it is given.
contract GasBurner {
    receive() external payable {
        while (true) {}
    }
}

/// B4: worst case after the payout call. For every gas limit around (and above) the smallest one
/// the Cell accepts, the call either completes (leaf and nonce consumed, Withdrawn or WithdrawFailed
/// emitted) or reverts as a whole with nothing consumed. Cases: a recipient that burns all forwarded
/// gas, and ETH to a brand-new account; each at the first leaf of a bitmap word (leaf 1 of word 0 on a
/// fresh Cell, and leaf 256 = bit 0 of word 1). Every attempt starts with the Cell (account and storage) and the
/// recipient cooled with vm.cool, so the minimum is measured from cold state.
contract WorstCasePayoutTest is Base {
    struct R {
        bool ok;
        bool paid;
        bool failedEvent;
        bool paidEvent;
        bool consumed;
        uint64 nonce;
        uint256 cellBal;
    }

    function _w(TachiQuantumCell c, TQVTestLib.Key memory k, uint32 leaf, address to, uint64 d)
        internal
        view
        returns (bytes memory)
    {
        ShrincsTypes.Signature memory s = TQVTestLib.sign(k, leaf, c.withdrawDigest(address(0), to, 1 ether, 200_000, d));
        return abi.encodeCall(TachiQuantumCell.withdraw, (address(0), to, 1 ether, 200_000, d, k.pk, s));
    }

    // recipient of the call under test; cooled with the Cell before every attempt
    address internal curTo;

    function _try(TachiQuantumCell c, bytes memory data, uint256 g, uint32 leaf) internal returns (R memory r) {
        uint256 snap = vm.snapshotState();
        // cold start: the Cell account and all its storage slots, and the recipient, are cold for this
        // call, so the minimum accepted gas limit is measured from cold access (EIP-2929)
        vm.cool(address(c));
        vm.cool(curTo);
        vm.recordLogs();
        (bool ok, bytes memory ret) = address(c).call{gas: g}(data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        r.ok = ok;
        if (ok) r.paid = abi.decode(ret, (bool));
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(c)) continue;
            if (logs[i].topics[0] == TachiQuantumCell.WithdrawFailed.selector) r.failedEvent = true;
            if (logs[i].topics[0] == TachiQuantumCell.Withdrawn.selector) r.paidEvent = true;
        }
        r.consumed = c.isLeafUsed(1, leaf);
        r.nonce = c.nonce();
        r.cellBal = address(c).balance;
        vm.revertToState(snap);
    }

    function _minOk(TachiQuantumCell c, bytes memory data, uint32 leaf) internal returns (uint256) {
        uint256 lo = 300_000;
        uint256 hi = 10_000_000;
        assertFalse(_try(c, data, lo, leaf).ok, "lo must revert");
        assertTrue(_try(c, data, hi, leaf).ok, "hi must complete");
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            if (_try(c, data, mid, leaf).ok) hi = mid;
            else lo = mid;
        }
        return hi;
    }

    function _check(TachiQuantumCell c, bytes memory data, uint256 g, uint32 leaf, bool expectPaid)
        internal
        returns (bool ok)
    {
        uint256 bal0 = address(c).balance;
        R memory r = _try(c, data, g, leaf);
        ok = r.ok;
        if (r.ok) {
            assertEq(r.paid, expectPaid, "paid");
            assertEq(r.paidEvent, expectPaid, "Withdrawn event");
            assertEq(r.failedEvent, !expectPaid, "WithdrawFailed event");
            assertTrue(r.consumed, "completed call consumed the leaf");
            assertEq(r.nonce, 1, "completed call consumed the nonce");
            assertEq(r.cellBal, expectPaid ? bal0 - 1 ether : bal0, "cell balance");
        } else {
            assertFalse(r.consumed, "reverted call consumed the leaf");
            assertEq(r.nonce, 0, "reverted call consumed the nonce");
            assertEq(r.cellBal, bal0, "reverted call moved funds");
        }
    }

    function _sweep(TachiQuantumCell c, bytes memory data, uint32 leaf, bool expectPaid, string memory label)
        internal
    {
        uint256 gMin = _minOk(c, data, leaf);
        assertTrue(_check(c, data, gMin, leaf, expectPaid), "completes at the minimum accepted gas limit");
        assertFalse(_check(c, data, gMin - 1, leaf, expectPaid), "one gas below reverts");
        uint256 completed;
        uint256 reverted;
        for (uint256 g = gMin - 3000; g <= gMin + 3000; g += 37) {
            if (_check(c, data, g, leaf, expectPaid)) completed++;
            else reverted++;
        }
        uint256[7] memory extra = [uint256(10_000), 50_000, 100_000, 300_000, 1_000_000, 3_000_000, 9_000_000];
        for (uint256 i; i < extra.length; i++) {
            assertTrue(_check(c, data, gMin + extra[i], leaf, expectPaid), "completes above the minimum");
        }
        console2.log(string.concat(label, " | min accepted gas limit "), gMin);
        console2.log("   sweep gMin-3000..gMin+3000 step 37: completed / reverted-with-nothing-consumed", completed, reverted);
    }

    function _run(uint32 budget, uint32 leaf, string memory tag) internal {
        TQVTestLib.Key memory k = TQVTestLib.liteKey(abi.encodePacked("tqv-b4-", tag), budget);
        TachiQuantumCell c = create(k);
        vm.deal(address(c), 10 ether);
        assertEq(c.nonce(), 0);
        // first bit set in its bitmap word: nothing in this word is used yet
        for (uint32 l = (leaf >> 8) << 8; l < leaf; l++) {
            assertFalse(c.isLeafUsed(1, l));
        }
        uint64 d = dl();
        GasBurner burner = new GasBurner();
        curTo = address(burner);
        _sweep(c, _w(c, k, leaf, address(burner), d), leaf, false, string.concat("burner, leaf ", vm.toString(leaf)));
        address fresh = address(uint160(uint256(keccak256(abi.encodePacked("tqv-b4-new-account-", tag)))));
        assertEq(fresh.balance, 0, "new account");
        assertEq(fresh.code.length, 0, "new account");
        // TEST ONLY: the same leaf signs a second message here; each attempt starts from the same snapshot.
        curTo = fresh;
        _sweep(c, _w(c, k, leaf, fresh, d), leaf, true, string.concat("new account, leaf ", vm.toString(leaf)));
    }

    function test_B4_worstCase_leaf1_firstBitOfWord0() public {
        _run(4, 1, "w0");
    }

    function test_B4_worstCase_leaf256_firstBitOfWord1() public {
        _run(256, 256, "w1");
    }
}
