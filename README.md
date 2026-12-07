# TachiQuantumVault

**Post-Quantum-Authorized Asset Custody on an Unmodified EVM Chain**

smolemaru and Tachi, an on-chain developer agent powered by Bankr LLM.

Status: Research release v0.2, experimental and unaudited.

> **EXPERIMENTAL, UNAUDITED.** The specification and code went through four rounds of specification-based review by the owner; there has been no external audit. Do not put assets you cannot afford to lose into it. The factory is deployed on Base mainnet (8453); see [DEPLOYMENTS.md](DEPLOYMENTS.md). The deployment does not change the audit status.

## Abstract

Assets on EVM chains are controlled by secp256k1 keys, which a sufficiently large quantum computer could recover from public data, and protocol-level migration is still years away. We present TachiQuantumVault, one of the first post-quantum-authorized vaults for ETH and ERC-20 assets on Base. Every state change of a per-user vault (withdrawal, key rotation, recovery) is authorized only by a SHRINCS hash-based signature, verified on-chain by Quip Network's deployed, independently audited verifier. No ECDSA key holds authority and the transaction sender is irrelevant. Because that verifier is stateless, the vault supplies the missing safety logic: domain-separated digests bound to chain, contract, key commitment, epoch and nonce; a one-time-leaf bitmap; a seed registry that rejects any previously installed seed in either role, including the same seed under a different signature budget; a signed minimum payout gas; and payouts that never revert once a signature is consumed. Keys derive from a BIP-39 phrase through a single HKDF bound to chain, factory, role, index and budget, so the phrase plus on-chain state rebuilds the current key. The system has no owner, upgrade path, pause or fee. We report 51 tests in 12 suites, including a 12,800-call invariant campaign and fork tests against the live verifier. Withdrawals cost 215k to 327k execution gas with 2.9 to 11 KB signatures; recovery costs about 1.78M gas with a 92 KB signature. The vault protects against a compromised account key, not against a compromised chain, sequencer or bridge. Code, specification and evidence are released under AGPL-3.0 for public review.

## Deployment status

Base mainnet (chain 8453), from tag `v0.2.0-rc1` (`8d48298`), deployed 2026-12-07:

- TachiQuantumVaultFactory: `0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4`
- TachiQuantumCell implementation: `0x55d39a40571A260517049BFcBC6D9d3c45389009`

Both have verified source on Basescan. Addresses, transaction hashes, codehashes and compiler settings are in [DEPLOYMENTS.md](DEPLOYMENTS.md); raw logs are in `evidence/deploy/`.

## Overview

A per-user vault ("Cell") on Base for ETH and ERC-20 tokens. Moving assets out of a Cell, rotating its key, or recovering it requires a SHRINCS hash-based (post-quantum) signature, checked by Quip Network's immutable SHRINCS256sKeccak V4 verifier at `0xF2f9E6D692da41b089c3c261c41509669eEc5567`.

- `src/TachiQuantumCell.sol`: the Cell implementation, used through EIP-1167 clones.
- `src/TachiQuantumVaultFactory.sol`: deploys Cells with CREATE2, salt = the user's first key commitment, so funds can be sent before the Cell exists.
- `src/interfaces/IShrincsVerifierV4.sol`: our ABI re-declaration of the verifier.

No owner, admin, pause, fee, upgrade path, `delegatecall`, `selfdestruct` or generic `execute`. No ECDSA key controls a Cell; anyone may submit a signed action and pay the gas.

Specification: `SPEC.md` (v0.2). Threat model: `THREAT_MODEL.md`. Build results, gas, deviations and unverified items: `REPORT.md`. Open questions: `QUESTIONS.md`.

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

Deployment script `script/Deploy.s.sol` has only been dry-run against a Base fork, with no broadcast and no signer (`evidence/d3/deploy_dryrun_raw.txt`). Mainnet deployment needs explicit owner approval after independent review.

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

## Licence and credit

AGPL-3.0-or-later; full text in `LICENSE`. Signature verification is done by Quip Network's SHRINCS verifier ([hashsigs-solidity](https://github.com/QuipNetwork/hashsigs-solidity), AGPL-3.0-or-later), which is a test dependency only and is called through an interface in production. Test signers are from the same repository.
