// SPDX-License-Identifier: AGPL-3.0-or-later
// vault.js: the vault flow without any DOM: configuration, on-chain reads, next-leaf selection,
// preparing and signing a withdrawal under the reservation rules, and building transactions.
// Used by the page (ui.js) and by the Node tests against anvil.
import { keccak256, encodeAbiParameters } from "viem";
import { ABI, ERC20, ZERO, enc, dec, withdrawDigest, withdrawCalldata, createCellCalldata, decodeEnvelope } from "./abi.js";
import { isRateLimit } from "./rpc.js";
import { predictCell } from "./celladdr.js";
import { chooseNextLeaf } from "./reservations.js";
import { eqHex, isAddressLike } from "./bytes.js";

export const BASE = Object.freeze({
  chainId: 8453,
  factory: "0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4",
  impl: "0x55d39a40571A260517049BFcBC6D9d3c45389009",
  rpcUrl: "https://mainnet.base.org",
  explorer: "https://basescan.org",
  name: "Base mainnet",
});
export const TACHI = { chainId: 8453, address: "0x39B4B879b8521d6A8C3a87cda64b969327b7fbA3" };
export const DEFAULT_MIN_PAYOUT_GAS = 200000;
export const PAYOUT_GAS_FLOOR = 200000;
export const MAX_PAYOUT_GAS = 5000000;
export const BASE_WITHDRAW_GAS = 1000000; // measured minimum accepted ~0.5-0.65M at minPayoutGas 200k
export const CREATE_GAS = 600000; // createCell used 229,197 on Base

/** Gas limit for a withdrawal: generous headroom; extra for a higher signed minPayoutGas. */
export function withdrawGasLimit(minPayoutGas) {
  const extra = Math.max(0, Number(minPayoutGas) - DEFAULT_MIN_PAYOUT_GAS);
  return BASE_WITHDRAW_GAS + Math.ceil(extra * 64 / 63);
}

export const cellAddress = (cfg, commitment) => predictCell(cfg.factory, cfg.impl, commitment);

/**
 * Check that the RPC talks about the configured chain and factory, and that the factory agrees
 * with the offline address. Returns a list of problems (empty = all good).
 */
export async function checkDeployment(rpc, cfg, commitment, cell) {
  const problems = [];
  const cid = await rpc.chainId();
  if (cid !== Number(cfg.chainId)) { problems.push(`The RPC is on chain ${cid}, but the page is set to chain ${cfg.chainId}.`); return problems; }
  const code = await rpc.code(cfg.factory);
  if (!code || code === "0x") { problems.push(`No factory contract at ${cfg.factory} on this chain.`); return problems; }
  const impl = await rpc.read(cfg.factory, "implementation");
  if (!eqHex(impl, cfg.impl)) problems.push(`factory.implementation() is ${impl}, expected ${cfg.impl}.`);
  if (commitment) {
    const p = await rpc.read(cfg.factory, "predictCell", [commitment]);
    if (!eqHex(p, cell)) problems.push(`factory.predictCell() says ${p}, the page computed ${cell}.`);
  }
  return problems;
}

/** Cell existence, state() and ETH balance. */
export async function readCell(rpc, cell) {
  const [code, bal] = await Promise.all([rpc.code(cell), rpc.balance(cell)]);
  const exists = !!code && code !== "0x";
  let state = null;
  if (exists) {
    const [commitment, epoch, nonce, maxSignatures, recoveryCount] = await rpc.read(cell, "state");
    state = { commitment, epoch, nonce, maxSignatures: Number(maxSignatures), recoveryCount };
  }
  return { exists, balance: bal, state };
}

export async function tokenBalance(rpc, token, holder) {
  return dec("balanceOf", await rpc.call(token, enc("balanceOf", [holder], ERC20)), ERC20);
}

/** Storage slot of `_usedLeaf` in TachiQuantumCell (epoch => word => bits). Checked against the
 *  deployed bytecode by test/anvil.test.mjs; the fast path below is also cross-checked on every read. */
export const USED_LEAF_SLOT = 6n;
export const usedLeafWordSlot = (epoch, word) => keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "bytes32" }],
  [BigInt(word), keccak256(encodeAbiParameters([{ type: "uint64" }, { type: "uint256" }], [BigInt(epoch), USED_LEAF_SLOT]))]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fast path: read the used-leaf bitmap words with eth_getStorageAt (2 requests instead of 256),
 *  then confirm the answer with isLeafUsed on the leaves around the highest one. Throws on any doubt. */
export async function onchainMaxLeafFast(rpc, cell, epoch, maxSignatures = 256) {
  const words = Math.floor(maxSignatures / 256) + 1;
  const res = await rpc.batch(Array.from({ length: words }, (_, w) => ["eth_getStorageAt", [cell, usedLeafWordSlot(epoch, w), "latest"]]));
  const used = [];
  res.forEach((r, w) => {
    if (!r.ok) throw new Error("storage read failed: " + r.error.message);
    if (typeof r.result !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(r.result)) throw new Error("storage read returned an odd value");
    const v = BigInt(r.result);
    for (let bit = 0; bit < 256; bit++) {
      const leaf = w * 256 + bit;
      if (leaf >= 1 && leaf <= maxSignatures && ((v >> BigInt(bit)) & 1n) === 1n) used.push(leaf);
    }
  });
  const max = used.length ? used[used.length - 1] : 0;
  // Cross-check with the contract's own view: the highest leaf must read used, its neighbours as the bitmap says.
  const probe = [...new Set([max, max + 1, 1, maxSignatures].filter((l) => l >= 1 && l <= maxSignatures))];
  const chk = await rpc.batch(probe.map((l) => ["eth_call", [{ to: cell, data: enc("isLeafUsed", [BigInt(epoch), l]) }, "latest"]]));
  chk.forEach((r, i) => {
    if (!r.ok) throw new Error("isLeafUsed read failed: " + r.error.message);
    if (dec("isLeafUsed", r.result) !== used.includes(probe[i])) throw new Error("bitmap and isLeafUsed disagree at leaf " + probe[i]);
  });
  return { max, used };
}

/** Slow path: ask isLeafUsed for every leaf, paced for public RPCs (about 16 requests a second),
 *  retrying a chunk when the provider answers with a rate limit. */
export async function onchainMaxLeafScan(rpc, cell, epoch, maxSignatures = 256, { chunk = 16, paceMs = 1100, pace = true } = {}) {
  let max = 0;
  const used = [];
  for (let start = 1; start <= maxSignatures; start += chunk) {
    const leaves = [];
    for (let l = start; l < start + chunk && l <= maxSignatures; l++) leaves.push(l);
    let res;
    for (let attempt = 0; ; attempt++) {
      res = await rpc.batch(leaves.map((l) => ["eth_call", [{ to: cell, data: enc("isLeafUsed", [BigInt(epoch), l]) }, "latest"]]));
      const bad = res.find((r) => !r.ok);
      if (!bad) break;
      if (attempt >= 4 || !isRateLimit(bad.error)) throw new Error("isLeafUsed read failed: " + bad.error.message);
      await sleep(1500 * (attempt + 1));
    }
    res.forEach((r, i) => { if (dec("isLeafUsed", r.result)) { used.push(leaves[i]); max = Math.max(max, leaves[i]); } });
    if (pace && start + chunk <= maxSignatures) await sleep(paceMs);
  }
  return { max, used };
}

/** Highest leaf marked used on-chain in `epoch` (0 if none), and the list of used leaves. */
export async function onchainMaxLeaf(rpc, cell, epoch, maxSignatures = 256, scanOpts) {
  try { return await onchainMaxLeafFast(rpc, cell, epoch, maxSignatures); }
  catch { return await onchainMaxLeafScan(rpc, cell, epoch, maxSignatures, scanOpts); }
}

export const scopeOf = (cfg, cell, commitment, epoch) => ({ chainId: Number(cfg.chainId), factory: cfg.factory, cell, commitment, epoch: String(epoch) });

/** Leaf choice for the Cell's current epoch. */
export async function nextLeaf({ rpc, store, cfg, cell, state, skip = 0 }) {
  const scope = scopeOf(cfg, cell, state.commitment, state.epoch);
  const localMax = store.maxLeaf(scope);
  const onchain = await onchainMaxLeaf(rpc, cell, state.epoch, state.maxSignatures);
  return { ...chooseNextLeaf({ localMax, onchainMax: onchain.max, skip, maxSignatures: state.maxSignatures }), localMax, onchainMax: onchain.max, usedOnchain: onchain.used, scope };
}

/**
 * Prepare a withdrawal: validate arguments, compute the digest locally and compare it with the
 * Cell's own withdrawDigest(). Nothing is reserved or signed here.
 */
export async function prepareWithdraw({ rpc, cfg, cell, keyCommitment, state, leaf, token = ZERO, to, amount, minPayoutGas = DEFAULT_MIN_PAYOUT_GAS, deadline }) {
  if (!state) throw new Error("the vault does not exist yet");
  if (!eqHex(state.commitment, keyCommitment)) throw new Error("the key from your phrase does not match the vault's on-chain key; refusing to sign");
  if (!isAddressLike(to)) throw new Error("recipient is not an address");
  if (eqHex(to, ZERO) || eqHex(to, cell)) throw new Error("recipient cannot be the zero address or the vault itself");
  if (!isAddressLike(token)) throw new Error("token is not an address");
  const mpg = Number(minPayoutGas);
  if (!(Number.isInteger(mpg) && mpg >= PAYOUT_GAS_FLOOR && mpg <= MAX_PAYOUT_GAS)) throw new Error(`minimum payout gas must be ${PAYOUT_GAS_FLOOR}..${MAX_PAYOUT_GAS}`);
  const amt = BigInt(amount);
  if (amt < 0n) throw new Error("amount must not be negative");
  const dl = BigInt(deadline);
  if (dl <= 0n) throw new Error("deadline missing");
  const args = { token, to, amount: amt.toString(), minPayoutGas: mpg, deadline: dl.toString() };
  const digest = withdrawDigest({ chainId: cfg.chainId, cell, commitment: state.commitment, epoch: state.epoch, nonce: state.nonce, ...args });
  const onchainDigest = await rpc.read(cell, "withdrawDigest", [token, to, amt, mpg, dl]);
  if (!eqHex(onchainDigest, digest)) throw new Error("the vault computes a different digest than this page (chain, address or state mismatch); refusing to sign");
  return { cell, leaf, digest, args, epoch: String(state.epoch), nonce: String(state.nonce), commitment: state.commitment, gas: withdrawGasLimit(mpg) };
}

/**
 * Reserve, then sign. Order: (1) the leaf must not be used on-chain, (2) durable reservation with
 * read-back (store.reserve throws on a different digest at that leaf), (3) sign at that leaf.
 * Returns the transaction to send.
 */
export async function signWithdraw({ rpc, store, signer, cfg, prep }) {
  const scope = scopeOf(cfg, prep.cell, prep.commitment, prep.epoch);
  const usedOnchain = await rpc.read(prep.cell, "isLeafUsed", [BigInt(prep.epoch), prep.leaf]);
  const existing = store.find(scope, prep.leaf);
  if (usedOnchain && !(existing && eqHex(existing.digest, prep.digest))) {
    throw new Error(`leaf ${prep.leaf} is already used on-chain; refusing to sign a different message with it. Refresh to pick the next leaf.`);
  }
  const { resubmission } = store.reserve({ ...scope, leaf: prep.leaf, digest: prep.digest, action: "withdraw", args: prep.args, nonce: prep.nonce });
  const s = await signer.sign(prep.digest, prep.leaf, prep.commitment);
  if (!s.localVerify) throw new Error("the signature did not verify locally; not sending");
  const { leaf } = decodeEnvelope(s.envelope);
  if (leaf !== prep.leaf) throw new Error("signature leaf mismatch");
  const data = withdrawCalldata(prep.args, s.envelope);
  return { tx: { to: prep.cell, data, value: "0x0", gas: prep.gas }, resubmission, signMs: s.ms, envelopeBytes: (s.envelope.length - 2) / 2 };
}

export function createCellTx(cfg, key) {
  return { to: cfg.factory, data: createCellCalldata(key.statefulPublicKey, key.pkSeed, key.hypertreeRoot), value: "0x0", gas: CREATE_GAS };
}

export { ABI };
