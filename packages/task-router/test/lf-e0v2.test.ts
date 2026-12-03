// E0 v2 (factor E0b; local-first spec MEAS-5…MEAS-13, plan LF20): a per-task-chain cloud-only reference, drawn only at a triggered
// spawn of a cloud-first spawn in an E0 v2 session (snapshot taken by router ≥ 0.5.0). "v2" fixtures pass `routerVersion: "0.5.0"`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { triggerOf } from "../core/e0.ts";
import type { E0bLevel } from "../core/e0.ts";
import { CHAIN_TYPE, chainEntry, createChainStore, e0Unit } from "../core/chainstore.ts";
import type { ChainStore } from "../core/chainstore.ts";

// ---- MEAS-5: the trigger is R3A's predicate (MEAS-4), one pure function ----
test("MEAS-5 predicate: triggered only for an unchosen spawn planned on a local member that is up, with a cloud plan", () => {
  const KEYS = ["forced", "explicit", "plannedLocal", "localUp", "cloudPlanOk"] as const;
  let rows = 0;
  for (let bits = 0; bits < 32; bits++) {
    const t = Object.fromEntries(KEYS.map((k, i) => [k, ((bits >> (4 - i)) & 1) === 1])) as Record<(typeof KEYS)[number], boolean>;
    // the one row: not forced, not explicit, planned local, up, a cloud plan (0b00111)
    assert.equal(triggerOf(t), bits === 0b00111, JSON.stringify(t));
    rows++;
  }
  assert.equal(rows, 32);
});

// ---- MEAS-8 (pure), D109: the unit is the task chain, its root persisted as `task-router/chain` entries ----
test("MEAS-8 chain store: the unit is mainSid:root; the level propagates; a restored store gives the same roots and levels", () => {
  const appended: { type: string; data: unknown }[] = [];
  const store = createChainStore((type, data) => appended.push({ type, data }));
  const link = (s: ChainStore, taskId: string, attemptOf?: string, applied?: E0bLevel) => {
    const u = e0Unit("sid", taskId, attemptOf, s);
    s.put(chainEntry(s, taskId, attemptOf, applied));
    return u;
  };
  // a → b → c: one chain, one unit
  assert.deepEqual([link(store, "a", undefined, "cloud-only"), link(store, "b", "a"), link(store, "c", "b")], ["sid:a", "sid:a", "sid:a"]);
  assert.deepEqual(["a", "b", "c"].map((t) => [store.get(t)?.root, store.get(t)?.e0b]), [["a", "cloud-only"], ["a", "cloud-only"], ["a", "cloud-only"]]);
  // an attemptOf the store does not know roots the chain there; no attemptOf: the task is its own root
  assert.equal(e0Unit("sid", "y", "x", store), "sid:x");
  assert.equal(e0Unit("sid", "z", undefined, store), "sid:z");
  // a chain drawn nothing at its root takes the level of its first applied spawn, and keeps it
  link(store, "p");
  assert.equal(store.get("p")?.e0b, undefined);
  link(store, "q", "p", "as-used");
  link(store, "r", "q");
  assert.deepEqual([store.get("q")?.e0b, store.get("r")?.e0b, store.get("r")?.root], ["as-used", "as-used", "p"]);
  // one appended entry per put, each the store's entry
  assert.equal(appended.length, 6);
  assert.ok(appended.every((e) => e.type === CHAIN_TYPE));
  assert.deepEqual(appended[1]!.data, { v: 1, taskId: "b", root: "a", e0b: "cloud-only" });
  // a reload: a new store over the branch's entries (foreign and malformed ones among them) has the same roots and levels
  const branch: unknown[] = [
    { type: "custom", customType: "task-router/arms", data: { v: 1, taskId: "a", root: "zz" } },
    ...appended.map((e) => ({ type: "custom", customType: e.type, data: e.data })),
    { type: "custom", customType: CHAIN_TYPE, data: { v: 2, taskId: "a", root: "zz" } },
    { type: "custom", customType: CHAIN_TYPE, data: { v: 1, taskId: "b", root: "" } },
    { type: "custom", customType: CHAIN_TYPE, data: { v: 1, taskId: "c", root: "zz", e0b: "x" } },
    { type: "custom", customType: CHAIN_TYPE, data: { v: 1, root: "zz" } },
    { type: "custom", customType: CHAIN_TYPE, data: null },
    null, "x",
  ];
  const again = createChainStore(() => assert.fail("restoring appends nothing"));
  again.restore(branch);
  for (const t of ["a", "b", "c", "p", "q", "r"]) assert.deepEqual(again.get(t), store.get(t), t);
  assert.equal(e0Unit("sid", "d", "c", again), "sid:a");
  // a restore replaces what the store held (another session's branch)
  again.restore([]);
  assert.equal(again.get("a"), undefined);
});
