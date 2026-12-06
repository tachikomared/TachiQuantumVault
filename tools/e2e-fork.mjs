#!/usr/bin/env node
// End-to-end check on a LOCAL anvil fork of Base (never mainnet): keys and signatures come ONLY
// from tools/sign.mjs (wasm signer), submitted to a real Cell that calls the real pinned verifier.
// Uses anvil's unlocked dev account via eth_sendTransaction; no private key in this file.
//   anvil --fork-url <base rpc> &   then   node tools/e2e-fork.mjs   (run from the project root, after forge build)
import { createPublicClient, createWalletClient, http, keccak256, toHex, parseEther, getAddress } from "viem";
import { execFileSync } from "child_process";
import fs from "fs";

const RPC = process.env.RPC || "http://127.0.0.1:8545";
const VERIFIER = "0xF2f9E6D692da41b089c3c261c41509669eEc5567";
const ZERO = "0x0000000000000000000000000000000000000000";
const art = (n) => JSON.parse(fs.readFileSync(`out/${n}.sol/${n}.json`, "utf8"));
const F = art("TachiQuantumVaultFactory"), C = art("TachiQuantumCell");
const pub = createPublicClient({ transport: http(RPC) });
// C1: refuse to run against anything but a local anvil node (never a live RPC).
const clientVersion = await pub.request({ method: "web3_clientVersion" }).catch(() => "");
if (!String(clientVersion).toLowerCase().startsWith("anvil/")) { console.log("REFUSED: node at " + RPC + " does not identify as anvil (web3_clientVersion = " + JSON.stringify(clientVersion) + ")"); process.exit(2); }
const chainId = await pub.getChainId();
const chain = { id: chainId, name: "base-fork", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const [from] = await pub.request({ method: "eth_accounts" });
const wal = createWalletClient({ chain, transport: http(RPC), account: from });
const sign = (...a) => execFileSync("node", ["tools/sign.mjs", ...a.map(String)], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const out = { chainId, steps: [] };
const step = (name, data) => { out.steps.push({ name, ...data }); console.log("OK", name, JSON.stringify(data, (k, v) => (typeof v === "bigint" ? v.toString() : v))); };
const fail = (m) => { console.log("FAIL", m); fs.writeFileSync("e2e-result.json", JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2)); process.exit(1); };
const read = (address, functionName, args = []) => pub.readContract({ address, abi: C.abi, functionName, args });
async function send(req) {
  const hash = await wal.writeContract({ ...req, gas: req.gas ?? 5_000_000n });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") fail(`${req.functionName} reverted (${hash})`);
  return r;
}

if (chainId !== 8453) fail("expected a Base fork (chainId 8453), got " + chainId);
const vcode = await pub.getBytecode({ address: VERIFIER });
if (keccak256(vcode) !== "0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426") fail("verifier codehash differs on fork");
step("fork verifier codehash pinned", { verifier: VERIFIER });

// deploy factory on the fork (constructor checks the real verifier)
const dh = await wal.deployContract({ abi: F.abi, bytecode: F.bytecode.object, args: [VERIFIER], gas: 10_000_000n });
const dr = await pub.waitForTransactionReceipt({ hash: dh });
if (dr.status !== "success") fail("factory deploy reverted");
const factory = dr.contractAddress;
const impl = await pub.readContract({ address: factory, abi: F.abi, functionName: "implementation" });
step("factory deployed on fork", { factory, impl });

// seeds from the PROPOSED derivation path (Q6); public test master seed
const M = keccak256(toHex("tqv e2e master seed (TEST ONLY, public)"));
const d = (role, index) => JSON.parse(sign("derive", "--master", M, "--chain", chainId, "--factory", factory, "--account", 0, "--role", role, "--index", index));
const s0 = d(0, 0), s1 = d(0, 1), s2 = d(0, 2), l0 = d(1, 0), l1 = d(1, 1);
step("derived seeds", { s0: s0.path, s1: s1.path, s2: s2.path, l0: l0.path, l1: l1.path });
const B = 4;
const key = (s, l) => JSON.parse(sign("key", "--seed", s.seed, "--stateless-seed", l.seed, "--budget", B, "--factory", factory, "--impl", impl));

// stateless half independent of the budget passed to keygen? (grafting relies on it being a pure function of the seed)
const kb4 = JSON.parse(sign("key", "--seed", l0.seed, "--budget", 4)), kb8 = JSON.parse(sign("key", "--seed", l0.seed, "--budget", 8));
step("stateless half independent of budget", { equal: kb4.pkSeed === kb8.pkSeed && kb4.hypertreeRoot === kb8.hypertreeRoot });

const k0 = key(s0, l0);
const onchainPredict = await pub.readContract({ address: factory, abi: F.abi, functionName: "predictCell", args: [k0.commitment] });
if (getAddress(onchainPredict) !== getAddress(k0.predictedCell)) fail("predicted address mismatch");
await pub.waitForTransactionReceipt({ hash: await wal.sendTransaction({ to: k0.predictedCell, value: parseEther("1") }) });
await send({ address: factory, abi: F.abi, functionName: "createCell", args: [k0.statefulPublicKey, k0.pkSeed, k0.hypertreeRoot] });
const cell = k0.predictedCell;
if ((await read(cell, "commitment")) !== k0.commitment) fail("cell commitment != sign.mjs commitment");
step("create (pre-funded predicted address)", { cell, commitment: k0.commitment, balance: await pub.getBalance({ address: cell }) });

const recipient = getAddress("0x" + keccak256(toHex("tqv e2e recipient " + Date.now())).slice(26));
if (((await pub.getBytecode({ address: recipient })) ?? "0x") !== "0x") fail("recipient has code");
const now = (await pub.getBlock()).timestamp;
const dl = now + 3600n;

async function withdrawWith(s, l, leaf, amount, label) {
  const digest = await read(cell, "withdrawDigest", [ZERO, recipient, amount, 200000, dl]);
  const o = JSON.parse(sign("sign", "--seed", s.seed, "--stateless-seed", l.seed, "--budget", B, "--leaf", leaf, "--digest", digest));
  const before = await pub.getBalance({ address: recipient });
  const r = await send({ address: cell, abi: C.abi, functionName: "withdraw", args: [ZERO, recipient, amount, 200000, dl, o.pk, o.sig] });
  const got = (await pub.getBalance({ address: recipient })) - before;
  if (got !== amount) fail(`${label}: recipient got ${got}, expected ${amount}`);
  step(label, { leaf, localVerify: o.localVerify, gasUsed: r.gasUsed, nonce: await read(cell, "nonce") });
  return o;
}

const o1 = await withdrawWith(s0, l0, 1, parseEther("0.25"), "withdraw 0.25 ETH, bundle (s0,l0) leaf 1");
// replay must fail
try {
  await pub.simulateContract({ address: cell, abi: C.abi, functionName: "withdraw", args: [ZERO, recipient, parseEther("0.25"), 200000, dl, o1.pk, o1.sig], account: from });
  fail("replay was accepted");
} catch (e) { step("replay of the same signature rejected", { error: (e.shortMessage || e.message).split("\n")[0] }); }

// rotate to stateful index 1, stateless half (index 0) carried -> mixed-index bundle (s1,l0)
const k1 = key(s1, l0);
const rd = await read(cell, "rotateDigest", [k1.statefulPublicKey, dl]);
const ro = JSON.parse(sign("sign", "--seed", s0.seed, "--stateless-seed", l0.seed, "--budget", B, "--leaf", 2, "--digest", rd));
await send({ address: cell, abi: C.abi, functionName: "rotateKey", args: [k1.statefulPublicKey, dl, ro.pk, ro.sig] });
if ((await read(cell, "commitment")) !== k1.commitment) fail("post-rotate commitment != sign.mjs mixed bundle (s1,l0)");
step("rotate to mixed bundle (stateful idx 1, stateless idx 0)", { commitment: k1.commitment, epoch: await read(cell, "epoch") });
await withdrawWith(s1, l0, 1, parseEther("0.1"), "withdraw 0.1 ETH, mixed bundle (s1,l0) leaf 1");

// recover: stateless signature from the CARRIED stateless half (l0, grafted under s1) installs (s2,l1)
const k2 = key(s2, l1);
const recd = await read(cell, "recoverDigest", [k2.statefulPublicKey, k2.pkSeed, k2.hypertreeRoot, dl]);
const env = sign("stateless", "--seed", s1.seed, "--stateless-seed", l0.seed, "--budget", B, "--digest", recd);
const rr = await send({ address: cell, abi: C.abi, functionName: "recover", args: [k2.statefulPublicKey, k2.pkSeed, k2.hypertreeRoot, dl, env], gas: 8_000_000n });
if ((await read(cell, "commitment")) !== k2.commitment) fail("post-recover commitment mismatch");
step("recover to (stateful idx 2, stateless idx 1) via wasm stateless sig of grafted bundle", { gasUsed: rr.gasUsed, envelopeBytes: (env.length - 2) / 2 });
await withdrawWith(s2, l1, 1, parseEther("0.05"), "withdraw 0.05 ETH, bundle (s2,l1) leaf 1");

// Q6 rebuild rule: from on-chain (epoch, recoveryCount) + master seed alone, rebuild the current bundle
const [commitmentNow, epochNow, nonceNow, , recNow] = await read(cell, "state");
const rebuilt = key(d(0, Number(epochNow) - 1), d(1, Number(recNow)));
step("Q6 rebuild from (epoch-1, recoveryCount) matches state()", { epoch: epochNow, recoveryCount: recNow, nonce: nonceNow, match: rebuilt.commitment === commitmentNow });
if (rebuilt.commitment !== commitmentNow) fail("rebuild mismatch");
out.result = "PASS";
fs.writeFileSync("e2e-result.json", JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
console.log("E2E PASS");
