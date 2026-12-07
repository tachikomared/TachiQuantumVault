// SPDX-License-Identifier: AGPL-3.0-or-later
// wallet.js: ways to pay gas and submit a transaction. None of them has any power over a vault:
// the vault only obeys hash-based signatures, whoever submits them.
//  (a) gas wallet: an ordinary throwaway secp256k1 key generated here, kept in localStorage;
//  (b) an injected EIP-1193 wallet (window.ethereum), usually only on http://localhost;
//  (c) copy the transaction and let anyone submit it.
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { toHex } from "viem";

export const GAS_KEY = "tqv.gaswallet.v1";

export function loadGasWallet(storage) {
  const raw = storage.getItem(GAS_KEY);
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    const acct = privateKeyToAccount(j.privateKey);
    return { address: acct.address, privateKey: j.privateKey, account: acct, created: j.created };
  } catch { return null; }
}
export function createGasWallet(storage) {
  const privateKey = generatePrivateKey(); // WebCrypto randomness via @noble/curves
  const created = new Date().toISOString();
  storage.setItem(GAS_KEY, JSON.stringify({ privateKey, created, note: "throwaway gas key for TachiQuantumVault page; pays gas only, no power over any vault" }));
  const back = loadGasWallet(storage);
  if (!back || back.privateKey !== privateKey) throw new Error("could not store the gas wallet");
  return back;
}
export function importGasWallet(storage, privateKey) {
  const acct = privateKeyToAccount(privateKey); // throws on a bad key
  storage.setItem(GAS_KEY, JSON.stringify({ privateKey, created: new Date().toISOString(), imported: true }));
  return { address: acct.address, privateKey, account: acct };
}
export const forgetGasWallet = (storage) => storage.removeItem(GAS_KEY);

/** EIP-1559 fees when the chain has a base fee, legacy gasPrice otherwise. */
export async function fees(rpc) {
  const blk = await rpc.block();
  if (blk && blk.baseFeePerGas) {
    const base = BigInt(blk.baseFeePerGas);
    let prio;
    try { prio = BigInt(await rpc.request("eth_maxPriorityFeePerGas")); } catch { prio = 1000000n; }
    if (prio > base * 4n + 1000000000n) prio = base * 4n + 1000000000n;
    return { type: "eip1559", maxFeePerGas: base * 2n + prio, maxPriorityFeePerGas: prio };
  }
  return { type: "legacy", gasPrice: BigInt(await rpc.request("eth_gasPrice")) * 12n / 10n };
}
export const maxCost = (f, gas, value = 0n) => BigInt(gas) * (f.type === "eip1559" ? f.maxFeePerGas : f.gasPrice) + BigInt(value);

/** Sign locally with the gas wallet and broadcast through the RPC. Returns the tx hash. */
export async function sendWithGasWallet(rpc, chainId, gw, tx) {
  const cid = await rpc.chainId();
  if (cid !== Number(chainId)) throw new Error(`RPC is on chain ${cid}, page is set to ${chainId}`);
  const f = await fees(rpc);
  const value = BigInt(tx.value || 0);
  const gas = BigInt(tx.gas);
  const bal = await rpc.balance(gw.address);
  const need = maxCost(f, gas, value);
  if (bal < need) throw new Error(`the gas wallet has ${bal} wei but may need up to ${need} wei for this transaction (gas limit x max fee). Send it a little ETH first.`);
  const nonce = await rpc.nonceOf(gw.address);
  const base = { chainId: Number(chainId), nonce, to: tx.to, data: tx.data, value, gas };
  const signed = await gw.account.signTransaction(f.type === "eip1559"
    ? { ...base, type: "eip1559", maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.maxPriorityFeePerGas }
    : { ...base, type: "legacy", gasPrice: f.gasPrice });
  return rpc.request("eth_sendRawTransaction", [signed]);
}

/** Send everything except the fee to `to`. */
export async function sweepGasWallet(rpc, chainId, gw, to) {
  const f = await fees(rpc);
  const gas = 21000n;
  const bal = await rpc.balance(gw.address);
  const fee = maxCost(f, gas);
  if (bal <= fee) throw new Error("balance too small to cover the transfer fee");
  return sendWithGasWallet(rpc, chainId, gw, { to, data: "0x", value: bal - fee, gas });
}

// ---- injected wallet (EIP-1193) ----
export const injectedAvailable = () => typeof window !== "undefined" && !!window.ethereum && typeof window.ethereum.request === "function";
export async function sendWithInjected(chainId, tx) {
  const eth = window.ethereum;
  const [from] = await eth.request({ method: "eth_requestAccounts" });
  const cid = Number(BigInt(await eth.request({ method: "eth_chainId" })));
  if (cid !== Number(chainId)) {
    try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: toHex(Number(chainId)) }] }); }
    catch { throw new Error(`your wallet is on chain ${cid}; switch it to chain ${chainId} and try again`); }
    const again = Number(BigInt(await eth.request({ method: "eth_chainId" })));
    if (again !== Number(chainId)) throw new Error(`your wallet is on chain ${again}, not ${chainId}`);
  }
  return eth.request({ method: "eth_sendTransaction", params: [{ from, to: tx.to, data: tx.data, value: toHex(BigInt(tx.value || 0)), gas: toHex(BigInt(tx.gas)) }] });
}

/** Plain JSON for manual relay. */
export const txForCopy = (chainId, tx) => JSON.stringify({ chainId: Number(chainId), to: tx.to, value: toHex(BigInt(tx.value || 0)), gas: Number(tx.gas), data: tx.data }, null, 2);
