// SPDX-License-Identifier: AGPL-3.0-or-later
// ui.js: the page. DOM wiring only; the logic lives in derive/celladdr/abi/rpc/reservations/vault/
// wallet and the signing worker. Secrets (phrase, BIP-39 seed, derived seeds) stay in this
// module's memory and in the worker; nothing here sends them anywhere.
import { formatEther, formatUnits, parseUnits, parseEther } from "viem";
import { newPhrase, isValidPhrase, normalizePhrase, bip39Seed, bundleSeeds, commitmentOf, BUDGET } from "./derive.js";
import { hexToBytes, bytesToHex, isAddressLike, eqHex } from "./bytes.js";
import { ZERO, decodeWithdrawReceipt, decodeCreateReceipt, errorName } from "./abi.js";
import { makeRpc, revertDataOf } from "./rpc.js";
import { createStore, ReservationConflict, LAST_WITHDRAW_LEAF } from "./reservations.js";
import { BASE, TACHI, cellAddress, checkDeployment, readCell, tokenBalance, nextLeaf, prepareWithdraw, signWithdraw, createCellTx,
  withdrawGasLimit, DEFAULT_MIN_PAYOUT_GAS, scopeOf } from "./vault.js";
import { loadGasWallet, createGasWallet, forgetGasWallet, sendWithGasWallet, sweepGasWallet, injectedAvailable, sendWithInjected, txForCopy } from "./wallet.js";
import { startSigner } from "./signer-client.js";

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "tqv.settings.v1";
const TOKENS_KEY = "tqv.tokens.v1";
const SESSION_PHRASE_KEY = "tqv.phrase.session";

// ---------------------------------------------------------------- storage
let ls = null, ss = null;
try { ls = window.localStorage; ls.setItem("tqv.probe", "1"); ls.removeItem("tqv.probe"); } catch { ls = null; }
try { ss = window.sessionStorage; } catch { ss = null; }
let store = null;
try { store = createStore(ls); } catch { store = null; }

// ---------------------------------------------------------------- settings
function loadCfg() {
  let s = {};
  try { s = JSON.parse((ls && ls.getItem(SETTINGS_KEY)) || "{}") || {}; } catch { s = {}; }
  const cfg = {
    chainId: Number(s.chainId || BASE.chainId),
    factory: isAddressLike(s.factory) ? s.factory : BASE.factory,
    impl: isAddressLike(s.impl) ? s.impl : BASE.impl,
    rpcUrl: typeof s.rpcUrl === "string" && /^https?:\/\//.test(s.rpcUrl) ? s.rpcUrl : BASE.rpcUrl,
    explorer: typeof s.explorer === "string" ? s.explorer : BASE.explorer,
  };
  cfg.isBase = cfg.chainId === BASE.chainId && eqHex(cfg.factory, BASE.factory) && eqHex(cfg.impl, BASE.impl);
  if (!cfg.isBase && s.explorer === undefined) cfg.explorer = "";
  return cfg;
}
let cfg = loadCfg();
let rpc = makeRpc(cfg.rpcUrl);
const chainName = () => (cfg.isBase ? `${BASE.name} (chain ${cfg.chainId})` : `chain ${cfg.chainId}`);

// ---------------------------------------------------------------- state (memory only)
let phrase = null, ikm = null;
let addrKey = null;   // public parts of the first bundle (epoch 1, recoveryCount 0): fixes the address
let curKey = null;    // public parts of the bundle loaded in the worker: { ..., epoch, recoveryCount }
let cell = null;
let chain = null;     // { exists, balance, state, problems }
let tokens = [];      // { address, symbol, decimals, balance }
let leafInfo = null;
let prepared = null;
let pendingWords = null;
let online = false;    // no request of any kind until the user presses "Go online / Refresh from chain"
let signer = null;
let signerError = null;
try { signer = startSigner(); } catch (e) { signerError = e; }
const signerReady = signer ? signer.init().catch((e) => { signerError = e; throw e; }) : Promise.reject(signerError);
signerReady.catch(() => {});

// ---------------------------------------------------------------- small helpers
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
function msg(id, text, kind = "info") { const m = $(id); m.textContent = text || ""; m.className = "msg " + (text ? kind : ""); }
function err(id, e) { msg(id, (e && e.message) || String(e), "err"); console.error(e); }
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
  }
  for (const c of kids) if (c !== null && c !== undefined) n.append(c instanceof Node ? c : String(c));
  return n;
}
function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.disabled = true; btn.replaceChildren(el("span", { class: "spin" }), label || btn.textContent); }
  else { btn.disabled = false; btn.textContent = btn.dataset.label || btn.textContent; }
}
async function copyText(text, msgId) {
  try { await navigator.clipboard.writeText(text); msg(msgId, "Copied.", "ok"); }
  catch {
    const ta = el("textarea"); ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand("copy"); msg(msgId, "Copied.", "ok"); } catch { msg(msgId, "Copy failed; select the text by hand.", "err"); }
    ta.remove();
  }
}
const explorerAddr = (a) => (cfg.explorer ? `${cfg.explorer.replace(/\/$/, "")}/address/${a}` : null);
const explorerTx = (h) => (cfg.explorer ? `${cfg.explorer.replace(/\/$/, "")}/tx/${h}` : null);
const txLink = (h) => { const u = explorerTx(h); return u ? el("a", { href: u, target: "_blank", rel: "noopener noreferrer", class: "mono" }, h) : el("span", { class: "mono" }, h); };
const tokenMeta = (addr) => (eqHex(addr, ZERO) ? { symbol: "ETH", decimals: 18 } : tokens.find((t) => eqHex(t.address, addr)) || { symbol: short(addr), decimals: 0 });
const fmtAmt = (amount, token) => { const m = tokenMeta(token); return `${formatUnits(BigInt(amount), m.decimals)} ${m.symbol}`; };
const nowSec = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------- header
function renderHeader() {
  const b = $("netbadge");
  b.replaceChildren();
  const fac = el("button", { class: "linkish mono", id: "facAddr", title: `Factory ${cfg.factory} (click to show it in full; compare with DEPLOYMENTS.md)` }, short(cfg.factory));
  fac.addEventListener("click", () => { fac.textContent = fac.textContent === cfg.factory ? short(cfg.factory) : cfg.factory; });
  if (cfg.isBase) b.append(el("span", { class: "base" }, BASE.name), ` \u00b7 chain ${cfg.chainId} \u00b7 factory `, fac);
  else b.append(el("span", { class: "dev" }, "Developer override"), ` chain ${cfg.chainId} \u00b7 factory `, fac);
  b.append(` \u00b7 RPC ${cfg.rpcUrl.replace(/^https?:\/\//, "")}` + (online ? "" : " (offline: nothing sent yet)"));
  $("onlineNote").hidden = online;
  $("noteRpc").textContent = cfg.rpcUrl;
  $("btnRefresh").textContent = online ? "Refresh from chain" : "Go online / Refresh from chain";
  for (const n of document.querySelectorAll(".chainName")) n.textContent = chainName();
}

// ---------------------------------------------------------------- 1: phrase
function showTab(which) {
  $("tabNew").classList.toggle("active", which === "new");
  $("tabImport").classList.toggle("active", which === "import");
  $("paneNew").hidden = which !== "new";
  $("paneImport").hidden = which !== "import";
}
function renderPhrase() {
  $("phraseLoaded").hidden = !phrase;
  $("phraseInput").hidden = !!phrase;
  if (phrase) {
    const keep = ss && ss.getItem(SESSION_PHRASE_KEY);
    $("phraseWhere").textContent = `(${phrase.split(" ").length} words, ${keep ? "kept for this tab session" : "in memory only; gone on reload"})`;
  }
}
function generate() {
  pendingWords = newPhrase().split(" ");
  const grid = $("wordGrid");
  grid.replaceChildren(...pendingWords.map((w) => el("li", {}, w)));
  $("newWords").hidden = false;
  $("chkWrote").checked = false;
  $("confirmBox").hidden = true;
  msg("msg1", "");
}
function setupConfirm() {
  const idx = new Set();
  const r = new Uint32Array(8);
  while (idx.size < 3) { crypto.getRandomValues(r); for (const x of r) { if (idx.size < 3) idx.add(x % 24); } }
  const box = $("confirmFields");
  box.replaceChildren(...[...idx].sort((a, b) => a - b).map((i) =>
    el("label", {}, `Word #${i + 1}`, el("input", { "data-i": String(i), autocomplete: "off", autocapitalize: "off", spellcheck: "false" }))));
  $("confirmBox").hidden = false;
}
async function confirmNew() {
  for (const inp of $("confirmFields").querySelectorAll("input")) {
    if (inp.value.trim().toLowerCase() !== pendingWords[Number(inp.dataset.i)]) { msg("msg1", `Word #${Number(inp.dataset.i) + 1} does not match. Check your paper.`, "err"); return; }
  }
  const p = pendingWords.join(" ");
  pendingWords = null;
  $("wordGrid").replaceChildren();
  $("newWords").hidden = true;
  await usePhrase(p, "");
}
async function importPhrase() {
  const p = normalizePhrase($("taPhrase").value);
  const n = p.split(" ").length;
  if (![12, 15, 18, 21, 24].includes(n) || !isValidPhrase(p)) { msg("msg1", "That is not a valid BIP-39 English phrase (wrong word or checksum).", "err"); return; }
  const pass = $("inPassphrase").value || "";
  $("taPhrase").value = ""; $("inPassphrase").value = "";
  await usePhrase(p, pass);
}
async function usePhrase(p, pass) {
  phrase = p;
  if (ss) {
    if ($("chkSession").checked) ss.setItem(SESSION_PHRASE_KEY, JSON.stringify({ phrase: p, passphrase: pass }));
    else ss.removeItem(SESSION_PHRASE_KEY);
  }
  msg("msg1", "");
  ikm = bip39Seed(p, pass);
  renderPhrase();
  await buildAddress();
}
async function forget() {
  phrase = null; if (ikm) ikm.fill(0); ikm = null; addrKey = null; curKey = null; cell = null; chain = null; leafInfo = null; prepared = null;
  if (ss) ss.removeItem(SESSION_PHRASE_KEY);
  if (signer) await signer.forget().catch(() => {});
  renderAll();
  msg("msg1", "The phrase was removed from this page's memory.", "ok");
}

// ---------------------------------------------------------------- 2: keys and address
async function buildKey(epoch, recoveryCount) {
  await signerReady;
  const s = bundleSeeds(ikm, cfg.chainId, cfg.factory, epoch, recoveryCount);
  const t0 = performance.now();
  const k = await signer.keygen(s.statefulSeed, s.statelessSeed, BUDGET);
  const wall = Math.round(performance.now() - t0);
  s.statefulSeed.fill(0); s.statelessSeed.fill(0);
  const c = bytesToHex(commitmentOf(hexToBytes(k.statefulPublicKey), hexToBytes(k.pkSeed), hexToBytes(k.hypertreeRoot)));
  if (!eqHex(c, k.commitment)) throw new Error("internal check failed: commitment mismatch between page and signer");
  return { ...k, epoch: BigInt(epoch), recoveryCount: BigInt(recoveryCount), ref: s.ref, wallMs: wall };
}
async function buildAddress() {
  if (!ikm) return;
  $("keyStatus").replaceChildren(el("span", { class: "spin" }), "Building your key on this device (usually one to three seconds)…");
  $("addrBox").hidden = true;
  msg("msg2", "");
  try {
    addrKey = await buildKey(1n, 0n);
    curKey = addrKey;
    cell = cellAddress(cfg, addrKey.commitment);
    chain = null; leafInfo = null; prepared = null;
    renderAll();
  } catch (e) {
    $("keyStatus").textContent = "";
    err("msg2", signerError ? new Error("The signer could not start in this browser: " + ((signerError && signerError.message) || signerError)) : e);
  }
}
function renderKey() {
  if (!cell) { $("keyStatus").textContent = phrase ? "" : "Load a phrase first."; $("addrBox").hidden = true; return; }
  $("keyStatus").textContent = "";
  $("addrBox").hidden = false;
  $("cellAddr").textContent = cell;
  const u = explorerAddr(cell);
  $("lnkAddr").hidden = !u; if (u) $("lnkAddr").href = u;
  $("kvCommit").textContent = (curKey || addrKey).commitment;
  $("kvRef").textContent = `derivation v2, account 0, budget ${BUDGET}: ${(curKey || addrKey).ref} (epoch ${(curKey || addrKey).epoch}, recoveries ${(curKey || addrKey).recoveryCount})`;
  $("kvTime").textContent = `${(curKey || addrKey).ms} ms in the signer (${(curKey || addrKey).wallMs} ms total)`;
}

// ---------------------------------------------------------------- 3: chain reads
function loadTokenList() {
  let j = {};
  try { j = JSON.parse((ls && ls.getItem(TOKENS_KEY)) || "{}") || {}; } catch { j = {}; }
  const list = Array.isArray(j[cfg.chainId]) ? j[cfg.chainId].filter(isAddressLike) : [];
  if (cfg.chainId === TACHI.chainId && !(j.removed || []).some((a) => eqHex(a, TACHI.address)) && !list.some((a) => eqHex(a, TACHI.address))) list.unshift(TACHI.address);
  return list;
}
function saveTokenList(list, removed) {
  if (!ls) return;
  let j = {};
  try { j = JSON.parse(ls.getItem(TOKENS_KEY) || "{}") || {}; } catch { j = {}; }
  j[cfg.chainId] = list;
  if (removed) j.removed = [...new Set([...(j.removed || []), removed.toLowerCase()])];
  ls.setItem(TOKENS_KEY, JSON.stringify(j));
}

const needOnline = (id) => { msg(id, "Press \u201cGo online / Refresh from chain\u201d (step 3) first. Until then this page sends nothing.", "err"); };
async function refresh() {
  if (!online) { renderAll(); return; }
  const btn = $("btnRefresh");
  busy(btn, true, "Refreshing");
  msg("msg3", "");
  $("rpcStatus").textContent = "";
  try {
    if (!cell) { msg("msg3", "Load a phrase first.", "info"); return; }
    const problems = await checkDeployment(rpc, cfg, addrKey.commitment, cell);
    if (problems.length) { chain = { exists: false, problems }; msg("msg3", problems.join("\n") + "\nCheck the RPC URL and the developer settings.", "err"); return; }
    const c = await readCell(rpc, cell);
    chain = { ...c, problems: [] };
    $("rpcStatus").textContent = `RPC ok, chain ${cfg.chainId}`;
    if (c.exists) {
      const st = c.state;
      if (!curKey || curKey.epoch !== st.epoch || curKey.recoveryCount !== st.recoveryCount) {
        msg("msg3", `The vault is at epoch ${st.epoch} with ${st.recoveryCount} recoveries; building the matching key…`, "info");
        curKey = await buildKey(st.epoch, st.recoveryCount);
        msg("msg3", "");
      }
      chain.keyMatches = eqHex(curKey.commitment, st.commitment);
      if (chain.keyMatches) leafInfo = await nextLeaf({ rpc, store, cfg, cell, state: st, skip: newDeviceRisk() && $("chkAck").checked ? Number($("inSkip").value) || 0 : 0 });
      else leafInfo = null;
    } else leafInfo = null;
    // tokens
    const list = loadTokenList();
    const out = [];
    for (const a of list) {
      try {
        const info = await rpc.tokenInfo(a);
        out.push({ address: a, ...info, balance: await tokenBalance(rpc, a, cell) });
      } catch { /* hide tokens that do not answer symbol()/decimals() */ }
    }
    tokens = out;
    await refreshGas();
  } catch (e) {
    err("msg3", new Error(`Could not read from the RPC (${cfg.rpcUrl}): ${e.message}. Your address above is still correct; it was computed offline.`));
  } finally {
    busy(btn, false);
    renderAll();
  }
}
function renderChain() {
  const show = !!(chain && !chain.problems?.length && cell);
  $("vaultKv").hidden = !show;
  if (show) {
    $("kvExists").textContent = chain.exists ? "created" : "not created yet (funds can already be sent to the address)";
    $("kvEth").textContent = `${formatEther(chain.balance)} ETH`;
    const st = chain.state;
    $("kvState").textContent = st ? `epoch ${st.epoch}, nonce ${st.nonce}, budget ${st.maxSignatures}, recoveries ${st.recoveryCount}` : "-";
  }
  const tb = $("tokBody");
  tb.replaceChildren(...tokens.map((t) => el("tr", {},
    el("td", {}, el("strong", {}, t.symbol), el("br"), el("span", { class: "mono muted" }, t.address)),
    el("td", {}, formatUnits(t.balance, t.decimals)),
    el("td", {}, el("button", { class: "secondary", onclick: () => removeToken(t.address) }, "Remove")))));
  $("tokTable").hidden = !tokens.length || !show;
}
async function addToken() {
  if (!online) return needOnline("msg3");
  const a = $("inToken").value.trim();
  if (!isAddressLike(a)) { msg("msg3", "Not an address.", "err"); return; }
  try {
    const info = await rpc.tokenInfo(a);
    const list = loadTokenList();
    if (!list.some((x) => eqHex(x, a))) list.push(a);
    saveTokenList(list);
    $("inToken").value = "";
    msg("msg3", `Added ${info.symbol} (${info.decimals} decimals).`, "ok");
    await refresh();
  } catch (e) { err("msg3", new Error("That address did not answer symbol()/decimals() on this chain: " + e.message)); }
}
function removeToken(a) {
  saveTokenList(loadTokenList().filter((x) => !eqHex(x, a)), a);
  tokens = tokens.filter((t) => !eqHex(t.address, a));
  renderAll();
}

// ---------------------------------------------------------------- gas / sending
const senderMode = () => document.querySelector('input[name="sender"]:checked').value;
let gw = ls ? loadGasWallet(ls) : null;
async function refreshGas() {
  if (!gw || !online) return;
  try { $("gwBal").textContent = `${formatEther(await rpc.balance(gw.address))} ETH`; } catch { $("gwBal").textContent = "? (RPC not reachable)"; }
}
function renderGas() {
  const m = senderMode();
  $("gasPane").hidden = m !== "gas"; $("injPane").hidden = m !== "injected"; $("copyPane").hidden = m !== "copy";
  $("gwNone").hidden = !!gw; $("gwSome").hidden = !gw;
  if (gw) $("gwAddr").textContent = gw.address;
  const inj = injectedAvailable();
  $("injNote").textContent = inj ? "(detected)" : "(none detected on this page)";
  $("radInjected").disabled = !inj;
}

/** Send a transaction the chosen way. Resolves with a hash, or null in copy mode (onHash is called later). */
async function sendTx(tx, boxId, onHash) {
  const m = senderMode();
  const box = $(boxId);
  box.hidden = false;
  if (m === "copy") {
    const json = txForCopy(cfg.chainId, tx);
    const inHash = el("input", { placeholder: "0x... transaction hash (optional)", spellcheck: "false" });
    box.replaceChildren(
      el("p", {}, "Submit this transaction from any account on ", chainName(), ". The data contains the signature; it allows only this exact action."),
      el("pre", { class: "tx" }, json),
      el("div", { class: "row" }, el("button", { class: "secondary", onclick: () => copyText(json, "msgGas") }, "Copy transaction")),
      el("div", { class: "row" }, inHash, el("button", { class: "secondary", onclick: () => {
        const h = inHash.value.trim();
        if (!/^0x[0-9a-fA-F]{64}$/.test(h)) { inHash.focus(); return; }
        onHash(h);
      } }, "Follow")));
    return null;
  }
  let hash;
  if (m === "gas") {
    if (!gw) throw new Error("Create a gas wallet first (Paying for transactions), or choose another way to send.");
    hash = await sendWithGasWallet(rpc, cfg.chainId, gw, tx);
  } else hash = await sendWithInjected(cfg.chainId, tx);
  onHash(hash);
  return hash;
}
async function simulate(tx) {
  const from = senderMode() === "gas" && gw ? gw.address : undefined;
  try { await rpc.request("eth_call", [{ ...(from ? { from } : {}), to: tx.to, data: tx.data, gas: "0x" + BigInt(tx.gas).toString(16) }, "latest"]); return null; }
  catch (e) { return errorName(revertDataOf(e)) + (revertDataOf(e) ? "" : ` (${e.message})`); }
}

// ---------------------------------------------------------------- 4: create
function renderCreate() {
  const st = $("createState");
  $("btnCreate").hidden = true;
  if (!cell) { st.textContent = "Load a phrase first."; return; }
  if (!chain || chain.problems?.length) { st.textContent = "Refresh from the chain first (step 3)."; return; }
  if (chain.exists) { st.textContent = `Your vault exists at ${cell}.`; $("createTx").hidden = true; return; }
  st.textContent = "Anyone can create your vault; every setting is fixed by your key, so it is the same whoever sends it. It costs about 230,000 gas. Funds already sent to the address stay there.";
  $("btnCreate").hidden = false;
}
async function createVault() {
  const btn = $("btnCreate");
  busy(btn, true, "Creating");
  msg("msg4", "");
  try {
    const fresh = await readCell(rpc, cell);
    if (fresh.exists) { msg("msg4", "The vault already exists.", "ok"); await refresh(); return; }
    const tx = createCellTx(cfg, addrKey);
    const sim = await simulate(tx);
    if (sim) throw new Error("createCell would fail: " + sim);
    await sendTx(tx, "createTx", async (hash) => {
      msg("msg4", "Sent. Waiting for the receipt…", "info");
      $("createTx").replaceChildren(el("p", {}, "Transaction: ", txLink(hash)));
      try {
        const r = await rpc.waitReceipt(hash);
        const ev = decodeCreateReceipt(r);
        if (r.status === "0x1" && ev && eqHex(ev.cell, cell)) msg("msg4", `Vault created at ${ev.cell} (gas used ${BigInt(r.gasUsed)}).`, "ok");
        else msg("msg4", "The transaction did not create the vault (status " + r.status + ").", "err");
      } catch (e) { err("msg4", e); }
      await refresh();
    });
  } catch (e) { err("msg4", e); } finally { busy(btn, false); }
}

// ---------------------------------------------------------------- 5: withdraw
function newDeviceRisk() {
  if (!chain || !chain.exists || !chain.state || !store || !cell) return false;
  const active = chain.state.nonce > 0n || chain.state.epoch > 1n;
  return active && !store.hasHistory(cfg.chainId, cfg.factory, cell);
}
function renderWithdraw() {
  const info = $("leafInfo");
  $("wForm").hidden = true;
  $("newDevice").hidden = true; $("newInfo").hidden = true;
  if (!store) { info.textContent = "This browser does not allow local storage for this page, so it cannot record one-time leaves. Withdrawals are disabled."; return; }
  if (!cell || !chain || !chain.exists) { info.textContent = "Create the vault first."; return; }
  if (!chain.keyMatches) {
    info.textContent = "";
    msg("msg5", "The key from your phrase does not match the vault's current on-chain key, so this page will not sign.\n" +
      "Possible causes: a different BIP-39 passphrase, the key was rotated or recovered with settings this page does not use (budget other than 256), " +
      "or the vault belongs to other chain or factory settings.", "err");
    return;
  }
  const risk = newDeviceRisk();
  $("newDevice").hidden = !risk;
  $("newInfo").hidden = risk || store.hasHistory(cfg.chainId, cfg.factory, cell);
  if (!leafInfo) { info.textContent = "Refresh from the chain."; return; }
  if (!leafInfo.canWithdraw) { info.textContent = leafInfo.reason; return; }
  if (risk && !$("chkAck").checked) { info.textContent = "Read the warning above before withdrawing."; return; }
  const near = leafInfo.remaining <= 16 ? ` Only ${leafInfo.remaining} withdrawal leaves left; after leaf ${LAST_WITHDRAW_LEAF} the key must be rotated with tools/sign.mjs.` : "";
  info.textContent = `Next one-time leaf: ${leafInfo.leaf} (highest used on-chain in this epoch: ${leafInfo.onchainMax || "none"}; highest recorded here: ${leafInfo.localMax || "none"}). Withdrawal leaves left: ${leafInfo.remaining}.${near}`;
  $("wForm").hidden = false;
  const sel = $("selAsset");
  const cur = sel.value;
  sel.replaceChildren(el("option", { value: ZERO }, `ETH (${formatEther(chain.balance)} in vault)`),
    ...tokens.map((t) => el("option", { value: t.address }, `${t.symbol} (${formatUnits(t.balance, t.decimals)} in vault)`)));
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
function setMax() {
  const a = $("selAsset").value;
  if (eqHex(a, ZERO)) $("inAmount").value = formatEther(chain.balance);
  else { const t = tokens.find((x) => eqHex(x.address, a)); if (t) $("inAmount").value = formatUnits(t.balance, t.decimals); }
}

async function prepare() {
  const btn = $("btnPrepare");
  busy(btn, true, "Preparing");
  msg("msg5", ""); prepared = null; $("prepBox").hidden = true; $("sendBox").hidden = true; $("sendBox").replaceChildren();
  try {
    await refresh();
    if ($("wForm").hidden) throw new Error("Withdrawals are not available right now (see above).");
    const token = $("selAsset").value;
    const meta = tokenMeta(token);
    const to = $("inTo").value.trim();
    if (!isAddressLike(to)) throw new Error("Enter a valid recipient address (0x followed by 40 hex characters).");
    let amount;
    try { amount = eqHex(token, ZERO) ? parseEther($("inAmount").value.trim()) : parseUnits($("inAmount").value.trim(), meta.decimals); }
    catch { throw new Error("Enter a valid amount."); }
    if (amount <= 0n) throw new Error("The amount must be more than zero.");
    const bal = eqHex(token, ZERO) ? chain.balance : (tokens.find((t) => eqHex(t.address, token)) || {}).balance || 0n;
    if (amount > bal) throw new Error(`The vault holds only ${formatUnits(bal, meta.decimals)} ${meta.symbol}.`);
    const mpg = Number($("inMpg").value || DEFAULT_MIN_PAYOUT_GAS);
    const minutes = Math.max(5, Math.min(10080, Number($("inMinutes").value) || 60));
    const blk = await rpc.block();
    const deadline = BigInt(Math.max(Number(BigInt(blk.timestamp)), nowSec()) + minutes * 60);
    const p = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: curKey.commitment, state: chain.state, leaf: leafInfo.leaf, token, to, amount, minPayoutGas: mpg, deadline });
    const g = Number($("inGas").value);
    if (g) { if (g < 300000) throw new Error("Gas limit below 300,000 cannot work."); p.gas = g; }
    const toCode = await rpc.code(to).catch(() => "0x");
    prepared = p;
    const kv = $("prepKv");
    kv.replaceChildren(
      el("dt", {}, "Send"), el("dd", {}, fmtAmt(amount, token)),
      el("dt", {}, "To"), el("dd", { class: "mono" }, to),
      el("dt", {}, "One-time leaf"), el("dd", {}, `${p.leaf} (epoch ${p.epoch}, nonce ${p.nonce})`),
      el("dt", {}, "Valid until"), el("dd", {}, new Date(Number(deadline) * 1000).toLocaleString()),
      el("dt", {}, "Min payout gas"), el("dd", {}, String(mpg)),
      el("dt", {}, "Gas limit"), el("dd", {}, `${p.gas.toLocaleString("en-US")} (unused gas is refunded)`),
      el("dt", {}, "Digest"), el("dd", { class: "mono" }, p.digest));
    if (toCode && toCode !== "0x") kv.append(el("dt", {}, "Note"), el("dd", { class: "warn-text" }, "The recipient is a contract (for example a smart wallet). If it needs more than the signed payout gas, the payout fails and the leaf is still used up. Consider raising the minimum payout gas."));
    $("prepBox").hidden = false;
    msg("msg5", `Check the details. Signing records leaf ${p.leaf} in this browser first; it will never sign a different message with that leaf.`, "info");
  } catch (e) { err("msg5", e); } finally { busy(btn, false); }
}

async function signAndSend(prep, btn) {
  busy(btn, true, "Signing");
  msg("msg5", "");
  try {
    const s = await signWithdraw({ rpc, store, signer, cfg, prep });
    renderReservations();
    const sim = await simulate(s.tx);
    if (sim) {
      throw new Error(`The withdrawal would fail on-chain right now: ${sim}. Nothing was sent. Leaf ${prep.leaf} stays recorded as reserved; ` +
        "the page will move on to the next leaf for a new withdrawal" + (sim === "InsufficientGas" ? " (raise the gas limit)." : "."));
    }
    prepared = null; $("prepBox").hidden = true;
    msg("msg5", s.resubmission ? `Signed again with the same message at leaf ${prep.leaf} (allowed: identical message).` : `Leaf ${prep.leaf} recorded, signed (${s.envelopeBytes} bytes, ${s.signMs} ms).`, "info");
    const scope = scopeOf(cfg, prep.cell, prep.commitment, prep.epoch);
    await sendTx(s.tx, "sendBox", (hash) => followWithdraw(hash, prep, scope));
  } catch (e) {
    if (e instanceof ReservationConflict) msg("msg5", "Refused: " + e.message + " Refresh to prepare it again with the next free leaf.", "err");
    else err("msg5", e);
  } finally { busy(btn, false); }
}
async function followWithdraw(hash, prep, scope) {
  store.update(scope, prep.leaf, { txHash: hash });
  renderReservations();
  const box = $("sendBox");
  box.hidden = false;
  box.replaceChildren(el("p", {}, el("span", { class: "spin" }), "Waiting for the receipt of ", txLink(hash)));
  try {
    const r = await rpc.waitReceipt(hash);
    const d = decodeWithdrawReceipt(r, prep.cell);
    const ev = d.events.find((x) => x.leaf === prep.leaf) || d.events[0];
    let text, kind;
    if (d.status !== "success") {
      text = `The transaction reverted as a whole, so nothing was used on-chain. Leaf ${prep.leaf} stays reserved here: the same signed withdrawal may be resubmitted until it expires, but this page will never sign a different message with this leaf.`;
      kind = "err"; store.update(scope, prep.leaf, { outcome: "reverted" });
    } else if (ev && ev.name === "Withdrawn") {
      text = `Paid ${fmtAmt(ev.amount, ev.token)} to ${ev.to} (leaf ${ev.leaf}, nonce ${ev.nonce}, gas used ${BigInt(r.gasUsed)}).`;
      kind = "ok"; store.update(scope, prep.leaf, { outcome: "Withdrawn" });
    } else if (ev && ev.name === "WithdrawFailed") {
      text = `The payout failed (WithdrawFailed): the recipient or token refused it or ran out of the signed payout gas. The funds are still in the vault, but the signature and leaf ${ev.leaf} are used up anyway. You can withdraw again; the next one uses the next leaf (consider a higher minimum payout gas).`;
      kind = "err"; store.update(scope, prep.leaf, { outcome: "WithdrawFailed" });
    } else { text = "The transaction succeeded but no withdrawal event from your vault was found."; kind = "err"; }
    box.replaceChildren(el("p", {}, "Receipt for ", txLink(hash), `: block ${BigInt(r.blockNumber)}, status ${d.status}.`), el("p", { class: "msg " + kind }, text));
    msg("msg5", "Export your state (below) so another device knows this leaf is used.", "info");
  } catch (e) { err("msg5", e); }
  await refresh();
}
async function resubmit(rec) {
  try {
    const prep = await prepareWithdraw({ rpc, cfg, cell, keyCommitment: curKey.commitment, state: chain.state, leaf: rec.leaf, ...rec.args });
    if (!eqHex(prep.digest, rec.digest)) throw new Error("The vault's state changed since this was signed (its nonce moved), so the old signature can no longer work. Prepare a new withdrawal instead.");
    await signAndSend(prep, $("btnPrepare"));
  } catch (e) { err("msg5", e); }
}

// ---------------------------------------------------------------- reservations table, export/import
function renderReservations() {
  const tb = $("resBody");
  if (!store || !cell) { $("resTable").hidden = true; return; }
  const all = store.all().filter((r) => r.chainId === Number(cfg.chainId) && eqHex(r.factory, cfg.factory) && eqHex(r.cell, cell)).sort((a, b) => Number(b.epoch) - Number(a.epoch) || b.leaf - a.leaf);
  $("resTable").hidden = !all.length;
  const st = chain && chain.state;
  tb.replaceChildren(...all.map((r) => {
    const cur = st && String(st.epoch) === r.epoch;
    const used = cur && leafInfo && leafInfo.usedOnchain.includes(r.leaf);
    let status = used ? el("span", { class: "pill ok" }, "used on-chain") : el("span", { class: "pill wait" }, "reserved, not on-chain");
    if (r.outcome === "WithdrawFailed") status = el("span", { class: "pill bad" }, "used, payout failed");
    const what = r.args ? `${fmtAmt(r.args.amount, r.args.token)} to ${short(r.args.to)}` : r.action || "";
    const canResubmit = cur && !used && st && String(st.nonce) === String(r.nonce) && r.args && Number(r.args.deadline) > nowSec() + 30 && chain.keyMatches;
    return el("tr", {},
      el("td", {}, String(r.leaf), el("br"), el("span", { class: "muted" }, `epoch ${r.epoch}`)),
      el("td", {}, what, el("br"), el("span", { class: "muted" }, new Date(r.created).toLocaleString()), r.txHash ? el("br") : null, r.txHash ? txLink(r.txHash) : null),
      el("td", {}, status),
      el("td", {}, canResubmit ? el("button", { class: "secondary", onclick: () => resubmit(r) }, "Resubmit same") : ""));
  }));
}
function exportState() {
  const blob = new Blob([store.exportJson()], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: `tachi-vault-state-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  msg("msgRes", "State exported. It contains no secrets; keep it with your other devices.", "ok");
}
function importState(file) {
  const fr = new FileReader();
  fr.onload = async () => {
    try {
      const r = store.importJson(String(fr.result));
      msg("msgRes", `Imported: ${r.added} new, ${r.duplicates} already known` + (r.conflicts.length
        ? `. WARNING: ${r.conflicts.length} leaf/leaves were recorded with a different message on the other device (${r.conflicts.map((c) => "leaf " + c.leaf).join(", ")}). Two different messages may have been signed with the same leaf; treat this key as weakened and plan a recovery with tools/sign.mjs.` : "."), r.conflicts.length ? "err" : "ok");
      await refresh();
    } catch (e) { err("msgRes", e); }
  };
  fr.readAsText(file);
}

// ---------------------------------------------------------------- advanced settings
function fillAdv() {
  $("inRpc").value = cfg.rpcUrl; $("inChain").value = String(cfg.chainId);
  $("inFactory").value = cfg.factory; $("inImpl").value = cfg.impl; $("inExplorer").value = cfg.explorer || "";
}
async function saveAdv(reset) {
  try {
    let s;
    if (reset) s = { rpcUrl: BASE.rpcUrl };
    else {
      s = { rpcUrl: $("inRpc").value.trim(), chainId: Number($("inChain").value), factory: $("inFactory").value.trim(), impl: $("inImpl").value.trim(), explorer: $("inExplorer").value.trim() };
      if (!/^https?:\/\//.test(s.rpcUrl)) throw new Error("RPC URL must start with http:// or https://");
      if (!(Number.isInteger(s.chainId) && s.chainId > 0)) throw new Error("bad chain id");
      if (!isAddressLike(s.factory) || !isAddressLike(s.impl)) throw new Error("factory and implementation must be addresses");
      if (s.explorer && !/^https?:\/\//.test(s.explorer)) throw new Error("explorer URL must start with http:// or https://");
      if (s.chainId !== BASE.chainId && s.explorer === BASE.explorer) s.explorer = ""; // no Basescan links for other chains
    }
    if (ls) ls.setItem(SETTINGS_KEY, JSON.stringify(s));
    cfg = loadCfg(); if (!ls) cfg = { ...cfg, ...s };
    rpc = makeRpc(cfg.rpcUrl);
    fillAdv(); renderHeader();
    msg("msgAdv", "Saved.", "ok");
    tokens = []; chain = null; leafInfo = null; prepared = null; online = false; // new settings: ask again before any request
    if (ikm) await buildAddress(); else renderAll();
  } catch (e) { err("msgAdv", e); }
}
async function readImpl() {
  if (!online) return needOnline("msgAdv");
  try {
    const r = makeRpc($("inRpc").value.trim());
    $("inImpl").value = await r.read($("inFactory").value.trim(), "implementation");
    msg("msgAdv", "Read from the factory. Press Save to use it.", "info");
  } catch (e) { err("msgAdv", e); }
}

// ---------------------------------------------------------------- wiring
function renderAll() { renderHeader(); renderPhrase(); renderKey(); renderChain(); renderGas(); renderCreate(); renderWithdraw(); renderReservations(); }

function on(id, ev, fn) { $(id).addEventListener(ev, fn); }
on("tabNew", "click", () => showTab("new"));
on("tabImport", "click", () => showTab("import"));
on("btnGenerate", "click", generate);
on("chkWrote", "change", (e) => { if (e.target.checked) setupConfirm(); else $("confirmBox").hidden = true; });
on("btnConfirm", "click", () => confirmNew().catch((e) => err("msg1", e)));
on("btnImport", "click", () => importPhrase().catch((e) => err("msg1", e)));
on("btnForget", "click", forget);
on("btnCopyAddr", "click", () => copyText(cell, "msg2"));
on("btnRefresh", "click", () => { online = true; refresh(); });
on("btnAddToken", "click", addToken);
for (const r of document.querySelectorAll('input[name="sender"]')) r.addEventListener("change", renderGas);
on("btnGwCreate", "click", () => { try { gw = createGasWallet(ls); renderGas(); refreshGas(); msg("msgGas", "Gas wallet created. Send it a little ETH on " + chainName() + ".", "ok"); } catch (e) { err("msgGas", e); } });
on("btnGwCopy", "click", () => copyText(gw.address, "msgGas"));
on("btnGwExport", "click", () => { const p = $("gwKey"); p.hidden = !p.hidden; p.textContent = p.hidden ? "" : `Private key of the gas wallet (it only pays gas):\n${gw.privateKey}`; });
on("btnGwForget", "click", () => {
  if (!confirm("Forget the gas wallet? Any ETH left in it is lost unless you saved its private key or swept it first.")) return;
  forgetGasWallet(ls); gw = null; $("gwKey").hidden = true; renderGas();
});
on("btnSweep", "click", async () => {
  const to = $("inSweep").value.trim();
  if (!online) return needOnline("msgGas");
  if (!isAddressLike(to)) { msg("msgGas", "Enter an address to sweep to.", "err"); return; }
  try { const h = await sweepGasWallet(rpc, cfg.chainId, gw, to); msg("msgGas", "Sweep sent: " + h, "ok"); await rpc.waitReceipt(h); refreshGas(); } catch (e) { err("msgGas", e); }
});
on("btnCreate", "click", createVault);
on("chkAck", "change", () => refresh());
on("inSkip", "change", () => { if ($("chkAck").checked) refresh(); });
on("btnMax", "click", setMax);
on("btnPrepare", "click", prepare);
on("btnSign", "click", () => { if (prepared) signAndSend(prepared, $("btnSign")); });
on("btnCancelPrep", "click", () => { prepared = null; $("prepBox").hidden = true; msg("msg5", ""); });
on("btnExport", "click", exportState);
on("inImport", "change", (e) => { const f = e.target.files[0]; if (f) importState(f); e.target.value = ""; });
on("btnSaveAdv", "click", () => saveAdv(false));
on("btnResetAdv", "click", () => saveAdv(true));
on("btnReadImpl", "click", readImpl);

fillAdv();
renderAll();
if (!ls) msg("msg1", "This browser blocks local storage for this page. You can see your address, but signing is disabled because the page cannot record one-time leaves.", "err");
// Opt-in session phrase
if (ss) {
  try {
    const j = JSON.parse(ss.getItem(SESSION_PHRASE_KEY) || "null");
    if (j && isValidPhrase(j.phrase)) { $("chkSession").checked = true; usePhrase(j.phrase, j.passphrase || "").catch((e) => err("msg1", e)); }
  } catch { /* ignore */ }
}
