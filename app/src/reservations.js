// SPDX-License-Identifier: AGPL-3.0-or-later
// reservations.js: durable one-time-leaf reservations (SPEC section 8; THREAT_MODEL "one-time-leaf
// risk"; Oak finding #23). No secrets are stored here: only public facts about signatures.
//
// Rules enforced:
//  - reserve() writes the record and READS IT BACK before it returns; only then may the caller sign.
//  - a leaf that is reserved for digest D can never be reserved for a different digest (throws);
//    reserving the identical digest again is allowed (resubmitting the same signature).
//  - the next leaf is 1 + max(highest locally reserved leaf, highest leaf used on-chain in the epoch).
//  - leaf 256 (the last of a budget-256 key) is never offered for a withdrawal: it is kept for a
//    future key rotation. Leaf 255 is the last withdrawal leaf.
export const STORE_KEY = "tqv.reservations.v1";
export const FORMAT = "tachi-vault-reservations-v1";
export const LAST_WITHDRAW_LEAF = 255;

export class ReservationConflict extends Error {}

const lc = (x) => String(x).toLowerCase();
const scopeKey = (r) => [Number(r.chainId), lc(r.factory), lc(r.cell), lc(r.commitment), String(BigInt(r.epoch))].join("|");
const sameScope = (a, b) => scopeKey(a) === scopeKey(b);
const IDENTITY = ["chainId", "factory", "cell", "commitment", "epoch", "leaf", "digest"];

function normalize(r) {
  const out = { ...r };
  out.chainId = Number(r.chainId);
  out.factory = lc(r.factory); out.cell = lc(r.cell); out.commitment = lc(r.commitment);
  out.epoch = String(BigInt(r.epoch)); out.leaf = Number(r.leaf); out.digest = lc(r.digest);
  if (!Number.isInteger(out.leaf) || out.leaf < 1 || out.leaf > 256) throw new Error("leaf out of range");
  for (const k of ["factory", "cell"]) if (!/^0x[0-9a-f]{40}$/.test(out[k])) throw new Error(k + " is not an address");
  for (const k of ["commitment", "digest"]) if (!/^0x[0-9a-f]{64}$/.test(out[k])) throw new Error(k + " is not 32 bytes");
  if (!Number.isInteger(out.chainId) || out.chainId <= 0) throw new Error("bad chainId");
  if (!out.created) out.created = new Date().toISOString();
  return out;
}

export function createStore(storage, key = STORE_KEY) {
  if (!storage) throw new Error("no storage available: this page needs localStorage to record leaf reservations");
  const load = () => {
    const raw = storage.getItem(key);
    if (raw === null || raw === undefined) return [];
    let j;
    try { j = JSON.parse(raw); } catch { throw new Error("reservation store is corrupt; refusing to sign (export it and inspect)"); }
    if (!j || j.format !== FORMAT || !Array.isArray(j.reservations)) throw new Error("reservation store has an unknown format; refusing to sign");
    return j.reservations;
  };
  const save = (list) => storage.setItem(key, JSON.stringify({ format: FORMAT, reservations: list }));

  const api = {
    all: () => load(),
    list: (scope) => load().filter((r) => sameScope(r, scope)).sort((a, b) => a.leaf - b.leaf),
    /** Any reservation for this Cell on this chain and factory, any epoch. */
    hasHistory: (chainId, factory, cell) => load().some((r) => r.chainId === Number(chainId) && r.factory === lc(factory) && r.cell === lc(cell)),
    maxLeaf: (scope) => load().filter((r) => sameScope(r, scope)).reduce((m, r) => Math.max(m, r.leaf), 0),
    find: (scope, leaf) => load().find((r) => sameScope(r, scope) && r.leaf === Number(leaf)) || null,

    /**
     * Durably reserve (scope, leaf) for digest. Returns { resubmission } on success.
     * Throws ReservationConflict if the leaf is reserved for a different digest.
     * Throws Error if the write cannot be confirmed by reading it back.
     */
    reserve(rec) {
      const r = normalize(rec);
      const list = load(); // always re-read: another tab may have reserved meanwhile
      const hit = list.find((x) => sameScope(x, r) && x.leaf === r.leaf);
      if (hit) {
        if (hit.digest === r.digest) return { resubmission: true, record: hit };
        throw new ReservationConflict(`leaf ${r.leaf} is already reserved for a different message (created ${hit.created}). ` +
          "Signing a second, different message with the same one-time leaf would weaken the key. Refused.");
      }
      list.push(r);
      save(list);
      const back = load().find((x) => sameScope(x, r) && x.leaf === r.leaf);
      if (!back || back.digest !== r.digest) throw new Error("could not confirm the reservation was stored; refusing to sign");
      return { resubmission: false, record: back };
    },
    /** Attach non-identity info (tx hash, outcome). Identity fields cannot change. */
    update(scope, leaf, patch) {
      const list = load();
      const i = list.findIndex((x) => sameScope(x, scope) && x.leaf === Number(leaf));
      if (i < 0) return null;
      const clean = { ...patch };
      for (const k of IDENTITY) delete clean[k];
      list[i] = { ...list[i], ...clean, updated: new Date().toISOString() };
      save(list);
      return list[i];
    },
    exportJson() {
      return JSON.stringify({ format: FORMAT, exported: new Date().toISOString(),
        note: "TachiQuantumVault leaf reservations. Public data only, no secrets. Import it on any device that signs for these vaults.",
        reservations: load() }, null, 2);
    },
    /** Merge a file. Existing records win; a different digest at an existing leaf is reported as a conflict. */
    importJson(text) {
      let j;
      try { j = JSON.parse(text); } catch { throw new Error("not a JSON file"); }
      if (!j || j.format !== FORMAT || !Array.isArray(j.reservations)) throw new Error("not a reservations export from this page");
      const list = load();
      let added = 0, duplicates = 0;
      const conflicts = [];
      for (const raw of j.reservations) {
        const r = normalize(raw);
        const hit = list.find((x) => sameScope(x, r) && x.leaf === r.leaf);
        if (!hit) { list.push(r); added++; } else if (hit.digest === r.digest) duplicates++;
        else conflicts.push({ leaf: r.leaf, cell: r.cell, epoch: r.epoch });
      }
      save(list);
      const back = load();
      if (back.length !== list.length) throw new Error("could not confirm the import was stored");
      return { added, duplicates, conflicts };
    },
  };
  return api;
}

/**
 * Next leaf to sign with. localMax: highest leaf reserved here; onchainMax: highest leaf used
 * on-chain in this epoch; skip: extra leaves to leave unused (new-device margin).
 */
export function chooseNextLeaf({ localMax = 0, onchainMax = 0, skip = 0, maxSignatures = 256 }) {
  const leaf = 1 + Math.max(Number(localMax) || 0, Number(onchainMax) || 0) + Math.max(0, Number(skip) || 0);
  const last = Math.min(LAST_WITHDRAW_LEAF, Number(maxSignatures) - 1);
  if (leaf > last) {
    return { leaf, canWithdraw: false, reason: `All withdrawal leaves of this key are used (the last one is leaf ${last}; ` +
      `leaf ${Number(maxSignatures)} is kept for a key rotation). Rotate the key with tools/sign.mjs; this page does not do rotation in v1.` };
  }
  return { leaf, canWithdraw: true, remaining: last - leaf + 1 };
}
