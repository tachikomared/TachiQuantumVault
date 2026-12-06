#!/usr/bin/env node
// TachiQuantumVault test signer. TEST TOOLING ONLY: do not use with real funds or real seeds
// on a machine you do not control. Uses @quip.network/hashsigs-wasm/256s-keccak (AGPL-3.0-or-later).
//
// SECRETS ARE NEVER TAKEN ON ARGV (round 3, C3). Every secret (mnemonic, passphrase, seed,
// stateless seed) is read as ONE JSON object from stdin, or from --secrets-file <path>.
// Passing --seed, --stateless-seed, --master, --mnemonic, --passphrase or --secrets on the
// command line is refused with exit code 2 (the value is never echoed).
//
//   derive    --chain <id> --factory <addr> --account <n> --role <0|1> --index <n> --budget <n>
//             secrets: {"mnemonic": "...", "passphrase": ""}
//             prints {"scheme","seed",...}: derivation v2 (see below)
//   key       --budget <n> [--factory <addr> --impl <addr>]
//             secrets: {"seed": "0x32B", "statelessSeed": "0x32B" (optional, grafted bundle)}
//             prints statefulPublicKey, pkSeed, hypertreeRoot, commitment (and predictedCell)
//   sign      --budget <n> --leaf <l> --digest <0x32B>        secrets as for key
//             prints the stateful envelope abi.encode(PublicKey, Signature) for the Cell digest
//   stateless --budget <n> --digest <0x32B>                   secrets as for key
//             prints the recover envelope abi.encode(PublicKey, SPHINCSPlusC.Signature)
//   predict   --factory <addr> --impl <addr> --commitment <0x32B>   (no secrets)
//
// Derivation v2 (round 3, C2; our own scheme, NOT Quip's SDK path, see QUESTIONS.md Q10):
//   ikm  = BIP-39 seed = PBKDF2-HMAC-SHA512(NFKD(mnemonic), "mnemonic" || NFKD(passphrase), 2048, 64)
//          (mnemonic checksum validated against the English wordlist)
//   salt = utf8("TachiQuantumVault/seed-derivation/v2")
//   info = utf8("TachiQuantumVault/seed-derivation/v2") || 0x00
//          || uint256be(chainId) || factory (20 bytes) || uint256be(account)
//          || uint8(role) || uint256be(index) || uint256be(budget)
//   seed = HKDF-SHA512(ikm, salt, info, L = 32)
//   role 0 = stateful half (budget 1..256), role 1 = stateless half (budget must be 0).
//   Every field is full width: nothing is truncated or reduced modulo anything.
//
// Leaf discipline is YOUR job: record (commitment, epoch, leaf) durably BEFORE signing and never
// sign a second message at that leaf (SPEC section 8). This tool keeps no state.
import fs from "node:fs";
import { loadHashSigs } from "@quip.network/hashsigs-wasm/256s-keccak";
import { keccak_256 } from "@noble/hashes/sha3";
import { hkdf } from "@noble/hashes/hkdf";
import { sha512 } from "@noble/hashes/sha512";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { encodeAbiParameters, decodeAbiParameters, toHex, hexToBytes, getContractAddress, concat, isAddress } from "viem";

const die = (code, msg) => { console.error(msg); process.exit(code); };
const SECRET_FLAGS = new Set(["seed", "stateless-seed", "master", "mnemonic", "passphrase", "secrets"]);
const argv = process.argv.slice(2);
const cmd = argv[0];
const args = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) die(2, "unexpected positional argument (secrets are never accepted on argv)");
  const eq = a.indexOf("=");
  const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
  if (SECRET_FLAGS.has(name)) die(2, `refused: --${name} on the command line. Secrets are read only from stdin (JSON) or --secrets-file <path>.`);
  if (eq >= 0) args[name] = a.slice(eq + 1);
  else { args[name] = argv[i + 1]; i++; }
}
const te = new TextEncoder();
const u32be = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, false); return b; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const need = (k) => { if (args[k] === undefined) die(2, `missing --${k}`); return args[k]; };

function readSecrets() {
  let raw;
  try { raw = args["secrets-file"] ? fs.readFileSync(args["secrets-file"], "utf8") : fs.readFileSync(0, "utf8"); }
  catch { die(2, "could not read secrets (stdin or --secrets-file)"); }
  try { return JSON.parse(raw); } catch { die(2, "secrets are not valid JSON"); }
}
const hex32 = (v, what) => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v)) die(2, `${what} must be a 0x-prefixed 32-byte hex string`);
  return hexToBytes(v);
};

// ---- derivation v2 ----
export const DOMAIN = "TachiQuantumVault/seed-derivation/v2";
const U256_MAX = (1n << 256n) - 1n;
function u256(x, what) {
  let v;
  try { v = BigInt(x); } catch { die(2, `${what} is not an integer`); }
  if (v < 0n || v > U256_MAX) die(2, `${what} out of uint256 range`);
  const b = new Uint8Array(32); let t = v;
  for (let i = 31; i >= 0; i--) { b[i] = Number(t & 0xffn); t >>= 8n; }
  return { v, b };
}
function deriveV2(mnemonic, passphrase, chainId, factory, account, role, index, budget) {
  if (typeof mnemonic !== "string" || !validateMnemonic(mnemonic, wordlist)) die(2, "invalid BIP-39 mnemonic (English wordlist, checksum)");
  if (passphrase !== undefined && typeof passphrase !== "string") die(2, "passphrase must be a string");
  if (!isAddress(factory, { strict: false })) die(2, "factory is not an address");
  const c = u256(chainId, "chain"); if (c.v === 0n) die(2, "chain must be non-zero");
  const r = u256(role, "role"); if (r.v !== 0n && r.v !== 1n) die(2, "role must be 0 (stateful) or 1 (stateless)");
  const bud = u256(budget, "budget");
  if (r.v === 0n && (bud.v < 1n || bud.v > 256n)) die(2, "stateful role needs budget 1..256");
  if (r.v === 1n && bud.v !== 0n) die(2, "stateless role needs budget 0");
  const ikm = mnemonicToSeedSync(mnemonic, passphrase ?? "");
  const info = cat(te.encode(DOMAIN), new Uint8Array([0]), c.b, hexToBytes(factory.toLowerCase()), u256(account, "account").b,
    new Uint8Array([Number(r.v)]), u256(index, "index").b, bud.b);
  return toHex(hkdf(sha512, ikm, te.encode(DOMAIN), info, 32));
}

const PublicKeyT = { type: "tuple", components: [
  { name: "statefulPublicKey", type: "bytes" }, { name: "publicKeyCommitment", type: "bytes" },
  { name: "pkSeed", type: "bytes" }, { name: "hypertreeRoot", type: "bytes" } ] };
const StatefulSigT = { type: "tuple", components: [
  { name: "randomizer", type: "bytes32" }, { name: "counter", type: "uint32" },
  { name: "chains", type: "bytes32[]" }, { name: "authPath", type: "bytes32[]" } ] };

const OP_VERIFY_STATELESS = keccak_256(te.encode("shrincs-verify-stateless"));
const statelessRaw = (c, h) => keccak_256(cat(OP_VERIFY_STATELESS, u32be(1), c, h));

function predict(factory, impl, commitment) {
  // EIP-1167 init code as used by OpenZeppelin Clones v5
  const init = concat(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", impl, "0x5af43d82803e903d91602b57fd5bf3"]);
  return getContractAddress({ opcode: "CREATE2", from: factory, salt: commitment, bytecode: init });
}

async function keys() {
  const s = readSecrets();
  const seed = hex32(s.seed, "seed");
  const sseed = s.statelessSeed === undefined || s.statelessSeed === null ? null : hex32(s.statelessSeed, "statelessSeed");
  const { shrincs, profileName } = await loadHashSigs();
  if (profileName !== "shrincs-256s-keccak") throw new Error("wrong profile " + profileName);
  const budget = Number(need("budget"));
  if (!(Number.isInteger(budget) && budget >= 1 && budget <= 256)) die(2, "budget must be 1..256 (MAX_BUDGET)");
  const kA = shrincs.keygen(seed, budget);
  let k = kA;
  if (sseed) {
    const kB = shrincs.keygen(sseed, budget);
    k = { ...kA, stateless: kB.stateless };
    k.publicKeyCommitment = shrincs.computePublicKeyCommitment(k);
  }
  const sp = k.stateful.publicKey;
  const spk = cat(sp.pkSeed, sp.root, u32be(sp.maxSignatures));
  const commitment = keccak_256(cat(te.encode("shrincs-public-key/shrincs-256s-keccak"), spk, k.stateless.publicKey.pkSeed, k.stateless.publicKey.root));
  if (toHex(commitment) !== toHex(k.publicKeyCommitment)) throw new Error("commitment mismatch");
  return { shrincs, k, spk, commitment };
}

if (cmd === "derive") {
  const s = readSecrets();
  const seed = deriveV2(s.mnemonic, s.passphrase, need("chain"), need("factory"), need("account"), need("role"), need("index"), need("budget"));
  console.log(JSON.stringify({ scheme: DOMAIN, chain: String(args.chain), factory: args.factory, account: String(args.account),
    role: Number(args.role), index: String(args.index), budget: String(args.budget), seed }));
} else if (cmd === "predict") {
  console.log(predict(need("factory"), need("impl"), need("commitment")));
} else if (cmd === "key") {
  const { k, spk, commitment } = await keys();
  const out = { statefulPublicKey: toHex(spk), statefulPkSeed: toHex(k.stateful.publicKey.pkSeed),
    pkSeed: toHex(k.stateless.publicKey.pkSeed), hypertreeRoot: toHex(k.stateless.publicKey.root), commitment: toHex(commitment) };
  if (args.factory && args.impl) out.predictedCell = predict(args.factory, args.impl, out.commitment);
  console.log(JSON.stringify(out, null, 2));
} else if (cmd === "sign") {
  const { shrincs, k, commitment } = await keys();
  const leaf = Number(need("leaf"));
  const digest = hex32(need("digest"), "digest");
  const env = shrincs.signAtLeaf(digest, k, leaf); // never the auto-advancing sign()
  const [pk, sig] = decodeAbiParameters([PublicKeyT, StatefulSigT], toHex(env));
  if (sig.authPath.length !== leaf) throw new Error("leaf mismatch");
  if (pk.publicKeyCommitment.toLowerCase() !== toHex(commitment)) throw new Error("envelope commitment mismatch");
  let localVerify = null;
  try { localVerify = shrincs.verify(env, digest, commitment); } catch (e) { localVerify = "error: " + e.message; }
  console.log(JSON.stringify({ leaf, localVerify, envelope: toHex(env), pk, sig: { ...sig, counter: Number(sig.counter) } }, null, 2));
} else if (cmd === "stateless") {
  const { shrincs, k, commitment } = await keys();
  const sl = shrincs.signStateless(statelessRaw(commitment, hex32(need("digest"), "digest")), k);
  // abi.encode(PublicKey, SPHINCSPlusC.Signature): same splice as reference/gen.mjs
  // (verified in Solidity by test/Verifier.t.sol::test_fact_wasmStatelessEnvelopeVerifiesInSolidity)
  const pkEnc = encodeAbiParameters([PublicKeyT], [{
    statefulPublicKey: toHex(cat(k.stateful.publicKey.pkSeed, k.stateful.publicKey.root, u32be(k.stateful.publicKey.maxSignatures))),
    publicKeyCommitment: toHex(commitment), pkSeed: toHex(k.stateless.publicKey.pkSeed), hypertreeRoot: toHex(k.stateless.publicKey.root) }]);
  const pkTail = hexToBytes(pkEnc).slice(32);
  const word = (n) => { const b = new Uint8Array(32); new DataView(b.buffer).setBigUint64(24, BigInt(n), false); return b; };
  console.log(toHex(cat(word(64), word(64 + pkTail.length), pkTail, sl.slice(32))));
} else {
  die(2, "usage: sign.mjs derive|key|sign|stateless|predict ... (see header)");
}
