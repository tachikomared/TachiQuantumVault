// SPDX-License-Identifier: AGPL-3.0-or-later
// derive.test.mjs: app/src/derive.js reproduces tools/vectors/derive-v2.json (seed and, where given,
// the statefulPkSeed from wasm keygen), and the commitment computed in JS equals the wasm one.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadHashSigs } from "@quip.network/hashsigs-wasm/256s-keccak";
import { deriveV2, bip39Seed, bundleSeeds, statefulPublicKey, commitmentOf, isValidPhrase, newPhrase, normalizePhrase } from "../src/derive.js";
import { makeSigner } from "../src/signer-core.js";
import { bytesToHex, hexToBytes } from "../src/bytes.js";
import { REPO } from "./anvil-env.mjs";

const V = JSON.parse(fs.readFileSync(path.join(REPO, "tools", "vectors", "derive-v2.json"), "utf8"));
const hs = await loadHashSigs();

test("derivation v2 matches every vector in tools/vectors/derive-v2.json", () => {
  assert.equal(V.scheme, "TachiQuantumVault/seed-derivation/v2");
  assert.ok(V.vectors.length >= 9);
  for (const v of V.vectors) {
    const seed = deriveV2(v.mnemonic, v.passphrase, v.chainId, v.factory, v.account, v.role, v.index, v.budget);
    assert.equal(seed, v.seed, `seed for ${v.chainId}/${v.factory}/${v.role}/${v.index}/${v.budget}`);
    if (v.statefulPkSeed) {
      const k = hs.shrincs.keygen(hexToBytes(seed), Number(v.budget));
      assert.equal(bytesToHex(k.stateful.publicKey.pkSeed), v.statefulPkSeed, "statefulPkSeed");
    }
  }
});

test("JS commitment equals the wasm commitment for a grafted budget-256 bundle", () => {
  const ikm = bip39Seed("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
  const s = bundleSeeds(ikm, 31337, "0x5FbDB2315678afecb367f032d93F642f64180aa3", 1n, 0n);
  const signer = makeSigner(hs);
  const t0 = Date.now();
  const k = signer.keygen(s.statefulSeed, s.statelessSeed, 256);
  console.log(`# keygen (2 x wasm keygen, budget 256) in Node: ${Date.now() - t0} ms`);
  const c = commitmentOf(hexToBytes(k.statefulPublicKey), hexToBytes(k.pkSeed), hexToBytes(k.hypertreeRoot));
  assert.equal(bytesToHex(c), k.commitment);
  assert.equal(k.maxSignatures, 256);
  assert.equal(hexToBytes(k.statefulPublicKey).length, 68);
  assert.deepEqual(statefulPublicKey(hexToBytes(k.statefulPublicKey).slice(0, 32), hexToBytes(k.statefulPublicKey).slice(32, 64), 256), hexToBytes(k.statefulPublicKey));
});

test("bundle seeds use stateful index epoch-1 and stateless index recoveryCount", () => {
  const m = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  const ikm = bip39Seed(m);
  const f = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const s = bundleSeeds(ikm, 8453, f, 3n, 1n);
  assert.equal(bytesToHex(s.statefulSeed), deriveV2(m, "", 8453, f, 0, 0, 2, 256));
  assert.equal(bytesToHex(s.statelessSeed), deriveV2(m, "", 8453, f, 0, 1, 1, 0));
  assert.throws(() => bundleSeeds(ikm, 8453, f, 0n, 0n));
});

test("phrase helpers: new phrases are 24 valid words; bad checksum is rejected", () => {
  const p = newPhrase();
  assert.equal(p.split(" ").length, 24);
  assert.ok(isValidPhrase(p));
  assert.ok(!isValidPhrase("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon"));
  assert.equal(normalizePhrase("  Abandon   ABOUT \n"), "abandon about");
  assert.throws(() => bip39Seed("not a phrase"));
});
