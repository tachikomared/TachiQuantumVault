// SPDX-License-Identifier: AGPL-3.0-or-later
// anvil-env.mjs: start a throwaway local anvil and place the contracts on it WITHOUT compiling,
// exactly as tools/demo-local.mjs does: verifier + sibling runtime code from test/fixtures/*.hex
// via anvil_setCode (codehashes checked), factory from the Base mainnet creation bytes in
// evidence/deploy/broadcast_run-latest.json. Local chain only (127.0.0.1, chain id 31337).
//
//   node test/anvil-env.mjs            starts anvil, deploys, prints JSON {rpc, factory, impl, pid}, keeps running
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256 } from "viem";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, "..", "..");
export const ANVIL = process.env.ANVIL || "/home/claude/quip/tools/foundry/anvil";
export const VERIFIER = "0xF2f9E6D692da41b089c3c261c41509669eEc5567";
export const SIBLING = "0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864";
const VERIFIER_CODEHASH = "0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426";
const SIBLING_CODEHASH = "0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954";

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
  s.on("error", rej);
});

export async function rpcCall(url, method, params = []) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) { const e = new Error(j.error.message); e.data = j.error.data; throw e; }
  return j.result;
}

export async function startAnvil() {
  const port = await freePort();
  const proc = spawn(ANVIL, ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"], { stdio: "ignore" });
  const rpc = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try { if (await rpcCall(rpc, "eth_chainId")) return { rpc, proc, stop: () => proc.kill() }; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error("anvil did not start");
}

async function waitReceipt(rpc, hash) {
  for (let i = 0; i < 300; i++) {
    const r = await rpcCall(rpc, "eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("no receipt");
}

export async function deployLocal(rpc) {
  const cv = String(await rpcCall(rpc, "web3_clientVersion"));
  const cid = Number(await rpcCall(rpc, "eth_chainId"));
  if (!cv.toLowerCase().startsWith("anvil/") || cid !== 31337) throw new Error("refusing: not a local anvil with chain id 31337");
  for (const [addr, file, pin] of [[VERIFIER, "verifier.runtime.hex", VERIFIER_CODEHASH], [SIBLING, "sibling.runtime.hex", SIBLING_CODEHASH]]) {
    let hex = fs.readFileSync(path.join(REPO, "test", "fixtures", file), "utf8").trim();
    if (!hex.startsWith("0x")) hex = "0x" + hex;
    if (keccak256(hex) !== pin) throw new Error(file + " codehash mismatch");
    await rpcCall(rpc, "anvil_setCode", [addr, hex]);
  }
  const bc = JSON.parse(fs.readFileSync(path.join(REPO, "evidence", "deploy", "broadcast_run-latest.json"), "utf8"));
  const tx = bc.transactions.find((t) => t.transactionType === "CREATE" && t.contractName === "TachiQuantumVaultFactory");
  const [dev] = await rpcCall(rpc, "eth_accounts");
  const hash = await rpcCall(rpc, "eth_sendTransaction", [{ from: dev, data: tx.transaction.input, gas: "0x4c4b40" }]);
  const r = await waitReceipt(rpc, hash);
  if (r.status !== "0x1") throw new Error("factory creation reverted");
  const factory = r.contractAddress;
  const implWord = await rpcCall(rpc, "eth_call", [{ to: factory, data: "0x5c60da1b" }, "latest"]); // implementation()
  const impl = "0x" + implWord.slice(26);
  return { factory, impl, dev };
}

/** Send ETH from an unlocked anvil account. */
export async function fund(rpc, from, to, weiHex) {
  const h = await rpcCall(rpc, "eth_sendTransaction", [{ from, to, value: weiHex, gas: "0x186a0" }]);
  const r = await waitReceipt(rpc, h);
  if (r.status !== "0x1") throw new Error("funding failed");
  return h;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = await startAnvil();
  const d = await deployLocal(a.rpc);
  console.log(JSON.stringify({ rpc: a.rpc, factory: d.factory, impl: d.impl, dev: d.dev, pid: a.proc.pid }));
  process.on("SIGTERM", () => { a.stop(); process.exit(0); });
  process.on("SIGINT", () => { a.stop(); process.exit(0); });
  setInterval(() => {}, 1 << 30);
}
