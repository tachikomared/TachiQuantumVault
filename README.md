# TachiQuantumVault

> **EXPERIMENTAL, UNAUDITED.** This code has not been reviewed by anyone independent. Do not put assets you cannot afford to lose into it. It is not deployed to any mainnet.

A per-user vault ("Cell") on Base for ETH and ERC-20 tokens. Moving assets out of a Cell, rotating its key, or recovering it requires a SHRINCS hash-based (post-quantum) signature, checked by Quip Network's immutable SHRINCS256sKeccak V4 verifier at `0xF2f9E6D692da41b089c3c261c41509669eEc5567`.

- `src/TachiQuantumCell.sol`: the Cell implementation, used through EIP-1167 clones.
- `src/TachiQuantumVaultFactory.sol`: deploys Cells with CREATE2, salt = the user's first key commitment, so funds can be sent before the Cell exists.
- `src/interfaces/IShrincsVerifierV4.sol`: our ABI re-declaration of the verifier.

No owner, admin, pause, fee, upgrade path, `delegatecall`, `selfdestruct` or generic `execute`. No ECDSA key controls a Cell; anyone may submit a signed action and pay the gas.

Specification: `SPEC.md` (in the parent `vault/` folder). Threat model: `THREAT_MODEL.md`. Build results, gas, deviations and unverified items: `REPORT.md`. Open questions: `QUESTIONS.md`.

## Build and test

Requires Foundry (tested with forge 1.7.1) and solc 0.8.35 (forge downloads it).

```bash
git submodule update --init --recursive   # or: bash tools/setup-deps.sh (no git needed)
forge build
FOUNDRY_FFI=false forge test                                   # local; fork tests skip
BASE_RPC_URL=https://base-rpc.publicnode.com forge test --match-contract ForkTest -vv
forge test --match-contract GasReport -vv                      # gas table
```

Local tests etch the production runtime bytecode of the verifier and its stateless sibling (read from Base, codehashes asserted in `setUp`) at their real addresses, so tests run against byte-identical code. Signatures come from Quip's in-Solidity test signers (`lib/hashsigs-solidity/test/helpers`). Some tests are slow (stateless signing in Solidity takes about 15 s).

Signer tool for manual fork/testnet testing: `cd tools && npm install && node sign.mjs` (see the file header). Leaf discipline is the caller's job.

Deployment script `script/Deploy.s.sol` is written and **has not been executed**. Mainnet deployment needs explicit owner approval after independent review.

## Known limits

- Unaudited code. The verifier we call was audited by Oak Security (report dated 2026-09-24), but its repository still describes itself as not production-ready, and our own contracts are new.
- The network is not post-quantum: Base's sequencer, bridge and Ethereum's consensus use classical cryptography. If those are broken, the vault does not help. The tokens themselves are not made post-quantum either.
- The gas payer is an ordinary account. It cannot steal, but a sequencer or relayer can censor.
- Losing the seed phrase means losing the assets. There is no backdoor.
- ERC-721 and ERC-1155 are not supported in v1. NFTs sent to a Cell cannot be withdrawn.
- Fee-on-transfer and rebasing tokens work only as far as a plain `transfer` works for them.
- Tokens that can blacklist or pause may refuse the transfer; the signature is then consumed and the user signs again.
- One key must never be used on two chains or two factories. The contract cannot enforce this; the client must derive keys per chain and per factory.
- Signing two different messages at the same leaf weakens the key. The client must reserve a leaf durably before signing.
- A withdrawal's payout gets roughly the remaining gas after verification; a submitter can choose gas so that a recipient or token needing more than about 200k gas fails, which burns the leaf without paying (see `QUESTIONS.md` Q1).

## Licence and credit

AGPL-3.0-or-later. Signature verification is done by Quip Network's SHRINCS verifier ([hashsigs-solidity](https://github.com/QuipNetwork/hashsigs-solidity), AGPL-3.0-or-later), which is a test dependency only and is called through an interface in production. Test signers are from the same repository.
