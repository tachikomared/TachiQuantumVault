// SPDX-License-Identifier: AGPL-3.0-or-later
// worker.js: Web Worker entry (bundled separately and started from a blob: URL). Loads the inlined
// SHRINCS wasm and keeps the secret key bundle here, off the page's main thread. It has no network
// code; messages in: init | keygen | sign | forget.
import { loadShrincsWasm } from "hashsigs-browser-loader";
import { makeHashSigs } from "hashsigs-api";
import { makeSigner } from "./signer-core.js";
import { hexToBytes } from "./bytes.js";

let signer = null;
self.onmessage = async (ev) => {
  const { id, cmd, args } = ev.data || {};
  try {
    let result;
    if (cmd === "init") {
      if (!signer) signer = makeSigner(makeHashSigs(await loadShrincsWasm()));
      result = { profileName: signer.profileName };
    } else if (!signer) {
      throw new Error("signer not initialised");
    } else if (cmd === "keygen") {
      result = signer.keygen(args.statefulSeed, args.statelessSeed, args.budget);
    } else if (cmd === "sign") {
      result = signer.signAtLeaf(hexToBytes(args.digest), args.leaf, args.commitment);
    } else if (cmd === "forget") {
      signer.forget(); result = true;
    } else throw new Error("unknown command");
    self.postMessage({ id, ok: true, result });
  } catch (e) {
    self.postMessage({ id, ok: false, error: (e && e.message) || String(e) });
  }
};
