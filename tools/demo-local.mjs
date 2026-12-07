#!/usr/bin/env node
// Offline demo on a plain LOCAL anvil (no fork, no internet, chain id 31337).
// DEMO TOOLING ONLY. Uses the PUBLIC BIP-39 test mnemonic (same as tools/ffi.sh and
// tools/e2e-fork.mjs) on a throwaway local chain: nothing real is moved.
//
// No Solidity compiler is used. The verifier and its stateless sibling are placed at their pinned
// addresses from test/fixtures/*.runtime.hex (codehashes checked), and the factory is created from
// the exact creation-transaction input that was broadcast on Base mainnet
// (evidence/deploy/broadcast_run-latest.json, constructor argument included).
// Keys and signatures come only from tools/sign.mjs (wasm); every secret goes to it on stdin.
// Derived seeds and secret key material are never printed.
//
//   sh tools/demo.sh                     (starts and stops anvil for you)
//   RPC=http://127.0.0.1:<port> node tools/demo-local.mjs   (against an anvil you started)
import {
  createPublicClient, http, keccak256, toHex, parseEther, formatEther, getAddress, parseAbi,
  encodeFunctionData, decodeErrorResult, getContractAddress, toFunctionSelector, hexToBytes, concat,
} from "viem";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIGN = path.join(ROOT, "tools", "sign.mjs");
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const VERIFIER = getAddress("0xF2f9E6D692da41b089c3c261c41509669eEc5567");
const SIBLING = getAddress("0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864");
const VERIFIER_CODEHASH = "0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426";
const SIBLING_CODEHASH = "0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954";
// Base mainnet deployment (DEPLOYMENTS.md), used only to compare runtime code offline.
const BASE_FACTORY = "0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4";
const BASE_IMPL = "0x55d39a40571A260517049BFcBC6D9d3c45389009";
const BASE_FACTORY_CODEHASH = "0x3a97a108e83517bc305303d106f91cf936b6a4dc2fdeae474faf3c58d876574c";
const BASE_IMPL_CODEHASH = "0xeddf7216d4f4794b3105a2c6db572bada684fb5d7ae1ea1c61cddfd945febc9a";
const ZERO = "0x0000000000000000000000000000000000000000";
// Public BIP-39 test vector mnemonic (same as tools/ffi.sh). Never use it for anything real.
const TEST_MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const CHAIN_ID = 31337;
const B = 4; // stateful budget (one-time leaves per key); MAX_BUDGET is 256
const MPG = 200000; // signed minPayoutGas (= PAYOUT_GAS_FLOOR)
const WITHDRAW_GAS = 2_000_000n;
const RECOVER_GAS = 12_000_000n;

// Hand-written ABI (no compiler). Every function selector is checked against the deployed code below.
const ABI = parseAbi([
  "struct PublicKey { bytes statefulPublicKey; bytes publicKeyCommitment; bytes pkSeed; bytes hypertreeRoot; }",
  "struct Signature { bytes32 randomizer; uint32 counter; bytes32[] chains; bytes32[] authPath; }",
  "function implementation() view returns (address)",
  "function commitmentOf(bytes statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) pure returns (bytes32)",
  "function predictCell(bytes32 commitment) view returns (address)",
  "function createCell(bytes statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) returns (address)",
  "function withdraw(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline, PublicKey pk, Signature sig) returns (bool)",
  "function rotateKey(bytes newStatefulPublicKey, uint64 deadline, PublicKey pk, Signature sig)",
  "function recover(bytes newStatefulPublicKey, bytes32 newPkSeed, bytes32 newHypertreeRoot, uint64 deadline, bytes statelessEnvelope)",
  "function withdrawDigest(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline) view returns (bytes32)",
  "function rotateDigest(bytes newStatefulPublicKey, uint64 deadline) view returns (bytes32)",
  "function recoverDigest(bytes newStatefulPublicKey, bytes32 newPkSeed, bytes32 newHypertreeRoot, uint64 deadline) view returns (bytes32)",
  "function isLeafUsed(uint64 epoch_, uint32 leaf) view returns (bool)",
  "function state() view returns (bytes32 commitment_, uint64 epoch_, uint64 nonce_, uint32 maxSignatures_, uint64 recoveryCount_)",
  "function commitment() view returns (bytes32)",
  "function VERIFIER() view returns (address)",
  "function FACTORY() view returns (address)",
  "event CellCreated(address indexed cell, bytes32 indexed commitment)",
  "event Withdrawn(address indexed token, address indexed to, uint256 amount, uint32 leaf, uint64 nonce)",
  "event WithdrawFailed(address indexed token, address indexed to, uint256 amount, uint32 leaf, uint64 nonce)",
  "event KeyRotated(bytes32 indexed oldCommitment, bytes32 indexed newCommitment, uint64 newEpoch)",
  "event Recovered(bytes32 indexed oldCommitment, bytes32 indexed newCommitment, uint64 newEpoch)",
  "error CellAlreadyExists()",
  "error NotInitialized()", "error AlreadyInitialized()", "error NotFactory()", "error BadRecipient()",
  "error Expired()", "error BadLeaf()", "error LeafUsed()", "error InvalidSignature()", "error InsufficientGas()",
  "error BadPayoutGas()", "error BadKeyLength()", "error BadBudget()", "error SeedAlreadySeen()",
  "error BadVerifier()", "error BadSibling()",
]);
const FACTORY_FNS = ["implementation", "commitmentOf", "predictCell", "createCell"];
const CELL_FNS = ["withdraw", "rotateKey", "recover", "withdrawDigest", "rotateDigest", "recoverDigest",
  "isLeafUsed", "state", "commitment", "VERIFIER", "FACTORY"];

// ---------------------------------------------------------------- output helpers
const results = [];
let stepNo = 0;
const fmtGas = (g) => Number(g).toLocaleString("en-US");
// receipt gasUsed: whole transaction (21,000 intrinsic + calldata + execution)
const txGas = (r) => `tx gas used ${fmtGas(r.gasUsed)}, calldata ${r.calldataBytes.toLocaleString("en-US")} bytes`;
const kb = (n) => `${n.toLocaleString("en-US")} bytes (${(n / 1024).toFixed(1)} KiB)`;
function ok(title, details = []) {
  stepNo++;
  results.push({ n: stepNo, title, pass: true });
  console.log(`[${String(stepNo).padStart(2, "0")}] OK    ${title}`);
  for (const d of details) console.log(`        ${d}`);
}
function failStep(title, why) {
  stepNo++;
  results.push({ n: stepNo, title, pass: false });
  console.log(`[${String(stepNo).padStart(2, "0")}] FAIL  ${title}`);
  console.log(`        ${why}`);
}
function summaryAndExit() {
  const passed = results.filter((r) => r.pass).length;
  console.log("");
  console.log("==================================================================");
  console.log(`SUMMARY: ${passed}/${results.length} steps OK` + (passed === results.length ? "" : `, ${results.length - passed} FAIL`));
  for (const r of results.filter((x) => !x.pass)) console.log(`  FAIL [${String(r.n).padStart(2, "0")}] ${r.title}`);
  console.log(passed === results.length
    ? "DEMO PASS (local anvil, public test phrase; nothing real was moved)"
    : "DEMO FAIL");
  process.exit(passed === results.length ? 0 : 1);
}
// A step either succeeds or the demo stops: later steps depend on earlier state.
async function step(title, fn) {
  try {
    const details = (await fn()) ?? [];
    ok(title, details);
  } catch (e) {
    failStep(title, (e && e.message ? e.message : String(e)).split("\n")[0]);
    summaryAndExit();
  }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

// ---------------------------------------------------------------- chain helpers
const pub = createPublicClient({ transport: http(RPC, { timeout: 120_000 }) });
const rpc = (method, params = []) => pub.request({ method, params });

function revertData(e) {
  for (let c = e; c; c = c.cause) {
    if (typeof c.data === "string" && c.data.startsWith("0x")) return c.data;
    if (c.data && typeof c.data.data === "string") return c.data.data;
  }
  return null;
}
function errorName(data) {
  if (!data || data === "0x") return "(empty revert)";
  try { return decodeErrorResult({ abi: ABI, data }).errorName; } catch { return `unknown(${data.slice(0, 10)})`; }
}
// eth_call from the gas-paying dev account; returns { reverted, error } without changing state.
async function tryCall(to, functionName, args, gas = WITHDRAW_GAS) {
  const data = encodeFunctionData({ abi: ABI, functionName, args });
  try {
    await rpc("eth_call", [{ from: DEV, to, data, gas: toHex(gas) }, "latest"]);
    return { reverted: false };
  } catch (e) {
    return { reverted: true, error: errorName(revertData(e)) };
  }
}
async function sendTx(tx) {
  const hash = await rpc("eth_sendTransaction", [{ from: DEV, ...tx }]);
  let r = null;
  for (let i = 0; i < 600 && !r; i++) {
    r = await rpc("eth_getTransactionReceipt", [hash]);
    if (!r) await new Promise((res) => setTimeout(res, 100));
  }
  if (!r) throw new Error("no receipt for " + hash);
  return { hash, status: r.status, gasUsed: BigInt(r.gasUsed), contractAddress: r.contractAddress, logs: r.logs };
}
async function write(to, functionName, args, gas) {
  const data = encodeFunctionData({ abi: ABI, functionName, args });
  const pre = await tryCall(to, functionName, args, gas);
  if (pre.reverted) throw new Error(`${functionName} would revert: ${pre.error}`);
  const r = await sendTx({ to, data, gas: toHex(gas) });
  if (r.status !== "0x1") throw new Error(`${functionName} reverted on chain (${r.hash})`);
  r.calldataBytes = (data.length - 2) / 2;
  return r;
}
const read = (address, functionName, args = []) => pub.readContract({ address, abi: ABI, functionName, args });
const balance = (address) => pub.getBalance({ address });

// ---------------------------------------------------------------- signer helpers (secrets on stdin only)
const signer = (secrets, ...a) => execFileSync("node", [SIGN, ...a.map(String)], {
  cwd: ROOT, input: JSON.stringify(secrets), encoding: "utf8", maxBuffer: 1 << 28,
  stdio: ["pipe", "pipe", "inherit"],
}).trim();
let FACTORY, IMPL, DEV;
// derivation v2; returns a ref string and the seed (the seed stays in memory, never printed)
function derive(role, index) {
  const budget = role === 0 ? B : 0;
  const o = JSON.parse(signer({ mnemonic: TEST_MNEMONIC, passphrase: "" }, "derive", "--chain", CHAIN_ID,
    "--factory", FACTORY, "--account", 0, "--role", role, "--index", index, "--budget", budget));
  return { ref: `${role}:${index}:${budget}`, seed: o.seed };
}
const sec = (s, l) => ({ seed: s.seed, statelessSeed: l.seed });
const pubKey = (s, l) => JSON.parse(signer(sec(s, l), "key", "--budget", B, "--factory", FACTORY, "--impl", IMPL));
function signAt(s, l, leaf, digest) {
  const o = JSON.parse(signer(sec(s, l), "sign", "--budget", B, "--leaf", leaf, "--digest", digest));
  return { pk: o.pk, sig: { ...o.sig, counter: Number(o.sig.counter) }, localVerify: o.localVerify, bytes: (o.envelope.length - 2) / 2 };
}

// ================================================================= run
console.log("TachiQuantumVault offline demo (local anvil, no fork, no compiler)");
console.log("EXPERIMENTAL, UNAUDITED. Public test phrase on a throwaway local chain; nothing real is moved.");
console.log(`RPC ${RPC}`);
console.log("");

// Guard: anvil and chain id 31337 only. Exit 2 otherwise (not a demo step).
{
  let cv = "", cid = -1;
  try { cv = String(await rpc("web3_clientVersion")); cid = Number(await rpc("eth_chainId")); }
  catch (e) { console.log(`REFUSED: no JSON-RPC node answered at ${RPC} (${(e.shortMessage || e.message).split("\n")[0]})`); process.exit(2); }
  if (!cv.toLowerCase().startsWith("anvil/") || cid !== CHAIN_ID) {
    console.log(`REFUSED: this demo only runs against a local anvil with chain id ${CHAIN_ID}.`);
    console.log(`         node says web3_clientVersion=${JSON.stringify(cv)}, chainId=${cid}`);
    process.exit(2);
  }
  console.log(`node: ${cv}, chain id ${cid}`);
  console.log("");
  [DEV] = await rpc("eth_accounts");
  DEV = getAddress(DEV);
}

await step("place pinned verifier and sibling runtime code (anvil_setCode), codehashes checked", async () => {
  const out = [];
  for (const [addr, file, pin, name] of [
    [VERIFIER, "verifier.runtime.hex", VERIFIER_CODEHASH, "verifier"],
    [SIBLING, "sibling.runtime.hex", SIBLING_CODEHASH, "sibling "],
  ]) {
    let hex = fs.readFileSync(path.join(ROOT, "test", "fixtures", file), "utf8").trim();
    if (!hex.startsWith("0x")) hex = "0x" + hex;
    assert(keccak256(hex) === pin, `${name} fixture keccak ${keccak256(hex)} != pin ${pin}`);
    await rpc("anvil_setCode", [addr, hex]);
    const onchain = await rpc("eth_getCode", [addr, "latest"]);
    assert(keccak256(onchain) === pin, `${name} codehash at ${addr} != pin`);
    out.push(`${name} ${addr}  ${(hex.length - 2) / 2} bytes  keccak ${pin}`);
  }
  return out;
});

await step("deploy factory from the Base mainnet creation bytes (no compiler)", async () => {
  const bc = JSON.parse(fs.readFileSync(path.join(ROOT, "evidence", "deploy", "broadcast_run-latest.json"), "utf8"));
  const tx = bc.transactions.find((t) => t.transactionType === "CREATE" && t.contractName === "TachiQuantumVaultFactory");
  assert(tx, "no factory CREATE transaction in broadcast_run-latest.json");
  const input = tx.transaction.input;
  const argWord = "000000000000000000000000" + VERIFIER.slice(2).toLowerCase();
  assert(input.toLowerCase().endsWith(argWord), "creation input does not end with the verifier constructor argument");
  const nonce = Number(await rpc("eth_getTransactionCount", [DEV, "latest"]));
  const expected = getContractAddress({ from: DEV, nonce: BigInt(nonce) });
  const r = await sendTx({ data: input, gas: toHex(5_000_000) });
  assert(r.status === "0x1", "factory creation reverted (" + r.hash + ")");
  FACTORY = getAddress(r.contractAddress);
  assert(FACTORY === expected, "factory address differs from CREATE(dev, nonce)");
  IMPL = getAddress(await read(FACTORY, "implementation"));
  return [
    `factory        ${FACTORY}`,
    `implementation ${IMPL}`,
    `creation input ${(input.length - 2) / 2} bytes, keccak ${keccak256(input)}`,
    `same creation bytes as Base mainnet deploy tx (chain ${bc.chain}, ${BASE_FACTORY}); gas used ${fmtGas(r.gasUsed)}`,
  ];
});

await step("local runtime code equals the Base deployment once immutables are mapped", async () => {
  // Only the immutables differ between chains: factory.implementation and cell.FACTORY.
  const swap = (code, from, to) => {
    const f = from.slice(2).toLowerCase(), t = to.slice(2).toLowerCase();
    const n = code.toLowerCase().split(f).length - 1;
    return { code: code.toLowerCase().split(f).join(t), n };
  };
  const fc = swap(await rpc("eth_getCode", [FACTORY, "latest"]), IMPL, BASE_IMPL);
  const ic = swap(await rpc("eth_getCode", [IMPL, "latest"]), FACTORY, BASE_FACTORY);
  assert(fc.n >= 1 && ic.n >= 1, "immutable not found in runtime code");
  assert(keccak256(fc.code) === BASE_FACTORY_CODEHASH, "factory runtime differs from Base codehash");
  assert(keccak256(ic.code) === BASE_IMPL_CODEHASH, "implementation runtime differs from Base codehash");
  assert(getAddress(await read(IMPL, "VERIFIER")) === VERIFIER && getAddress(await read(IMPL, "FACTORY")) === FACTORY, "implementation immutables");
  // Hand-written ABI sanity: every selector this demo uses appears in the deployed code.
  const has = (code, fn) => code.includes(toFunctionSelector(ABI.find((x) => x.type === "function" && x.name === fn)).slice(2));
  for (const fn of FACTORY_FNS) assert(has(fc.code, fn), `selector of ${fn} not in factory code`);
  for (const fn of CELL_FNS) assert(has(ic.code, fn), `selector of ${fn} not in implementation code`);
  return [
    `factory runtime -> ${BASE_FACTORY_CODEHASH} (Base, DEPLOYMENTS.md)`,
    `impl    runtime -> ${BASE_IMPL_CODEHASH} (Base, DEPLOYMENTS.md)`,
    `all ${FACTORY_FNS.length + CELL_FNS.length} function selectors of the hand-written ABI found in the code`,
  ];
});

// keys (derivation v2 for chain 31337 and the LOCAL factory address)
let s0, s1, s2, l0, l1, k0, k1, k2, cell, recipient, dl;
await step(`derive keys from the public test phrase (derivation v2, chain ${CHAIN_ID}, local factory, budget ${B})`, async () => {
  s0 = derive(0, 0); s1 = derive(0, 1); s2 = derive(0, 2); l0 = derive(1, 0); l1 = derive(1, 1);
  k0 = pubKey(s0, l0);
  return [`refs (role:index:budget) ${[s0, s1, s2, l0, l1].map((x) => x.ref).join(", ")}; seeds stay in memory, not printed`,
    `first bundle (${s0.ref} + ${l0.ref}) commitment ${k0.commitment}`];
});

await step("predict the Cell address (factory.predictCell == sign.mjs predict)", async () => {
  const onchain = getAddress(await read(FACTORY, "predictCell", [k0.commitment]));
  assert(onchain === getAddress(k0.predictedCell), "predicted address mismatch");
  assert((await read(FACTORY, "commitmentOf", [k0.statefulPublicKey, k0.pkSeed, k0.hypertreeRoot])) === k0.commitment, "commitmentOf mismatch");
  cell = onchain;
  return [`Cell ${cell}`];
});

await step("counterfactual deposit: send 1 ETH to the Cell address before it exists", async () => {
  const code = await rpc("eth_getCode", [cell, "latest"]);
  assert(code === "0x", "Cell already has code");
  const r = await sendTx({ to: cell, value: toHex(parseEther("1")), gas: toHex(50_000) });
  assert(r.status === "0x1", "deposit failed");
  assert((await rpc("eth_getCode", [cell, "latest"])) === "0x", "code appeared");
  const b = await balance(cell);
  assert(b === parseEther("1"), "balance");
  return [`code at Cell: none; balance ${formatEther(b)} ETH`];
});

await step("createCell (anyone may call; all parameters fixed by the commitment)", async () => {
  const r = await write(FACTORY, "createCell", [k0.statefulPublicKey, k0.pkSeed, k0.hypertreeRoot], 1_000_000n);
  const [c, ep, nn, ms, rc] = await read(cell, "state");
  assert(c === k0.commitment && ep === 1n && nn === 0n && ms === B && rc === 0n, "state after create");
  assert((await balance(cell)) === parseEther("1"), "pre-funded balance kept");
  return [`${txGas(r)}; state(): epoch 1, nonce 0, maxSignatures ${ms}, recoveryCount 0; balance 1 ETH kept`];
});

recipient = getAddress("0x" + keccak256(toHex("tqv offline demo recipient")).slice(26));
dl = BigInt((await pub.getBlock()).timestamp) + 3600n;
console.log(`        recipient ${recipient} (fresh: no code, zero balance); deadline now+1h`);

async function withdrawWith(s, l, leaf, amount) {
  const digest = await read(cell, "withdrawDigest", [ZERO, recipient, amount, MPG, dl]);
  const o = signAt(s, l, leaf, digest);
  assert(o.localVerify === true, "sign.mjs local verify failed");
  const before = await balance(recipient);
  const r = await write(cell, "withdraw", [ZERO, recipient, amount, MPG, dl, o.pk, o.sig], WITHDRAW_GAS);
  const got = (await balance(recipient)) - before;
  assert(got === amount, `recipient got ${got}, expected ${amount}`);
  const ep = (await read(cell, "state"))[1];
  assert(await read(cell, "isLeafUsed", [ep, leaf]), "leaf not marked");
  return { o, r, details: [`leaf ${leaf}, minPayoutGas ${MPG}, gas limit ${fmtGas(WITHDRAW_GAS)}; ${txGas(r)}; signature envelope ${kb(o.bytes)}`,
    `recipient +${formatEther(amount)} ETH; nonce now ${(await read(cell, "state"))[2]}`] };
}

let w1, w2sig;
await step("withdraw #1: 0.1 ETH, key (s0) leaf 1", async () => { w1 = await withdrawWith(s0, l0, 1, parseEther("0.1")); return w1.details; });

await step("replay of withdraw #1 (same signature, same arguments) is rejected", async () => {
  const res = await tryCall(cell, "withdraw", [ZERO, recipient, parseEther("0.1"), MPG, dl, w1.o.pk, w1.o.sig]);
  assert(res.reverted, "replay was accepted");
  assert(res.error === "LeafUsed", `expected LeafUsed, got ${res.error}`);
  return [`reverted with ${res.error}()`];
});

await step("a different message signed at already-used leaf 1 is rejected", async () => {
  // Deliberate leaf reuse, done ONLY because this is the public test phrase on a local chain.
  const amount = parseEther("0.5");
  const digest = await read(cell, "withdrawDigest", [ZERO, recipient, amount, MPG, dl]);
  const o = signAt(s0, l0, 1, digest);
  assert(o.localVerify === true, "the second leaf-1 signature should itself be cryptographically valid");
  const res = await tryCall(cell, "withdraw", [ZERO, recipient, amount, MPG, dl, o.pk, o.sig]);
  assert(res.reverted && res.error === "LeafUsed", `expected LeafUsed, got ${res.reverted ? res.error : "success"}`);
  return [`valid signature over a new digest at leaf 1 -> reverted with ${res.error}() (never reuse a leaf with a real phrase)`];
});

await step("the gas-paying account has no power: unsigned, garbage-signed and redirected calls fail", async () => {
  const st = await read(cell, "state");
  const pk = w1.o.pk;
  const unsigned = { randomizer: toHex(0n, { size: 32 }), counter: 0, chains: [], authPath: [] };
  const r1 = await tryCall(cell, "withdraw", [ZERO, DEV, parseEther("1"), MPG, dl, pk, unsigned]);
  const garbage = { randomizer: keccak256(toHex("g")), counter: 7,
    chains: Array.from({ length: 64 }, (_, i) => keccak256(toHex("chain" + i))),
    authPath: [keccak256(toHex("a0")), keccak256(toHex("a1"))] };
  const r2 = await tryCall(cell, "withdraw", [ZERO, DEV, parseEther("1"), MPG, dl, pk, garbage]);
  // Real signature for withdraw #2 (to the recipient), first submitted with `to` = the gas payer.
  const amount = parseEther("0.1");
  const digest = await read(cell, "withdrawDigest", [ZERO, recipient, amount, MPG, dl]);
  w2sig = signAt(s0, l0, 2, digest);
  const r3 = await tryCall(cell, "withdraw", [ZERO, DEV, amount, MPG, dl, w2sig.pk, w2sig.sig]);
  const r4 = await tryCall(cell, "withdraw", [ZERO, recipient, amount * 10n, MPG, dl, w2sig.pk, w2sig.sig]);
  assert(r1.reverted && r1.error === "BadLeaf", `unsigned: expected BadLeaf, got ${r1.error ?? "success"}`);
  assert(r2.reverted && r2.error === "InvalidSignature", `garbage: expected InvalidSignature, got ${r2.error ?? "success"}`);
  assert(r3.reverted && r3.error === "InvalidSignature", `redirect: expected InvalidSignature, got ${r3.error ?? "success"}`);
  assert(r4.reverted && r4.error === "InvalidSignature", `amount change: expected InvalidSignature, got ${r4.error ?? "success"}`);
  const st2 = await read(cell, "state");
  assert(st2[2] === st[2] && !(await read(cell, "isLeafUsed", [st[1], 2])), "state changed");
  return [`calls from gas payer ${DEV}:`,
    `no signature (empty authPath)          -> ${r1.error}()`,
    `garbage signature at leaf 2            -> ${r2.error}()`,
    `real leaf-2 signature, to = gas payer  -> ${r3.error}()`,
    `real leaf-2 signature, amount x10      -> ${r4.error}()`,
    `nonce and leaf 2 unchanged`];
});

await step("withdraw #2: 0.1 ETH, key (s0) leaf 2 (the signature from the previous step, as signed)", async () => {
  const before = await balance(recipient);
  const amount = parseEther("0.1");
  const r = await write(cell, "withdraw", [ZERO, recipient, amount, MPG, dl, w2sig.pk, w2sig.sig], WITHDRAW_GAS);
  assert((await balance(recipient)) - before === amount, "recipient amount");
  return [`leaf 2, minPayoutGas ${MPG}, gas limit ${fmtGas(WITHDRAW_GAS)}; ${txGas(r)}; signature envelope ${kb(w2sig.bytes)}`,
    `recipient +0.1 ETH; nonce now ${(await read(cell, "state"))[2]}`];
});

await step("withdraw #3: 0.1 ETH, key (s0) leaf 3", async () => (await withdrawWith(s0, l0, 3, parseEther("0.1"))).details);

await step("rotateKey to stateful index 1 (signed by s0 at leaf 4; stateless half carried)", async () => {
  k1 = pubKey(s1, l0);
  const digest = await read(cell, "rotateDigest", [k1.statefulPublicKey, dl]);
  const o = signAt(s0, l0, 4, digest);
  const r = await write(cell, "rotateKey", [k1.statefulPublicKey, dl, o.pk, o.sig], WITHDRAW_GAS);
  const [c, ep, nn] = await read(cell, "state");
  assert(c === k1.commitment && ep === 2n, "post-rotate state");
  return [`${txGas(r)}; signature envelope ${kb(o.bytes)}`,
    `new commitment ${c}; epoch ${ep}, nonce ${nn} (all ${B} leaves of s0 used)`];
});

await step("withdraw #4: 0.05 ETH with the new key (s1) leaf 1", async () => (await withdrawWith(s1, l0, 1, parseEther("0.05"))).details);

await step("the old key (s0) is rejected after rotation", async () => {
  const amount = parseEther("0.05");
  const digest = await read(cell, "withdrawDigest", [ZERO, recipient, amount, MPG, dl]);
  const o = signAt(s0, l0, 2, digest); // leaf 2 is still free in epoch 2, so only the key check can stop it
  const res = await tryCall(cell, "withdraw", [ZERO, recipient, amount, MPG, dl, o.pk, o.sig]);
  assert(res.reverted && res.error === "InvalidSignature", `expected InvalidSignature, got ${res.error ?? "success"}`);
  return [`old-key signature at free leaf 2 -> ${res.error}()`];
});

await step("recover to a fresh bundle (stateful index 2, stateless index 1) with the stateless signature", async () => {
  k2 = pubKey(s2, l1);
  const digest = await read(cell, "recoverDigest", [k2.statefulPublicKey, k2.pkSeed, k2.hypertreeRoot, dl]);
  const env = signer(sec(s1, l0), "stateless", "--budget", B, "--digest", digest);
  const bytes = (env.length - 2) / 2;
  const r = await write(cell, "recover", [k2.statefulPublicKey, k2.pkSeed, k2.hypertreeRoot, dl, env], RECOVER_GAS);
  const [c, ep, nn, , rc] = await read(cell, "state");
  assert(c === k2.commitment && ep === 3n && rc === 1n, "post-recover state");
  return [`${txGas(r)}; stateless envelope ${kb(bytes)}`,
    `new commitment ${c}; epoch ${ep}, nonce ${nn}, recoveryCount ${rc}`];
});

await step("withdraw #5: 0.05 ETH with the recovered key (s2) leaf 1", async () => (await withdrawWith(s2, l1, 1, parseEther("0.05"))).details);

await step("rebuild the current key from the phrase + on-chain state() alone", async () => {
  const [c, ep, , , rc] = await read(cell, "state");
  // SPEC section 8 / tools/e2e-fork.mjs: with keys derived sequentially, every epoch change installs
  // the next stateful index, so stateful index = epoch - 1 and stateless index = recoveryCount.
  const rs = derive(0, Number(ep) - 1), rl = derive(1, Number(rc));
  const rebuilt = pubKey(rs, rl);
  assert(rebuilt.commitment === c, "rebuilt commitment differs");
  return [`state(): epoch ${ep}, recoveryCount ${rc} -> refs ${rs.ref} + ${rl.ref}`,
    `rebuilt commitment ${rebuilt.commitment} == on-chain commitment`];
});

await step("final balances add up", async () => {
  const cb = await balance(cell), rb = await balance(recipient);
  assert(rb === parseEther("0.4") && cb === parseEther("0.6"), `cell ${formatEther(cb)}, recipient ${formatEther(rb)}`);
  return [`Cell ${formatEther(cb)} ETH, recipient ${formatEther(rb)} ETH (5 withdrawals)`];
});

console.log("");
console.log("ERC-20 path: not exercised here (a token contract would need a compiler); covered by the forge tests.");
summaryAndExit();
