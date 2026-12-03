// Local-first plan LF8.T5 (spec CON-4, TREE-10, Q-3; design §5.5; plan S40): the escalation ladder, pure. A breaker or a failed
// check walks it: one retry at xhigh for a medium child, a split while the node may still split, the E11 variant's contacts,
// then stop; each step at most once per node; `wait` while a quota wait is active.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ladder } from "../core/strategy/ladder.ts";
import type { Arms, LadderState, LadderStep } from "../core/strategy/types.ts";
import { FACTORS } from "../core/strategy/arms.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { seeded } from "./rand.ts";
import { card, provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

const state = (over: Partial<LadderState> = {}): LadderState =>
  ({ effort: "medium", taken: [], mergedChildren: 0, state: "active", depth: 1, maxDepth: 3, quotaWait: false, ...over });
/** The steps the ladder returns, taking each, until it stops; the effort is xhigh after the retry (LF8.T9). */
const walk = (s: LadderState, a: Arms = {}): (LadderStep | "wait")[] => {
  const out: (LadderStep | "wait")[] = [];
  for (let i = 0; i < 12; i++) {
    const x = ladder(s, a);
    out.push(x);
    if (x === "stop" || x === "wait") return out;
    s = { ...s, taken: [...s.taken, x], effort: x === "retry-xhigh" ? "xhigh" : s.effort };
  }
  throw new Error(`no stop: ${out.join(" ")}`);
};

test("CON-4 the E11 variants' sequences", () => {
  // no arms: E11's default, corrective then hand-off
  assert.deepEqual(walk(state()), ["retry-xhigh", "split", "corrective", "handoff", "stop"]);
  assert.deepEqual(walk(state(), { E11: "corrective-handoff" }), ["retry-xhigh", "split", "corrective", "handoff", "stop"]);
  assert.deepEqual(walk(state(), { E11: "corrective" }), ["retry-xhigh", "split", "corrective", "stop"]);
  assert.deepEqual(walk(state(), { E11: "steer" }), ["retry-xhigh", "split", "steer", "stop"]);
  // a child at xhigh skips the retry; a node at the depth cap skips the split
  assert.deepEqual(walk(state({ effort: "xhigh" })), ["split", "corrective", "handoff", "stop"]);
  assert.deepEqual(walk(state({ depth: 3 })), ["retry-xhigh", "corrective", "handoff", "stop"]);
  assert.deepEqual(walk(state({ effort: "xhigh", depth: 3 }), { E11: "corrective" }), ["corrective", "stop"]);
  // every E11 level of the registry is a variant here (a new level fails this test, not the ladder silently)
  for (const l of FACTORS.E11.levels) assert.equal(walk(state(), { E11: l }).at(-1), "stop", l);
  // stop is final: once taken, the ladder stays there
  assert.equal(ladder(state({ taken: ["retry-xhigh", "split", "corrective", "handoff", "stop"] }), {}), "stop");
  assert.equal(ladder(state({ taken: ["stop"] }), {}), "stop");
});

test("TREE-10 the split step only for an active node without a merged child", () => {
  assert.equal(ladder(state({ effort: "xhigh" }), {}), "split");
  assert.equal(ladder(state({ effort: "xhigh", mergedChildren: 1 }), {}), "corrective");
  for (const st of ["merged", "split", "blocked", "abandoned"]) assert.equal(ladder(state({ effort: "xhigh", state: st }), {}), "corrective", st);
  assert.equal(ladder(state({ effort: "xhigh", depth: 3, maxDepth: 3 }), {}), "corrective");
});

test("Q-3 wait while a quota wait is active, whatever was taken", () => {
  assert.equal(ladder(state({ quotaWait: true }), {}), "wait");
  assert.equal(ladder(state({ quotaWait: true, taken: ["retry-xhigh", "split", "corrective", "handoff", "stop"] }), { E11: "steer" }), "wait");
});

const LEVELS = FACTORS.E11.levels;
const STATES = ["active", "split", "merged", "blocked"];

test("CON-4 property over random failure sequences", () => {
  const rnd = seeded(8501);
  for (let run = 0; run < 2000; run++) {
    const e11 = LEVELS[rnd(LEVELS.length)]!, arms: Arms = rnd(4) === 0 ? {} : { E11: e11 };
    const variant = arms.E11 ?? LEVELS[0]!;
    let s = state({ effort: rnd(2) ? "medium" : "xhigh", mergedChildren: rnd(3) === 0 ? 1 : 0, state: STATES[rnd(5) % 4]!, depth: rnd(4), maxDepth: 3 });
    const first = s.effort, steps: LadderStep[] = [];
    for (let failure = 0; failure < 10; failure++) {
      // between failures a child may merge or the node change state; a quota wait may be active
      if (rnd(4) === 0) s = { ...s, mergedChildren: s.mergedChildren + 1 };
      if (rnd(6) === 0) s = { ...s, state: STATES[rnd(4)]! };
      const wait = rnd(5) === 0;
      const x = ladder({ ...s, quotaWait: wait }, arms), ctx = JSON.stringify({ run, s, arms, x });
      if (wait) { assert.equal(x, "wait", ctx); continue; }
      assert.notEqual(x, "wait", ctx);
      const step = x as LadderStep;
      // TREE-10: never split after a merged child or outside `active`, nor past the depth cap
      if (step === "split") assert.ok(s.mergedChildren === 0 && s.state === "active" && s.depth < s.maxDepth, ctx);
      // the retry at xhigh iff the child runs at medium
      if (step === "retry-xhigh") assert.equal(s.effort, "medium", ctx);
      if (s.effort === "medium" && !s.taken.includes("retry-xhigh")) assert.equal(step, "retry-xhigh", ctx);
      // each step at most once; nothing after stop
      if (steps.includes("stop")) assert.equal(step, "stop", ctx);
      else assert.ok(!steps.includes(step), ctx);
      steps.push(step);
      s = { ...s, taken: [...s.taken, step], effort: step === "retry-xhigh" ? "xhigh" : s.effort };
    }
    // the variant's contacts only, in its order; stop last
    const contacts = steps.filter((x) => x !== "retry-xhigh" && x !== "split" && x !== "stop");
    const want = ({ "corrective-handoff": ["corrective", "handoff"], corrective: ["corrective"], steer: ["steer"] } as Record<string, string[]>)[variant]!;
    assert.deepEqual(contacts, want.slice(0, contacts.length), JSON.stringify({ run, steps, variant }));
    if (steps.includes("stop")) assert.deepEqual(contacts, want, JSON.stringify({ run, steps }));
    if (first === "xhigh") assert.ok(!steps.includes("retry-xhigh"));
  }
});

test("CON-4 the composition's ladder (localFirst, D92)", () => {
  const s = localFirst(defaults());
  for (const st of [state(), state({ effort: "xhigh", taken: ["split"] }), state({ quotaWait: true })]) {
    for (const a of [{}, { E11: "steer" }] as Arms[]) assert.equal(s.ladder(st, a), ladder(st, a));
  }
});

// ── LF8.T9 (LOC-4): the retry at xhigh, through the shell ──
const ONE = { summary: "one package", children: [
  { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" }] };
/** A local-first session: node auth split into form, form started at `effort` (E12's level; LF12.T1 draws it), its child `p1`. */
async function retryRig(effort: "medium" | "xhigh") {
  // LF12.T1: E12 draws the node's effort (forced medium here; off: xhigh), and the placement runs it (rv-lf12 M6: `nodeEffort`)
  const raw = effort === "medium" ? { ...LF, experiments: { cloudOnlyShare: 0, factors: { E12: { enabled: true, weights: [0, 1] } } } } : LF;
  const s = treeRig(raw, undefined, { apiExt: true, ...(effort === "medium" && { extra: { settings: parseSettings(raw, "9.9.9").settings } }) });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } });
  assert.equal((await s.call("split", ONE as never)).isError, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  assert.equal(s.h.router.tree.tree().nodes["auth.form"]!.effort, effort, "the node carries E12's draw");
  const p1 = await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "do the form",
    task: card({ kind: "implement", files: ["lib/form/a.ts"], package: "auth.form" } as never) });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  return s;
}

test("LOC-4", async () => {
  // a medium child trips → a fresh child on the same package at xhigh (the placement's thinkingLevel), the old one killed
  const s = await retryRig("medium");
  assert.equal((s.h.a.apiSpawns.at(-1)!.policy as { thinkingLevel?: string }).thinkingLevel, "medium", "the placement runs the node's effort");
  const r = await s.h.router.ladder!.enter({ node: "auth.form", reason: "breaker", trip: "same-test", failure: "`npm test` failed 3 times in a row" });
  assert.equal(r.step, "retry-xhigh", r.detail);
  const sp = s.h.a.apiSpawns.at(-1)!;
  assert.equal(sp.result.ok, true);
  assert.equal((sp.policy as { thinkingLevel?: string }).thinkingLevel, "xhigh");
  assert.equal((sp.args.task as { package?: string }).package, "auth.form");
  assert.ok(sp.args.message.startsWith("Package auth.form: build the login form\n"), sp.args.message);
  assert.deepEqual(s.h.a.killed, ["p1"]);
  assert.equal(s.h.router.tree.tree().nodes["auth.form"]!.effort, "xhigh");
  assert.deepEqual(s.h.lines().filter((l) => l.event === "ladder").map((l) => [l.step, l.reason, l.trip, l.outcome]),
    [["retry-xhigh", "breaker", "same-test", "started"]]);
  // the xhigh child trips → the next step is the split
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "breaker", trip: "turns", failure: "12 turns" })).step, "split");
  // an xhigh child skips the retry
  const x = await retryRig("xhigh");
  assert.equal((await x.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "red" })).step, "split");
  assert.deepEqual(x.h.lines().filter((l) => l.event === "ladder").map((l) => l.step), ["split"]);
});
