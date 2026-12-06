// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Test} from "forge-std/Test.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// B5 (round 3). Drives one Cell with valid, replayed, used-leaf, rotate, rotate-back (any
/// installed seed, any budget, either role), junk AND a real stateless recovery, then more
/// rotations and withdrawals on the recovered bundle. Keeps a ghost model of the Cell.
///
/// Stateless (SPHINCS+C) signing in Solidity takes seconds per signature, far too slow to do
/// inside a 256 x 50 campaign. So the recovery envelopes are PRE-GENERATED in the constructor
/// for every pre-recovery state with cur in {0,1} and nonce in {cur..cur+2} (6 envelopes),
/// over digests computed independently from the literal RECOVER typehash string. When the live
/// state has a pre-signed envelope the handler submits it and the recovery must succeed; when
/// it does not, it submits a stale envelope and the Cell must revert with InvalidSignature.
///
/// Every catch checks the exact revert data against the expected selector(s); anything else
/// is recorded as a violation.
contract CellHandler is Test {
    uint32 internal constant BUDGET = 4;
    uint256 internal constant NKEYS = 4;
    uint256 internal constant PRESIGN_CUR = 2; // cur 0..1
    uint256 internal constant PRESIGN_SPAN = 3; // nonce cur..cur+2
    address internal constant RECIPIENT = address(0xA11CE);

    TachiQuantumCell public cell;
    TQVTestLib.Key internal base; // family 0 root: full keygen, can sign `recover`
    TQVTestLib.Key internal rbase; // family 1 root: the bundle `recover` installs
    uint64 public recoverDeadline;
    uint256 public family;
    uint256 public cur;
    uint64 public ghostNonce;
    uint64 public ghostEpoch = 1;
    uint64 public ghostRecoveries;
    bytes32 public ghostCommitment;
    bytes32 public ghostStatelessSeed;
    mapping(uint64 => mapping(uint32 => bool)) public ghostUsed;
    bytes32[] public installedSeeds;
    mapping(bytes32 => bytes) internal envOf;
    bytes internal staleEnv;
    uint256 public presigned;
    bool public violation;
    string public violationWhy;

    // per-run counters (state is reset between runs)
    uint256 public nWithdrawOk;
    uint256 public nRotateOk;
    uint256 public nRecoverOk;
    uint256 public nStaleRecoverRejected;
    uint256 public nRotateAfterRecover;
    uint256 public nWithdrawAfterRecover;

    constructor(TachiQuantumVaultFactory f) {
        base = TQVTestLib.fullKey("tqv-inv-base (TEST ONLY)", BUDGET);
        rbase = TQVTestLib.liteKey("tqv-inv-r0", BUDGET);
        cell = TachiQuantumCell(payable(f.createCell(base.pk.statefulPublicKey, base.sk.pkSeed, base.sk.hypertreeRoot)));
        vm.deal(address(cell), 100 ether);
        ghostCommitment = base.commitment;
        ghostStatelessSeed = base.sk.pkSeed;
        installedSeeds.push(base.sk.statefulPkSeed);
        installedSeeds.push(base.sk.pkSeed);
        recoverDeadline = uint64(block.timestamp + 365 days);

        // Independent digest: literal strings, not the Cell's constants.
        bytes32 domain = keccak256(abi.encode(keccak256("TachiQuantumVault.Cell.v1"), block.chainid, address(cell)));
        bytes32 th = keccak256(
            "Recover(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)"
        );
        require(
            cell.recoverDigest(rbase.pk.statefulPublicKey, rbase.sk.pkSeed, rbase.sk.hypertreeRoot, recoverDeadline)
                == keccak256(abi.encode(th, domain, base.commitment, uint64(1), uint64(0), rbase.commitment, recoverDeadline)),
            "independent recover digest"
        );
        for (uint256 c; c < PRESIGN_CUR; c++) {
            TQVTestLib.Key memory k = bundle(0, c);
            for (uint256 n = c; n < c + PRESIGN_SPAN; n++) {
                bytes32 dg = keccak256(
                    abi.encode(th, domain, k.commitment, uint64(1 + c), uint64(n), rbase.commitment, recoverDeadline)
                );
                envOf[dg] = TQVTestLib.signStateless(k, dg);
                if (presigned == 0) staleEnv = envOf[dg];
                presigned++;
            }
        }
    }

    function installedCount() external view returns (uint256) {
        return installedSeeds.length;
    }

    function bundle(uint256 fam, uint256 i) internal view returns (TQVTestLib.Key memory) {
        TQVTestLib.Key memory root = fam == 0 ? base : rbase;
        if (i == 0) return root;
        return TQVTestLib.graft(
            TQVTestLib.liteKey(abi.encodePacked(fam == 0 ? "tqv-inv-" : "tqv-inv-r", vm.toString(i)), BUDGET), root
        );
    }

    function _flag(string memory why) internal {
        if (violation) return; // keep the first one
        violation = true;
        violationWhy = why;
    }

    function _sel(bytes memory e) internal pure returns (bytes4 s) {
        if (e.length < 4) return bytes4(0);
        assembly {
            s := mload(add(e, 32))
        }
    }

    function _is(bytes memory e, bytes4 want) internal pure returns (bool) {
        return e.length == 4 && _sel(e) == want;
    }

    function _expect(bytes memory e, bytes4 want, string memory what) internal {
        if (!_is(e, want)) _flag(string.concat(what, ": unexpected revert ", vm.toString(e)));
    }

    function withdraw(uint256 leafSeed, uint256 amt) external {
        TQVTestLib.Key memory k = bundle(family, cur);
        uint32 leaf = uint32(1 + (leafSeed % BUDGET));
        amt = bound(amt, 0, 1e15);
        uint64 d = uint64(block.timestamp + 100);
        ShrincsTypes.Signature memory s =
            TQVTestLib.sign(k, leaf, cell.withdrawDigest(address(0), RECIPIENT, amt, 200_000, d));
        bool used = ghostUsed[ghostEpoch][leaf];
        try cell.withdraw(address(0), RECIPIENT, amt, 200_000, d, k.pk, s) {
            if (used) _flag("used leaf accepted");
            ghostUsed[ghostEpoch][leaf] = true;
            ghostNonce++;
            nWithdrawOk++;
            if (ghostRecoveries > 0) nWithdrawAfterRecover++;
            try cell.withdraw(address(0), RECIPIENT, amt, 200_000, d, k.pk, s) {
                _flag("replay accepted");
            } catch (bytes memory e) {
                _expect(e, TachiQuantumCell.LeafUsed.selector, "withdraw replay");
            }
        } catch (bytes memory e) {
            if (!used) _flag(string.concat("valid withdraw rejected ", vm.toString(e)));
            else _expect(e, TachiQuantumCell.LeafUsed.selector, "withdraw at used leaf");
        }
    }

    function rotate(uint256 leafSeed) external {
        if (cur + 1 >= NKEYS) return;
        TQVTestLib.Key memory k = bundle(family, cur);
        TQVTestLib.Key memory n = bundle(family, cur + 1);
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
            installedSeeds.push(n.sk.statefulPkSeed);
            nRotateOk++;
            if (ghostRecoveries > 0) nRotateAfterRecover++;
        } catch (bytes memory e) {
            if (!used) _flag(string.concat("valid rotate rejected ", vm.toString(e)));
            else _expect(e, TachiQuantumCell.LeafUsed.selector, "rotate at used leaf");
        }
    }

    /// Real stateless recovery to rbase when a pre-signed envelope matches the live state;
    /// otherwise a stale envelope, which must be rejected.
    function recover() external {
        uint64 d = recoverDeadline;
        bytes memory spk = rbase.pk.statefulPublicKey;
        bytes32 ps = rbase.sk.pkSeed;
        bytes32 rt = rbase.sk.hypertreeRoot;
        if (ghostRecoveries > 0) {
            try cell.recover(spk, ps, rt, d, staleEnv) {
                _flag("recover to an installed bundle accepted");
            } catch (bytes memory e) {
                _expect(e, TachiQuantumCell.SeedAlreadySeen.selector, "recover again");
            }
            return;
        }
        bytes memory env = envOf[cell.recoverDigest(spk, ps, rt, d)];
        if (env.length == 0) {
            try cell.recover(spk, ps, rt, d, staleEnv) {
                _flag("stale stateless signature accepted");
            } catch (bytes memory e) {
                _expect(e, TachiQuantumCell.InvalidSignature.selector, "stale recover");
                nStaleRecoverRejected++;
            }
            return;
        }
        try cell.recover(spk, ps, rt, d, env) {
            ghostEpoch++;
            ghostNonce++;
            ghostRecoveries++;
            ghostCommitment = rbase.commitment;
            ghostStatelessSeed = ps;
            family = 1;
            cur = 0;
            installedSeeds.push(rbase.sk.statefulPkSeed);
            installedSeeds.push(ps);
            nRecoverOk++;
            try cell.recover(spk, ps, rt, d, env) {
                _flag("recover replay accepted");
            } catch (bytes memory e) {
                _expect(e, TachiQuantumCell.SeedAlreadySeen.selector, "recover replay");
            }
        } catch (bytes memory e) {
            _flag(string.concat("valid recover rejected ", vm.toString(e)));
        }
    }

    /// Any seed this Cell ever installed (stateful or stateless role, either family), any root,
    /// any budget, valid signature by the current key at an unused leaf. Must always fail.
    function rotateBack(uint256 which, uint32 budget, bytes32 root, uint256 leafSeed) external {
        TQVTestLib.Key memory k = bundle(family, cur);
        bytes32 seed = installedSeeds[which % installedSeeds.length];
        budget = uint32(bound(budget, 1, 256));
        bytes memory spk = abi.encodePacked(seed, root, budget);
        uint32 leaf = uint32(1 + (leafSeed % BUDGET));
        if (ghostUsed[ghostEpoch][leaf]) return;
        uint64 d = uint64(block.timestamp + 100);
        ShrincsTypes.Signature memory s = TQVTestLib.sign(k, leaf, cell.rotateDigest(spk, d));
        try cell.rotateKey(spk, d, k.pk, s) {
            _flag("seen seed reinstalled");
        } catch (bytes memory e) {
            _expect(e, TachiQuantumCell.SeedAlreadySeen.selector, "rotateBack");
        }
    }

    /// Unsigned junk with every leaf shape. Must always fail.
    function junk(uint256 leafSeed, bytes32 r, uint32 ctr, uint256 amt) external {
        TQVTestLib.Key memory k = bundle(family, cur);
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
        } catch (bytes memory e) {
            if (!_is(e, TachiQuantumCell.InvalidSignature.selector) && !_is(e, TachiQuantumCell.LeafUsed.selector)) {
                _flag(string.concat("junk withdraw: unexpected revert ", vm.toString(e)));
            }
        }
        // Seeds derived under junk-only tags, so they can never equal an installed seed (the fuzzer's
        // dictionary reads storage) and the call always gets past the seed registry to the verifier.
        // The envelope is well formed (a real SPHINCS+C envelope from setUp) but signs a different
        // digest, so the only acceptable outcome is InvalidSignature. The empty-envelope case is a
        // separate unit test (Recover.t.sol, test_U11_recover).
        try cell.recover(
            abi.encodePacked(keccak256(abi.encode("tqv-junk-stateful", r)), keccak256(abi.encode(r)), uint32(4)),
            keccak256(abi.encode("tqv-junk-stateless", r, ctr)),
            bytes32(uint256(ctr)),
            uint64(block.timestamp + 1),
            staleEnv
        ) {
            _flag("junk recover accepted");
        } catch (bytes memory e) {
            _expect(e, TachiQuantumCell.InvalidSignature.selector, "junk recover");
        }
    }
}

/// U19: invariants for SPEC section 5, items 1, 2, 4, 5 and 7, now across a real recovery.
/// One invariant function on purpose: setUp pre-signs 6 stateless envelopes (~1 min), and
/// forge runs setUp once per invariant function.
contract CellInvariantTest is Base {
    CellHandler internal h;
    // Per-run counters go to a git-ignored directory, and only when TQV_INV_STATS=true.
    string internal constant STATS_DIR = ".invariant-stats";
    string internal constant STATS = ".invariant-stats/invariant_runs.txt";
    bool internal stats;

    function setUp() public override {
        super.setUp();
        h = new CellHandler(factory);
        assertEq(h.presigned(), 6, "pre-signed envelopes");
        targetContract(address(h));
        bytes4[] memory sel = new bytes4[](5);
        sel[0] = CellHandler.withdraw.selector;
        sel[1] = CellHandler.rotate.selector;
        sel[2] = CellHandler.recover.selector;
        sel[3] = CellHandler.rotateBack.selector;
        sel[4] = CellHandler.junk.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
        stats = vm.envOr("TQV_INV_STATS", false);
        if (stats) {
            vm.createDir(STATS_DIR, true);
            vm.writeFile(STATS, ""); // truncate: one file per campaign
        }
    }

    function invariant_U19() public view {
        TachiQuantumCell c = h.cell();
        // items 1 and 7: no accepted replay, used leaf, junk, stale recover or reinstall;
        // every rejection carried the expected selector
        assertFalse(h.violation(), h.violationWhy());
        // items 2 and 7: nonce, epoch, commitment, recovery count, stateless half follow the model
        (bytes32 cm, uint64 ep, uint64 n, uint32 maxS, uint64 rc) = c.state();
        assertEq(cm, h.ghostCommitment(), "commitment");
        assertEq(ep, h.ghostEpoch(), "epoch");
        assertEq(n, h.ghostNonce(), "nonce");
        assertEq(rc, h.ghostRecoveries(), "recoveryCount");
        assertEq(c.statelessPkSeed(), h.ghostStatelessSeed(), "stateless half");
        // item 5
        assertLe(maxS, 256);
        // items 1 and 7: on-chain bitmap equals the model, in every epoch so far
        for (uint64 e = 1; e <= ep; e++) {
            for (uint32 l = 0; l <= 5; l++) {
                assertEq(c.isLeafUsed(e, l), h.ghostUsed(e, l), "bitmap");
            }
        }
        // item 4: every seed ever installed stays registered
        for (uint256 i; i < h.installedCount(); i++) {
            assertTrue(c.seedSeen(h.installedSeeds(i)), "registry append-only");
        }
    }

    /// One line per run, so the reached states are counted from real data.
    function afterInvariant() public {
        if (!stats) return;
        vm.writeLine(
            STATS,
            string.concat(
                "recoverOk=",
                vm.toString(h.nRecoverOk()),
                " staleRecoverRejected=",
                vm.toString(h.nStaleRecoverRejected()),
                " rotateOk=",
                vm.toString(h.nRotateOk()),
                " rotateAfterRecover=",
                vm.toString(h.nRotateAfterRecover()),
                " withdrawOk=",
                vm.toString(h.nWithdrawOk()),
                " withdrawAfterRecover=",
                vm.toString(h.nWithdrawAfterRecover())
            )
        );
    }
}
