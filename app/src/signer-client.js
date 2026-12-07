// SPDX-License-Identifier: AGPL-3.0-or-later
// signer-client.js: main-thread proxy to the signing Web Worker. The worker source is inlined at
// build time (WORKER_SOURCE) and started from a blob: URL, so the page stays a single file.
import { WORKER_SOURCE } from "worker-source";

export function startSigner() {
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
  const w = new Worker(url);
  URL.revokeObjectURL(url);
  let n = 0;
  const pending = new Map();
  w.onmessage = (ev) => {
    const { id, ok, result, error } = ev.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    ok ? p.resolve(result) : p.reject(new Error(error));
  };
  w.onerror = (ev) => {
    for (const p of pending.values()) p.reject(new Error("signer worker failed: " + (ev.message || "error")));
    pending.clear();
  };
  const call = (cmd, args, transfer = []) => new Promise((resolve, reject) => {
    const id = ++n;
    pending.set(id, { resolve, reject });
    w.postMessage({ id, cmd, args }, transfer);
  });
  return {
    init: () => call("init"),
    keygen: (statefulSeed, statelessSeed, budget) => call("keygen", { statefulSeed, statelessSeed, budget }),
    sign: (digest, leaf, commitment) => call("sign", { digest, leaf, commitment }),
    forget: () => call("forget"),
    terminate: () => w.terminate(),
  };
}
