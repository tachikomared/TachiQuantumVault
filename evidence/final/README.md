# Round 3 final run, in parts

All parts ran on the same tree: branch round3 head 2e3cd0bcb2b69099a76caabb0ff060922d676876,
fresh tarball clone, submodules at their gitlink commits (forge-std 620536fa, hashsigs-solidity
0b8a74bc, openzeppelin c64a1edb). The commit SHA and submodule pins are in the header of every log.
Each part: `npm ci --ignore-scripts` from the committed tools/package-lock.json (with `npm ls`
output), then `forge clean`, then `forge test -vv --ffi --match-path <suites>`.
forge 1.7.1-dev (alpine_arm64 release build, commit 4072e487, sha256 matched the release digest).
Env: BASE_RPC_URL=https://base-rpc.publicnode.com TQV_E2E=true FOUNDRY_FFI=true.
fuzz runs 1000, invariant runs 256 depth 50 (foundry.toml at that commit). Logs are unfiltered.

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

Total 51 tests in 12 suites: 51 passed, 0 failed, 0 skipped. `forge test --list` at this commit
lists exactly these 12 suites and 51 tests, so the parts cover every suite once.
