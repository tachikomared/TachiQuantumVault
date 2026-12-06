# D1: final clean run, in parts (round 3)

All parts ran on the same tree: branch round3 head 7b21b8c23d3cd553108a26957702a55185c7bd15,
fresh tarball clone, submodules at their gitlink commits (forge-std 620536fa, hashsigs-solidity
0b8a74bc, openzeppelin c64a1edb). Each part starts with `forge clean`. The commit SHA, submodule
pins, date and forge version are in the header of every log.
forge 1.7.1-dev (alpine_arm64 release build, commit 4072e487, sha256 matched the release digest).
Env for every part: BASE_RPC_URL=https://base-rpc.publicnode.com TQV_E2E=true FOUNDRY_FFI=true, flags -vv --ffi.
fuzz runs 1000, invariant runs 256 depth 50 (foundry.toml at that commit).

| Part | Log | Suites | Tests | Result |
|---|---|---|---|---|
| 1 | d1_1-invariants.txt | Invariants.t.sol (CellInvariantTest) | 1 | 1 passed, 256 runs, 12800 calls |
| 2 | d1_2-cell.txt | Cell.t.sol (CellTest) | 24 | 24 passed |
| 3 | d1_3-unit.txt | Binding, PayoutGas, SeedRegistry, Verifier, WorstCasePayout | 4+5+1+3+2 = 15 | 15 passed |
| 4 | d1_4-recover-gas.txt | Recover.t.sol, Gas.t.sol | 1+4 = 5 | 5 passed |
| 5 | d1_5-fork-e2e.txt | Fork.t.sol, E2EWasm.t.sol | 2+1 = 3 | 3 passed |

Total 48 tests in 11 suites, 48 passed, 0 failed, 0 skipped. `forge test --list` at this commit
lists exactly these 11 suites and 48 tests, so the parts cover every suite once.

Log filtering: compiler lint notes (forge-lint help blocks) were stripped. In parts 1-3 the filter
also dropped lines starting with "| ", which removed the data rows of the invariant selector table
in part 1 (its border lines remain). Parts 4-5 used the corrected filter. No PASS/FAIL or Suite
line was affected.
