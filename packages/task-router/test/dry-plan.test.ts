// R3A review M3: `dryPlan` is side-effect free by construction: it plans on a copy of the attempt map it is given and returns the copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { T0_ALL, card } from "./harness.ts";
import { dryPlan, planSpawn } from "../core/pipeline.ts";
import { profileFor } from "../core/profile.ts";
import { defaults } from "../core/settings.ts";
import type { AttemptState } from "../core/attempts.ts";
import type { Card, Importance, T2 } from "../core/types.ts";
import { seeded } from "./rand.ts";

const settings = defaults();
const spawnIn = (taskId: string, c: Card, importance: Importance = "normal") => ({
  taskId, card: c, verified: { t0: T0_ALL, forceT2: false, reasons: [], tokens: 0 } as any,
  profile: (profileFor(c.kind, settings) as any).value, importance,
});

test("M3 dryPlan writes no attempt map it is given; it returns the map it planned on", () => {
  const given: AttemptState = new Map([["old", { member: "haiku", ranMember: "haiku", retries: 0 }]]);
  const before = JSON.stringify([...given]);
  const first = dryPlan({ settings, attempts: given }, spawnIn("a1", card()), []);
  assert.ok(first.plan.ok);
  assert.equal(JSON.stringify([...given]), before, "the caller's map is untouched");
  assert.deepEqual([...first.attempts.keys()], ["old", "a1"], "the returned map holds the dry plan's write");
  assert.notEqual(first.attempts.get("old"), given.get("old"), "its entries are copies");
  // a re-spawn on the returned map escalates from the first plan's member; on the caller's map it is an unknown lineage
  const again = dryPlan({ settings, attempts: first.attempts }, spawnIn("a2", { ...card(), attemptOf: "a1" }), []);
  assert.ok(again.plan.ok && again.plan.value.esc?.known === true);
  assert.deepEqual([...first.attempts.keys()], ["old", "a1"], "nor is the returned map written by the next plan");
  assert.deepEqual([...again.attempts.keys()], ["old", "a1", "a2"]);
});

// R3A review N2: past the real plan's draws the random source is a hash of the task id, the card and the call's index, so a reused agent
// name does not give every card the same draw
test("N2 dryPlan's spare draw depends on the card, not on the task id alone", () => {
  const rnd = { ...settings, randomize: { enabled: true, share: 0.5 } };
  const randomized = (i: number) => {
    const r = dryPlan({ settings: rnd, attempts: new Map() }, spawnIn("same-name", card({ files: [`src/f${i}.ts`] })), []);
    return r.plan.ok && r.plan.value.plan.assigned === "random";
  };
  const seen = new Set(Array.from({ length: 40 }, (_, i) => randomized(i)));
  assert.deepEqual([...seen].sort(), [false, true], "some cards draw under the share, others over it");
});

// E0 v2 LF20.T1 (D97): with a live source the dry plan draws from it, records what it drew (`used`, to replay on another table), and
// plans exactly as `planSpawn` on a copy of the attempt map with the same source; the map it is given stays unwritten.
test("live source: dryPlan plans as planSpawn with the same source and records its draws", () => {
  const rs = { ...settings, randomize: { enabled: true, share: 0.5 } };
  const KINDS = ["scout", "mechanical", "implement", "debug-design", "review", "plan"];
  const T2S: T2[] = ["security", "concurrency", "repo-wide"];
  const IMPS: Importance[] = ["normal", "normal", "high", "critical"];
  const rnd = seeded(2020);
  const source = (seed: number) => { const r = seeded(seed); return () => r(1_000_000) / 1_000_000; };
  let given: AttemptState = new Map();
  let drew = 0;
  for (let i = 0; i < 500; i++) {
    const c = card({ kind: KINDS[rnd(KINDS.length)]!, t2: rnd(4) ? [] : [T2S[rnd(T2S.length)]!], files: [`src/f${i}.ts`] });
    if (i > 0 && !rnd(4)) c.attemptOf = `t${rnd(i)}`;
    const sin = spawnIn(`t${i}`, c, IMPS[rnd(IMPS.length)]!);
    const before = JSON.stringify([...given]);
    const dry = dryPlan({ settings: rs, attempts: given }, sin, [], source(i));
    const clone: AttemptState = new Map([...given].map(([k, v]) => [k, { ...v }]));
    const ref = source(i), consumed: number[] = [];
    const real = planSpawn({ settings: rs, attempts: clone, rng: () => { const u = ref(); consumed.push(u); return u; } }, sin);
    assert.deepEqual(dry.plan, real, `card ${i}: the same plan`);
    assert.deepEqual(dry.used, consumed, `card ${i}: the values drawn, in order`);
    assert.equal(JSON.stringify([...given]), before, `card ${i}: the given map is untouched`);
    assert.deepEqual([...dry.attempts], [...clone], `card ${i}: the returned map is planSpawn's`);
    drew += consumed.length;
    given = clone;
  }
  assert.ok(drew > 50, `the randomizer drew (${drew})`);
});
