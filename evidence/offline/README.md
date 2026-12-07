# Offline demo evidence

`demo_local_raw.txt` holds the complete raw output of `sh tools/demo.sh` (which runs `tools/demo-local.mjs` against a throwaway local anvil, chain id 31337, no fork), run twice in the build sandbox on 2026-12-07 from release commit `158416a` plus the then-uncommitted demo files, with anvil 1.10.1 and Node v22.23.5.

- RUN 1: normal sandbox network. 20/20 steps OK, exit code 0.
- RUN 2: inside `unshare -rn` (a new network namespace whose only interface is loopback, brought up with an ioctl). A check before the demo shows only `lo` and an outbound connect failing with `ENETUNREACH`. 20/20 steps OK, exit code 0.

RUN 2 shows the demo needs no network at run time in this sandbox. It says nothing about the one-time setup (Foundry, Node, `npm ci`), which needs internet, or about other machines. The demo uses the public BIP-39 test phrase on a local chain; no real assets are involved, and it does not change the experimental, unaudited status of the code. No Solidity compiler was used: the factory is created from the Base mainnet creation bytes in `evidence/deploy/broadcast_run-latest.json`.
