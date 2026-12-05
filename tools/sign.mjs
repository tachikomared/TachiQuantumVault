#!/usr/bin/env node
// TachiQuantumVault test signer. TEST TOOLING ONLY: do not use with real funds or real seeds
// on a machine you do not control. Uses @quip.network/hashsigs-wasm/256s-keccak (AGPL-3.0-or-later).
//
//   node tools/sign.mjs derive --master <0x32B> --chain <id> --factory <addr> --account <n> --role <0|1> --index <n>
//       prints the 32-byte seed at the PROPOSED path (QUESTIONS.md Q6):
//       m / 20814' / 0x7fffffff' / network' / account' / role' / index'   (all hardened, SLIP-10 style
//       HMAC-SHA512 chain with key "QUIP seed"). NOT confirmed against Quip's SDK derivation.
//   node tools/sign.mjs key    --seed <0x32B> [--stateless-seed <0x32B>] --budget <n> [--factory <addr> --impl <addr>]
//       prints statefulPublicKey, pkSeed, hypertreeRoot, commitment and (with --factory/--impl) the
//       predicted Cell address. With --stateless-seed the bundle is GRAFTED: stateful half from --seed,
//       stateless half from --stateless-seed (each from its own keygen).
//   node tools/sign.mjs sign   --seed <0x32B> [--stateless-seed <0x32B>] --budget <n> --leaf <l> --digest <0x32B>
//       prints the stateful envelope abi.encode(PublicKey, Signature) for the Cell digest
//       (the signer applies the verifier's statefulRawMessageHash binding itself)
//   node tools/sign.mjs stateless --seed <0x32B> [--stateless-seed <0x32B>] --budget <n> --digest <0x32B>
//       prints the recover envelope abi.encode(PublicKey, SPHINCSPlusC.Signature)
//   node tools/sign.mjs predict --factory <addr> --impl <addr> --commitment <0x32B>
//
// Leaf discipline is YOUR job: record (commitment, epoch, leaf) durably BEFORE signing and never
// sign a second message at that leaf (SPEC section 8). This tool keeps no state.
import { loadHashSigs } from "@quip.network/hashsigs-wasm/256s-keccak";
import { keccak_256 } from "@noble/hashes/sha3";
import { hmac } from "@noble/hashes/hmac";
import { sha512 } from "@noble/hashes/sha512";
import { encodeAbiParameters, decodeAbiParameters, toHex, hexToBytes, getContractAddress, concat } from "viem";

const argv = process.argv.slice(2);
const cmd = argv[0];
const args = {};
for (let i = 1; i < argv.length; i++) if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
const te = new TextEncoder();
const u32be = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, false); return b; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const need = (k) => { if (args[k] === undefined) { console.error(`missing --${k}`); process.exit(2); } return args[k]; };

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

// ---- proposed derivation (Q6) ----
const HARD = 0x80000000;
function deriveSeed(master, chainId, factory, account, role, index) {
  const h = keccak_256(hexToBytes(encodeAbiParameters(
    [{ type: "string" }, { type: "uint256" }, { type: "address" }], ["TachiQuantumVault.v1", BigInt(chainId), factory])));
  const network = (((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) & 0x7fffffff;
  const path = [20814, 0x7fffffff, network, Number(account), Number(role), Number(index)];
  for (const p of path) if (!(Number.isInteger(p) && p >= 0 && p < HARD)) throw new Error("path index out of range: " + p);
  let I = hmac(sha512, te.encode("QUIP seed"), master);
  let k = I.slice(0, 32), c = I.slice(32);
  for (const p of path) {
    I = hmac(sha512, c, cat(new Uint8Array([0]), k, u32be((p | HARD) >>> 0)));
    k = I.slice(0, 32); c = I.slice(32);
  }
  return { seed: toHex(k), path: "m/" + path.map((p) => p + "'").join("/"), network };
}

async function keys() {
  const { shrincs, profileName } = await loadHashSigs();
  if (profileName !== "shrincs-256s-keccak") throw new Error("wrong profile " + profileName);
  const budget = Number(need("budget"));
  if (!(budget >= 1 && budget <= 256)) throw new Error("budget must be 1..256 (MAX_BUDGET)");
  const kA = shrincs.keygen(hexToBytes(need("seed")), budget);
  let k = kA;
  if (args["stateless-seed"]) {
    const kB = shrincs.keygen(hexToBytes(args["stateless-seed"]), budget);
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
  console.log(JSON.stringify(deriveSeed(hexToBytes(need("master")), need("chain"), need("factory"), need("account"), need("role"), need("index"))));
} else if (cmd === "predict") {
  console.log(predict(need("factory"), need("impl"), need("commitment")));
} else if (cmd === "key") {
  const { k, spk, commitment } = await keys();
  const out = { statefulPublicKey: toHex(spk), pkSeed: toHex(k.stateless.publicKey.pkSeed), hypertreeRoot: toHex(k.stateless.publicKey.root), commitment: toHex(commitment) };
  if (args.factory && args.impl) out.predictedCell = predict(args.factory, args.impl, out.commitment);
  console.log(JSON.stringify(out, null, 2));
} else if (cmd === "sign") {
  const { shrincs, k, commitment } = await keys();
  const leaf = Number(need("leaf"));
  const digest = hexToBytes(need("digest"));
  const env = shrincs.signAtLeaf(digest, k, leaf); // never the auto-advancing sign()
  const [pk, sig] = decodeAbiParameters([PublicKeyT, StatefulSigT], toHex(env));
  if (sig.authPath.length !== leaf) throw new Error("leaf mismatch");
  if (pk.publicKeyCommitment.toLowerCase() !== toHex(commitment)) throw new Error("envelope commitment mismatch");
  let localVerify = null;
  try { localVerify = shrincs.verify(env, digest, commitment); } catch (e) { localVerify = "error: " + e.message; }
  console.log(JSON.stringify({ leaf, localVerify, envelope: toHex(env), pk, sig: { ...sig, counter: Number(sig.counter) } }, null, 2));
} else if (cmd === "stateless") {
  const { shrincs, k, commitment } = await keys();
  const sl = shrincs.signStateless(statelessRaw(commitment, hexToBytes(need("digest"))), k);
  // abi.encode(PublicKey, SPHINCSPlusC.Signature): same splice as reference/gen.mjs
  // (verified in Solidity by test/Verifier.t.sol::test_fact_wasmStatelessEnvelopeVerifiesInSolidity)
  const pkEnc = encodeAbiParameters([PublicKeyT], [{
    statefulPublicKey: toHex(cat(k.stateful.publicKey.pkSeed, k.stateful.publicKey.root, u32be(k.stateful.publicKey.maxSignatures))),
    publicKeyCommitment: toHex(commitment), pkSeed: toHex(k.stateless.publicKey.pkSeed), hypertreeRoot: toHex(k.stateless.publicKey.root) }]);
  const pkTail = hexToBytes(pkEnc).slice(32);
  const word = (n) => { const b = new Uint8Array(32); new DataView(b.buffer).setBigUint64(24, BigInt(n), false); return b; };
  console.log(toHex(cat(word(64), word(64 + pkTail.length), pkTail, sl.slice(32))));
} else {
  console.error("usage: sign.mjs derive|key|sign|stateless|predict ... (see header)");
  process.exit(2);
}
