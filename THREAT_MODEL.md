# Threat model (v0.2, experimental, unaudited)

## What is protected

Assets (ETH, ERC-20) held by a Cell can only leave it through `withdraw`, authorized by a valid stateful SHRINCS signature of the Cell's current key over a digest that binds chain id, Cell address, commitment, epoch, nonce, token, recipient, amount, `minPayoutGas` and deadline. The key itself can only change through `rotateKey` (stateful signature of the current key) or `recover` (stateless signature of the current bundle). A compromised wallet key, classical or quantum, gives no power over a Cell: no ECDSA key is ever consulted.

## What is not protected

- Base itself: sequencer, bridge, L1 consensus and their classical signatures.
- The tokens: their admin keys, upgradeability, blacklists and pauses.
- Liveness: a sequencer or relayer can refuse to include transactions.
- The client device: whoever holds the seed phrase controls the Cell.
- NFTs and any asset not reachable by a plain ETH send or ERC-20 `transfer`.

## Trust assumptions

1. **Verifier.** SHRINCS256sKeccak V4 at `0xF2f9…5567` and its sibling `0xe527…3864` are correct. They are immutable. The Cell constructor checks the verifier's code, codehash and `PROFILE_TAG`, and the sibling's address and codehash; a mismatch reverts (`BadVerifier`, `BadSibling`, tests in `Cell.t.sol` and `Sibling.t.sol`). Fork tests run against the live contracts (`evidence/d1/d1_5-fork-e2e.txt`). The verifier adds only an op tag, hash suite and commitment to the message; it keeps no state, so replay and one-time-leaf protection are entirely ours.
2. **Base** executes the EVM faithfully and `block.chainid`/`block.timestamp` behave normally.
3. **The client** derives one key per chain and per factory, never signs two messages at the same leaf, and checks the derived commitment against the on-chain one before signing.

## The one-time-leaf risk

Each stateful leaf is a one-time signature. Two signatures by the same leaf over different messages leak enough to make forgery far cheaper (Oak findings #8, #23). How it is handled:

- **Contract:** a per-epoch bitmap rejects a used leaf. After a valid signature and the payout gas check, a failed payout does not revert: it emits `WithdrawFailed` and the leaf and nonce stay consumed. Test B4 (`WorstCasePayout.t.sol`) checks, for gas limits around the smallest accepted one, that a withdrawal either completes or reverts as a whole with nothing consumed, for a recipient that burns all forwarded gas and for ETH to a new account, at the first leaf of a bitmap word. This is tested for those cases, not proven for every possible recipient. Typed `pk`/`sig` parameters are re-encoded canonically, so the leaf we mark is the leaf the verifier checks. Leaf budget is capped at 256. Rotation and recovery bump the epoch. A seed registry rejects (`SeedAlreadySeen`) any new stateful key whose `statefulPkSeed` was ever installed in the Cell, and any new stateless half whose `pkSeed` was ever installed, in either role (Oak #9). This catches the same seed with a different budget, which gives a different root. Tested with real keygen at budgets 16 and 32 (`SeedRegistry.t.sol`) and in the invariant suite, which re-offers every installed seed with other roots and budgets.
- **Client:** must record `(commitment, epoch, leaf)` durably before signing; the on-chain bitmap is only a lower bound (a signed transaction that never landed is invisible on-chain but its signature may be public). With no local record, the safe path is `recover` to a fresh bundle.
- **Residual:** a signature broadcast but reverted *before* verification (e.g. expired, under-gassed) leaves the leaf unused on-chain while the signature is public. Resubmitting the same message is safe; signing a different message at that leaf is not.

## Other attacker capabilities considered

- Front-running `createCell`: harmless, all parameters are fixed by the commitment (the salt).
- Under-gassing a withdrawal to burn a leaf: the signer signs `minPayoutGas`; if less than that can be forwarded to the payout (63/64 rule plus a 100k overhead), the call reverts with `InsufficientGas` and nothing is consumed (tests U14 and `PayoutGas.t.sol`). Residual: a `minPayoutGas` signed too low for the recipient or token still lets a submitter make the payout fail with the leaf consumed; funds stay in the Cell.
- Reentrancy from recipients or tokens: blocked by a guard on all three actions (U13).
- Malicious or non-standard tokens (reverting, returning `false`, short or other non-standard return data, return/revert bombs, non-contract): reported as a failed payout (`WithdrawFailed`) without reverting; at most 32 bytes of returndata read (U12). Tokens that return nothing are treated as paid.
- ETH sent to the implementation address is lost: the implementation accepts ETH but is locked forever. Not an attack, a user error the contract cannot prevent.
- Envelope malleability: nothing is keyed on raw bytes.
- Recovery replay: each stateless tree authorizes at most one recovery because recovery always replaces it and registers it.
