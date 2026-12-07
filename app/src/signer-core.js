// SPDX-License-Identifier: AGPL-3.0-or-later
// signer-core.js: key generation and signing on top of Quip Network's SHRINCS wasm signer
// (@quip.network/hashsigs-wasm 0.2.1, profile 256s-keccak, AGPL-3.0-or-later).
// Same steps as tools/sign.mjs keys()/sign: grafted bundle (stateful half from one seed, stateless
// half from another), commitment check, signAtLeaf only (never the auto-advancing sign()).
// This module holds secret key material; in the page it runs only inside the Web Worker.
import { bytesToHex, concatBytes, u32be } from "./bytes.js";

export function makeSigner(hashsigs) {
  const { shrincs, profileName } = hashsigs;
  if (profileName !== "shrincs-256s-keccak") throw new Error("wrong signer profile " + profileName);
  let keys = null;
  return {
    profileName,
    /** Build the bundle; returns public parts only. */
    keygen(statefulSeed, statelessSeed, budget) {
      if (!(Number.isInteger(budget) && budget >= 1 && budget <= 256)) throw new Error("budget must be 1..256");
      const t0 = Date.now();
      const kA = shrincs.keygen(statefulSeed, budget);
      const kB = shrincs.keygen(statelessSeed, budget);
      const k = { ...kA, stateless: kB.stateless };
      k.publicKeyCommitment = shrincs.computePublicKeyCommitment(k);
      keys = k;
      const sp = k.stateful.publicKey;
      return {
        statefulPublicKey: bytesToHex(concatBytes(sp.pkSeed, sp.root, u32be(sp.maxSignatures))),
        pkSeed: bytesToHex(k.stateless.publicKey.pkSeed),
        hypertreeRoot: bytesToHex(k.stateless.publicKey.root),
        commitment: bytesToHex(k.publicKeyCommitment),
        maxSignatures: sp.maxSignatures,
        ms: Date.now() - t0,
      };
    },
    /** Stateful signature at an explicit leaf. The caller must have reserved (leaf, digest) first. */
    signAtLeaf(digest, leaf, expectCommitment) {
      if (!keys) throw new Error("no key loaded");
      const c = bytesToHex(keys.publicKeyCommitment);
      if (c.toLowerCase() !== String(expectCommitment).toLowerCase()) throw new Error("loaded key does not match the expected commitment");
      if (!(Number.isInteger(leaf) && leaf >= 1 && leaf <= keys.stateful.publicKey.maxSignatures)) throw new Error("leaf out of range");
      const t0 = Date.now();
      const env = shrincs.signAtLeaf(digest, keys, leaf);
      let localVerify = false;
      try { localVerify = shrincs.verify(env, digest, keys.publicKeyCommitment) === true; } catch { localVerify = false; }
      return { envelope: bytesToHex(env), localVerify, ms: Date.now() - t0 };
    },
    forget() { keys = null; },
  };
}
