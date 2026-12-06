# Round 4 final run, in parts (replaces the round 3 final logs)

All parts ran on the same tree: branch round4 head 783e3a798cd7631b15fee21edbabed72d1cdce18 (the round 4
review-fix commit), fresh tarball clone, submodules at their gitlink commits (forge-std 620536fa,
hashsigs-solidity 0b8a74bc, openzeppelin c64a1edb). The commit SHA and pins are in every log header.
Each part: `npm ci --ignore-scripts` from the committed tools/package-lock.json (with `npm ls`), then
`forge clean`, then `forge test -vv --ffi --match-path <suites>`. Logs are unfiltered.
forge 1.7.1-dev (alpine_arm64 release build, sha256 matched the release digest).
Env: BASE_RPC_URL=https://base-rpc.publicnode.com TQV_E2E=true FOUNDRY_FFI=true. Part 1 also set
TQV_INV_STATS=true, so the per-run counters went to the git-ignored .invariant-stats/ (summary appended
at the end of final_1-invariants.txt; nothing tracked was written: file times of evidence/b5/* predate the clone).
fuzz runs 1000, invariant runs 256 depth 50.

| Suite | Part | Log | Tests | Result |
|---|---|---|---|---|
| Invariants.t.sol | 1 | final_1-invariants.txt | 1 | 1 passed |
| Cell.t.sol | 2 | final_2-cell.txt | 24 | 24 passed |
| Binding.t.sol | 3 | final_3-unit.txt | 4 | 4 passed |
| PayoutGas.t.sol | 3 | final_3-unit.txt | 5 | 5 passed |
| SeedRegistry.t.sol | 3 | final_3-unit.txt | 1 | 1 passed |
| Sibling.t.sol | 3 | final_3-unit.txt | 3 | 3 passed |
| Verifier.t.sol | 3 | final_3-unit.txt | 3 | 3 passed |
| WorstCasePayout.t.sol | 3 | final_3-unit.txt | 2 | 2 passed |
| Recover.t.sol | 4 | final_4-recover-gas.txt | 1 | 1 passed |
| Gas.t.sol | 4 | final_4-recover-gas.txt | 4 | 4 passed |
| Fork.t.sol | 5 | final_5-fork-e2e.txt | 2 | 2 passed |
| E2EWasm.t.sol | 5 | final_5-fork-e2e.txt | 1 | 1 passed |

Total 51 tests in 12 suites: 51 passed, 0 failed, 0 skipped.

Invariant counters (part 1): 257 lines for 256 runs, in a file truncated in setUp, so the extra line is not
left over from an earlier campaign. 185 runs reached a valid recover; 72 had a stale recover rejected.
The source of the 257th line (most likely one more afterInvariant call by forge) is not verified.
