// Local-first plan LF8.T4 (spec CON-3, CON-1; design §5.5; plan S49, S50): the review points, pure. A split with more than
// one child, or an elevated one, gets a plan review at the root iff E7 and at every level iff E9; a node's integration gets a
// review iff E8 and (its combined diff > 150 lines or elevated); a leaf's review rounds are E10. No arms → each factor's
// default level, the design's review points.
import { test } from "node:test";
import assert from "node:assert/strict";
import { INTEGRATION_LINES, points } from "../core/strategy/points.ts";
import type { Arms, RiskClass } from "../core/strategy/types.ts";
import { FACTORS } from "../core/strategy/arms.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { defaults } from "../core/settings.ts";
import { seeded } from "./rand.ts";

type Facts = Parameters<typeof points>[0];
const node = (over: Partial<Facts> = {}): Facts => ({ depth: 0, kind: "plan", children: 1, cls: "standard", lines: 0, ...over });

test("CON-3 the review points' table", () => {
  // the root: one standard child → no plan review, whatever the arms
  for (const a of [{}, { E7: "on" }, { E7: "on", E9: "on" }] as Arms[]) assert.equal(points(node(), a).planReview, false);
  // two children → plan review iff E7 on (E9 off)
  assert.equal(points(node({ children: 2 }), { E7: "on", E9: "off" }).planReview, true);
  assert.equal(points(node({ children: 2 }), { E7: "off", E9: "off" }).planReview, false);
  // one elevated child → plan review iff E7 on
  assert.equal(points(node({ cls: "elevated" }), { E7: "on", E9: "off" }).planReview, true);
  assert.equal(points(node({ cls: "elevated" }), { E7: "off", E9: "off" }).planReview, false);
  // below the root: plan review iff E9 on (E7 reads the root only)
  assert.equal(points(node({ depth: 1, children: 2 }), { E7: "on", E9: "off" }).planReview, false);
  assert.equal(points(node({ depth: 1, children: 2 }), { E7: "off", E9: "on" }).planReview, true);
  assert.equal(points(node({ depth: 2, cls: "elevated" }), { E7: "off", E9: "on" }).planReview, true);
  assert.equal(points(node({ depth: 2 }), { E9: "on" }).planReview, false);
  // integration: > 150 lines or elevated → review iff E8 on
  assert.equal(INTEGRATION_LINES, 150);
  assert.equal(points(node({ lines: 151 }), { E8: "on" }).integrationReview, true);
  assert.equal(points(node({ lines: 151 }), { E8: "off" }).integrationReview, false);
  assert.equal(points(node({ lines: 150 }), { E8: "on" }).integrationReview, false);
  assert.equal(points(node({ lines: 10, cls: "elevated" }), { E8: "on" }).integrationReview, true);
  assert.equal(points(node({ lines: 10, cls: "elevated" }), { E8: "off" }).integrationReview, false);
  assert.equal(points(node({ lines: 10, cls: "inert" }), { E8: "on" }).integrationReview, false);
  // rounds = E10
  assert.equal(points(node(), { E10: "1" }).rounds, 1);
  assert.equal(points(node(), { E10: "2" }).rounds, 2);
});

test("CON-3 no arms: each factor's default level, the design's review points", () => {
  // the registry's defaults are the first levels: E7, E8, E9 on, E10 2 (spec §2.8)
  const defaults: Arms = { E7: FACTORS.E7.levels[0], E8: FACTORS.E8.levels[0], E9: FACTORS.E9.levels[0], E10: FACTORS.E10.levels[0] };
  assert.deepEqual(defaults, { E7: "on", E8: "on", E9: "on", E10: "2" });
  const r = seeded(7);
  const classes: RiskClass[] = ["inert", "standard", "elevated"];
  for (let i = 0; i < 500; i++) {
    const n = node({ depth: r(4), children: 1 + r(4), cls: classes[r(3)], lines: r(401) });
    assert.deepEqual(points(n, {}), points(n, defaults), JSON.stringify(n));
  }
  assert.deepEqual(points(node({ children: 2 }), {}), { planReview: true, integrationReview: false, rounds: 2 });
  assert.deepEqual(points(node({ depth: 1, children: 1, lines: 151 }), {}), { planReview: false, integrationReview: true, rounds: 2 });
  // an unknown level reads as the default, never as off
  assert.deepEqual(points(node({ children: 2, lines: 151 }), { E7: "x", E8: "x", E9: "x", E10: "x" }), points(node({ children: 2, lines: 151 }), {}));
});

test("CON-3 property: the points as the spec's row says", () => {
  const r = seeded(11);
  const classes: RiskClass[] = ["inert", "standard", "elevated"];
  const lvl = (f: "E7" | "E8" | "E9" | "E10") => FACTORS[f].levels[r(FACTORS[f].levels.length)];
  for (let i = 0; i < 2000; i++) {
    const n = node({ depth: r(4), children: 1 + r(5), cls: classes[r(3)], lines: r(401) });
    const a: Arms = { E7: lvl("E7"), E8: lvl("E8"), E9: lvl("E9"), E10: lvl("E10") };
    const big = n.children > 1 || n.cls === "elevated";
    assert.deepEqual(points(n, a), {
      planReview: big && ((n.depth === 0 && a.E7 === "on") || a.E9 === "on"),
      integrationReview: a.E8 === "on" && (n.lines > 150 || n.cls === "elevated"),
      rounds: Number(a.E10),
    }, JSON.stringify({ n, a }));
  }
});

test("CON-3 the composition's points (localFirst, D92)", () => {
  const s = localFirst(defaults());
  for (const n of [node(), node({ children: 2 }), node({ depth: 1, cls: "elevated", lines: 151 })]) {
    for (const a of [{}, { E7: "off", E9: "off" }, { E8: "off", E10: "1" }] as Arms[]) assert.deepEqual(s.points(n, a), points(n, a));
  }
});
