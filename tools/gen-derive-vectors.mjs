#!/usr/bin/env node
// Generates tools/vectors/derive-v2.json from tools/sign.mjs (derivation v2).
// PUBLIC TEST MNEMONICS ONLY. Run from the project root:  node tools/gen-derive-vectors.mjs > tools/vectors/derive-v2.json
// tools/test-derive.mjs then re-checks every vector against an independent node:crypto implementation.
import { execFileSync } from "node:child_process";

const M1 = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const M2 = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const F1 = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const F2 = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const base = { mnemonic: M1, passphrase: "", chainId: "8453", factory: F1, account: "0", role: 0, index: "0", budget: "16" };
const cases = [
  { ...base },                                         // 0 reference
  { ...base, budget: "32" },                           // 1 same seed material, other budget
  { ...base, role: 1, budget: "0" },                   // 2 stateless half
  { ...base, index: "1" },                             // 3 next index
  { ...base, chainId: "84532" },                       // 4 other chain
  { ...base, factory: F2 },                            // 5 other factory
  { ...base, passphrase: "TREZOR" },                   // 6 passphrase
  { ...base, mnemonic: M2 },                           // 7 other mnemonic
  { ...base, chainId: "18446744073709551617", account: "4294967296", index: "1099511627776", budget: "256" }, // 8 > 2^64 / 2^32 / 2^40
];
const run = (args, input) => execFileSync("node", ["tools/sign.mjs", ...args], { input, encoding: "utf8", maxBuffer: 1 << 28 });
const vectors = cases.map((c) => {
  const d = JSON.parse(run(["derive", "--chain", c.chainId, "--factory", c.factory, "--account", c.account, "--role", String(c.role),
    "--index", c.index, "--budget", c.budget], JSON.stringify({ mnemonic: c.mnemonic, passphrase: c.passphrase })));
  let statefulPkSeed = null;
  if (c.role === 0) statefulPkSeed = JSON.parse(run(["key", "--budget", c.budget], JSON.stringify({ seed: d.seed }))).statefulPkSeed;
  return { ...c, seed: d.seed, statefulPkSeed };
});
console.log(JSON.stringify({ scheme: "TachiQuantumVault/seed-derivation/v2", note: "PUBLIC TEST MNEMONICS ONLY", vectors }, null, 2));
