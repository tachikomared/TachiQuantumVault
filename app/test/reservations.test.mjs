// SPDX-License-Identifier: AGPL-3.0-or-later
// reservations.test.mjs: the leaf reservation store and next-leaf selection.
import test from "node:test";
import assert from "node:assert/strict";
import { createStore, chooseNextLeaf, ReservationConflict, STORE_KEY } from "../src/reservations.js";

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
const scope = { chainId: 31337, factory: "0x5FbDB2315678afecb367f032d93F642f64180aa3", cell: "0x1111111111111111111111111111111111111111",
  commitment: "0x" + "ab".repeat(32), epoch: "1" };
const D1 = "0x" + "01".repeat(32), D2 = "0x" + "02".repeat(32);

test("reserve writes and reads back; a different digest at a reserved leaf is refused; the identical digest is allowed", () => {
  const st = createStore(new MemStorage());
  const r1 = st.reserve({ ...scope, leaf: 1, digest: D1 });
  assert.equal(r1.resubmission, false);
  assert.throws(() => st.reserve({ ...scope, leaf: 1, digest: D2 }), ReservationConflict);
  const again = st.reserve({ ...scope, leaf: 1, digest: D1.toUpperCase().replace("0X", "0x") });
  assert.equal(again.resubmission, true);
  assert.equal(st.list(scope).length, 1);
  // same leaf in another epoch or another Cell is a different slot
  assert.equal(st.reserve({ ...scope, epoch: "2", leaf: 1, digest: D2 }).resubmission, false);
  assert.equal(st.reserve({ ...scope, cell: "0x2222222222222222222222222222222222222222", leaf: 1, digest: D2 }).resubmission, false);
  assert.equal(st.maxLeaf(scope), 1);
});

test("a second store instance on the same storage (another tab) sees the reservation and refuses", () => {
  const mem = new MemStorage();
  const tabA = createStore(mem), tabB = createStore(mem);
  tabA.reserve({ ...scope, leaf: 3, digest: D1 });
  assert.throws(() => tabB.reserve({ ...scope, leaf: 3, digest: D2 }), /different message/);
});

test("reserve refuses to report success when the write does not stick", () => {
  const dropping = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const st = createStore(dropping);
  assert.throws(() => st.reserve({ ...scope, leaf: 1, digest: D1 }), /could not confirm/);
});

test("a corrupt store makes reserve refuse", () => {
  const mem = new MemStorage();
  mem.setItem(STORE_KEY, "{not json");
  assert.throws(() => createStore(mem).reserve({ ...scope, leaf: 1, digest: D1 }), /corrupt/);
});

test("update cannot change identity fields", () => {
  const st = createStore(new MemStorage());
  st.reserve({ ...scope, leaf: 2, digest: D1 });
  st.update(scope, 2, { txHash: "0xabc", digest: D2, leaf: 9 });
  const r = st.find(scope, 2);
  assert.equal(r.digest, D1); assert.equal(r.leaf, 2); assert.equal(r.txHash, "0xabc");
});

test("export/import round trip; conflicts are reported and the existing record wins", () => {
  const a = createStore(new MemStorage());
  a.reserve({ ...scope, leaf: 1, digest: D1 });
  a.reserve({ ...scope, leaf: 2, digest: D1 });
  const file = a.exportJson();
  assert.ok(!/mnemonic|phrase|privateKey|seed"/i.test(file.replace(/no secrets/i, "")));
  const b = createStore(new MemStorage());
  b.reserve({ ...scope, leaf: 2, digest: D2 });
  const res = b.importJson(file);
  assert.equal(res.added, 1); assert.equal(res.duplicates, 0); assert.equal(res.conflicts.length, 1);
  assert.equal(b.find(scope, 2).digest, D2);
  assert.equal(b.maxLeaf(scope), 2);
  assert.ok(b.hasHistory(31337, scope.factory, scope.cell));
  assert.ok(!b.hasHistory(8453, scope.factory, scope.cell));
});

test("next leaf = 1 + max(local reserved, on-chain used) (+ optional skip); 255 is the last withdrawal leaf, 256 kept", () => {
  assert.equal(chooseNextLeaf({ localMax: 0, onchainMax: 0 }).leaf, 1);
  assert.equal(chooseNextLeaf({ localMax: 2, onchainMax: 0 }).leaf, 3);
  assert.equal(chooseNextLeaf({ localMax: 2, onchainMax: 7 }).leaf, 8);
  assert.equal(chooseNextLeaf({ localMax: 9, onchainMax: 7 }).leaf, 10);
  assert.equal(chooseNextLeaf({ localMax: 0, onchainMax: 7, skip: 4 }).leaf, 12);
  const at255 = chooseNextLeaf({ localMax: 254, onchainMax: 0 });
  assert.equal(at255.leaf, 255); assert.equal(at255.canWithdraw, true); assert.equal(at255.remaining, 1);
  const done = chooseNextLeaf({ localMax: 255, onchainMax: 0 });
  assert.equal(done.canWithdraw, false); assert.match(done.reason, /leaf 256 is kept/);
  assert.equal(chooseNextLeaf({ localMax: 3, maxSignatures: 4 }).canWithdraw, false);
});
