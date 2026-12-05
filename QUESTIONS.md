# Open questions for the owner

**Q1. Payout gas griefing above the floor.** RESOLVED 2026-12-04: owner chose option (b). Implemented as a spec change (signed `minPayoutGas`), see REPORT.md. Follow-up in Q9.

**Deviations (Q2-Q4) are NOT approved; they will be reviewed with the code.**

**Q2. Extra rejections beyond the spec.** `recover` also rejects a new bundle whose stateful tree id equals its own new stateless tree id (mirrors the `initialize` rule). `rotateDigest`/`recoverDigest` revert `BadKeyLength` for keys that are not 68 bytes. OK to keep? (Listed under Deviations in REPORT.md.)

**Q3. Event `nonce` field.** `Withdrawn`/`WithdrawFailed` emit the nonce that was *consumed* (the value signed), not the new nonce. Confirm.

**Q4. Factory error name.** The spec lists no error for "Cell already exists"; we added `CellAlreadyExists()` on the factory. Confirm.

**Q5. Licence of the interface file.** `src/interfaces/IShrincsVerifierV4.sol` is MIT (re-declared from the ABI, as in the reference); everything else AGPL-3.0-or-later. Whether ABI-mirroring an AGPL contract creates obligations was not assessed.

**Q6. Proposed key-derivation path (SPEC section 8).** Based on Quip's SDK HD scheme (`HMAC-SHA512("QUIP seed", masterSeed)`, hardened children):

```
m / 20814' / 0x7fffffff' / network' / account' / role' / index'
network = keccak256(abi.encode("TachiQuantumVault.v1", chainId, factory)) truncated to 31 bits
account = user-chosen Cell index (0 for the first Cell)
role    = 0 stateful, 1 stateless
index   = stateful: epoch - 1 (sequential rotations)  |  stateless: recoveryCount
seed32 for each half = leaf key of that path; bundle = stateful half from (role 0, epoch-1)
                       grafted with stateless half from (role 1, recoveryCount)
```

Because rotation keeps the stateless half and recovery replaces both, on-chain `(epoch, recoveryCount)` plus the phrase are enough to rebuild the current bundle **only if** every rotation used the next sequential stateful index and every recovery consumed the next stateful index too. Rule: stateful index = (number of installed stateful keys so far) = `epoch - 1`. That holds since every epoch bump installs exactly one new stateful tree. The client must check the derived commitment against `state()` before signing. Open: Quip's wasm `keygen(seed32, budget)` derives both halves from one seed; grafting needs two keygens and taking one half of each, which `deriveKeyPair` in the SDK does. Not yet exercised with the wasm signer.

**Q7. Budget 256 and leaf 255 rule.** SPEC says rotate when leaf 255 is used, keeping 256 for the rotation. The contract does not enforce ordering (leaves may be used in any order); the client must keep one leaf free. Confirm no on-chain reserve is wanted.

**Q8. Static analysis.** Slither 0.11.3 ran in round 2: 9 results, no high/medium, responses in REPORT.md. Aderyn not run. Should Aderyn also be required?

**Q9. minPayoutGas constants.** `MAX_PAYOUT_GAS = 5_000_000` and `PAYOUT_GAS_OVERHEAD = 100_000` are my picks. Measured margin over minPayoutGas at the smallest accepted gas limit is ~68-75k, so the overhead is conservative: it makes every withdrawal need a higher gas limit (~488k at the 200k floor). Lower it, keep it, or replace it with a tighter measured value? Also: should the client tooling pick minPayoutGas automatically (e.g. eth_estimateGas on the payout + margin)?

**Q10. Derivation scheme vs Quip SDK.** Round 2 exercised the Q6 path with the wasm signer (incl. a mixed bundle: stateful idx 1 + stateless idx 0, and the rebuild from (epoch-1, recoveryCount)), all passing on a Base fork. But the HMAC-SHA512 chain in `tools/sign.mjs derive` is SLIP-10-style written from the description, not checked against Quip SDK test vectors. Do you want it matched byte-for-byte to the SDK's `deriveKeyPair` before review?

**Q11. Review copy destination.** Which folder is "the owner's folder" for the independent-review copy? Not copied yet.
