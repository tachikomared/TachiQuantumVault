#!/usr/bin/env node
// B7 smoke test on Base mainnet (8453). Exactly three transactions from the deployer wallet:
// createCell, 0.00001 ETH into the Cell, withdraw it back. Stops at the first failure, never retries.
// Secrets: deployer key and one-time mnemonic are read from files whose paths come from env;
// neither is printed. Seeds go to tools/sign.mjs on stdin only.
import { createPublicClient, createWalletClient, http, parseEther, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { execFileSync } from "child_process";
import fs from "fs";

const RPC = "https://base-rpc.publicnode.com";
const FACTORY = getAddress("0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4");
const IMPL = getAddress("0x55d39a40571A260517049BFcBC6D9d3c45389009");
const DEPLOYER = getAddress("0x0059C6474D9A8F476a2F980dA09Fa5DED8979773");
const ZERO = "0x0000000000000000000000000000000000000000";
const AMOUNT = parseEther("0.00001");
const MPG = 200000, B = 4, LEAF = 1;
const J = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x));
const log = (...a) => console.log(...a.map((x) => (typeof x === "string" ? x : J(x))));
const die = (m) => { log("STOP", m); process.exit(1); };

const art = (n) => JSON.parse(fs.readFileSync(`out/${n}.sol/${n}.json`, "utf8"));
const F = art("TachiQuantumVaultFactory"), C = art("TachiQuantumCell");
const account = privateKeyToAccount(fs.readFileSync(process.env.DEPLOYER_KEY_FILE, "utf8").trim());
if (account.address !== DEPLOYER) die("key does not match deployer");
const mnemonic = fs.readFileSync(process.env.SMOKE_MNEMONIC_FILE, "utf8").trim();
const pub = createPublicClient({ chain: base, transport: http(RPC) });
const wal = createWalletClient({ chain: base, transport: http(RPC), account });
if ((await pub.getChainId()) !== 8453) die("not Base");
if (getAddress(await pub.readContract({ address: FACTORY, abi: F.abi, functionName: "implementation" })) !== IMPL) die("implementation mismatch");

const sign = (secrets, ...a) => execFileSync("node", ["tools/sign.mjs", ...a.map(String)], { input: JSON.stringify(secrets), encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const derive = (role, index, budget) => JSON.parse(sign({ mnemonic, passphrase: "" }, "derive", "--chain", 8453, "--factory", FACTORY, "--account", 0, "--role", role, "--index", index, "--budget", budget)).seed;
const secrets = { seed: derive(0, 0, B), statelessSeed: derive(1, 0, 0) };
const k = JSON.parse(sign(secrets, "key", "--budget", B, "--factory", FACTORY, "--impl", IMPL));
const cell = getAddress(k.predictedCell);
if (getAddress(await pub.readContract({ address: FACTORY, abi: F.abi, functionName: "predictCell", args: [k.commitment] })) !== cell) die("predictCell mismatch");
if (((await pub.getBytecode({ address: cell })) ?? "0x") !== "0x") die("cell already exists");
log("key derived (refs 0:0:4, 1:0:0)", { commitment: k.commitment, cell });

const rcpt = async (hash, label) => {
  const r = await pub.waitForTransactionReceipt({ hash });
  log(label, { tx: hash, block: r.blockNumber, status: r.status, gasUsed: r.gasUsed });
  if (r.status !== "success") die(label + " reverted");
  return r;
};

// tx 1: createCell
const s1 = await pub.simulateContract({ account, address: FACTORY, abi: F.abi, functionName: "createCell", args: [k.statefulPublicKey, k.pkSeed, k.hypertreeRoot] });
await rcpt(await wal.writeContract(s1.request), "tx1 createCell");
if ((await pub.readContract({ address: cell, abi: C.abi, functionName: "commitment" })) !== k.commitment) die("cell commitment mismatch");

// tx 2: 0.00001 ETH into the Cell
const g2 = await pub.estimateGas({ account, to: cell, value: AMOUNT });
await rcpt(await wal.sendTransaction({ to: cell, value: AMOUNT, gas: g2 + 10000n }), "tx2 fund cell 0.00001 ETH");
const cb = await pub.getBalance({ address: cell });
log("cell balance", { wei: cb });
if (cb !== AMOUNT) die("cell balance != amount");

// tx 3: withdraw back to the deployer, leaf 1
const dl = (await pub.getBlock()).timestamp + 1800n;
const digest = await pub.readContract({ address: cell, abi: C.abi, functionName: "withdrawDigest", args: [ZERO, DEPLOYER, AMOUNT, MPG, dl] });
log("leaf reserved before signing", { commitment: k.commitment, epoch: 1, leaf: LEAF });
const o = JSON.parse(sign(secrets, "sign", "--budget", B, "--leaf", LEAF, "--digest", digest));
if (o.localVerify !== true) die("local verify failed");
const args = [ZERO, DEPLOYER, AMOUNT, MPG, dl, o.pk, o.sig];
const s3 = await pub.simulateContract({ account, address: cell, abi: C.abi, functionName: "withdraw", args, gas: 900000n });
if (s3.result !== true) die("simulated payout returned false");
const r3 = await rcpt(await wal.writeContract({ ...s3.request, gas: 900000n }), "tx3 withdraw 0.00001 ETH back, leaf 1");
const ev = r3.logs.filter((l) => getAddress(l.address) === cell).map((l) => l.topics[0]);
log("cell events", ev);
log("after", { cellBalance: await pub.getBalance({ address: cell }), nonce: await pub.readContract({ address: cell, abi: C.abi, functionName: "nonce" }) });
log("SMOKE PASS");
