// SPDX-License-Identifier: AGPL-3.0-or-later
// abi.js: hand-written ABI (same as tools/demo-local.mjs, no compiler), call encoding, local
// withdraw digest (SPEC section 4.0), envelope decoding, receipt and revert decoding.
import {
  parseAbi, encodeFunctionData, decodeFunctionResult, encodeAbiParameters, decodeAbiParameters,
  keccak256, toHex, decodeEventLog, decodeErrorResult, stringToHex, hexToString, getAddress,
} from "viem";

export const ZERO = "0x0000000000000000000000000000000000000000";

export const ABI = parseAbi([
  "struct PublicKey { bytes statefulPublicKey; bytes publicKeyCommitment; bytes pkSeed; bytes hypertreeRoot; }",
  "struct Signature { bytes32 randomizer; uint32 counter; bytes32[] chains; bytes32[] authPath; }",
  "function implementation() view returns (address)",
  "function commitmentOf(bytes statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) pure returns (bytes32)",
  "function predictCell(bytes32 commitment) view returns (address)",
  "function createCell(bytes statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) returns (address)",
  "function withdraw(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline, PublicKey pk, Signature sig) returns (bool)",
  "function withdrawDigest(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline) view returns (bytes32)",
  "function isLeafUsed(uint64 epoch_, uint32 leaf) view returns (bool)",
  "function state() view returns (bytes32 commitment_, uint64 epoch_, uint64 nonce_, uint32 maxSignatures_, uint64 recoveryCount_)",
  "event CellCreated(address indexed cell, bytes32 indexed commitment)",
  "event Withdrawn(address indexed token, address indexed to, uint256 amount, uint32 leaf, uint64 nonce)",
  "event WithdrawFailed(address indexed token, address indexed to, uint256 amount, uint32 leaf, uint64 nonce)",
  "error CellAlreadyExists()",
  "error NotInitialized()", "error AlreadyInitialized()", "error NotFactory()", "error BadRecipient()",
  "error Expired()", "error BadLeaf()", "error LeafUsed()", "error InvalidSignature()", "error InsufficientGas()",
  "error BadPayoutGas()", "error BadKeyLength()", "error BadBudget()", "error SeedAlreadySeen()",
  "error BadVerifier()", "error BadSibling()",
]);
export const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

export const enc = (functionName, args = [], abi = ABI) => encodeFunctionData({ abi, functionName, args });
export const dec = (functionName, data, abi = ABI) => decodeFunctionResult({ abi, functionName, data });

/** symbol() that also accepts old bytes32-returning tokens. */
export function decodeSymbol(data) {
  try { return dec("symbol", data, ERC20); } catch { /* fall through */ }
  if (typeof data === "string" && data.length === 66) {
    try { return hexToString(data, { size: 32 }).replace(/\0+$/, ""); } catch { /* ignore */ }
  }
  throw new Error("symbol() did not return a string");
}

// ---- digests (SPEC 4.0; mirrors TachiQuantumCell._withdrawDigest) ----
const DOMAIN_TAG = keccak256(stringToHex("TachiQuantumVault.Cell.v1"));
const WITHDRAW_TYPEHASH = keccak256(stringToHex(
  "Withdraw(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,address token,address to,uint256 amount,uint32 minPayoutGas,uint64 deadline)"));

export function domainSeparator(chainId, cell) {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }], [DOMAIN_TAG, BigInt(chainId), cell]));
}
export function withdrawDigest({ chainId, cell, commitment, epoch, nonce, token, to, amount, minPayoutGas, deadline }) {
  return keccak256(encodeAbiParameters(
    ["bytes32", "bytes32", "bytes32", "uint64", "uint64", "address", "address", "uint256", "uint32", "uint64"].map((type) => ({ type })),
    [WITHDRAW_TYPEHASH, domainSeparator(chainId, cell), commitment, BigInt(epoch), BigInt(nonce), token, to, BigInt(amount), Number(minPayoutGas), BigInt(deadline)]));
}

// ---- envelope (abi.encode(PublicKey, Signature)), as in tools/sign.mjs ----
const PublicKeyT = { type: "tuple", components: [
  { name: "statefulPublicKey", type: "bytes" }, { name: "publicKeyCommitment", type: "bytes" },
  { name: "pkSeed", type: "bytes" }, { name: "hypertreeRoot", type: "bytes" }] };
const StatefulSigT = { type: "tuple", components: [
  { name: "randomizer", type: "bytes32" }, { name: "counter", type: "uint32" },
  { name: "chains", type: "bytes32[]" }, { name: "authPath", type: "bytes32[]" }] };

export function decodeEnvelope(envHex) {
  const [pk, sig] = decodeAbiParameters([PublicKeyT, StatefulSigT], envHex);
  return { pk, sig: { ...sig, counter: Number(sig.counter) }, leaf: sig.authPath.length };
}

export function withdrawCalldata({ token, to, amount, minPayoutGas, deadline }, envHex) {
  const { pk, sig } = decodeEnvelope(envHex);
  return enc("withdraw", [token, to, BigInt(amount), Number(minPayoutGas), BigInt(deadline), pk, sig]);
}
export const createCellCalldata = (spkHex, pkSeedHex, rootHex) => enc("createCell", [spkHex, pkSeedHex, rootHex]);

// ---- receipts and reverts ----
export function decodeWithdrawReceipt(receipt, cell) {
  const out = { status: receipt.status === "0x1" ? "success" : "reverted", events: [] };
  for (const log of receipt.logs || []) {
    if (cell && log.address.toLowerCase() !== cell.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics });
      if (ev.eventName === "Withdrawn" || ev.eventName === "WithdrawFailed") {
        out.events.push({ name: ev.eventName, token: getAddress(ev.args.token), to: getAddress(ev.args.to),
          amount: ev.args.amount, leaf: Number(ev.args.leaf), nonce: ev.args.nonce });
      }
    } catch { /* not ours */ }
  }
  return out;
}
export function decodeCreateReceipt(receipt) {
  for (const log of receipt.logs || []) {
    try {
      const ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics });
      if (ev.eventName === "CellCreated") return { cell: getAddress(ev.args.cell), commitment: ev.args.commitment };
    } catch { /* not ours */ }
  }
  return null;
}
export function errorName(data) {
  if (!data || data === "0x") return "(empty revert)";
  try { return decodeErrorResult({ abi: ABI, data }).errorName; } catch { return `unknown error ${String(data).slice(0, 10)}`; }
}
export { toHex, getAddress };
