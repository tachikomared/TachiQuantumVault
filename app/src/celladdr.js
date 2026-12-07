// SPDX-License-Identifier: AGPL-3.0-or-later
// celladdr.js: offline Cell address, the same formula as OpenZeppelin Clones v5
// predictDeterministicAddress(implementation, salt = commitment, deployer = factory), which the
// factory's predictCell uses. Checked against factory.predictCell on anvil (test/anvil.test.mjs).
//
//   initCode = 0x3d602d80600a3d3981f3363d3d373d3d3d363d73 || impl || 0x5af43d82803e903d91602b57fd5bf3
//   address  = keccak256(0xff || factory || salt || keccak256(initCode))[12:]
import { keccak_256 } from "@noble/hashes/sha3";
import { hexToBytes, bytesToHex, concatBytes, isAddressLike } from "./bytes.js";

const PRE = hexToBytes("0x3d602d80600a3d3981f3363d3d373d3d3d363d73");
const POST = hexToBytes("0x5af43d82803e903d91602b57fd5bf3");

export function cloneInitCodeHash(impl) {
  if (!isAddressLike(impl)) throw new Error("implementation is not an address");
  return keccak_256(concatBytes(PRE, hexToBytes(impl), POST));
}

/** EIP-55 checksum. */
export function toChecksum(addr) {
  const a = addr.toLowerCase().replace(/^0x/, "");
  const h = keccak_256(new TextEncoder().encode(a));
  let out = "0x";
  for (let i = 0; i < 40; i++) {
    const nib = (h[i >> 1] >> (i % 2 ? 0 : 4)) & 0xf;
    out += nib >= 8 ? a[i].toUpperCase() : a[i];
  }
  return out;
}

export function predictCell(factory, impl, commitment) {
  if (!isAddressLike(factory)) throw new Error("factory is not an address");
  const salt = typeof commitment === "string" ? hexToBytes(commitment) : commitment;
  if (salt.length !== 32) throw new Error("commitment must be 32 bytes");
  const h = keccak_256(concatBytes(new Uint8Array([0xff]), hexToBytes(factory), salt, cloneInitCodeHash(impl)));
  return toChecksum(bytesToHex(h.slice(12)));
}
