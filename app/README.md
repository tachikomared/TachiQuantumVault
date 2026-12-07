# TachiQuantumVault offline page (v1)

> **Experimental, unaudited.** Only put in what you can afford to lose. The vault protects your funds against a compromised wallet key, not against a compromised chain, sequencer, bridge or token. Lose the phrase and you lose the funds. Signing two different messages with the same one-time leaf weakens the key.

## What it is

`app/dist/tachi-vault.html` is one self-contained HTML file. You download it and open it in your browser to use TachiQuantumVault on Base mainnet (chain 8453, factory `0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4`, see [../DEPLOYMENTS.md](../DEPLOYMENTS.md)). There is no website and no server. All code, styles and Quip Network's signer (WASM) are inside the file.

The page sends no request at all until you press **Go online / Refresh from chain**. After that it talks only to the JSON-RPC URL you set (default `https://mainnet.base.org`). That provider sees your IP address and your vault address, so paste your own RPC URL first if you prefer. Your phrase and keys are never sent anywhere.

## How far it has been tested

- Local chain: 18 Node tests and 38 browser checks against anvil with the exact mainnet bytecode (`app/evidence/`).
- Base mainnet: one run by the owner on 2026-12-07, creating a vault and withdrawing ETH from it; transactions in [../DEPLOYMENTS.md](../DEPLOYMENTS.md). ERC-20 withdrawal through the page has not been tried on mainnet yet.
- Browsers: Chrome only. Firefox and Safari are untested.

## Get it and verify it

1. Download `app/dist/tachi-vault.html` from the repository (on GitHub: open the file, then "Download raw file").
2. Check its SHA-256 against `app/dist/SHA256SUMS` (and the hash in the root README):
   - Linux: `sha256sum tachi-vault.html`
   - macOS: `shasum -a 256 tachi-vault.html`
   - Windows: `certutil -hashfile tachi-vault.html SHA256`

Current file: 588,622 bytes, sha256 `291f2a32be007a8a7e30acd533bbdd6d53017f97ae30dc9b9664101f4d94e301`.

## Open it

- Double-click the file. It works from `file://`.
- Browser wallet extensions usually do not connect to pages opened from a file. If you want to pay gas with one, serve the folder locally: run `python3 -m http.server` in the folder that holds the file, then open http://localhost:8000/tachi-vault.html.

## What it does (v1)

1. **Phrase:** creates a new 24-word BIP-39 phrase (with a write-down and confirm step) or imports one. By default the phrase lives only in the page's memory and is gone when you reload. You can opt in to keep it until you close the tab.
2. **Vault address:** derives your key on your device (derivation v2, budget 256) and computes your vault address offline. You can fund that address before the vault exists.
3. **Fund:** after you go online, shows whether the vault exists, its on-chain state, and its ETH and ERC-20 balances. $TACHI is pre-listed and shown only if it answers `symbol()`/`decimals()`. You can add other tokens by address.
4. **Create:** sends `createCell`.
5. **Withdraw:** sends ETH or an ERC-20, with a deadline, a signed minimum payout gas and a generous gas limit. Unused gas is refunded. The page decodes `Withdrawn` or `WithdrawFailed` from the receipt. A failed payout still uses up the signature.

To pay gas you can use a throwaway gas wallet the page makes and keeps in local storage (it has no power over the vault), a browser wallet, or copy the transaction and submit it from anywhere.

**Not in v1:** key rotation, recovery and NFTs. Rotation and recovery exist in the contracts and in `tools/sign.mjs`. Only budget-256 keys are supported. A vault whose key was installed with another budget shows a key mismatch, and the page refuses to sign.

## The leaf record: export it, import it

Every signature uses a one-time leaf. Before signing, the page records the leaf and the exact message in this browser's local storage and reads the record back. It never signs a different message with a recorded leaf. Re-signing the identical message (resubmitting) is allowed. The next leaf is 1 + the highest leaf recorded here or used on-chain. Leaf 255 is the last withdrawal; leaf 256 is kept for a key rotation.

To find the leaves already used on-chain, the page reads the Cell's used-leaf bitmap from storage (two requests) and confirms the answer with the contract's `isLeafUsed`. If that fails it falls back to asking `isLeafUsed` for every leaf, paced to stay under public RPC rate limits.

The record is only in this browser. **Export state** after each withdrawal and **Import state** on every other device or browser you sign with. The file holds no secrets. If the page sees a vault with on-chain activity but no local record, it warns you, asks for an explicit acknowledgement, and skips a margin of leaves (default 4). The clean fix in that case is a recovery to a fresh key with `tools/sign.mjs`.

Local storage on `file://` pages can be read by other local HTML files opened in the same browser. That is acceptable for the leaf record, which is public data. Keep only small amounts in the gas wallet.

## Rebuild from source

```bash
cd app
npm ci --ignore-scripts
node build.mjs          # writes dist/tachi-vault.html and prints its size and sha256
npm test                # Node tests (derivation vectors, reservations, anvil)
```

The build is deterministic. Two consecutive builds, and a build from a fresh `npm ci` in another directory, gave byte-identical output (`evidence/build_raw.txt`). A rebuild with the locked dependencies (`package-lock.json`) should reproduce the sha256 above. Browser end-to-end tests: `python3 -I test/e2e/e2e.py` (Playwright and Chrome, against a local anvil). Test output and screenshots are in `app/evidence/`.

## Licence and credit

AGPL-3.0-or-later. Signatures are made with Quip Network's SHRINCS signer (`@quip.network/hashsigs-wasm`, AGPL-3.0-or-later) and checked on-chain by Quip Network's verifier ([hashsigs-solidity](https://github.com/QuipNetwork/hashsigs-solidity)). Also bundled: viem, @noble/hashes, @noble/curves, @scure/bip39 (MIT).
