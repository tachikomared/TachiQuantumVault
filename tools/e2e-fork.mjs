#!/usr/bin/env node
// End-to-end check on a LOCAL anvil fork of Base (never mainnet): keys and signatures come ONLY
// from tools/sign.mjs (wasm signer), submitted to a real Cell that calls the real pinned verifier.
// Uses anvil's unlocked dev account via eth_sendTransaction; no private key in this file.
//   anvil --fork-url <base rpc> &   then   node tools/e2e-fork.mjs   (run from the project root, after forge build)
//
// Round 3: C1 (refuses anything that is not anvil), C2 (derivation v2 from the PUBLIC BIP-39 test
// mnemonic), C3 (no secret on any argv: every seed and the mnemonic go to sign.mjs as JSON on stdin).
import { createPublicClient, createWalletClient, http, keccak256, toHex, parseEther, getAddress } from "viem";
import { execFileSync } from "child_process";
import fs from "fs";

const RPC = process.env.RPC || "http://127.0.0.1:8545";
const VERIFIER = "0xF2f9E6D692da41b089c3c261c41509669eEc5567";
const ZERO = "0x0000000000000000000000000000000000000000";
// Public BIP-39 test vector mnemonic (same as tools/ffi.sh). Never use it for anything real.
const TEST_MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const MPG = 200000;
const art = (n) => JSON.parse(fs.readFileSync(`out/${n}.sol/${n}.json`, "utf8"));
const F = art("TachiQuantumVaultFactory"), C = art("TachiQuantumCell");
const pub = createPublicClient({ transport: http(RPC) });
// C1: refuse to run against anything but a local anvil node (never a live RPC).
const clientVersion = await pub.request({ method: "web3_clientVersion" }).catch(() => "");
if (!String(clientVersion).toLowerCase().startsWith("anvil/")) { console.log("REFUSED: node at " + RPC + " does not identify as anvil (web3_clientVersion = " + JSON.stringify(clientVersion) + ")"); process.exit(2); }
console.log("node identifies as", JSON.stringify(clientVersion));
const chainId = await pub.getChainId();
const chain = { id: chainId, name: "base-fork", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const [from] = await pub.request({ method: "eth_accounts" });
const wal = createWalletClient({ chain, transport: http(RPC), account: from });
// C3: secrets travel on stdin only; argv carries only public parameters.
const sign = (secrets, ...a) => execFileSync("node", ["tools/sign.mjs", ...a.map(String)], { input: JSON.stringify(secrets), encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const out = { chainId, clientVersion, steps: [] };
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

// C2: derivation v2. Stateful halves (role 0) carry the budget, stateless halves (role 1) use budget 0.
const B = 4;
const d = (role, index) => {
  const budget = role === 0 ? B : 0;
  const o = JSON.parse(sign({ mnemonic: TEST_MNEMONIC, passphrase: "" }, "derive", "--chain", chainId, "--factory", factory, "--account", 0, "--role", role, "--index", index, "--budget", budget));
  return { ref: `${role}:${index}:${budget}`, seed: o.seed };
};
const s0 = d(0, 0), s1 = d(0, 1), s2 = d(0, 2), l0 = d(1, 0), l1 = d(1, 1);
step("derived seeds (derivation v2, refs only)", { s0: s0.ref, s1: s1.ref, s2: s2.ref, l0: l0.ref, l1: l1.ref });
const sec = (s, l) => (l ? { seed: s.seed, statelessSeed: l.seed } : { seed: s.seed });
const key = (s, l) => JSON.parse(sign(sec(s, l), "key", "--budget", B, "--factory", factory, "--impl", impl));

// stateless half independent of the budget passed to keygen? (grafting relies on it being a pure function of the seed)
const kb4 = JSON.parse(sign(sec(l0), "key", "--budget", 4)), kb8 = JSON.parse(sign(sec(l0), "key", "--budget", 8));
step("stateless half independent of budget", { equal: kb4.pkSeed === kb8.pkSeed && kb4.hypertreeRoot === kb8.hypertreeRoot });
if (!(kb4.pkSeed === kb8.pkSeed && kb4.hypertreeRoot === kb8.hypertreeRoot)) fail("stateless half depends on budget");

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
  const digest = await read(cell, "withdrawDigest", [ZERO, recipient, amount, MPG, dl]);
  const o = JSON.parse(sign(sec(s, l), "sign", "--budget", B, "--leaf", leaf, "--digest", digest));
  const before = await pub.getBalance({ address: recipient });
  const r = await send({ address: cell, abi: C.abi, functionName: "withdraw", args: [ZERO, recipient, amount, MPG, dl, o.pk, o.sig] });
  const got = (await pub.getBalance({ address: recipient })) - before;
  if (got !== amount) fail(`${label}: recipient got ${got}, expected ${amount}`);
  step(label, { leaf, localVerify: o.localVerify, gasUsed: r.gasUsed, nonce: await read(cell, "nonce") });
  return o;
}

const o1 = await withdrawWith(s0, l0, 1, parseEther("0.25"), "withdraw 0.25 ETH, bundle (s0,l0) leaf 1");
// replay must fail
let replayAccepted = false;
try {
  await pub.simulateContract({ address: cell, abi: C.abi, functionName: "withdraw", args: [ZERO, recipient, parseEther("0.25"), MPG, dl, o1.pk, o1.sig], account: from });
  replayAccepted = true;
} catch (e) { step("replay of the same signature rejected", { error: (e.shortMessage || e.message).split("\n")[0] }); }
if (replayAccepted) fail("replay was accepted");

// rotate to stateful index 1, stateless half (index 0) carried -> mixed-index bundle (s1,l0)
const k1 = key(s1, l0);
const rd = await read(cell, "rotateDigest", [k1.statefulPublicKey, dl]);
const ro = JSON.parse(sign(sec(s0, l0), "sign", "--budget", B, "--leaf", 2, "--digest", rd));
await send({ address: cell, abi: C.abi, functionName: "rotateKey", args: [k1.statefulPublicKey, dl, ro.pk, ro.sig] });
if ((await read(cell, "commitment")) !== k1.commitment) fail("post-rotate commitment != sign.mjs mixed bundle (s1,l0)");
step("rotate to mixed bundle (stateful idx 1, stateless idx 0)", { commitment: k1.commitment, epoch: await read(cell, "epoch") });
await withdrawWith(s1, l0, 1, parseEther("0.1"), "withdraw 0.1 ETH, mixed bundle (s1,l0) leaf 1");

// recover: stateless signature from the CARRIED stateless half (l0, grafted under s1) installs (s2,l1)
const k2 = key(s2, l1);
const recd = await read(cell, "recoverDigest", [k2.statefulPublicKey, k2.pkSeed, k2.hypertreeRoot, dl]);
const env = sign(sec(s1, l0), "stateless", "--budget", B, "--digest", recd);
const rr = await send({ address: cell, abi: C.abi, functionName: "recover", args: [k2.statefulPublicKey, k2.pkSeed, k2.hypertreeRoot, dl, env], gas: 8_000_000n });
if ((await read(cell, "commitment")) !== k2.commitment) fail("post-recover commitment mismatch");
step("recover to (stateful idx 2, stateless idx 1) via wasm stateless sig of grafted bundle", { gasUsed: rr.gasUsed, envelopeBytes: (env.length - 2) / 2 });
await withdrawWith(s2, l1, 1, parseEther("0.05"), "withdraw 0.05 ETH, bundle (s2,l1) leaf 1");

// rebuild rule under derivation v2: from on-chain (epoch, recoveryCount) + the mnemonic alone,
// the current bundle is (0:epoch-1:B, 1:recoveryCount:0)
const [commitmentNow, epochNow, nonceNow, , recNow] = await read(cell, "state");
const rebuilt = key(d(0, Number(epochNow) - 1), d(1, Number(recNow)));
step("rebuild from (0:epoch-1:B, 1:recoveryCount:0) matches state()", { epoch: epochNow, recoveryCount: recNow, nonce: nonceNow, match: rebuilt.commitment === commitmentNow });
if (rebuilt.commitment !== commitmentNow) fail("rebuild mismatch");
out.result = "PASS";
fs.writeFileSync("e2e-result.json", JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
console.log("E2E PASS");
