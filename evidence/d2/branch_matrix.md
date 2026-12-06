# D2b: branch matrix (instead of a coverage number)

Source: round3 231188c (src/ unchanged since 42d5972/A1-A2). Line numbers below are from that tree.
Test references were found by grep over test/ and read by hand; they are file:line of the
`vm.expectRevert(<selector>)` / `vm.expectEmit` (or of the selector comparison where no
expectRevert is possible). All cited suites passed in D1 (evidence/d1, commit 7b21b8c); test files
have not changed since, except the new test/Sibling.t.sol (log: d2b_sibling_test_raw.txt, 3/3).

## TachiQuantumCell.sol: 21 revert sites

| # | src line | error | condition | test (file:line) |
|---|---|---|---|---|
| 1 | Cell:120 | BadVerifier | verifier has no code, or codehash != VERIFIER_CODEHASH | test_U16_constructorRejectsWrongVerifier, Cell.t.sol:453 (no code), :455 (wrong codehash) |
| 2 | Cell:121 | BadVerifier | PROFILE_TAG() != PROFILE_TAG | test_U16, Cell.t.sol:461 (mocked PROFILE_TAG) |
| 3 | Cell:122 | BadSibling | sibling has no code, or codehash != SIBLING_CODEHASH | NONE before this round. Added: test_A2_constructorRejectsMissingSibling, Sibling.t.sol:14; test_A2_constructorRejectsWrongSiblingCode, Sibling.t.sol:24 |
| 4 | Cell:137 | NotFactory | initialize from a non-factory caller | test_U15_factory, Cell.t.sol:444; test_U17_implementationIsLocked, Cell.t.sol:476 |
| 5 | Cell:138 | AlreadyInitialized | initialize when not uninitialized | test_U15, Cell.t.sol:447; test_U17, Cell.t.sol:474 |
| 6 | Cell:141 | SeedAlreadySeen | initialize: statefulPkSeed == pkSeed | test_U8_createCellRejectsBadKeys, Cell.t.sol:185 |
| 7 | Cell:183 | BadRecipient | to == 0 or to == the Cell | test_U6_deadlineAndRecipientChecks, Cell.t.sol:142 (zero), :144 (self) |
| 8 | Cell:184 | BadPayoutGas | minPayoutGas < floor or > cap | test_Q1_minPayoutGasBounds, PayoutGas.t.sol:168 (floor-1), :171 (cap+1) |
| 9 | Cell:193 | InsufficientGas | gasleft below minPayoutGas*64/63 + overhead | No expectRevert (needs a gas-limited low-level call). Selector compared on return data: test_U14_gasFloor, Cell.t.sol:394 (asserted reached, :400); PayoutGas.t.sol:82 (_attempt, used by the Q1 boundary tests) |
| 10 | Cell:224 | SeedAlreadySeen | rotateKey: new statefulPkSeed seen | test_U9_rotateKey, Cell.t.sol:231; test_U10_rotateBackToSeenTreeReverts, Cell.t.sol:268-285; SeedRegistry.t.sol:33, :52, :78, :81 |
| 11 | Cell:264 | SeedAlreadySeen | recover: new stateful seed seen, OR new pkSeed seen, OR the two equal | test_U11_recover, Recover.t.sol:31 (pkSeed seen), :33 (stateful seen), :35 (equal); SeedRegistry.t.sol:41, :47, :69, :71, :84 |
| 12 | Cell:273 | InvalidSignature | verifyStateless != MAGIC | test_U11, Recover.t.sol:23 (wrong deadline), :26 (1-byte envelope), :61 |
| 13 | Cell:313 | BadKeyLength | rotateDigest: key != 68 bytes | test_U9b_rotateRejectsBadNewKey, Cell.t.sol:248 |
| 14 | Cell:325 | BadKeyLength | recoverDigest: key != 68 bytes | test_U9b, Cell.t.sol:250 |
| 15 | Cell:348 | NotInitialized | call on a non-active Cell | test_U17, Cell.t.sol:480 (withdraw), :482 (rotateKey), :484 (recover) |
| 16 | Cell:354 | Expired | deadline == 0 or now > deadline | test_U6, Cell.t.sol:140 (deadline 0, withdraw), :147 (withdraw), :150 (rotateKey, deadline 0), :152 (recover) |
| 17 | Cell:358 | BadLeaf | auth path length 0 or > maxSignatures | test_U7_leafZeroAndAboveBudgetRevert, Cell.t.sol:162, :165; test_U9b, Cell.t.sol:259 (rotate) |
| 18 | Cell:362 | LeafUsed | leaf bit already set | test_U2_replaySameSignatureFails, Cell.t.sol:78; test_U3_secondMessageAtUsedLeafFails, :90; test_U9, :234 (rotate); E2EWasm.t.sol:87 |
| 19 | Cell:370 | BadKeyLength | stateful key != 68 bytes | test_U8, Cell.t.sol:180, :182 (createCell); test_U9b, :246 (rotateKey) |
| 20 | Cell:372 | BadBudget | budget 0 or > MAX_BUDGET | test_U8, Cell.t.sol:176 (257), :178 (0); test_U9b, :242, :244; test_U11, Recover.t.sol:37 |
| 21 | Cell:421 | InvalidSignature | stateful verify != MAGIC | test_U4_changingAnyFieldInvalidates, Cell.t.sol:99-105; test_U5_signatureBoundToCellAndChain, :122, :129; test_B2_signatureForNonceNFailsAfterAnotherActionInSameEpoch, Binding.t.sol:51, :53; test_Q1_minPayoutGasBounds, PayoutGas.t.sol:175 |

Not a Cell revert site, but tested: an empty recover envelope makes the verifier itself revert with
no data, which bubbles up unchanged (Recover.t.sol:29, `vm.expectRevert(bytes(""))`).

## Payout outcomes (Cell:202-204)

| outcome | asset | test (file:line) |
|---|---|---|
| Withdrawn | ETH | test_U1_withdrawEthAndErc20HappyPath, Cell.t.sol:49-50 (expectEmit) |
| Withdrawn | token | test_U1, Cell.t.sol:56-57 (expectEmit) |
| WithdrawFailed | ETH | test_U12_tokenEdgeCases via _consume (expectEmit Cell.t.sol:295, WithdrawFailed :297): calls at :324 (rejecting receiver), :325 (more ETH than held); WorstCasePayout.t.sol:52 + assert :84 (gas-burning receiver) |
| WithdrawFailed | token | test_U12 via _consume: Cell.t.sol:306 (reverting token), :307 (returns false), :322 (insufficient balance) |

## TachiQuantumVaultFactory.sol

grep finds one explicit `revert` in the factory. The second revert path is the constructor, which
bubbles the Cell constructor's pin checks. Clones' own FailedDeployment cannot be reached after the
line 51 check (same salt -> code already there -> CellAlreadyExists first); not tested.

| src line | error | condition | test (file:line) |
|---|---|---|---|
| Factory:51 | CellAlreadyExists | Cell for this commitment already has code | test_U15_factory, Cell.t.sol:420 |
| Factory:23 | BadVerifier / BadSibling (bubbled) | new TachiQuantumCell(verifier) reverts | BadVerifier: test_U16, Cell.t.sol:457. BadSibling: Sibling.t.sol:16, :26 (new) |
| Factory:54 | event CellCreated | success | test_U15, Cell.t.sol:416 (expectEmit) |

## Gaps found

- Cell:122 BadSibling had no test. Added test/Sibling.t.sol in its own commit (3/3 pass, raw log
  d2b_sibling_test_raw.txt). Every other site above had a selector-named test already.
- Cell:193 InsufficientGas is checked by selector on return data, not by vm.expectRevert.
