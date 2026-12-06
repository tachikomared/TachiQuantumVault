# D2 coverage: NOT MEASURED

Commit under test: round3 b020d9100fe0deeb46ef26287e75dc9d7bbbbe89 (fresh clone, submodules at gitlinks).
forge 1.7.1-dev (alpine build, commit 4072e487). Raw log: coverage_attempt_raw.txt.

Result: no coverage numbers. forge coverage cannot compile the test tree:

- run 1, default coverage (forge turns viaIR and the optimizer off): legacy codegen fails with
  "Stack too deep" at the `treeIndex, leafIndex, nodeHeight, parentLowIndex` tuple. That name occurs
  only in lib/hashsigs-solidity (contracts/FORSMinusC.sol, test/helpers/SHRINCSStatelessVectorSigner.sol,
  test/SHRINCSToyStatelessProfile.t.sol).
- run 2, --ir-minimum: viaIR without optimization fails with "Variable ... is 1 too deep in the stack"
  inside a function handling Signature[] arrays.
- run 3, --ir-minimum with every test file and script/ skipped: compiles (43 files), no tests to run.

So src/ alone builds for coverage; the failure enters with the test side. During diagnosis (not in the
raw log) every single test suite compiled alone with --ir-minimum hit the same error, which points at a
helper shared by all suites (test/utils/TQVTestLib.sol imports the hashsigs-solidity test signers).
Which exact function overflows was not pinned down.

The production build (via_ir + optimizer, runs 10000) is unaffected: D1 ran 48/48 on it.

Not tried, would change test code: building the signer helpers in a separate optimized compiler
profile and loading them with vm.deployCode, or splitting the overflowing helper function.
A per-path compilation_restrictions profile was tried once and still failed (not in the raw log).
Older branch-coverage figures (22/24 before Q1) predate A1/A2/Q1 and must not be quoted for round3.
