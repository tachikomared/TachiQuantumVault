#!/usr/bin/env node
// Test for derivation v2 and the no-secrets-on-argv rule (round 3, C2 + C3). Run from the project root:
//   node tools/test-derive.mjs
// The INDEPENDENT implementation below uses only node:crypto (PBKDF2 + a hand-written HKDF over
// createHmac); it shares no code with tools/sign.mjs (@scure/bip39 + @noble/hashes).
import { createHmac, pbkdf2Sync } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let pass = 0, failn = 0;
const ok = (c, m) => { if (c) { pass++; console.log("PASS " + m); } else { failn++; console.log("FAIL " + m); } };

// ---- independent implementation ----
const DOMAIN = "TachiQuantumVault/seed-derivation/v2";
const bip39Seed = (m, p) => pbkdf2Sync(Buffer.from(m.normalize("NFKD"), "utf8"), Buffer.from(("mnemonic" + p).normalize("NFKD"), "utf8"), 2048, 64, "sha512");
const be = (x, n) => { let v = BigInt(x); const b = Buffer.alloc(n); for (let i = n - 1; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; } if (v !== 0n) throw new Error("overflow"); return b; };
function hkdfSha512(ikm, salt, info, L) {
  const prk = createHmac("sha512", salt).update(ikm).digest();
  let t = Buffer.alloc(0), out = Buffer.alloc(0);
  for (let i = 1; out.length < L; i++) { t = createHmac("sha512", prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest(); out = Buffer.concat([out, t]); }
  return out.subarray(0, L);
}
function indep(v) {
  const info = Buffer.concat([Buffer.from(DOMAIN, "utf8"), Buffer.from([0]), be(v.chainId, 32), Buffer.from(v.factory.slice(2), "hex"),
    be(v.account, 32), Buffer.from([v.role]), be(v.index, 32), be(v.budget, 32)]);
  return "0x" + hkdfSha512(bip39Seed(v.mnemonic, v.passphrase), Buffer.from(DOMAIN, "utf8"), info, 32).toString("hex");
}

const run = (args, input) => execFileSync("node", ["tools/sign.mjs", ...args], { input, encoding: "utf8", maxBuffer: 1 << 28 });
const derive = (v) => JSON.parse(run(["derive", "--chain", v.chainId, "--factory", v.factory, "--account", v.account, "--role", String(v.role),
  "--index", v.index, "--budget", v.budget], JSON.stringify({ mnemonic: v.mnemonic, passphrase: v.passphrase }))).seed;

// 1. the independent PBKDF2 reproduces BIP-39's official TREZOR vector
const M1 = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
ok(bip39Seed(M1, "TREZOR").toString("hex") ===
  "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04",
  "BIP-39 official vector (TREZOR) reproduced by the independent PBKDF2");

// 2. every committed vector: independent == committed == sign.mjs; statefulPkSeed re-derived by wasm keygen
const V = JSON.parse(fs.readFileSync("tools/vectors/derive-v2.json", "utf8")).vectors;
V.forEach((v, i) => {
  const a = indep(v), b = derive(v);
  ok(a === v.seed && b === v.seed, `vector ${i}: independent == committed == sign.mjs (${v.seed.slice(0, 18)}...)`);
  if (v.role === 0) {
    const k = JSON.parse(run(["key", "--budget", v.budget], JSON.stringify({ seed: v.seed })));
    ok(k.statefulPkSeed === v.statefulPkSeed, `vector ${i}: statefulPkSeed from wasm keygen == committed`);
  }
});
ok(new Set(V.map((v) => v.seed)).size === V.length, "all vector seeds distinct (budget, role, index, chain, factory, passphrase, mnemonic each change the seed)");
ok(V[0].seed !== V[1].seed && V[0].statefulPkSeed !== V[1].statefulPkSeed, "budget 16 vs 32: different seed and different statefulPkSeed");
ok(V[8].chainId === "18446744073709551617" && indep(V[8]) === V[8].seed, "chain id > 2^64, account > 2^32, index > 2^40 used at full width");

// 3. secrets on argv are refused with exit 2 and the value is never echoed
const SECRET = "0x" + "ab".repeat(32);
for (const f of ["--seed", "--stateless-seed", "--master", "--mnemonic", "--passphrase", "--secrets"]) {
  for (const form of [[f, SECRET], [f + "=" + SECRET]]) {
    const r = spawnSync("node", ["tools/sign.mjs", "key", "--budget", "16", ...form], { input: "", encoding: "utf8" });
    ok(r.status === 2 && !(r.stdout + r.stderr).includes(SECRET.slice(2)), `argv ${form.length === 1 ? f + "=<v>" : f + " <v>"} refused with exit 2, value not echoed`);
  }
}
// 4. input validation
const bad = (args, input, m) => { const r = spawnSync("node", ["tools/sign.mjs", ...args], { input, encoding: "utf8" }); ok(r.status === 2, m); };
const d = (o) => ["derive", "--chain", "8453", "--factory", "0x5FbDB2315678afecb367f032d93F642f64180aa3", "--account", "0", "--index", "0", ...o];
const sec = JSON.stringify({ mnemonic: M1, passphrase: "" });
bad(d(["--role", "0", "--budget", "16"]), JSON.stringify({ mnemonic: "abandon ".repeat(11) + "abandon", passphrase: "" }), "mnemonic with a bad checksum rejected");
bad(d(["--role", "1", "--budget", "16"]), sec, "stateless role with non-zero budget rejected");
bad(d(["--role", "0", "--budget", "0"]), sec, "stateful role with budget 0 rejected");
bad(d(["--role", "0", "--budget", "257"]), sec, "stateful role with budget 257 rejected");
bad(d(["--role", "2", "--budget", "16"]), sec, "role 2 rejected");
bad(["derive", "--chain", "8453", "--factory", "0x5FbDB2315678afecb367f032d93F642f64180aa", "--account", "0", "--index", "0", "--role", "0", "--budget", "16"], sec, "19-byte factory rejected");
// 5. --secrets-file gives the same seed as stdin
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tqv-")), "s.json");
fs.writeFileSync(tmp, sec, { mode: 0o600 });
const viaFile = JSON.parse(run([...d(["--role", "0", "--budget", "16"]), "--secrets-file", tmp], "")).seed;
fs.rmSync(path.dirname(tmp), { recursive: true });
ok(viaFile === V[0].seed, "--secrets-file gives the same seed as stdin");

console.log(`derive-v2 test: ${pass} passed, ${failn} failed`);
process.exit(failn ? 1 : 0);
