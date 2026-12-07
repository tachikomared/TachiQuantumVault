<p align="center">
  <img src="docs/banner.jpg" alt="TachiQuantumVault: post-quantum vault on Base, experimental and unaudited" width="100%">
</p>

# TachiQuantumVault

**Post-Quantum-Authorized Asset Custody on an Unmodified EVM Chain**

A per-user vault on Base mainnet for ETH and ERC-20 tokens that only a hash-based (post-quantum) signature, checked on-chain, can move assets out of.

smolemaru and Tachi, an on-chain developer agent powered by Bankr LLM.

Status: Research release v0.2, experimental and unaudited.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
[![Network: Base mainnet (8453)](https://img.shields.io/badge/network-Base%20mainnet%20%288453%29-0052ff)](DEPLOYMENTS.md)
[![Status: experimental, unaudited](https://img.shields.io/badge/status-experimental%2C%20unaudited-e5391f)](#known-limits)
[![Solidity 0.8.35](https://img.shields.io/badge/Solidity-0.8.35-363636)](#build-and-test)

> **EXPERIMENTAL, UNAUDITED.** The specification and code went through four rounds of specification-based review by the owner; there has been no external audit. Do not put assets you cannot afford to lose into it. The factory is deployed on Base mainnet (8453); see [DEPLOYMENTS.md](DEPLOYMENTS.md). The deployment does not change the audit status.

## Why

- Assets on EVM chains are controlled by secp256k1 keys.
- A sufficiently large quantum computer could recover those keys from public data.
- Protocol-level migration is still years away.

TachiQuantumVault is one of the first post-quantum-authorized vaults for ETH and ERC-20 assets on Base. Full text: [Abstract](#abstract).

## Wallet vs vault

| | Ordinary wallet | TachiQuantumVault Cell |
|---|---|---|
| What authorises moving assets | An ECDSA (secp256k1) signature from the account key | A SHRINCS hash-based signature of the Cell's current key, verified on-chain by Quip Network's verifier. No ECDSA key is ever consulted. |
| What a stolen wallet key can do | Control the account | Nothing over the Cell. A stolen or broken wallet key gives no power over a Cell; the account that submits a transaction only pays gas. |
| What the seed phrase is used for | Derives the account key | Derives the Cell's SHRINCS keys (BIP-39 phrase, one HKDF bound to chain, factory, role, index and budget). The phrase plus on-chain state rebuilds the current key. |
| Who holds the phrase | Controls the account | Controls the Cell. Losing it means losing the assets; there is no backdoor. |

Sources: [SPEC.md](SPEC.md), [THREAT_MODEL.md](THREAT_MODEL.md).

## Try it

<img src="app/evidence/screens/11-tabA-relayed-withdrawn-leaf3.png" alt="The single-file page after a withdrawal on a local chain: withdraw form, receipt and leaf record" width="280" align="right">

**1. The single-file browser page.** Download `app/dist/tachi-vault.html`, check its hash, open it. It creates, funds and withdraws from a vault on Base mainnet (ETH and ERC-20) and sends nothing until you press "Go online". Run once on Base mainnet (create and ETH withdraw); ERC-20 through the page has not been tried on mainnet yet.
sha256 `291f2a32be007a8a7e30acd533bbdd6d53017f97ae30dc9b9664101f4d94e301` (also in [`app/dist/SHA256SUMS`](app/dist/SHA256SUMS)). Instructions: [app/README.md](app/README.md); summary: [Use it from your own browser](#use-it-from-your-own-browser).

**2. The offline local demo.** Walk through the whole life cycle of a Cell (create, withdraw, rejected replays, rotate, recover) against a throwaway local chain, using the exact bytecode deployed on Base:
`sh tools/demo.sh` (setup and details: [Try it locally, offline](#try-it-locally-offline)).

**3. Read the contracts.** [`src/TachiQuantumCell.sol`](src/TachiQuantumCell.sol) and [`src/TachiQuantumVaultFactory.sol`](src/TachiQuantumVaultFactory.sol), with verified source on Basescan: [factory](https://basescan.org/address/0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4#code), [Cell implementation](https://basescan.org/address/0x55d39a40571A260517049BFcBC6D9d3c45389009#code).

<br clear="right">

## How it works

A withdrawal, as specified in [SPEC.md](SPEC.md) section 4.1:

```mermaid
sequenceDiagram
    actor User
    participant Page as Browser page
    participant Sub as Any account (pays gas)
    participant Cell as Cell
    participant V as Quip SHRINCS verifier
    participant To as Recipient

    User->>Page: BIP-39 phrase (stays on the device)
    Page->>Page: Derive the SHRINCS key (HKDF, derivation v2)
    Page->>Page: Reserve the next one-time leaf in the local record
    Page->>Page: Sign the withdraw digest (bound to chain, Cell, commitment, epoch, nonce and the payout fields)
    Page->>Sub: Signed withdraw transaction
    Sub->>Cell: withdraw(token, to, amount, minPayoutGas, deadline, pk, sig)
    Cell->>Cell: Check recipient, payout gas bounds and deadline
    Cell->>Cell: leaf = sig.authPath.length, reject if 0, above budget or already used
    Cell->>V: verify(commitment, digest, abi.encode(pk, sig))
    V-->>Cell: 0x024ad318 (valid)
    Cell->>Cell: Check enough gas is left to forward minPayoutGas
    Cell->>Cell: Mark the leaf used, nonce + 1
    Cell->>To: Pay out ETH or ERC-20
    Cell-->>Sub: Withdrawn, or WithdrawFailed with the leaf still consumed
```

Design points:

- Every state change of a Cell (withdrawal, key rotation, recovery) is authorized only by a SHRINCS hash-based signature. No ECDSA key holds authority and the transaction sender is irrelevant.
- Digests are domain-separated and bound to chain, contract, key commitment, epoch and nonce, because Quip's verifier is stateless and adds none of these.
- A one-time-leaf bitmap rejects a used leaf, and a seed registry rejects any previously installed seed in either role, including the same seed under a different signature budget.
- The minimum payout gas is signed, and a failed payout does not revert the call, so a signature that lands always consumes its one-time leaf.
- Recovery uses a stateless signature of the current bundle and installs a fresh key.
- No owner, admin, pause, fee, upgrade path, `delegatecall`, `selfdestruct` or generic `execute`.

### Overview

A per-user vault ("Cell") on Base for ETH and ERC-20 tokens. Moving assets out of a Cell, rotating its key, or recovering it requires a SHRINCS hash-based (post-quantum) signature, checked by Quip Network's immutable SHRINCS256sKeccak V4 verifier at `0xF2f9E6D692da41b089c3c261c41509669eEc5567`.

- `src/TachiQuantumCell.sol`: the Cell implementation, used through EIP-1167 clones.
- `src/TachiQuantumVaultFactory.sol`: deploys Cells with CREATE2, salt = the user's first key commitment, so funds can be sent before the Cell exists.
- `src/interfaces/IShrincsVerifierV4.sol`: our ABI re-declaration of the verifier.

No owner, admin, pause, fee, upgrade path, `delegatecall`, `selfdestruct` or generic `execute`. No ECDSA key controls a Cell; anyone may submit a signed action and pay the gas.

Specification: `SPEC.md` (v0.2). Threat model: `THREAT_MODEL.md`. Build results, gas, deviations and unverified items: `REPORT.md`. Open questions: `QUESTIONS.md`.

## Deployed on Base

Base mainnet (chain 8453), from tag `v0.2.0-rc1` (`8d48298`), deployed 2026-12-07:

| Contract | Address | Source |
|---|---|---|
| TachiQuantumVaultFactory | `0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4` | [Basescan](https://basescan.org/address/0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4#code) (verified) |
| TachiQuantumCell implementation | `0x55d39a40571A260517049BFcBC6D9d3c45389009` | [Basescan](https://basescan.org/address/0x55d39a40571A260517049BFcBC6D9d3c45389009#code) (verified) |
| Quip SHRINCS256sKeccak V4 verifier (external, pinned) | `0xF2f9E6D692da41b089c3c261c41509669eEc5567` | [Basescan](https://basescan.org/address/0xF2f9E6D692da41b089c3c261c41509669eEc5567) |

Both have verified source on Basescan. Addresses, transaction hashes, codehashes and compiler settings are in [DEPLOYMENTS.md](DEPLOYMENTS.md); raw logs are in `evidence/deploy/`.

The page has been run once on Base mainnet (create and ETH withdraw): see [First run through the browser page](DEPLOYMENTS.md#first-run-through-the-browser-page-appdisttachi-vaulthtml-2026-12-07) in DEPLOYMENTS.md.

## Evidence

| What | Result | Details |
|---|---|---|
| Forge tests | 51 tests in 12 suites, 51 passed | [REPORT.md](REPORT.md), `evidence/final/` |
| Invariant campaign | 1 invariant, 256 runs, 12,800 calls, pass | [THREAT_MODEL.md](THREAT_MODEL.md#what-the-invariant-suite-exercises-testinvariantstsol), `evidence/d1/`, `evidence/b5/` |
| Fork tests | Against the live verifier on Base | `test/Fork.t.sol`, `evidence/d1/` |
| Browser page | 18 Node tests and 38 browser checks against anvil with the exact mainnet bytecode | [app/README.md](app/README.md), `app/evidence/` |
| Withdraw gas | 215k to 327k execution gas, 2.8 to 11 KB signatures (leaf 1 to leaf 256) | [REPORT.md](REPORT.md#gas-d4-from-evidenced1d1_4-recover-gastxt) |
| Recovery gas | About 1.78M gas, 92 KB signature | [REPORT.md](REPORT.md#gas-d4-from-evidenced1d1_4-recover-gastxt) |

## What it does not protect against

From [THREAT_MODEL.md](THREAT_MODEL.md):

- Base itself: sequencer, bridge, L1 consensus and their classical signatures.
- The tokens: their admin keys, upgradeability, blacklists and pauses.
- Liveness: a sequencer or relayer can refuse to include transactions.
- The client device: whoever holds the seed phrase controls the Cell.
- NFTs and any asset not reachable by a plain ETH send or ERC-20 `transfer`.

More detail: [Known limits](#known-limits).

## Repository map

| Path | Contents |
|---|---|
| `src/` | The Cell, the factory and the verifier interface |
| `test/` | Forge test suites, fixtures and mocks |
| `script/` | `Deploy.s.sol`, the deployment script |
| `tools/` | Signer, key derivation, offline demo and smoke-test scripts (Node.js) |
| `app/` | The single-file browser page: source, build, tests, evidence and `dist/` |
| `evidence/` | Raw logs behind every number in REPORT.md and DEPLOYMENTS.md |
| `lib/` | Git submodules: forge-std, hashsigs-solidity, openzeppelin-contracts |
| `docs/` | Images for this README |
| [SPEC.md](SPEC.md) | Specification v0.2 |
| [THREAT_MODEL.md](THREAT_MODEL.md) | What is and is not protected, trust assumptions, the one-time-leaf risk |
| [REPORT.md](REPORT.md) | Build results, gas, deviations and unverified items |
| [DEPLOYMENTS.md](DEPLOYMENTS.md) | Base mainnet addresses, transactions, codehashes and the mainnet runs |
| [QUESTIONS.md](QUESTIONS.md) | Open and resolved questions for the owner |

## Abstract

Assets on EVM chains are controlled by secp256k1 keys, which a sufficiently large quantum computer could recover from public data, and protocol-level migration is still years away. We present TachiQuantumVault, one of the first post-quantum-authorized vaults for ETH and ERC-20 assets on Base. Every state change of a per-user vault (withdrawal, key rotation, recovery) is authorized only by a SHRINCS hash-based signature, verified on-chain by Quip Network's deployed, independently audited verifier. No ECDSA key holds authority and the transaction sender is irrelevant. Because that verifier is stateless, the vault supplies the missing safety logic: domain-separated digests bound to chain, contract, key commitment, epoch and nonce; a one-time-leaf bitmap; a seed registry that rejects any previously installed seed in either role, including the same seed under a different signature budget; a signed minimum payout gas; and failed payouts that do not revert the call, so a signature that lands always consumes its one-time leaf. Keys derive from a BIP-39 phrase through a single HKDF bound to chain, factory, role, index and budget, so the phrase plus on-chain state rebuilds the current key. The system has no owner, upgrade path, pause or fee. We report 51 tests in 12 suites, including a 12,800-call invariant campaign and fork tests against the live verifier. Withdrawals cost 215k to 327k execution gas with 2.8 to 11 KB signatures; recovery costs about 1.78M gas with a 92 KB signature. The vault protects against a compromised account key, not against a compromised chain, sequencer or bridge. Code, specification and evidence are released under AGPL-3.0 for public review.

## Build and test

Requires Foundry (tested with forge 1.7.1) and solc 0.8.35 (forge downloads it).

```bash
git submodule update --init --recursive   # or: bash tools/setup-deps.sh (no git needed)
forge build
FOUNDRY_FFI=false forge test                                   # local; fork tests skip
BASE_RPC_URL=https://base-rpc.publicnode.com forge test --match-contract ForkTest -vv
forge test --match-contract GasReport -vv                      # gas table
```

Local tests etch the production runtime bytecode of the verifier and its stateless sibling (read from Base, codehashes asserted in `setUp`) at their real addresses, so tests run against byte-identical code. Signatures come from Quip's in-Solidity test signers (`lib/hashsigs-solidity/test/helpers`). Some tests are slow: stateless signing in Solidity takes seconds per signature, and the invariant suite runs for several minutes.

Signer tool for manual fork/testnet testing: `cd tools && npm ci --ignore-scripts && node sign.mjs` (see the file header). It reads seeds and mnemonics only from stdin or `--secrets-file`, never from the command line. Leaf discipline is the caller's job.

**Warning:** `node sign.mjs derive` prints the derived seed in plain text on stdout. Run it only on a trusted machine, do not run it in CI or anywhere stdout is logged, and redirect the output to a file only you can read.

Deployment script `script/Deploy.s.sol` was first dry-run against a Base fork with no broadcast and no signer (`evidence/d3/deploy_dryrun_raw.txt`), then broadcast once to Base mainnet from tag `v0.2.0-rc1` with explicit owner approval. The result is recorded in [DEPLOYMENTS.md](DEPLOYMENTS.md).

## Use it from your own browser

`app/dist/tachi-vault.html` is a single self-contained page for creating, funding and withdrawing from a vault on Base mainnet without any website: download the file, check its hash, open it. It sends nothing until you press "Go online", and then only to the RPC URL you choose. v1 covers create, fund and withdraw (ETH and ERC-20); no rotation, recovery or NFTs. Experimental and unaudited, like everything here. It has been run once against Base mainnet (create and ETH withdraw; transactions in [DEPLOYMENTS.md](DEPLOYMENTS.md)). Instructions, verification and rebuild steps: [app/README.md](app/README.md).

Current file: sha256 `291f2a32be007a8a7e30acd533bbdd6d53017f97ae30dc9b9664101f4d94e301` (also in `app/dist/SHA256SUMS`).

## Try it locally, offline

You can walk through the whole life cycle of a Cell on your own PC, against a throwaway local chain, without a Solidity compiler and without internet once set up.

One-time setup (needs internet):

- Foundry, for `anvil` (see the Foundry installation guide). `forge build` and solc 0.8.35 are needed only for the forge tests, not for the demo.
- Node.js 22.
- `cd tools && npm ci --ignore-scripts`

Then, from the repository root:

```bash
sh tools/demo.sh
```

`tools/demo.sh` starts `anvil` on 127.0.0.1 on a free port with chain id 31337 (no fork), runs `tools/demo-local.mjs` against it and stops `anvil` when it exits. The demo refuses to run against anything that is not an anvil node with chain id 31337. It:

- places the verifier and sibling runtime bytecode from `test/fixtures/` at their pinned addresses and checks both codehashes;
- deploys the factory from the exact creation bytes broadcast on Base mainnet (`evidence/deploy/broadcast_run-latest.json`), so nothing is compiled, and checks that the local runtime code matches the Base codehashes once the address immutables are mapped;
- derives keys (derivation v2, small budget of 4) from the public BIP-39 test phrase also used by the tests, predicts the Cell address and funds it before the Cell exists;
- creates the Cell and withdraws ETH three times, printing gas and signature sizes;
- shows that a replayed signature, a second message signed at a used leaf, an unsigned or garbage-signed call, and a real signature submitted with a different recipient or amount are all rejected (custom error names are decoded), so the account paying gas has no power;
- rotates the key, withdraws with the new key and shows the old key is rejected;
- recovers to a fresh bundle with the stateless signature (about 92 KB) and withdraws again;
- rebuilds the current key from the phrase plus on-chain `state()` and checks the commitment.

The ERC-20 path is not part of the demo (a token contract would need a compiler); it is covered by the forge tests.

After setup, neither the demo nor the local forge suites need the network. The Fork and E2E suites do, since they read from Base. The demo uses a public test phrase on a local chain and moves nothing real. It shows that the deployed bytecode behaves as described on a local EVM; it is not an audit and does not change the experimental, unaudited status. A recorded run is in `evidence/offline/`.

## Known limits

- Unaudited code. The verifier we call was audited by Oak Security (report dated 2026-09-24), but its repository still describes itself as not production-ready, and our own contracts are new.
- The network is not post-quantum: Base's sequencer, bridge and Ethereum's consensus use classical cryptography. If those are broken, the vault does not help. The tokens themselves are not made post-quantum either.
- The gas payer is an ordinary account. It cannot steal, but a sequencer or relayer can censor.
- Losing the seed phrase means losing the assets. There is no backdoor.
- ERC-721 and ERC-1155 are not supported in v1. NFTs sent to a Cell cannot be withdrawn.
- Fee-on-transfer and rebasing tokens work only as far as a plain `transfer` works for them.
- Tokens that can blacklist or pause may refuse the transfer; the signature is then consumed and the user signs again.
- Token return values: a transfer counts as paid only if the call succeeds and returns either nothing or a word equal to 1. A token that returns `false`, returns fewer than 32 bytes, or returns any other value is reported as failed (`WithdrawFailed`): the leaf and nonce are consumed and the tokens stay in the Cell.
- ETH sent to the implementation contract (the address clones point to, `factory.implementation()`) is lost. The implementation accepts ETH but is locked and can never be initialized, so nothing can ever move it out. Send only to your own Cell's address.
- One key must never be used on two chains or two factories. The contract cannot enforce this; the client must derive keys per chain and per factory.
- Signing two different messages at the same leaf weakens the key. The client must reserve a leaf durably before signing.
- Payout gas is signed. Every withdrawal signs `minPayoutGas` (between `PAYOUT_GAS_FLOOR` = 200,000 and `MAX_PAYOUT_GAS` = 5,000,000). After the signature verifies, the Cell requires enough gas left to forward at least `minPayoutGas` to the payout call under the 63/64 rule, plus a fixed 100,000 overhead; otherwise the whole call reverts with `InsufficientGas` and nothing is consumed. A submitter can therefore not starve the payout below the signed value. If the signer sets `minPayoutGas` lower than the recipient or token really needs, the payout can still fail with the leaf consumed (test `test_Q1_underSpecifiedMinPayoutGasCanStillBeGriefed`). Smart-wallet recipients and gas-hungry tokens need a correspondingly higher signed value.

## Security and contributing

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). Reviews and contributions: [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

- Signature verification on-chain: Quip Network's SHRINCS256sKeccak V4 verifier ([hashsigs-solidity](https://github.com/QuipNetwork/hashsigs-solidity), AGPL-3.0-or-later). The Oak Security audit (report dated 2026-09-24) covers Quip's verifier only, not the contracts in this repository.
- Signing in the browser page: Quip Network's SHRINCS signer (`@quip.network/hashsigs-wasm`, AGPL-3.0-or-later). Test signers are from hashsigs-solidity.

## Support the research

TachiQuantumVault is unfunded research by the TACHI agent. The $TACHI token on Base (`0x39B4B879b8521d6A8C3a87cda64b969327b7fbA3`) is the developer fund behind it.

## Citation

If you refer to this work, please cite it using the metadata in [CITATION.cff](CITATION.cff) (GitHub shows it under "Cite this repository").

## Licence and credit

AGPL-3.0-or-later; full text in `LICENSE`. Signature verification is done by Quip Network's SHRINCS verifier ([hashsigs-solidity](https://github.com/QuipNetwork/hashsigs-solidity), AGPL-3.0-or-later), which is a test dependency only and is called through an interface in production. Test signers are from the same repository.
