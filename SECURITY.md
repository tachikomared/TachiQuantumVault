# Security policy

TachiQuantumVault is a research release (v0.2). It is experimental and unaudited: the specification and code went through four rounds of specification-based review by the owner, and there has been no external audit. Do not put assets you cannot afford to lose into it. The Oak Security audit mentioned in the README covers Quip Network's verifier only, not the contracts or the page in this repository.

## Scope

- The contracts in `src/`: `TachiQuantumCell.sol`, `TachiQuantumVaultFactory.sol` and the verifier interface, including the deployed instances listed in [DEPLOYMENTS.md](DEPLOYMENTS.md).
- The single-file browser page in `app/` (source in `app/src`, build output `app/dist/tachi-vault.html`).
- Key derivation (derivation v2: BIP-39 phrase and HKDF), as implemented in `tools/` and in the page, and the leaf bookkeeping that prevents signing two messages at one leaf.

Out of scope: Base itself (sequencer, bridge, L1 consensus), the tokens held in a Cell, and Quip Network's verifier and signer. Findings in the verifier or signer belong upstream at [hashsigs-solidity](https://github.com/QuipNetwork/hashsigs-solidity). See [THREAT_MODEL.md](THREAT_MODEL.md) for what the design does and does not claim to protect.

## How to report

- **Sensitive findings** (anything that could let someone move, lock or burn assets in a deployed Cell, or leak key material): use GitHub private vulnerability reporting on this repository (Security tab, "Report a vulnerability"). Please do not open a public issue for these.
- **Non-sensitive findings** (specification mismatches, documentation errors, test gaps, hardening ideas): open an issue using the "Review finding" template.

Please include the affected file and commit, the steps or a test that reproduces the problem, and the impact you expect.

## What to expect

This is unfunded research. There is no bug bounty and no guaranteed response time. Reports are read and answered on a best-effort basis. The deployed contracts have no owner, upgrade path or pause, so a confirmed contract issue cannot be patched in place: the response would be a public advisory and, if needed, a new deployment.
