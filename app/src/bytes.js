// SPDX-License-Identifier: AGPL-3.0-or-later
// bytes.js: tiny byte and hex helpers shared by the other modules (no dependencies).

export function hexToBytes(hex) {
  let h = String(hex);
  if (h.startsWith("0x") || h.startsWith("0X")) h = h.slice(2);
  if (h.length % 2 || /[^0-9a-fA-F]/.test(h)) throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
export function bytesToHex(b) {
  let s = "0x";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}
export function concatBytes(...arrs) {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let i = 0;
  for (const a of arrs) { out.set(a, i); i += a.length; }
  return out;
}
const U256_MAX = (1n << 256n) - 1n;
export function u256be(x) {
  let v = BigInt(x);
  if (v < 0n || v > U256_MAX) throw new Error("out of uint256 range");
  const b = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; }
  return b;
}
export function u32be(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, Number(n) >>> 0, false);
  return b;
}
export const isAddressLike = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
export const isHex32 = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{64}$/.test(a);
export const eqHex = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
