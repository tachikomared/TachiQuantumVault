// SPDX-License-Identifier: AGPL-3.0-or-later
// rpc.js: minimal JSON-RPC over plain fetch (works from file:// and http://localhost).
// Only public data and already-signed transactions go through it. The phrase, seeds and keys never do.
import { enc, dec, ABI, ERC20, decodeSymbol } from "./abi.js";

/** True when an RPC error looks like a provider rate limit (HTTP 429, or a "limit" message). */
export function isRateLimit(e) {
  if (!e) return false;
  if (e.code === 429 || e.code === -32005 || e.code === -32016) return true;
  return /rate.?limit|request limit|too many requests/i.test(String(e.message || ""));
}

export class RpcError extends Error {
  constructor(message, code, data) { super(message); this.code = code; this.data = data; }
}

export function makeRpc(url, { timeoutMs = 30000, fetchImpl } = {}) {
  const f = fetchImpl || globalThis.fetch.bind(globalThis);
  let id = 0;
  async function post(body) {
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        signal: ctl ? ctl.signal : undefined, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
      if (!res.ok) throw new RpcError(`RPC HTTP ${res.status}`, res.status);
      return await res.json();
    } catch (e) {
      if (e instanceof RpcError) throw e;
      throw new RpcError(`RPC not reachable (${e && e.name === "AbortError" ? "timeout" : (e && e.message) || e})`, -1);
    } finally { if (timer) clearTimeout(timer); }
  }
  const unwrap = (j) => {
    if (j.error) throw new RpcError(j.error.message || "RPC error", j.error.code, j.error.data);
    return j.result;
  };
  /** One request; a rate-limit answer from the provider is retried a few times with a pause. */
  async function request(method, params = []) {
    for (let attempt = 0; ; attempt++) {
      try { return unwrap(await post({ jsonrpc: "2.0", id: ++id, method, params })); }
      catch (e) {
        if (attempt >= 3 || !isRateLimit(e)) throw e;
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
  }
  /** Batch of [method, params]; falls back to sequential calls if the node refuses batches. Returns {ok, result|error}[]. */
  async function batch(calls) {
    const base = id;
    try {
      const j = await post(calls.map(([method, params], i) => ({ jsonrpc: "2.0", id: base + 1 + i, method, params })));
      id = base + calls.length;
      if (!Array.isArray(j)) throw new Error("no batch");
      const byId = new Map(j.map((x) => [x.id, x]));
      return calls.map((_, i) => {
        const x = byId.get(base + 1 + i);
        if (!x) return { ok: false, error: new RpcError("missing batch item", -2) };
        return x.error ? { ok: false, error: new RpcError(x.error.message, x.error.code, x.error.data) } : { ok: true, result: x.result };
      });
    } catch {
      const out = [];
      for (const [m, p] of calls) {
        try { out.push({ ok: true, result: await request(m, p) }); } catch (e) { out.push({ ok: false, error: e }); }
      }
      return out;
    }
  }
  const call = (to, data, from) => request("eth_call", [from ? { to, data, from } : { to, data }, "latest"]);
  return {
    url, request, batch, call,
    chainId: async () => Number(BigInt(await request("eth_chainId"))),
    code: (a) => request("eth_getCode", [a, "latest"]),
    balance: async (a) => BigInt(await request("eth_getBalance", [a, "latest"])),
    nonceOf: async (a) => Number(BigInt(await request("eth_getTransactionCount", [a, "pending"]))),
    block: () => request("eth_getBlockByNumber", ["latest", false]),
    receipt: (h) => request("eth_getTransactionReceipt", [h]),
    async read(to, fn, args = [], abi = ABI) { return dec(fn, await call(to, enc(fn, args, abi)), abi); },
    async tokenInfo(token) {
      const [s, d] = await batch([["eth_call", [{ to: token, data: enc("symbol", [], ERC20) }, "latest"]],
        ["eth_call", [{ to: token, data: enc("decimals", [], ERC20) }, "latest"]]]);
      if (!s.ok || !d.ok) throw new Error("token did not answer symbol()/decimals()");
      const symbol = decodeSymbol(s.result);
      const decimals = Number(dec("decimals", d.result, ERC20));
      if (!(decimals >= 0 && decimals <= 36) || !symbol) throw new Error("token returned odd symbol/decimals");
      return { symbol: String(symbol).slice(0, 16), decimals };
    },
    async waitReceipt(hash, { tries = 300, ms = 1000, onTick } = {}) {
      for (let i = 0; i < tries; i++) {
        const r = await request("eth_getTransactionReceipt", [hash]).catch(() => null);
        if (r) return r;
        if (onTick) onTick(i);
        await new Promise((res) => setTimeout(res, ms));
      }
      throw new Error("no receipt yet for " + hash + " (it may still land; check an explorer)");
    },
  };
}

/** Pull revert data out of an RpcError (geth/anvil put it in error.data). */
export function revertDataOf(e) {
  for (let c = e; c; c = c.cause) {
    if (typeof c.data === "string" && c.data.startsWith("0x")) return c.data;
    if (c.data && typeof c.data.data === "string") return c.data.data;
  }
  return null;
}
