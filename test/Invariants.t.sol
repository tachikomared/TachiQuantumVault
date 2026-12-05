// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Test} from "forge-std/Test.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// Drives one Cell with valid, replayed, re-used-leaf, rotate, rotate-back and junk actions
/// and keeps a ghost model of what the Cell state must be.
contract CellHandler is Test {
    uint32 internal constant BUDGET = 4;
    uint256 internal constant NKEYS = 4;
    TachiQuantumCell public cell;
    TQVTestLib.Key internal base;
    uint256 public cur;
    uint64 public ghostNonce;
    uint64 public ghostEpoch = 1;
    bytes32 public ghostCommitment;
    mapping(uint64 => mapping(uint32 => bool)) public ghostUsed;
    bytes32[] public installedTrees;
    bool public violation;
    string public violationWhy;
    address internal constant RECIPIENT = address(0xA11CE);

    constructor(TachiQuantumVaultFactory f) {
        TQVTestLib.Key memory k0 = TQVTestLib.liteKey("tqv-inv-0", BUDGET);
        base = k0;
        cell = TachiQuantumCell(payable(f.createCell(k0.pk.statefulPublicKey, k0.sk.pkSeed, k0.sk.hypertreeRoot)));
        vm.deal(address(cell), 100 ether);
        ghostCommitment = k0.commitment;
        installedTrees.push(TQVTestLib.statefulTreeId(k0));
        installedTrees.push(TQVTestLib.statelessTreeId(k0));
    }

    function installedCount() external view returns (uint256) {
        return installedTrees.length;
    }

    function bundle(uint256 i) internal view returns (TQVTestLib.Key memory) {
        if (i == 0) return base;
        return TQVTestLib.graft(TQVTestLib.liteKey(abi.encodePacked("tqv-inv-", vm.toString(i)), BUDGET), base);
    }

    function _flag(string memory why) internal {
        violation = true;
        violationWhy = why;
    }

    function withdraw(uint256 leafSeed, uint256 amt) external {
        TQVTestLib.Key memory k = bundle(cur);
        uint32 leaf = uint32(1 + (leafSeed % BUDGET));
        amt = bound(amt, 0, 1e15);
        uint64 d = uint64(block.timestamp + 100);
        ShrincsTypes.Signature memory s = TQVTestLib.sign(k, leaf, cell.withdrawDigest(address(0), RECIPIENT, amt, 200_000, d));
        bool used = ghostUsed[ghostEpoch][leaf];
        try cell.withdraw(address(0), RECIPIENT, amt, 200_000, d, k.pk, s) {
            if (used) _flag("used leaf accepted");
            ghostUsed[ghostEpoch][leaf] = true;
            ghostNonce++;
            // replay must fail
            try cell.withdraw(address(0), RECIPIENT, amt, 200_000, d, k.pk, s) {
                _flag("replay accepted");
            } catch {}
        } catch {
            if (!used) _flag("valid withdraw rejected");
        }
    }

    function rotate(uint256 leafSeed) external {
        if (cur + 1 >= NKEYS) return;
        TQVTestLib.Key memory k = bundle(cur);
        TQVTestLib.Key memory n = bundle(cur + 1);
        uint32 leaf = uint32(1 + (leafSeed % BUDGET));
        uint64 d = uint64(block.timestamp + 100);
        ShrincsTypes.Signature memory s = TQVTestLib.sign(k, leaf, cell.rotateDigest(n.pk.statefulPublicKey, d));
        bool used = ghostUsed[ghostEpoch][leaf];
        try cell.rotateKey(n.pk.statefulPublicKey, d, k.pk, s) {
            if (used) _flag("used leaf accepted (rotate)");
            ghostUsed[ghostEpoch][leaf] = true;
            ghostEpoch++;
            ghostNonce++;
            ghostCommitment = n.commitment;
            cur++;
            installedTrees.push(TQVTestLib.statefulTreeId(n));
        } catch {
            if (!used) _flag("valid rotate rejected");
        }
    }

    /// Tries to reinstall any previously installed stateful tree, with a valid signature
    /// at an unused leaf and any budget. Must always fail.
    function rotateBack(uint256 which, uint32 budget, uint256 leafSeed) external {
        TQVTestLib.Key memory k = bundle(cur);
        TQVTestLib.Key memory old = bundle(which % (cur + 1));
        budget = uint32(bound(budget, 1, 256));
        bytes memory spk = abi.encodePacked(old.sk.statefulPkSeed, old.sk.statefulRoot, budget);
        uint32 leaf = uint32(1 + (leafSeed % BUDGET));
        if (ghostUsed[ghostEpoch][leaf]) return;
        uint64 d = uint64(block.timestamp + 100);
        ShrincsTypes.Signature memory s = TQVTestLib.sign(k, leaf, cell.rotateDigest(spk, d));
        try cell.rotateKey(spk, d, k.pk, s) {
            _flag("seen tree reinstalled");
        } catch {}
    }

    /// Unsigned junk with every leaf shape. Must always fail.
    function junk(uint256 leafSeed, bytes32 r, uint32 ctr, uint256 amt) external {
        TQVTestLib.Key memory k = bundle(cur);
        ShrincsTypes.Signature memory s;
        s.randomizer = r;
        s.counter = ctr;
        s.chains = new bytes32[](64);
        for (uint256 i; i < 64; i++) {
            s.chains[i] = keccak256(abi.encode(r, i));
        }
        s.authPath = new bytes32[](1 + (leafSeed % BUDGET));
        try cell.withdraw(address(0), RECIPIENT, amt, 200_000, uint64(block.timestamp + 1), k.pk, s) {
            _flag("junk accepted");
        } catch {}
        try cell.recover(
            abi.encodePacked(r, keccak256(abi.encode(r)), uint32(4)), r, bytes32(uint256(ctr)), uint64(block.timestamp + 1), ""
        ) {
            _flag("junk recover accepted");
        } catch {}
    }
}

/// U19: invariants for SPEC section 5, items 1, 2, 4 and 7 (and 5).
contract CellInvariantTest is Base {
    CellHandler internal h;

    function setUp() public override {
        super.setUp();
        h = new CellHandler(factory);
        targetContract(address(h));
        bytes4[] memory sel = new bytes4[](4);
        sel[0] = CellHandler.withdraw.selector;
        sel[1] = CellHandler.rotate.selector;
        sel[2] = CellHandler.rotateBack.selector;
        sel[3] = CellHandler.junk.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
    }

    /// items 1 and 7: no accepted replay, used leaf, junk, or reinstall
    function invariant_U19_noViolation() public view {
        assertFalse(h.violation(), h.violationWhy());
    }

    /// item 2 and 7: nonce, epoch and commitment follow the model exactly
    function invariant_U19_stateMatchesModel() public view {
        TachiQuantumCell c = h.cell();
        assertEq(c.nonce(), h.ghostNonce());
        assertEq(c.epoch(), h.ghostEpoch());
        assertEq(c.commitment(), h.ghostCommitment());
    }

    /// items 1 and 7: on-chain bitmap equals the model, in every epoch so far
    function invariant_U19_bitmapMatchesModel() public view {
        TachiQuantumCell c = h.cell();
        for (uint64 e = 1; e <= h.ghostEpoch(); e++) {
            for (uint32 l = 0; l <= 5; l++) {
                assertEq(c.isLeafUsed(e, l), h.ghostUsed(e, l));
            }
        }
    }

    /// item 4: every tree ever installed stays registered
    function invariant_U19_registryAppendOnly() public view {
        TachiQuantumCell c = h.cell();
        for (uint256 i; i < h.installedCount(); i++) {
            assertTrue(c.treeSeen(h.installedTrees(i)));
        }
    }

    /// item 5
    function invariant_budgetCapped() public view {
        assertLe(h.cell().maxSignatures(), 256);
    }
}
