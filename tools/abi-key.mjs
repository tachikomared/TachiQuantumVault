// Reads `sign.mjs key` JSON on stdin, prints abi.encode(bytes,bytes32,bytes32,bytes32). Test tooling.
import { encodeAbiParameters } from "viem";
let s = "";
for await (const c of process.stdin) s += c;
const k = JSON.parse(s);
process.stdout.write(encodeAbiParameters(
  [{ type: "bytes" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
  [k.statefulPublicKey, k.pkSeed, k.hypertreeRoot, k.commitment]));
