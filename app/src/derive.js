// SPDX-License-Identifier: AGPL-3.0-or-later
// derive.js: BIP-39 phrase handling and TachiQuantumVault derivation v2 (pure JS, no WASM).
//
// The derivation is copied from tools/sign.mjs (function deriveV2, round 3 C2) with die() replaced
// by thrown errors. It must stay byte-for-byte compatible: test/derive.test.mjs checks it against
// tools/vectors/derive-v2.json.
//
//   ikm  = BIP-39 seed = PBKDF2-HMAC-SHA512(NFKD(mnemonic), "mnemonic" || NFKD(passphrase), 2048, 64)
//   salt = utf8("TachiQuantumVault/seed-derivation/v2")
//   info = salt || 0x00 || uint256be(chainId) || factory (20 bytes) || uint256be(account)
//          || uint8(role) || uint256be(index) || uint256be(budget)
//   seed = HKDF-SHA512(ikm, salt, info, 32)
//   role 0 = stateful half (budget 1..256), role 1 = stateless half (budget 0).
import { hkdf } from "@noble/hashes/hkdf";
import { sha512 } from "@noble/hashes/sha512";
import { keccak_256 } from "@noble/hashes/sha3";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { hexToBytes, bytesToHex, concatBytes, u256be, u32be, isAddressLike } from "./bytes.js";

export const DOMAIN = "TachiQuantumVault/seed-derivation/v2";
export const BUDGET = 256; // stateful budget the page uses (MAX_BUDGET)
export const ACCOUNT = 0;
const te = new TextEncoder();

/** Normalise user input: lower case, single spaces. */
export function normalizePhrase(s) {
  return String(s || "").normalize("NFKD").trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}
/** 24-word English phrase from WebCrypto randomness (@scure/bip39 uses crypto.getRandomValues). */
export const newPhrase = () => generateMnemonic(wordlist, 256);
export const isValidPhrase = (m) => validateMnemonic(normalizePhrase(m), wordlist);
export { wordlist };

/** BIP-39 seed (64 bytes). Kept separate so the UI can compute it once per phrase. */
export function bip39Seed(mnemonic, passphrase = "") {
  if (typeof mnemonic !== "string" || !validateMnemonic(mnemonic, wordlist)) throw new Error("invalid BIP-39 phrase (English wordlist, checksum)");
  if (typeof passphrase !== "string") throw new Error("passphrase must be a string");
  return mnemonicToSeedSync(mnemonic, passphrase);
}

/** Derivation v2 from an already computed BIP-39 seed. Returns a 32-byte Uint8Array. */
export function deriveFromIkm(ikm, chainId, factory, account, role, index, budget) {
  if (!isAddressLike(factory)) throw new Error("factory is not an address");
  const c = BigInt(chainId); if (c === 0n) throw new Error("chain must be non-zero");
  const r = BigInt(role); if (r !== 0n && r !== 1n) throw new Error("role must be 0 or 1");
  const b = BigInt(budget);
  if (r === 0n && (b < 1n || b > 256n)) throw new Error("stateful role needs budget 1..256");
  if (r === 1n && b !== 0n) throw new Error("stateless role needs budget 0");
  const info = concatBytes(te.encode(DOMAIN), new Uint8Array([0]), u256be(c), hexToBytes(factory.toLowerCase()),
    u256be(account), new Uint8Array([Number(r)]), u256be(index), u256be(b));
  return hkdf(sha512, ikm, te.encode(DOMAIN), info, 32);
}

/** Convenience wrapper with the same argument order as tools/sign.mjs deriveV2. Returns 0x hex. */
export function deriveV2(mnemonic, passphrase, chainId, factory, account, role, index, budget) {
  return bytesToHex(deriveFromIkm(bip39Seed(mnemonic, passphrase ?? ""), chainId, factory, account, role, index, budget));
}

/**
 * Seeds of the current key bundle for a Cell state (SPEC section 8, tools/demo-local.mjs):
 * stateful index = epoch - 1, stateless index = recoveryCount. A new vault is epoch 1, recoveryCount 0.
 */
export function bundleSeeds(ikm, chainId, factory, epoch = 1n, recoveryCount = 0n) {
  const ep = BigInt(epoch);
  if (ep < 1n) throw new Error("epoch starts at 1");
  return {
    statefulSeed: deriveFromIkm(ikm, chainId, factory, ACCOUNT, 0, ep - 1n, BUDGET),
    statelessSeed: deriveFromIkm(ikm, chainId, factory, ACCOUNT, 1, BigInt(recoveryCount), 0),
    ref: `0:${ep - 1n}:${BUDGET} + 1:${BigInt(recoveryCount)}:0`,
  };
}

/** 68-byte stateful public key = pkSeed(32) || root(32) || uint32be(maxSignatures). */
export const statefulPublicKey = (pkSeed, root, maxSignatures) => concatBytes(pkSeed, root, u32be(maxSignatures));

/** SPEC section 2 commitment, computed independently of the WASM. */
export function commitmentOf(statefulPk68, pkSeed, hypertreeRoot) {
  if (statefulPk68.length !== 68) throw new Error("stateful key must be 68 bytes");
  return keccak_256(concatBytes(te.encode("shrincs-public-key/shrincs-256s-keccak"), statefulPk68, pkSeed, hypertreeRoot));
}
