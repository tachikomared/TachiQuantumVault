#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// build.mjs: builds app/dist/tachi-vault.html, ONE self-contained file (inline JS, CSS and the
// base64 WASM of Quip Network's signer; no external requests except the user-set RPC).
//   cd app && npm ci --ignore-scripts && node build.mjs
// Steps: (1) bundle src/worker.js (signer + inlined wasm) to an IIFE string; (2) bundle src/ui.js
// with that string as the virtual module "worker-source"; (3) inline both with src/style.css into
// src/index.html; (4) print size and sha256.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "src");
const OUT = path.join(HERE, "dist", "tachi-vault.html");
const HS = path.join(HERE, "node_modules", "@quip.network", "hashsigs-wasm", "dist");
const pkg = (p) => JSON.parse(fs.readFileSync(path.join(HERE, "node_modules", p, "package.json"), "utf8")).version;

const common = { bundle: true, write: false, platform: "browser", format: "iife", target: ["es2020"], minify: true, legalComments: "eof", logLevel: "warning", charset: "utf8" };

// (1) worker: resolve the browser loader (inline base64 wasm) and the profile-independent API directly.
const worker = await build({
  ...common,
  entryPoints: [path.join(SRC, "worker.js")],
  plugins: [{
    name: "hashsigs-browser",
    setup(b) {
      b.onResolve({ filter: /^hashsigs-browser-loader$/ }, () => ({ path: path.join(HS, "profiles", "256s-keccak", "loader.browser.js") }));
      b.onResolve({ filter: /^hashsigs-api$/ }, () => ({ path: path.join(HS, "api.js") }));
    },
  }],
  define: { "import.meta.url": '"about:blank"' },
});
const workerJs = worker.outputFiles[0].text;

// (2) page
const page = await build({
  ...common,
  entryPoints: [path.join(SRC, "ui.js")],
  plugins: [{
    name: "worker-source",
    setup(b) {
      b.onResolve({ filter: /^worker-source$/ }, () => ({ path: "worker-source", namespace: "virtual" }));
      b.onLoad({ filter: /.*/, namespace: "virtual" }, () => ({ contents: `export const WORKER_SOURCE = ${JSON.stringify(workerJs)};`, loader: "js" }));
    },
  }],
});
let pageJs = page.outputFiles[0].text;

// (3) inline. "</script" and "<!--" must not appear inside an inline <script>.
const safe = (s) => s.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
// Library error messages carry documentation links (text only, never fetched). Strip them so the
// file contains no URL except the default RPC, the explorer and the credit/licence links.
const DOC_LINKS = [["https://openchain.xyz/signatures?query=", "a 4-byte signature database, query "],
  ["https://docs.soliditylang.org/en/latest/cheatsheet.html", "the Solidity documentation"],
  ["https://abitype.dev", "abitype docs "], ["https://viem.sh", "viem docs "]];
for (const [a, b] of DOC_LINKS) pageJs = pageJs.split(a).join(b);
pageJs = safe(pageJs);
const css = fs.readFileSync(path.join(SRC, "style.css"), "utf8");
const info = `hashsigs-wasm ${pkg("@quip.network/hashsigs-wasm")}, viem ${pkg("viem")}, @noble/hashes ${pkg("@noble/hashes")}, @scure/bip39 ${pkg("@scure/bip39")}, esbuild ${pkg("esbuild")}`;
let html = fs.readFileSync(path.join(SRC, "index.html"), "utf8");
html = html.replaceAll("__BUILD_INFO__", info);
html = html.replace("/*__CSS__*/", () => css).replace("/*__JS__*/", () => pageJs);
if (/<script[^>]+src=|<link[^>]+href=|@import|url\(\s*['"]?https?:/i.test(html)) throw new Error("external resource reference found in the output");
const ALLOWED = new Set(["https://mainnet.base.org", "https://basescan.org", "https://www.gnu.org/licenses/agpl-3.0.html",
  "https://github.com/tachikomared/tachiquantumvault", "https://github.com/QuipNetwork/hashsigs-solidity", "http://localhost"]);
const urls = [...html.matchAll(/https?:\/\/[A-Za-z0-9.-]+[^\s"'`<>)]*/g)].map((m) => m[0].replace(/[.,]$/, ""));
const bad = urls.filter((u) => !ALLOWED.has(u));
if (bad.length) throw new Error("unexpected URLs in the output: " + [...new Set(bad)].join(", "));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html);

// (4) report
const buf = fs.readFileSync(OUT);
console.log(`wrote ${path.relative(HERE, OUT)}`);
console.log(`size   ${buf.length} bytes (${(buf.length / 1024).toFixed(1)} KiB); worker ${workerJs.length} bytes, page script ${pageJs.length} bytes`);
console.log(`sha256 ${crypto.createHash("sha256").update(buf).digest("hex")}`);
