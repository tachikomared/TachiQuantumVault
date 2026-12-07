// SPDX-License-Identifier: AGPL-3.0-or-later
// anvil.test.mjs: the page's modules against a local anvil (no network beyond 127.0.0.1).
// Public BIP-39 test phrase only.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { loadHashSigs } from "@quip.network/hashsigs-wasm/256s-keccak";
import { startAnvil, deployLocal, fund, rpcCall } from "./anvil-env.mjs";
import { makeRpc } from "../src/rpc.js";
import { predictCell } from "../src/celladdr.js";
import { bip39Seed, bundleSeeds } from "../src/derive.js";
import { makeSigner } from "../src/signer-core.js";
import { createStore } from "../src/reservations.js";
import { ZERO, withdrawDigest, decodeWithdrawReceipt, errorName } from "../src/abi.js";
import { checkDeployment, readCell, nextLeaf, prepareWithdraw, signWithdraw, createCellTx, cellAddress } from "../src/vault.js";
import { createGasWallet, sendWithGasWallet } from "../src/wallet.js";
import { revertDataOf } from "../src/rpc.js";
import { hexToBytes, bytesToHex } from "../src/bytes.js";

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
class MemStorage { constructor() { this.m = new Map(); } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }

let A, D, rpc, cfg, signer, key, cell, store, gw;
const recipient = "0x000000000000000000000000000000000000dEaD";

before(async () => {
  A = await startAnvil();
  D = await deployLocal(A.rpc);
  rpc = makeRpc(A.rpc);
  cfg = { chainId: 31337, factory: D.factory, impl: D.impl };
  const hs = await loadHashSigs();
  signer = makeSigner(hs);
  const wrapped = { sign: async (digest, leaf, c) => signer.signAtLeaf(hexToBytes(digest), leaf, c) };
  const s = bundleSeeds(bip39Seed(PHRASE), cfg.chainId, cfg.factory, 1n, 0n);
  key = signer.keygen(s.statefulSeed, s.statelessSeed, 256);
  key.wrapped = wrapped;
  cell = cellAddress(cfg, key.commitment);
  store = createStore(new MemStorage());
  console.log(`# anvil ${A.rpc}, factory ${D.factory}, impl ${D.impl}`);
});
after(() => A && A.stop());

async function mine(hash) {
  const r = await rpc.waitReceipt(hash, { ms: 100 });
  return r;
}

test("offline Cell address equals factory.predictCell for the real key and for random commitments", async () => {
  assert.equal(await rpc.read(cfg.factory, "predictCell", [key.commitment]), cell);
  for (let i = 0; i < 5; i++) {
    const c = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    assert.equal(await rpc.read(cfg.factory, "predictCell", [c]), predictCell(cfg.factory, cfg.impl, c));
  }
  assert.deepEqual(await checkDeployment(rpc, cfg, key.commitment, cell), []);
  const wrong = await checkDeployment(rpc, { ...cfg, chainId: 8453 }, key.commitment, cell);
  assert.match(wrong[0], /chain 31337/);
  console.log(`# predicted Cell ${cell}`);
});

test("fund before creation, create with the gas wallet, two withdrawals with reservations, refusals", async () => {
  await fund(A.rpc, D.dev, cell, "0xde0b6b3a7640000"); // 1 ETH
  let v = await readCell(rpc, cell);
  assert.equal(v.exists, false); assert.equal(v.balance, 10n ** 18n);

  gw = createGasWallet(new MemStorage());
  await fund(A.rpc, D.dev, gw.address, "0x2386f26fc10000"); // 0.01 ETH
  const cr = await mine(await sendWithGasWallet(rpc, cfg.chainId, gw, createCellTx(cfg, key)));
  assert.equal(cr.status, "0x1");
  console.log(`# createCell gasUsed ${BigInt(cr.gasUsed)}`);
  v = await readCell(rpc, cell);
  assert.equal(v.exists, true); assert.equal(v.state.epoch, 1n); assert.equal(v.state.nonce, 0n); assert.equal(v.state.maxSignatures, 256);
  assert.equal(v.state.commitment, key.commitment);

  const blk = await rpc.block();
  const deadline = BigInt(blk.timestamp) + 3600n;
  for (const n of [1, 2]) {
    v = await readCell(rpc, cell);
    const nl = await nextLeaf({ rpc, store, cfg, cell, state: v.state });
    assert.equal(nl.leaf, n);
    const prep = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: key.commitment, state: v.state, leaf: nl.leaf,
      token: ZERO, to: recipient, amount: 10n ** 17n, minPayoutGas: 200000, deadline });
    // local digest == on-chain withdrawDigest (checked inside prepare as well)
    assert.equal(prep.digest, withdrawDigest({ chainId: 31337, cell, commitment: v.state.commitment, epoch: v.state.epoch, nonce: v.state.nonce,
      token: ZERO, to: recipient, amount: 10n ** 17n, minPayoutGas: 200000, deadline }));
    const s = await signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep });
    assert.equal(s.resubmission, false);
    const r = await mine(await sendWithGasWallet(rpc, cfg.chainId, gw, s.tx));
    const d = decodeWithdrawReceipt(r, cell);
    assert.equal(d.status, "success"); assert.equal(d.events[0].name, "Withdrawn"); assert.equal(d.events[0].leaf, n);
    console.log(`# withdraw leaf ${n}: gas limit ${s.tx.gas}, gasUsed ${BigInt(r.gasUsed)}, envelope ${s.envelopeBytes} bytes`);
  }
  assert.equal(await rpc.balance(recipient), 2n * 10n ** 17n);

  v = await readCell(rpc, cell);
  const nl = await nextLeaf({ rpc, store, cfg, cell, state: v.state });
  assert.equal(nl.leaf, 3); assert.deepEqual(nl.usedOnchain, [1, 2]);

  // A stale preparation at used leaf 2 with a different message must be refused before signing.
  const stale = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: key.commitment, state: v.state, leaf: 2,
    token: ZERO, to: recipient, amount: 5n * 10n ** 17n, minPayoutGas: 200000, deadline });
  await assert.rejects(signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep: stale }), /already used on-chain/);

  // Reserved locally but never sent (leaf 3, message X). A different message at leaf 3 is refused by the store.
  const p3 = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: key.commitment, state: v.state, leaf: 3, token: ZERO, to: recipient, amount: 1n, deadline });
  await signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep: p3 });
  const p3b = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: key.commitment, state: v.state, leaf: 3, token: ZERO, to: recipient, amount: 2n, deadline });
  await assert.rejects(signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep: p3b }), /already reserved for a different message/);
  // ...the identical message at leaf 3 may be signed again (resubmission)
  const again = await signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep: p3 });
  assert.equal(again.resubmission, true);
  // ...and the next leaf now skips the reserved-but-unsent leaf 3
  assert.equal((await nextLeaf({ rpc, store, cfg, cell, state: v.state })).leaf, 4);

  // wrong key: commitment check refuses
  await assert.rejects(prepareWithdraw({ rpc, cfg, cell, keyCommitment: "0x" + "00".repeat(32), state: v.state, leaf: 4, token: ZERO, to: recipient, amount: 1n, deadline }), /does not match/);

  // An under-gassed submission reverts as a whole (InsufficientGas or out of gas) and consumes nothing.
  const p4 = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: key.commitment, state: v.state, leaf: 4, token: ZERO, to: recipient, amount: 1n, deadline });
  const s4 = await signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep: p4 });
  let err = null;
  try { await rpc.request("eth_call", [{ from: gw.address, to: cell, data: s4.tx.data, gas: "0x61a80" }, "latest"]); } catch (e) { err = e; }
  assert.ok(err, "under-gassed call should revert");
  console.log(`# under-gassed (400k) withdraw at leaf 4: reverted (${errorName(revertDataOf(err))})`);
  assert.equal(await rpc.read(cell, "isLeafUsed", [1n, 4]), false);
});

test("eth_estimateGas for a withdrawal stays well below the page's default limit", async () => {
  const v = await readCell(rpc, cell);
  const blk = await rpc.block();
  const nl = await nextLeaf({ rpc, store, cfg, cell, state: v.state });
  const prep = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: key.commitment, state: v.state, leaf: nl.leaf, token: ZERO, to: recipient, amount: 1n, deadline: BigInt(blk.timestamp) + 3600n });
  const s = await signWithdraw({ rpc, store, signer: key.wrapped, cfg, prep });
  const est = BigInt(await rpcCall(A.rpc, "eth_estimateGas", [{ from: gw.address, to: cell, data: s.tx.data }]));
  console.log(`# eth_estimateGas withdraw at leaf ${nl.leaf}: ${est}; page default gas limit ${s.tx.gas}`);
  assert.ok(est < BigInt(s.tx.gas));
});
