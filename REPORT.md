# REPORT: TachiQuantumVault v0.2 (2026-12-04, round 2)

Experimental, unaudited. Nothing deployed to any mainnet or testnet. No real funds moved. No broadcast of any kind. No secrets in the repo.

Environment: Bankr CLI sandbox (Amazon Linux, aarch64), forge/cast 1.7.1 (npm `@foundry-rs/*`), solc 0.8.35, Node (bun 1.4.4 runtime), Python 3.12 + slither-analyzer 0.11.3. No git: deps fetched by `tools/setup-deps.sh` at pinned revs. EVM `cancun`, via_ir, optimizer runs 10,000, no metadata. Base RPC for forks: `https://base-rpc.publicnode.com`.

## Round 2 status against the owner's 9 items

| # | Item | Status |
|---|---|---|
| 1 | Q1 option 2: signed `minPayoutGas` | DONE, tests pass. SPEC CHANGE, see below |
| 2 | Deviations not approved | Kept listed below, all open |
| 3 | Whole suite in one command, raw output | DONE for unit + invariant + fork + gas + recover + payout-gas (42/42). Raw: `full_suite_raw.txt`. The E2EWasm test was written after that run and ran on its own (opt-in, needs FFI) |
| 4 | Coverage including recover | **NOT DONE.** `forge coverage --ir-minimum` incl. RecoverTest was killed at the sandbox session time limit (~260 s in). No numbers. Round-1 numbers are stale since the Q1 change |
| 5 | Static analysis | DONE: Slither 0.11.3, 9 results, none high/medium. Raw: `slither_raw.txt` |
| 6 | Deploy.s.sol dry run on Base fork | DONE: simulation complete, no broadcast |
| 7 | E2E on fork with sign.mjs keys + sigs | DONE: create, 3 withdrawals, rotate, recover, all wasm-signed, real verifier |
| 8 | Key derivation with wasm, mixed-index bundle | DONE as a working proposal; scheme NOT checked against Quip SDK vectors (QUESTIONS Q10) |
| 9 | Copy to owner's folder | **NOT DONE.** No destination path given (QUESTIONS Q11) |

## SPEC CHANGE (Q1, option 2): signed minPayoutGas

- `WITHDRAW_TYPEHASH` = `Withdraw(...,address token,address to,uint256 amount,uint32 minPayoutGas,uint64 deadline)`; `minPayoutGas` is encoded between `amount` and `deadline`.
- `withdraw(token, to, amount, minPayoutGas, deadline, pk, sig)` and `withdrawDigest(token, to, amount, minPayoutGas, deadline)`. ABI break: every client must change, old signatures are invalid.
- Bounds: `PAYOUT_GAS_FLOOR (200_000) <= minPayoutGas <= MAX_PAYOUT_GAS (5_000_000)`, else new error `BadPayoutGas()`, checked before verification.
- After the signature verifies, before any effect: `gasleft() >= minPayoutGas + ceil(minPayoutGas/63) + PAYOUT_GAS_OVERHEAD`, else `InsufficientGas()`. Replaces the old flat floor check. The `ceil(x/63)` term accounts for the 63/64 rule at the CALL; `PAYOUT_GAS_OVERHEAD = 100_000` covers leaf/nonce writes, token code check, encoding, cold access, value and new-account surcharge between the check and the CALL.
- `MAX_PAYOUT_GAS` and `PAYOUT_GAS_OVERHEAD` values are my choice (QUESTIONS Q9).

Measured in `test/PayoutGas.t.sol` (binary search for the smallest accepted gas limit, state reverted per try):

| Case | minPayoutGas | Smallest accepted gas limit | Gas the payout received | Margin |
|---|---|---|---|---|
| Smart wallet needing 350k | 360,000 | 653,589 | 428,497 | 68,497 |
| Token whose transfer needs 300k | 310,000 | 601,989 | 384,581 | 74,581 |
| EOA at the floor | 200,000 | 488,469 | n/a | n/a |

At the smallest accepted limit minus 1, each case reverts `InsufficientGas` and consumes nothing (nonce 0, leaf unused, no payout). At that limit and at +1, +2, +5 ... +100,000 the payout succeeds and receives at least `minPayoutGas`. Other tests: out-of-bounds values revert `BadPayoutGas`; changing `minPayoutGas` invalidates the signature; the cap itself is accepted.

Residual risk (test `test_Q1_underSpecifiedMinPayoutGasCanStillBeGriefed`): if the signer binds too little `minPayoutGas`, a submitter can still starve a gas-hungry payout; the leaf is consumed, funds stay in the Cell. The client has to choose the value from the recipient's real needs.

Cost: an EOA withdrawal at the 200k floor now needs a ~488k gas limit; +32 bytes calldata. The gas table at the bottom is from round 1 and is stale for withdraw/rotate (new numbers not captured).

## Full suite, one command (raw output)

`BASE_RPC_URL=https://base-rpc.publicnode.com forge test` (FFI off). Full raw output incl. invariant call tables: `full_suite_raw.txt`. Result lines, verbatim:

```
Ran 24 tests for test/Cell.t.sol:CellTest
[PASS] testFuzz_U18_amountsAndRecipients(uint256,address) (runs: 64, μ: 24471987, ~: 16300551)
[PASS] testFuzz_U18_leafOrder(uint256) (runs: 64, μ: 190077809, ~: 164945610)
[PASS] test_INV8_noDelegatecallOrSelfdestructOpcodes() (gas: 2386306)
[PASS] test_U10_rotateBackToSeenTreeReverts() (gas: 33710719)
[PASS] test_U12_tokenEdgeCases() (gas: 382519960)
[PASS] test_U13_reentrancyFromEthRecipientBlocked() (gas: 52904422)
[PASS] test_U13_reentrancyFromTokenBlocked() (gas: 23513483)
[PASS] test_U13_reentrancyIntoRecoverBlocked() (gas: 7467867)
[PASS] test_U14_gasFloor() (gas: 16734734)
[PASS] test_U15_factory() (gas: 44440679)
[PASS] test_U16_constructorRejectsWrongVerifier() (gas: 1911213)
[PASS] test_U17_implementationIsLocked() (gas: 99640)
[PASS] test_U1_withdrawEthAndErc20HappyPath() (gas: 51790435)
[PASS] test_U2_replaySameSignatureFails() (gas: 13315063)
[PASS] test_U3_secondMessageAtUsedLeafFails() (gas: 22473326)
[PASS] test_U4_changingAnyFieldInvalidates() (gas: 14057354)
[PASS] test_U5_signatureBoundToCellAndChain() (gas: 15833735)
[PASS] test_U6_deadlineAndRecipientChecks() (gas: 142487274)
[PASS] test_U7_leafZeroAndAboveBudgetRevert() (gas: 23024899)
[PASS] test_U8_createCellRejectsBadKeys() (gas: 477799)
[PASS] test_U9_rotateKey() (gas: 106704850)
[PASS] test_U9b_rotateRejectsBadNewKey() (gas: 7356283)
[PASS] test_domainSeparatorAndDigestViews() (gas: 23233)
[PASS] test_receiveEth() (gas: 14434)
Suite result: ok. 24 passed; 0 failed; 0 skipped; finished in 39.25s (39.23s CPU time)
Ran 2 tests for test/Fork.t.sol:ForkTest
[PASS] test_F1_verifierAndSiblingPinnedOnBase() (gas: 12709)
[PASS] test_F2_fullFlowOnBaseFork() (gas: 6719554858)
Suite result: ok. 2 passed; 0 failed; 0 skipped; finished in 14.54s (14.54s CPU time)
Ran 2 tests for test/Gas.t.sol:GasReport
[PASS] test_gas_createWithdrawRotate() (gas: 1761887910)
[PASS] test_gas_recover() (gas: 6688927497)
Suite result: ok. 2 passed; 0 failed; 0 skipped; finished in 13.22s (13.22s CPU time)
Ran 5 tests for test/Invariants.t.sol:CellInvariantTest
[PASS] invariant_U19_bitmapMatchesModel() (runs: 16, calls: 192, reverts: 0)
[PASS] invariant_U19_noViolation() (runs: 16, calls: 192, reverts: 0)
[PASS] invariant_U19_registryAppendOnly() (runs: 16, calls: 192, reverts: 0)
[PASS] invariant_U19_stateMatchesModel() (runs: 16, calls: 192, reverts: 0)
[PASS] invariant_budgetCapped() (runs: 16, calls: 192, reverts: 0)
Suite result: ok. 5 passed; 0 failed; 0 skipped; finished in 76.21s (76.21s CPU time)
Ran 5 tests for test/PayoutGas.t.sol:PayoutGasTest
[PASS] test_Q1_floorBoundaryEoa() (gas: 19196087)
[PASS] test_Q1_gasHungryTokenSucceedsWithSignedMinPayoutGas() (gas: 29863061)
[PASS] test_Q1_minPayoutGasBounds() (gas: 194199952)
[PASS] test_Q1_smartWalletAbove200kSucceedsWithSignedMinPayoutGas() (gas: 24810268)
[PASS] test_Q1_underSpecifiedMinPayoutGasCanStillBeGriefed() (gas: 25825987)
Suite result: ok. 5 passed; 0 failed; 0 skipped; finished in 1.12s (1.09s CPU time)
Ran 3 tests for test/Verifier.t.sol:VerifierFactsTest
[PASS] test_fact_commitmentFormulaMatchesFixture() (gas: 1041947)
[PASS] test_fact_verifierIsStatelessAndBindsCommitment() (gas: 1163251)
[PASS] test_fact_wasmStatelessEnvelopeVerifiesInSolidity() (gas: 2821121)
Suite result: ok. 3 passed; 0 failed; 0 skipped; finished in 21.11ms (20.45ms CPU time)
Ran 1 test for test/Recover.t.sol:RecoverTest
[PASS] test_U11_recover() (gas: 8460973414)
Suite result: ok. 1 passed; 0 failed; 0 skipped; finished in 13.21s (13.20s CPU time)
Ran 7 test suites in 80.22s (157.56s CPU time): 42 tests passed, 0 failed, 0 skipped (42 total tests)
```

Not in that run: `test/E2EWasm.t.sol` (written afterwards; without `TQV_E2E=true` it calls `vm.skip`). A single command over all 8 suites including E2E (`TQV_E2E=true BASE_RPC_URL=... forge test --ffi`) has NOT been run.

## End to end with the wasm signer (items 7 and 8)

`test/E2EWasm.t.sol` on a Base fork (`vm.createSelectFork`), real pinned verifier (codehash asserted), Cell from a freshly deployed factory. Every seed, key and signature comes from `tools/sign.mjs` (`@quip.network/hashsigs-wasm` 0.2.1) via `tools/ffi.sh`; none from the Solidity test signers.

1. Derive 5 seeds on the proposed path (stateful idx 0,1,2; stateless idx 0,1) from a public test master seed.
2. Check: the stateless half of a seed is identical for budget 4 and 8 (grafting depends on this).
3. Create with bundle (stateful 0, stateless 0) at the pre-funded predicted address; on-chain `commitment()` == wasm commitment.
4. Withdraw 0.25 ETH at leaf 1; replay of the same wasm signature reverts.
5. Rotate (leaf 2) to the mixed bundle (stateful 1, stateless 0); on-chain commitment == wasm grafted commitment; withdraw 0.1 ETH; replay reverts.
6. Recover with a wasm stateless signature of the carried stateless half (idx 0 under stateful 1), installing (stateful 2, stateless 1); withdraw 0.05 ETH; replay reverts.
7. Rebuild: master seed + on-chain `(epoch, recoveryCount) = (3, 1)` alone gives (stateful idx 2, stateless idx 1), equal to `state().commitment`. nonce 5; recipient received exactly 0.4 ETH.

```
$ TQV_E2E=true BASE_RPC_URL=https://base-rpc.publicnode.com forge test --ffi --match-contract E2EWasmForkTest -vv
No files changed, compilation skipped

Ran 1 test for test/E2EWasm.t.sol:E2EWasmForkTest
[PASS] test_E2E_wasmKeysAndSignaturesAgainstRealCell() (gas: 5315996)
Logs:
  E2E wasm: create, 3 withdrawals, rotate (mixed idx), recover, rebuild all OK; cell 0x12a28b5a7903358796E65AD29C8A62ff1a4048A7

Suite result: ok. 1 passed; 0 failed; 0 skipped; finished in 10.16s (10.16s CPU time)

Ran 1 test suite in 10.16s (10.16s CPU time): 1 tests passed, 0 failed, 0 skipped (1 total tests)
```

(Cell address exists on the local fork only.) Needs `jq`, Node and the tools/ deps. Failures on the way: (1) FFI disabled: `FOUNDRY_FFI=true` did not override `ffi = false` in foundry.toml, `--ffi` is needed; (2) empty FFI result: `ffi.sh` used `cast abi-encode`, not on PATH in forge's FFI shell; replaced by `tools/abi-key.mjs`. Also written but **never run**: `tools/e2e-fork.mjs` (same flow over anvil JSON-RPC); anvil 1.7.1 aarch64 needs GLIBC 2.35, which the sandbox lacks.

## Deploy.s.sol dry run (item 6)

`forge script script/Deploy.s.sol --rpc-url https://base-rpc.publicnode.com -vvvv`, no `--broadcast`, no signer, built from the current (post-Q1) sources. Verbatim excerpt:

```
Chain 8453
Estimated gas price: 0.013327848 gwei
Estimated total gas used for script: 2754382
Estimated amount required: 0.000036709984629936 ETH
=== Transactions that will be broadcast ===
Chain 8453
### Transaction 1 ###
... (factory creation code; constructor arg 0xf2f9e6d692da41b089c3c261c41509669eec5567)
nonce                0
type                 eip1559
value                0
SIMULATION COMPLETE. To broadcast these transactions, add --broadcast and wallet configuration(s) to the previous command.
```

The chain-id (8453) and pinned-codehash checks in the script passed. Default sender (nonce 0) was used, so the simulated factory address is not the real one.

## Static analysis (item 5): Slither 0.11.3

`python3 -m slither . --filter-paths 'lib/|test/|script/' --exclude-dependencies` → "8 contracts with 100 detectors, 9 result(s) found". Raw: `slither_raw.txt`.

| Finding | Response |
|---|---|
| Factory constructor `verifier` lacks zero-check | Not exploitable: Cell constructor checks verifier `code.length`, codehash and `PROFILE_TAG`, so address(0) reverts. No change |
| Reentrancy (events): `CellCreated` emitted after external `initialize` | Ordering note only: call goes to the clone just created; factory has no state to corrupt. Could move emit first; left for review |
| `_checkDeadline` uses `block.timestamp` | Intended, seconds granularity |
| Inline assembly in `_payEth`, `_payToken` | Intended: bounded returndata copy (returndata-bomb defence), covered by U12 mocks |
| Naming: `VERIFIER`, `FACTORY`, `VERSION_TAG()`, `PROFILE_TAG()` | Style; tag names mirror the verifier ABI |

Aderyn not run. Forge lints: no warnings from `src/`; two `unsafe-typecast` in tests suppressed with a reason (length checked before `bytes4(ret)`).

## Deviations from SPEC (NOT approved; for review with the code)

0. SPEC CHANGE Q1 (owner-requested, above): `minPayoutGas` in digest and ABI, `BadPayoutGas`, new gas check, constants `MAX_PAYOUT_GAS`, `PAYOUT_GAS_OVERHEAD`.
1. `recover` also reverts `TreeAlreadySeen` if the new stateful tree id equals the new stateless tree id.
2. `rotateDigest` / `recoverDigest` revert `BadKeyLength` for a stateful key that is not 68 bytes.
3. Factory error `CellAlreadyExists()` added.
4. `Withdrawn` / `WithdrawFailed` emit the nonce consumed (pre-increment).
5. `_payToken`: non-empty returndata shorter than 32 bytes counts as failure.
6. Implementation lock is a 3-state flag (0 new / 1 active / 2 locked).
7. Tests etch production verifier bytecode read from Base (codehash asserted) instead of deploying from source.
8. `tools/sign.mjs` gained `derive` and `--stateless-seed` (grafting) options; tooling only.

## Step 0 (round 1, unchanged)

Verifier and sibling on Base match pinned codehashes, `PROFILE_TAG`, `VERSION_TAG`; reference PoC 10/10 after a one-line NatSpec fix; source build reproduces the pinned codehash; wasm stateless envelope verifies in Solidity. F1 passed again in this round.

## Gas (round 1, BEFORE the Q1 change; stale for withdraw/rotate)

| Action | Exec gas | Calldata bytes |
|---|---|---|
| createCell | 211,894 | 228 |
| withdraw ETH, leaf 1 | 234,884 | 2,916 |
| withdraw ETH, leaf 256 | 297,795 | 11,076 |
| rotateKey (leaf 2) | 175,911 | 3,012 |
| recover | 1,763,577 | 92,004 |

## Not verified (round 2)

- Coverage including recover (run killed at session limit); current branch coverage unknown.
- One command over all suites including E2EWasm.
- Gas numbers after the Q1 change.
- `tools/e2e-fork.mjs` (anvil not runnable here).
- Derivation path vs Quip SDK `deriveKeyPair` test vectors.
- Base Sepolia, browser wasm, Aderyn.
- Copy to the owner's review folder.
