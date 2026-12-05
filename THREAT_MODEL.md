# Threat model (v0.1, experimental, unaudited)

## What is protected

Assets (ETH, ERC-20) held by a Cell can only leave it through `withdraw`, authorized by a valid stateful SHRINCS signature of the Cell's current key over a digest that binds chain id, Cell address, commitment, epoch, nonce, token, recipient, amount and deadline. The key itself can only change through `rotateKey` (stateful signature of the current key) or `recover` (stateless signature of the current bundle). A compromised wallet key, classical or quantum, gives no power over a Cell: no ECDSA key is ever consulted.

## What is not protected

- Base itself: sequencer, bridge, L1 consensus and their classical signatures.
- The tokens: their admin keys, upgradeability, blacklists and pauses.
- Liveness: a sequencer or relayer can refuse to include transactions.
- The client device: whoever holds the seed phrase controls the Cell.
- NFTs and any asset not reachable by a plain ETH send or ERC-20 `transfer`.

## Trust assumptions

1. **Verifier.** SHRINCS256sKeccak V4 at `0xF2f9…5567` and its sibling `0xe527…3864` are correct. They are immutable and their codehashes are pinned in our constructor. Fork-checked on 2026-12-04 (REPORT.md). The verifier adds only an op tag, hash suite and commitment to the message; it keeps no state, so replay and one-time-leaf protection are entirely ours.
2. **Base** executes the EVM faithfully and `block.chainid`/`block.timestamp` behave normally.
3. **The client** derives one key per chain and per factory, never signs two messages at the same leaf, and checks the derived commitment against the on-chain one before signing.

## The one-time-leaf risk

Each stateful leaf is a one-time signature. Two signatures by the same leaf over different messages leak enough to make forgery far cheaper (Oak findings #8, #23). How it is handled:

- **Contract:** a per-epoch bitmap rejects a used leaf. A valid signature that lands always burns its leaf, because after verification and the gas floor nothing can revert (failed payouts emit `WithdrawFailed` instead). Typed `pk`/`sig` parameters are re-encoded canonically, so the leaf we mark is the leaf the verifier checks. Leaf budget is capped at 256. Rotation and recovery bump the epoch and can never reinstall a tree id that the Cell ever held, in any role or budget (Oak #9).
- **Client:** must record `(commitment, epoch, leaf)` durably before signing; the on-chain bitmap is only a lower bound (a signed transaction that never landed is invisible on-chain but its signature may be public). With no local record, the safe path is `recover` to a fresh bundle.
- **Residual:** a signature broadcast but reverted *before* verification (e.g. expired, under-gassed) leaves the leaf unused on-chain while the signature is public. Resubmitting the same message is safe; signing a different message at that leaf is not.

## Other attacker capabilities considered

- Front-running `createCell`: harmless, all parameters are fixed by the commitment (the salt).
- Under-gassing a withdrawal to burn a leaf: below the 200k floor the whole call reverts and nothing is consumed (test U14). Above it, a recipient or token that needs more than the forwarded gas fails and the leaf is burned without payment; funds stay in the Cell. See QUESTIONS Q1.
- Reentrancy from recipients or tokens: blocked by a guard on all three actions (U13).
- Malicious tokens (reverting, false, no-return, return/revert bombs, non-contract): handled without reverting, at most 32 bytes of returndata read (U12).
- Envelope malleability: nothing is keyed on raw bytes.
- Recovery replay: each stateless tree authorizes at most one recovery because recovery always replaces it and registers it.
