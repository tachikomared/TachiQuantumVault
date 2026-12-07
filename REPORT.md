# REPORT: TachiQuantumVault, round 3 (branch round3)

Experimental, unaudited. This report was written before deployment: at that time nothing had been deployed or broadcast and no real funds had moved. The contracts were deployed on Base mainnet afterwards (2026-12-07, tag `v0.2.0-rc1`); see [DEPLOYMENTS.md](DEPLOYMENTS.md).

Rule for this file (owner item D3): every number below points to a committed raw file. Numbers from
earlier rounds that had no raw file behind them were deleted. Round 2 text is in git history
(main f032094b).

Toolchain for round 3 logs: forge 1.7.1-dev, alpine_arm64 release build of v1.7.1 (commit 4072e487,
tarball sha256 checked against the release digest; the glibc build needs GLIBC 2.35, sandbox has
2.34). solc 0.8.35, via_ir, optimizer runs 10000. Fork RPC: https://base-rpc.publicnode.com.
Every log header carries the branch head and the submodule pins.

## Test runs

| What | Result | Raw file |
|---|---|---|
| D1 final clean run, 5 parts, all on 7b21b8c, all 11 suites | 48/48 | evidence/d1/ (part map in evidence/d1/README.md) |
| Invariants (B5) | 1 invariant, 256 runs, 12,800 calls, PASS | evidence/d1/d1_1-invariants.txt, evidence/b5/ |
| Fuzz (B5) | 4 tests x 1000 runs, PASS | evidence/b5/fuzz_raw.txt |
| BadSibling test (D2b), added after D1 | 3/3 | evidence/d2/d2b_sibling_test_raw.txt |
| E2E with wasm keys, node_modules from npm ci of the lockfile, on 8f057ba | 1/1 | evidence/d3/e2e_raw.txt |
| Derivation v2 vectors and argv refusal (C2, C3) | 40/40 | evidence/c2_derive_test.txt |
| e2e-fork.mjs on anvil (C1 positive) / live node refused (negative) | E2E PASS / exit 2 | evidence/c1_anvil_positive.txt, evidence/c1_refuse_live.txt |

At the time of this table, Sibling.t.sol had not yet run in one suite run together with the other 11 suites. The round 4 final run listed under the status section below covers all 12 suites, 51 tests.

## Coverage (D2)

Not measured. forge coverage cannot build the test side (stack too deep with optimizer off, and
with --ir-minimum). Raw: evidence/d2/coverage_attempt_raw.txt, reasons in evidence/d2/README.md.
Instead: evidence/d2/branch_matrix.md maps all 21 revert sites of TachiQuantumCell.sol, both payout
outcomes for ETH and token, and the factory revert paths to a test and file:line.

## Gas (D4), from evidence/d1/d1_4-recover-gas.txt

Execution gas. A = fresh Cell, B = same Cell after one earlier withdrawal; each leaf measured from
both states, so leaf costs compare like for like.

| Action | A: fresh Cell | B: after one withdrawal | Calldata bytes |
|---|---|---|---|
| createCell | 206,049 | - | 228 |
| withdraw leaf 1 | 215,000 | 178,300 | 2,948 |
| withdraw leaf 128 | 270,651 | 233,951 | 7,012 |
| withdraw leaf 256 | 327,059 | 307,459 | 11,108 |
| rotateKey leaf 2 | 237,580 | - | 3,012 |
| recover | 1,784,508 | - | 92,004 |

The round 2 leaf 1 vs leaf 128 inversion is gone: it came from measuring the two leaves from different
storage states.

## Contract sizes (C4), from evidence/c4/c4_sizes.txt

| Contract | Runtime bytes | Margin to 24,576 |
|---|---|---|
| TachiQuantumCell | 7,764 | 16,812 |
| TachiQuantumVaultFactory | 1,432 | 23,144 |

## Deploy.s.sol dry run, from evidence/d3/deploy_dryrun_raw.txt

forge script script/Deploy.s.sol -vvvv against a Base fork, no --broadcast, no signer, default
sender. SIMULATION COMPLETE, exit 0. Estimated total gas 2,760,633 at 0.011025846 gwei, estimated
0.000030438314320518 ETH. The default sender is used, so the simulated factory address is not the
real one.

## Static analysis, from evidence/d3/slither_raw.txt

slither-analyzer 0.11.3, filter lib/ test/ script/, exclude dependencies: 8 contracts, 100
detectors, 9 results (exit 255 means results were found). Detector types:

All 9 results were accepted as harmless by the owner's review (2026-12-06).

| Detector | Response |
|---|---|
| missing-zero-address-validation (factory constructor verifier) | address(0) has no code, so the Cell constructor reverts BadVerifier. No change |
| reentrancy-vulnerabilities-3 (CellCreated emitted after initialize) | Call goes to the clone just created; factory holds no state to corrupt. Accepted as harmless by the owner's review (2026-12-06) |
| block-timestamp (_checkDeadline) | Intended |
| assembly-usage (_payEth, _payToken) | Intended: bounded returndata copy; covered by U12 and WorstCasePayout |
| naming-convention | Style; tag names mirror the verifier ABI |

Aderyn not run (owner Q8: optional).

## Spec changes and deviations (owner decisions; all items 0-7 are in SPEC v0.2)

0. SPEC CHANGE Q1: signed minPayoutGas in the withdraw digest and ABI, BadPayoutGas, InsufficientGas
   check before effects; floor and cap kept as they are (owner Q9).
1. Round 3 A1: seed registry, SeedAlreadySeen for any statefulPkSeed or stateless pkSeed ever
   installed in the Cell, in either role; recover also reverts it when the new stateful seed equals
   the new pkSeed.
2. Round 3 A2: sibling address and codehash checked in the Cell constructor (BadSibling).
3. rotateDigest / recoverDigest revert BadKeyLength for a stateful key that is not 68 bytes. Approved (Q2, 2026-12-05).
4. Factory error CellAlreadyExists. Approved (Q4, 2026-12-05).
5. Withdrawn / WithdrawFailed emit the nonce consumed (pre-increment). Approved (Q3, 2026-12-05).
6. _payToken: non-empty returndata shorter than 32 bytes counts as failure. Approved after review (2026-12-06).
7. Implementation lock is a 3-state flag (new / active / locked). Approved after review (2026-12-06).
8. Test method, not contract behaviour: tests etch production verifier bytecode read from Base (codehash asserted).
9. Tooling: derivation v2 (own scheme, owner Q10) and secrets only via stdin or file.

## Round 3 status

- Docs: README.md and THREAT_MODEL.md updated (D5); SPEC.md v0.2 in the repo (A0).
- Slither: all 9 findings accepted as harmless by the owner's review (2026-12-06), see Static analysis above.
- Final run (round 4): all 12 suites, 51 tests, 51 passed, in 5 parts on 783e3a7, node_modules via npm ci from the lockfile (evidence/final/README.md). Contracts have not changed since 42d5972.
