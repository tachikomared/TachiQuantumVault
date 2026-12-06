# Questions for the owner

Status 2026-12-06: Q1-Q10 resolved.

**Q1. Payout gas griefing above the floor.** RESOLVED 2026-12-04: owner chose option (b). Implemented as a spec change (signed `minPayoutGas`), see REPORT.md. Follow-up in Q9.

**Q2. Extra rejections beyond the spec.** RESOLVED 2026-12-05: owner approved both extra rejections; in SPEC v0.2. Original question: `recover` also rejects a new bundle whose stateful tree id equals its own new stateless tree id (mirrors the `initialize` rule). `rotateDigest`/`recoverDigest` revert `BadKeyLength` for keys that are not 68 bytes. OK to keep? (Listed under Deviations in REPORT.md.)

**Q3. Event `nonce` field.** RESOLVED 2026-12-05: owner approved; events carry the consumed nonce; in SPEC v0.2. Original question: `Withdrawn`/`WithdrawFailed` emit the nonce that was *consumed* (the value signed), not the new nonce. Confirm.

**Q4. Factory error name.** RESOLVED 2026-12-05: owner approved `CellAlreadyExists`; in SPEC v0.2. Original question: The spec lists no error for "Cell already exists"; we added `CellAlreadyExists()` on the factory. Confirm.

**Q5. Licence of the interface file.** RESOLVED 2026-12-05: owner decided the interface file is AGPL-3.0-or-later; done in 42d5972. Original question: `src/interfaces/IShrincsVerifierV4.sol` is MIT (re-declared from the ABI, as in the reference); everything else AGPL-3.0-or-later. Whether ABI-mirroring an AGPL contract creates obligations was not assessed.

**Q6. Proposed key-derivation path (SPEC section 8).** RESOLVED 2026-12-05: superseded. The owner chose not to match Quip's path (Q10); derivation v2 (BIP-39 + one HKDF-SHA512, round 3 C2) replaces this proposal, with vectors in tools/vectors/derive-v2.json. Original question: Based on Quip's SDK HD scheme (`HMAC-SHA512("QUIP seed", masterSeed)`, hardened children):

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

**Q7. Budget 256 and leaf 255 rule.** RESOLVED 2026-12-05: owner decided no on-chain reserve; keeping a leaf free stays a client rule. Original question: SPEC says rotate when leaf 255 is used, keeping 256 for the rotation. The contract does not enforce ordering (leaves may be used in any order); the client must keep one leaf free. Confirm no on-chain reserve is wanted.

**Q8. Static analysis.** RESOLVED 2026-12-05: owner made Aderyn optional (not run). 2026-12-06: review accepted all 9 Slither findings as harmless. Original question: Slither 0.11.3 ran in round 2: 9 results, no high/medium, responses in REPORT.md. Aderyn not run. Should Aderyn also be required?

**Q9. minPayoutGas constants.** RESOLVED 2026-12-05: owner kept PAYOUT_GAS_OVERHEAD = 100_000 and MAX_PAYOUT_GAS = 5_000_000. Original question: `MAX_PAYOUT_GAS = 5_000_000` and `PAYOUT_GAS_OVERHEAD = 100_000` are my picks. Measured margin over minPayoutGas at the smallest accepted gas limit is ~68-75k, so the overhead is conservative: it makes every withdrawal need a higher gas limit (~488k at the 200k floor). Lower it, keep it, or replace it with a tighter measured value? Also: should the client tooling pick minPayoutGas automatically (e.g. eth_estimateGas on the payout + margin)?

**Q10. Derivation scheme vs Quip SDK.** RESOLVED 2026-12-05: owner decided not to match Quip's SDK path; own scheme derivation v2 instead (round 3 C2). Original question: Round 2 exercised the Q6 path with the wasm signer (incl. a mixed bundle: stateful idx 1 + stateless idx 0, and the rebuild from (epoch-1, recoveryCount)), all passing on a Base fork. But the HMAC-SHA512 chain in `tools/sign.mjs derive` is SLIP-10-style written from the description, not checked against Quip SDK test vectors. Do you want it matched byte-for-byte to the SDK's `deriveKeyPair` before review?

**Q11. Review copy destination.** Which folder is "the owner's folder" for the independent-review copy? Not copied yet.
