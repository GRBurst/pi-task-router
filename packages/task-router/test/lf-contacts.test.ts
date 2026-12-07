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
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nodeRig } from "./node-rig.ts";
import { APPROVE, REVISE } from "./merge-rig.ts";
import { rig as overseerRig } from "./overseer-rig.ts";
import { TREE_TYPE } from "../core/local/treestore.ts";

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
  // below the root: plan review iff E9 on (E7 reads the root only, and only where E9 is off: D130)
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

// LF8.T3 (spec CON-1; design §5.5): a leaf has at most E10 review rounds (default 2); a re-review reads only the diff since the
// last reviewed commit, which the review contact carries into the tree (tree op `contact`); once the rounds are used up, the
// rejection enters the escalation ladder instead of today's fixer. Real git (the node rig).
const text = (n: number, tag: string): string => Array.from({ length: n }, (_, k) => `export const ${tag}${k} = ${k};\n`).join("");
async function leaf(arms: Arms = {}) {
  const x = nodeRig();
  x.nodes.arms = () => arms;
  const fixers: unknown[] = [], ladders: Array<Record<string, unknown>> = [];
  x.ports.fixer = async (f) => { fixers.push(f); return { ok: true, name: "fixer-1" }; };
  x.ports.ladder = async (l) => { ladders.push(l); return { detail: "the ladder: retry-xhigh" }; };
  const n = await x.node({ slug: "feat", estimate: { kind: "code", lines: 40 } });
  const put = (files: Record<string, number>): string => {
    for (const [p, k] of Object.entries(files)) {
      mkdirSync(dirname(join(n.worktree, p)), { recursive: true });
      writeFileSync(join(n.worktree, p), text(k, p.replace(/\W/g, "")));
    }
    x.r.git(["add", "-A"], n.worktree); x.r.git(["commit", "-q", "-m", "work"], n.worktree);
    return x.r.git(["rev-parse", "HEAD"], n.worktree);
  };
  return { ...x, n, put, fixers, ladders, mergeIt: () => x.merge({ branch: n.branch }) };
}

test("CON-1", async () => {
  const x = await leaf();
  const c1 = x.put({ "src/a.ts": 20 });
  x.verdicts.push(REVISE, REVISE);
  const r1 = await x.mergeIt();
  assert.equal(r1.status, "revise", r1.detail);
  assert.ok(x.reviews[0]!.input.includes(`Diff ${x.n.base}..${c1}`), "round 1: the diff against the target");
  assert.ok(x.reviews[0]!.input.includes("+++ b/src/a.ts"));
  assert.equal(x.reviews[0]!.line?.rereview, undefined);
  // the review contact: counted, its line, the reviewed commit carried by the tree op
  assert.equal(x.tree.tree().nodes.feat!.contacts.review, 1);
  assert.equal(x.tree.tree().nodes.feat!.reviewed, c1);
  assert.deepEqual(x.contactLines.map((l) => [l.kind, l.shape, l.member, l.round, l.outcome, l.reviewId, l.class, l.tier]),
    [["review", "bounded", "opus", 1, "revise", "rv-1", "standard", "standard"]]);
  assert.deepEqual(x.entries.filter((e) => e.type === TREE_TYPE && e.data.op === "contact").map((e) => e.data.commit), [c1]);
  // round 2: the child commits again; the re-review reads c1..c2 only
  const c2 = x.put({ "src/b.ts": 5 });
  const r2 = await x.mergeIt();
  const in2 = String(x.reviews[1]!.input);
  assert.ok(in2.includes(`Diff ${c1}..${c2}`), in2.slice(0, 600));
  assert.ok(in2.includes("+++ b/src/b.ts") && !in2.includes("src/a.ts"), "only the diff since the last reviewed commit");
  assert.equal(x.reviews[1]!.line?.rereview, true);
  assert.deepEqual(x.contactLines.map((l) => [l.round, l.outcome]), [[1, "revise"], [2, "revise"]]);
  // E10's 2 rounds used up: the ladder, not today's fixer
  assert.equal(x.fixers.length, 0, "no fixer in local-first once the rounds are used up");
  assert.equal(x.ladders.length, 1);
  assert.deepEqual([x.ladders[0]!.node, x.ladders[0]!.reason, x.ladders[0]!.reviewId, x.ladders[0]!.commit], ["feat", "check", "rv-2", c2]);
  assert.ok(String(x.ladders[0]!.failure).includes("defect F1"));
  assert.equal(r2.status, "revise");
  assert.ok(r2.detail!.includes("the ladder: retry-xhigh"), r2.detail);
});

test("CON-1 rounds = E10, a failed review", async () => {
  // E10 = 1: the first rejection enters the ladder
  const one = await leaf({ E10: "1" });
  one.put({ "src/a.ts": 10 });
  one.verdicts.push(REVISE);
  await one.mergeIt();
  assert.equal(one.ladders.length, 1);
  assert.equal(one.fixers.length, 0);
  // a failed review: a contact (outcome error) without a reviewed commit; the next review is round 1 again, the full diff
  const f = await leaf();
  const c1 = f.put({ "src/a.ts": 10 });
  f.verdicts.push("fail");
  assert.equal((await f.mergeIt()).status, "error");
  assert.deepEqual(f.contactLines.map((l) => [l.round, l.outcome, l.member]), [[1, "error", "opus"]]);
  assert.equal(f.tree.tree().nodes.feat!.reviewed, undefined);
  f.verdicts.push(REVISE);
  await f.mergeIt();
  assert.ok(String(f.reviews[1]!.input).includes(`Diff ${f.n.base}..${c1}`));
  assert.deepEqual(f.contactLines.map((l) => [l.round, l.outcome]), [[1, "error"], [1, "revise"]]);
});

test("CON-1 overseer: each attempt's member and model are told as it starts", async () => {
  const r = overseerRig(), tried: Array<{ member: string; model: string }> = [];
  const res = await r.run({ onAttempt: (a) => tried.push(a) }); // both attempts time out
  assert.equal(res.ok, false);
  const m = r.h.router.settings.models;
  assert.deepEqual(tried, [{ member: "opus", model: m.opus!.model }, { member: "sonnet", model: m.sonnet!.model }]);
});

// Review rv-lf8 m1: `node.reviewed` is the contact op's (a tree entry): after a resume the re-review still reads only the diff
// since the reviewed commit.
test("CON-1: after a resume the re-review reads the diff since the reviewed commit", async () => {
  const x = await leaf();
  const c1 = x.put({ "src/a.ts": 20 });
  x.verdicts.push(REVISE, REVISE);
  assert.equal((await x.mergeIt()).status, "revise");
  x.tree.restore(x.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }))); // the resume: the replay only
  assert.equal(x.tree.tree().nodes.feat!.reviewed, c1);
  const c2 = x.put({ "src/b.ts": 5 });
  await x.mergeIt();
  const in2 = String(x.reviews[1]!.input);
  assert.ok(in2.includes(`Diff ${c1}..${c2}`) && !in2.includes("src/a.ts"), in2.slice(0, 600));
  assert.equal(x.reviews[1]!.line?.rereview, true);
});

// Review rv-lf8 m3: the ladder can stop a node while its review runs (a breaker trip from a child event); the gate re-reads the
// node before it merges, so a stopped node is refused `blocked` and stays blocked.
test("CON-7: a node the ladder stops during its review does not merge", async () => {
  const x = await leaf();
  x.put({ "src/a.ts": 20 });
  x.verdicts.push(APPROVE);
  x.hooks.review = () => {
    assert.equal(x.tree.apply({ op: "ladder", node: "feat", step: "stop" }), undefined);
    assert.equal(x.tree.apply({ op: "state", node: "feat", state: "blocked" }), undefined);
  };
  const before = x.r.git(["rev-parse", "main"]);
  const r = await x.mergeIt();
  assert.deepEqual([r.status, r.reason], ["refused", "blocked"], r.detail);
  assert.ok(r.detail!.includes("the ladder stopped node feat"), r.detail);
  assert.equal(x.tree.tree().nodes.feat!.state, "blocked");
  assert.equal(x.r.git(["rev-parse", "main"]), before, "main did not move");
});
