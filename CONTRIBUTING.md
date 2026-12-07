# Contributing

TachiQuantumVault is an experimental, unaudited research release. Careful review is the most useful contribution.

## Build and test

Contracts (Foundry, forge 1.7.1, solc 0.8.35):

```bash
git submodule update --init --recursive   # or: bash tools/setup-deps.sh
forge build
FOUNDRY_FFI=false forge test
BASE_RPC_URL=https://base-rpc.publicnode.com forge test --match-contract ForkTest -vv
```

Browser page (Node.js):

```bash
cd app
npm ci --ignore-scripts
node build.mjs
npm test
```

Offline demo: `sh tools/demo.sh` after `cd tools && npm ci --ignore-scripts`. Details are in [README.md](README.md#build-and-test) and [app/README.md](app/README.md).

## Most useful reviews

- The contracts in `src/` checked against [SPEC.md](SPEC.md): digest binding, one-time-leaf bitmap, seed registry, payout gas check, payout failure handling.
- The trust assumptions and residual risks in [THREAT_MODEL.md](THREAT_MODEL.md): anything missing or overstated.
- Key derivation and leaf bookkeeping in `tools/` and `app/`: any path that could sign two different messages at the same leaf.
- Numbers in [REPORT.md](REPORT.md) and [DEPLOYMENTS.md](DEPLOYMENTS.md) that do not match their raw files in `evidence/`.

Security-sensitive findings go through [SECURITY.md](SECURITY.md), not public issues.

## Pull requests

Keep changes small and explain the reason. Include a test for behaviour changes. Do not describe the code as audited or as more than experimental.

## Licence

The project is licensed under AGPL-3.0-or-later ([LICENSE](LICENSE)). By contributing you agree that your contribution is released under the same licence.
