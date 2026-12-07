// Local-first plan LF2.T5 (spec §2.2, RND-5): a session's experiments settings are snapshot in `task-router/arms` at its
// first session_start; every later draw of the session (a resume, another process) uses the snapshot, whatever the
// settings or the code defaults say by then.
import { test } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./harness.ts";
import { seeded } from "./rand.ts";
import { parseSettings } from "../core/settings.ts";
import { FACTORS, armsOf, assign } from "../core/strategy/arms.ts";
import type { ExperimentsSnapshot, FactorId, FactorUnit } from "../core/strategy/arms.ts";
import { LF, treeRig } from "./tree-rig.ts";
import { createArmStore } from "../core/armstore.ts";
import { APPROVE, REVISE, finding } from "./merge-rig.ts";
import { rig } from "./pkg-rig.ts";
import { accepted, card, provideSkills } from "./harness.ts";
import type { Verdict } from "../core/local/verdict.ts";

const LATER = "9.9.9"; // every factor available, whatever the release
const KINDS: FactorUnit[] = ["session", "review", "child", "request", "node", "package", "ladder"];
const IDS = (Object.keys(FACTORS) as FactorId[]).filter((id) => id !== "E0");
type Entry = { type: string; data: unknown };

/** One process of session `id`: a router with `raw` settings (and the given code defaults) starts on a branch holding `entries`. */
function start(id: string, raw: unknown, entries: Entry[] = [], factors?: unknown) {
  const h = harness({ extra: { settings: parseSettings(raw, LATER).settings, ...(factors ? { factors } : {}) } as never });
  h.f.entries.push(...entries);
  const branch = () => h.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }));
  h.f.fire("session_start", { reason: entries.length ? "resume" : "startup" }, { sessionManager: { getSessionId: () => id, getBranch: branch } });
  const draws = KINDS.map((k) => h.router.arms.armsFor(k, k === "session" ? id : `${k}-1`));
  return { h, draws, written: h.f.entries.slice(entries.length).filter((e) => e.type === "task-router/arms") };
}

/** Random experiments settings: a few factors enabled, some with random weights. */
const randomSettings = (rnd: (n: number) => number) => ({
  experiments: {
    seed: rnd(2) ? "task-router" : `seed-${rnd(9)}`,
    factors: Object.fromEntries(IDS.filter(() => rnd(3) === 0).map((id) => [id, {
      enabled: rnd(4) > 0, ...(rnd(2) ? { weights: FACTORS[id].levels.map(() => rnd(3)).map((w, i, a) => (a.some((x) => x > 0) ? w : i === 0 ? 1 : 0)) } : {}),
    }])),
  },
});

test("RND-5", () => {
  const rnd = seeded(205);
  let differs = 0;
  for (let i = 0; i < 50; i++) {
    const id = `s-${i}-${rnd(1000)}`, [a, b] = [randomSettings(rnd), randomSettings(rnd)];
    const first = start(id, a);
    assert.equal(first.written.length, 1, "the snapshot is written at the first session_start");
    const resumed = start(id, b, first.h.f.entries);
    assert.deepEqual(resumed.draws, first.draws, `${id}: the resumed draws are the first snapshot's`);
    assert.deepEqual(resumed.written, [], "written once");
    if (JSON.stringify(start(id, b).draws) !== JSON.stringify(first.draws)) differs++;
  }
  assert.ok(differs > 10, `the settings change the draws of a fresh session (${differs} of 50)`);
  // a changed code default: the snapshot holds the effective set (E2 enabled by the then registry stays enabled)
  const then = { ...FACTORS, E2: { ...FACTORS.E2, enabled: true } };
  // LF20.T5b (D104): the share pinned to 0.1, the value the entry check below reads (the default is 0.5 from 0.5.0)
  const old = start("s-code", { experiments: { cloudOnlyShare: 0.1 } }, [], then);
  assert.ok(old.draws[0]!.some((x) => x.startsWith("E2=")), JSON.stringify(old.draws));
  assert.deepEqual(start("s-code", {}, old.h.f.entries).draws, old.draws);
  assert.deepEqual(start("s-code", {}).draws[0], [], "today's registry: E2 disabled");
  // LF2 review minor 2: a session resumed across a release that moves E2's first level keeps its levels and its arms
  const raw = { experiments: { factors: { E2: { enabled: true, weights: [0, 1, 0] } } } };
  const moved = { ...FACTORS, E2: { ...FACTORS.E2, levels: ["small", "standard", "large"] } };
  const before = start("s-moved", raw, [], FACTORS);
  assert.deepEqual(before.draws[0], ["E2=small"]);
  const after = start("s-moved", raw, before.h.f.entries, moved);
  assert.deepEqual(after.draws, before.draws, "the resumed draws are the first session's, not the moved registry's");
  assert.deepEqual(after.written, []);
  // the entry (spec §2.2): v 1, the session, the effective settings of every factor, the router version, the session's draws
  const e = old.written[0]!.data as Record<string, any>;
  assert.deepEqual(Object.keys(e).sort(), ["arms", "e17ShadowShare", "experiments", "routerVersion", "sessionId", "v"]);
  assert.equal(e.e17ShadowShare, 0.5, "rv-lf18 m5: the shadow share E17's measurement stands on, as the session began");
  assert.deepEqual([e.v, e.sessionId, typeof e.routerVersion, e.experiments.seed, e.experiments.cloudOnlyShare], [1, "s-code", "string", "task-router", 0.1]);
  assert.deepEqual(Object.keys(e.experiments.factors).sort(), Object.keys(FACTORS).sort());
  assert.deepEqual(e.experiments.factors.E2, { enabled: true, levels: ["standard", "small", "large"], weights: [1, 1, 1] });
  assert.deepEqual(e.arms, { E2: old.draws[0]![0]!.slice("E2=".length) });
  // LF19.T1 (local mode retired, D59; superseded by RET-1 a, RND-5): `mode: "local"` starts a local-first session, which takes its
  // snapshot as every main session does (the legacy local mode took none)
  const lm = harness({ policyApi: 3, settings: { mode: "local" } as never, apiExt: true, extra: { argv: ["--model"] } });
  lm.f.fire("session_start", { reason: "startup" }, { sessionManager: { getSessionId: () => "s-lm", getBranch: () => [] } });
  assert.deepEqual(lm.f.entries.filter((x) => x.type === "task-router/arms").map((x) => (x.data as { sessionId: string }).sessionId), ["s-lm"]);
});

// LF2.T6 (spec §2.4, RND-6, S33): every line of an armed (local-first) session carries `arms`, the sorted `id=level` of its
// session's enabled factors; an unarmed session's lines carry none, its session line aside. The profile store (LF3.T3)
// arms a local-first session; until then the case stubs the port.
async function armedSession(armed: boolean) {
  const h = harness({ extra: { settings: parseSettings({ experiments: { factors: { E2: { enabled: true }, E4: { enabled: true } } } }, LATER).settings,
    armed: () => armed } as never });
  h.f.fire("session_start", { reason: "startup" }, { sessionManager: { getSessionId: () => "s-armed", getBranch: () => [] } });
  for (const name of ["q1", "q2"]) {
    await h.a.spawn({ name, task: { kind: "implement", files: ["src/a.ts"], check: "npm test", acceptance: ["ok"], t2: [],
      t0: { bounded: true, specified: true, verifiable: true, lowRisk: true, small: true, linear: true } } });
    h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
  }
  await h.f.callTool("task_verdict", { name: "q1", verdict: "accepted" });
  h.a.emit({ type: "kill", name: "q2", ts: 2 }); // unjudged
  return { lines: h.lines(), snap: h.router.arms.snapshot() };
}

test("RND-6", async () => {
  const on = await armedSession(true);
  assert.deepEqual(on.lines.map((l) => l.event).sort(), ["session", "spawn", "spawn", "verdict", "verdict"]);
  const snap = on.snap!;
  for (const l of on.lines) {
    // E0 (v1) and E0b (v2, from 0.5.0: the release's default session) are the share's, not the factors this case enables
    assert.deepEqual(l.arms.filter((a: string) => !/^E0b?=/.test(a)), [`E2=${assign(snap, "E2", "s-armed")}`, `E4=${assign(snap, "E4", "s-armed")}`].sort(), JSON.stringify(l));
    assert.deepEqual(l.arms, [...l.arms].sort());
  }
  const off = await armedSession(false);
  assert.deepEqual(off.lines.map((l) => l.event).sort(), ["session", "spawn", "spawn", "verdict", "verdict"]);
  // a cloud-first spawn line of an E0 v2 session (from 0.5.0) carries its E0b draw (D98), never a factor of the settings
  assert.deepEqual(off.lines.filter((l) => l.event !== "session" && "arms" in l && l.arms.some((a: string) => !/^E0b=/.test(a))), [], "unarmed: only the session line may carry arms (E0)");
});

// LF14.T1 (spec §2.8, SIZE-3, REV-2, RND-6; review lf56 m9): E2 and E3 end to end in a local-first session. E2 is drawn once per
// session (on the session line and every local-first line) and is the session's tier; E3 is drawn per review, on that review's
// lines only, and is the reviewer of a standard-class standard-tier change. Without the settings: no arm, the defaults.
const code = (n: number): string => Array.from({ length: n }, (_, k) => `export const v${k} = ${k};\n`).join("");
const MODEL = { opus: "anthropic/claude-opus-5-5", sonnet: "anthropic/claude-sonnet-5-5" };

/** A local-first session with an actor that answers each review with the next scripted verdict (default: approve). */
function stage1(factors: Record<string, unknown>) {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors } };
  const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, LATER).settings } });
  const verdicts: Verdict[] = [];
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(verdicts.shift() ?? APPROVE);
  };
  /** A node of `n` code lines (slug `slug`), merged once (a REVISE leaves it open: another commit and `merge` again). */
  const node = async (slug: string, n: number, estimate = n) => {
    const started = await s.start({ slug, goal: `do ${slug}`, check: "true", estimate: { kind: "code", lines: estimate } });
    assert.equal(started.isError, undefined, started.content[0]!.text);
    s.r.commit(`src/${slug}.ts`, code(n), slug, started.details.worktree);
    return { worktree: started.details.worktree as string, branch: started.details.branch as string, node: started };
  };
  const merge = async (branch: string) => (await s.call("request_merge", { branch })).details;
  const lines = (event: string) => s.h.lines().filter((l) => l.event === event);
  return { ...s, verdicts, node, merge, lines, models: () => s.h.a.apiSpawns.map((x) => (x.policy as { model?: string } | undefined)?.model) };
}

test("stage 1", async () => {
  const both = (e2: number[], e3: number[]) => ({ E2: { enabled: true, weights: e2 }, E3: { enabled: true, weights: e3 } });
  // E2 small, E3 sonnet: the drawn tier is small and the drawn reviewer of the standard-tier change is Sonnet
  const a = stage1(both([0, 1, 0], [0, 1]));
  const refused = await a.start({ slug: "too-big", goal: "x", check: "true", estimate: { kind: "code", lines: 100 } });
  assert.match(refused.content[0]!.text, /above the package budget of 60 changed lines \(tier small\)/, "E2 small: the package budget is the small tier's");
  const f = await a.node("feat", 100, 50);
  assert.equal((await a.merge(f.branch)).status, "merged");
  assert.deepEqual(a.models(), [MODEL.sonnet]);
  const [review] = a.lines("review") as Record<string, any>[];
  assert.deepEqual([review!.tier, review!.actualTier, review!.reviewer, review!.binding], ["small", "standard", "sonnet", true]);
  assert.deepEqual(review!.arms, ["E2=small", "E3=sonnet"], "E2 (the session's) and E3 (this review's) on the review line");
  // E2 once per session: the session line and every other line of the local-first session; E3 only on a review's own lines
  assert.deepEqual((a.lines("session")[0] as Record<string, any>).arms, ["E2=small"]);
  const events = new Set(a.h.lines().map((l) => l.event));
  for (const e of ["session", "node", "review", "merge"]) assert.ok(events.has(e), e);
  for (const l of a.h.lines()) assert.deepEqual(l.arms, l.event === "review" ? ["E2=small", "E3=sonnet"] : ["E2=small"], JSON.stringify(l));
  assert.deepEqual(a.lines("node").map((l) => l.tier), a.lines("node").map(() => "small"));
  assert.equal((a.lines("merge")[0] as Record<string, any>).tier, "small");
  // E3 per review: each review's draw is its own (a REVISE, a new commit, a new review); the unit is the review's node and commit
  const b = stage1(both([0, 0, 1], [1, 1]));
  const g = await b.node("feat", 100);
  b.verdicts.push({ ...REVISE, findings: [finding("F1", true, "src/feat.ts:1")] });
  assert.equal((await b.merge(g.branch)).status, "revise");
  b.r.commit("src/more.ts", code(3), "more", g.worktree);
  assert.equal((await b.merge(g.branch)).status, "merged");
  const snap = b.h.router.arms.snapshot()!;
  const rs = b.lines("review") as Record<string, any>[];
  assert.equal(rs.length, 2);
  assert.notEqual(rs[0]!.commit, rs[1]!.commit);
  for (const r of rs) {
    const level = assign(snap, "E3", `s-main:feat:${r.commit}`);
    assert.deepEqual([r.arms, r.reviewer, r.tier], [["E2=large", `E3=${level}`], level, "large"], JSON.stringify(r));
  }
  // the draw is the review's, whatever the review is: a large change asks for Opus whatever E3 says; its line still names its draw
  const e = stage1(both([1, 0, 0], [0, 1]));
  const big = await e.node("big", 200, 100);
  assert.equal((await e.merge(big.branch)).status, "merged");
  assert.deepEqual([(e.lines("review")[0] as Record<string, any>).reviewer, (e.lines("review")[0] as Record<string, any>).arms], ["opus", ["E2=standard", "E3=sonnet"]]);
  // without the settings: no E2/E3 arm anywhere, the defaults (tier standard, Opus for the standard tier)
  const off = stage1({});
  const h = await off.node("feat", 100);
  assert.equal((await off.merge(h.branch)).status, "merged");
  assert.deepEqual(off.models(), [MODEL.opus]);
  const r0 = off.lines("review")[0] as Record<string, any>;
  assert.deepEqual([r0.tier, r0.reviewer, r0.arms], ["standard", "opus", []]);
  for (const l of off.h.lines()) assert.deepEqual(l.arms ?? [], [], JSON.stringify(l));
});

// A pin: `armsOf` already filtered by unit kind (RND-1, RND-4); this is E3 in the shell's session. Seen red by a plant (E3's unit
// made `session` in the registry: "both levels over 40 reviews" fails), not by the code's history (review lf14 L3).
test("stage 1: E3 is a draw of the review, never of the session", () => {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors: { E3: { enabled: true } } } };
  const s = treeRig(raw, undefined, { extra: { settings: parseSettings(raw, LATER).settings } });
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) for (const a of s.h.router.arms.armsFor("review", `s-main:c${i}`)) seen.add(a);
  assert.deepEqual([...seen].sort(), ["E3=opus", "E3=sonnet"], "both levels over 40 reviews");
  assert.deepEqual(s.h.router.arms.armsFor("session", "s-main"), [], "no session arm: E3's unit is the review");
});

// LF14 review H1: a node merges into its parent by fast-forward, so the parent's tip is the child's reviewed commit: the two
// reviews are two units (the node id and the commit), each with its own draw, whatever the seed.
test("stage 1: a child's review and its parent's are two draws", async () => {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, seed: "tree", factors: { E3: { enabled: true } } } };
  const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, LATER).settings } });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(APPROVE);
  };
  const root = await s.start({ slug: "auth", goal: "plan", check: "true", estimate: { kind: "plan", lines: 0 } });
  s.r.commit("docs/auth.md", "one\ntwo\n", "plan", root.details.worktree);
  const child = await s.start({ parent: "auth", slug: "form", goal: "form", check: "true", estimate: { kind: "code", lines: 5 } });
  assert.equal(child.isError, undefined, child.content[0]!.text);
  // LF11.T8b: more than 150 lines, so the parent's merge up takes its integration review (CON-13)
  s.r.commit("src/form.ts", code(160), "form", child.details.worktree);
  for (const b of [child, root]) assert.equal((await s.call("request_merge", { branch: b.details.branch })).details.status, "merged");
  const snap = s.h.router.arms.snapshot()!;
  const [rc, rp] = s.h.lines().filter((l) => l.event === "review") as Record<string, any>[];
  assert.equal(rc!.commit, rp!.commit, "the parent's tip is the child's reviewed commit");
  assert.deepEqual([rc!.arms, rp!.arms], [[`E3=${assign(snap, "E3", `s-main:auth.form:${rc!.commit}`)}`], [`E3=${assign(snap, "E3", `s-main:auth:${rp!.commit}`)}`]]);
  // independent draws: over seeds the pair (child, parent) takes all four combinations (one shared unit would give two)
  const pairs = new Set<string>();
  for (let i = 0; i < 64; i++) {
    const st = createArmStore(() => undefined);
    st.start("s-main", [], parseSettings({ experiments: { seed: `seed-${i}`, factors: { E3: { enabled: true } } } }, LATER).settings.experiments, LATER);
    pairs.add([st.armsFor("review", `s-main:auth.form:${rc!.commit}`), st.armsFor("review", `s-main:auth:${rp!.commit}`)].join("|"));
  }
  assert.equal(pairs.size, 4);
});

// LF14 review L1 (plan decision 5, PRO-6): a node still open after a switch to cloud-first keeps its gate and its E3 draw (the
// reviewer obeys the level), but the lines of a cloud-first session carry no arms (S33): the unit is lost to the analysis, not
// mislabelled; whether a node outlives a switch does not depend on its review's draw, so what is lost is unbiased.
test("stage 1: a node open after a switch to cloud-first still obeys its E3 draw, its lines carry no arms", async () => {
  const a = stage1({ E3: { enabled: true, weights: [0, 1] } });
  const f = await a.node("feat", 100);
  await a.h.f.commands.get("profile")!.handler("cloud-first", a.ctx);
  assert.equal(a.h.router.profile.current(), "cloud-first");
  assert.equal((await a.merge(f.branch)).status, "merged");
  assert.deepEqual(a.models(), [MODEL.sonnet], "the gate still draws and obeys E3");
  const [review] = a.lines("review") as Record<string, any>[];
  assert.equal(review!.reviewer, "sonnet");
  for (const l of a.h.lines().filter((x) => x.event === "review" || x.event === "merge")) assert.equal("arms" in l, false, JSON.stringify(l));
});

// LF15.T1 (spec LOC-2, LOC-3, LOC-7, RND-1, RND-6; rv-lf13 M1): E12, E13 and E18 end to end. They are drawn per package child (unit
// `<session>:<node>`): the child's spawn line carries them, sorted, and its effort follows E12. E13 is drawn only for an `E12=medium`
// child: an xhigh child's lines never carry it. Without the settings: no such arm, the defaults.
const stage2 = (factors: Record<string, unknown>, seed?: string) => rig({ experiments: { cloudOnlyShare: 0, ...(seed && { seed }), factors } });
type Rig = Awaited<ReturnType<typeof rig>>;
/** The package child `name` as the main spawns it, then the actor's spawn event (which writes the line): the placement and the line. */
async function spawnPkg(r: Rig, name: string) {
  const p = accepted(await r.h.a.spawn({ name, task: card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never) } as never)) as Record<string, any>;
  r.h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
  return { placed: p, line: r.h.lines().find((l) => l.event === "spawn" && l.taskId === name) as Record<string, any> };
}

test("stage 2", async () => {
  // E12 medium, E13 16k, E18 lean: all three on the spawn line, sorted; the child runs at medium
  const a = await spawnPkg(await stage2({ E12: { enabled: true, weights: [0, 1] }, E13: { enabled: true, weights: [0, 1, 0] }, E18: { enabled: true, weights: [0, 1] } }), "c1");
  assert.equal(a.placed.thinkingLevel, "medium");
  assert.deepEqual(a.line.arms, ["E12=medium", "E13=16k", "E18=lean"]);
  // E12 xhigh with E13 enabled: E13 has no draw for this child, so no line of it carries E13
  const rb = await stage2({ E12: { enabled: true, weights: [1, 0] }, E13: { enabled: true, weights: [0, 1, 0] } });
  const b = await spawnPkg(rb, "c2");
  assert.equal(b.placed.thinkingLevel, "xhigh");
  assert.deepEqual(b.line.arms, ["E12=xhigh"]);
  for (const l of rb.h.lines()) assert.deepEqual((l.arms ?? []).filter((x: string) => x.startsWith("E13=")), [], JSON.stringify(l));
  // E13 enabled while E12 is off: the child is xhigh and E13 is not drawn
  const c = await spawnPkg(await stage2({ E13: { enabled: true } }), "c3");
  assert.equal(c.placed.thinkingLevel, "xhigh");
  assert.deepEqual(c.line.arms ?? [], []);
  // over seeds (the draw is the child's, its hash differs): E13 is on the line iff E12 is medium, and both E12 levels occur
  const seen = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const d = await spawnPkg(await stage2({ E12: { enabled: true }, E13: { enabled: true } }, `seed-${i}`), "k");
    const arms = d.line.arms as string[], e12 = arms.find((x) => x.startsWith("E12="))!;
    seen.add(e12);
    assert.equal(arms.some((x) => x.startsWith("E13=")), e12 === "E12=medium", JSON.stringify(arms));
  }
  assert.deepEqual([...seen].sort(), ["E12=medium", "E12=xhigh"]);
  // without the settings: no child arm, the defaults (xhigh)
  const off = await spawnPkg(await stage2({}), "c4");
  assert.equal(off.placed.thinkingLevel, "xhigh");
  assert.deepEqual(off.line.arms ?? [], []);
});

// LF16.T2 (spec CON-9, E4, E5, REV-5, RND-6; design §5.5): E4 (batching) and E5 (the batch cap) end to end. Both are drawn per
// session: every line of the session carries them, the batch's one review line too. A batched leaf merges with its checks only,
// and a batch review never draws E17 (REV-5): its line has no E17 arm. Without E5 the cap is the default 150.
/** A local-first session: a plan node `auth` with `n` leaves of 50 lines (small), each merged (E4 batches them, no review), then the
 *  plan's merge up, which reviews each open batch once (approved by default). */
async function batched(factors: Record<string, unknown>, n: number) {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors } };
  const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, LATER).settings } });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(APPROVE);
  };
  const root = await s.start({ slug: "auth", goal: "plan", check: "true", estimate: { kind: "plan", lines: 0 } });
  s.r.commit("docs/auth.md", "one\n", "plan", root.details.worktree);
  for (let i = 0; i < n; i++) {
    const slug = `l${i}`;
    const c = await s.start({ parent: "auth", slug, goal: slug, check: "true", estimate: { kind: "code", lines: 50 } });
    assert.equal(c.isError, undefined, c.content[0]!.text);
    s.r.commit(`src/${slug}.ts`, code(50), slug, c.details.worktree);
    assert.deepEqual([(await s.call("request_merge", { branch: c.details.branch })).details.status], ["merged"], slug);
  }
  const up = (await s.call("request_merge", { branch: root.details.branch })).details;
  return { s, up, lines: () => s.h.lines() as Record<string, any>[] };
}

test("stage 3", async () => {
  // E4 on, E5 300, E17 qwen: four 50-line leaves are one batch of 200 lines, reviewed once at the plan's merge up
  const a = await batched({ E4: { enabled: true, weights: [0, 1] }, E5: { enabled: true, weights: [0, 1] }, E17: { enabled: true, weights: [0, 1] } }, 4);
  assert.equal(a.up.status, "merged", a.up.detail);
  const batches = a.lines().filter((l) => l.batch !== undefined);
  assert.equal(batches.length, 1, JSON.stringify(batches));
  assert.deepEqual(batches[0]!.batch, ["auth.l0", "auth.l1", "auth.l2", "auth.l3"]);
  assert.deepEqual(batches[0]!.arms, ["E4=on", "E5=300"], "E4 and E5 on the batch's review line; no E17 (REV-5)");
  // the decision and the tree op share the one cap (rv-lf16 minor 1): every leaf's batch op carries 300
  assert.deepEqual(a.s.ops().filter((o) => o.op === "batch").map((o) => o.cap), [300, 300, 300, 300]);
  // per session: every line carries E4 and E5 (the plan's integration review may draw E17: its own unit, not a batch's)
  for (const l of a.lines()) assert.deepEqual(l.arms.filter((x: string) => !x.startsWith("E17=")), ["E4=on", "E5=300"], JSON.stringify(l));
  // without E5: the cap is 150, so the leaves make two batches (3 leaves, then 1) and two reviews; the lines carry E4 only
  const b = await batched({ E4: { enabled: true, weights: [0, 1] }, E17: { enabled: true, weights: [0, 1] } }, 4);
  assert.equal(b.up.status, "merged", b.up.detail);
  const rb = b.lines().filter((l) => l.batch !== undefined);
  assert.deepEqual(rb.map((l) => l.batch), [["auth.l0", "auth.l1", "auth.l2"], ["auth.l3"]], JSON.stringify(rb));
  for (const l of rb) assert.deepEqual(l.arms, ["E4=on"], JSON.stringify(l));
  for (const l of b.lines()) assert.deepEqual(l.arms.filter((x: string) => !x.startsWith("E17=")), ["E4=on"], JSON.stringify(l));
});

// LF17.T2 (spec E6–E10, CON-3, TREE-2, RND-6; decisions D130, D131): the tree-shape and review-point factors end to end. Their units
// are keyed `<session>:<id>`: a request (its root node: E6, E7, E9), a node (E8, its integration review), a package (E10, a leaf's
// review rounds). A line about a node carries the arms of its request and of the node's own units.
const LF17 = (factors: Record<string, unknown>) => {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors } };
  return treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, LATER).settings } });
};
/** The actor answers each ticket: a plan review approves, any other reviewer approves (`APPROVE`). */
function answerTickets(s: ReturnType<typeof LF17>, review: unknown = APPROVE, revised: (sp: { args: { message?: unknown } }) => boolean = () => true) {
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(String(sp.args.name).includes("plan-review") ? { verdict: "approve", reasons: ["fine"] } : revised(sp) ? review : APPROVE);
  };
}
const ROOT17 = { slug: "auth", goal: "plan", check: "true", estimate: { kind: "plan", lines: 0 } };
const TWO17 = { summary: "form, then docs", children: [
  { slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" },
  { slug: "docs", goal: "document it", files: ["docs/login.md"], estimate: { lines: 0, kind: "inert" }, check: "true" },
] };
const ON = { enabled: true, weights: [1, 0] }, OFF = { enabled: true, weights: [0, 1] };

test("stage 4: E7 acts at the root only where E9 is off (D130)", async () => {
  // E7 off and E9 off: the root's split has no plan review; E7 on: one; E7 off with E9 on: the root is reviewed by E9 (nested, D130)
  const reviews = async (factors: Record<string, unknown>) => {
    const s = LF17(factors);
    answerTickets(s);
    assert.equal((await s.start(ROOT17)).isError, undefined);
    const split = await s.call("split", TWO17 as never);
    assert.equal(split.isError, undefined, split.content[0]!.text);
    return s.h.lines().filter((l) => l.event === "review" && l.role === "plan-review").length;
  };
  assert.equal(await reviews({ E7: OFF, E9: OFF }), 0, "E7 off, E9 off: no root ticket");
  assert.equal(await reviews({ E7: ON, E9: OFF }), 1, "E7 on, E9 off: the root ticket");
  assert.equal(await reviews({ E7: OFF, E9: ON }), 1, "E7 off, E9 on: E9 reviews the root too");
});

// rv-lf18 m6 (D134): E7 and E16 are not orthogonal. Under E16 = opus the root's plan is the author's (plan_request) and is never plan-reviewed
// (S49 runs on the main's `split` path only), so E7's arm (and E9's at the root) has no effect on that request, while both stay drawn and
// recorded on its lines (RND-7: analysed as assigned; the analysis reads E7 on E16 = local requests). The control arm is plan-reviewed.
test("stage 5: E7 has no effect where E16 is opus: the author's root plan is never plan-reviewed, E7 stays drawn and recorded (D134)", async () => {
  const planReviews = (s: ReturnType<typeof LF17>) => s.h.lines().filter((l) => l.event === "review" && l.role === "plan-review").length;
  const answer = (s: ReturnType<typeof LF17>) => {
    let n = 0;
    s.h.hooks.onSleep = () => {
      while (n < s.h.a.apiSpawns.length) {
        const sp = s.h.a.apiSpawns[n++]!, name = String(sp.args.name);
        const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
        if (sp.result.ok && submit) void submit.execute(name.includes("plan-author") ? TWO17 : name.includes("plan-review") ? { verdict: "approve", reasons: ["fine"] } : APPROVE);
      }
    };
  };
  // E16 local (the main's split) with E7 on, E9 off: the root's plan is reviewed
  const local = LF17({ E7: ON, E9: OFF, E16: ON });
  answer(local);
  assert.equal((await local.start(ROOT17)).isError, undefined);
  assert.deepEqual(local.h.router.arms.armsFor("request", "s-main:auth"), ["E16=local", "E7=on", "E9=off"]);
  assert.equal((await local.call("split", TWO17 as never)).isError, undefined);
  assert.equal(planReviews(local), 1, "E16 local, E7 on: the main's root split is plan-reviewed");
  // E16 opus with the same E7 draw: the author's plan is stored, no plan review, whatever E7 and E9 say
  for (const e9 of [OFF, ON]) {
    const opus = LF17({ E7: ON, E9: e9, E16: OFF });
    answer(opus);
    provideSkills(opus.h, ["tdd-implementation-planner", "code-reviewer"]);
    assert.equal((await opus.start(ROOT17)).isError, undefined);
    assert.deepEqual(opus.h.router.arms.armsFor("request", "s-main:auth"), ["E16=opus", "E7=on", e9 === ON ? "E9=on" : "E9=off"]);
    const r = await opus.call("plan_request", { slug: "auth", request: "plan it", acceptance: ["done"], files: ["README"] });
    assert.equal(r.details.status, "approved", JSON.stringify(r.details));
    assert.equal(planReviews(opus), 0, `E16 opus, E7 on, E9 ${e9 === ON ? "on" : "off"}: no plan review of the author's root plan`);
    assert.equal(opus.h.router.tree.tree().nodes.auth!.state, "split");
    assert.equal(opus.h.router.tree.tree().nodes.auth!.pendingPlanReview, undefined, "no plan review is left pending on the node (nothing would close it)");
    assert.equal(opus.ops().some((o) => o.op === "split" && o.review === true), false, "the split op is not marked for a review");
    const split = opus.h.lines().find((l) => l.event === "split")!;
    for (const x of ["E16=opus", "E7=on"]) assert.ok(split.arms.includes(x), `${x} stays on the request's lines: ${JSON.stringify(split.arms)}`);
  }
});

test("stage 4: E8 is the integration review of a node; E6 caps the request's depth (TREE-2)", async () => {
  // a child of 160 lines: the root's merge up is an integration (>150 lines) iff E8 is on
  const merged = async (factors: Record<string, unknown>) => {
    const s = LF17(factors);
    answerTickets(s);
    const root = await s.start(ROOT17);
    s.r.commit("docs/auth.md", "one\ntwo\n", "plan", root.details.worktree);
    const child = await s.start({ parent: "auth", slug: "form", goal: "form", check: "true", estimate: { kind: "code", lines: 5 } });
    assert.equal(child.isError, undefined, child.content[0]!.text);
    s.r.commit("src/form.ts", code(160), "form", child.details.worktree);
    for (const b of [child, root]) assert.equal((await s.call("request_merge", { branch: b.details.branch })).details.status, "merged");
    return s;
  };
  const on = await merged({ E8: ON });
  assert.equal(on.h.lines().filter((l) => l.event === "review" && l.role === "integration").length, 1, "E8 on: the root is reviewed");
  const off = await merged({ E8: OFF });
  assert.equal(off.h.lines().filter((l) => l.event === "review" && l.role === "integration").length, 0, "E8 off: checks only");
  // E6 flat: the request's children get no depth below them: a start under the depth-1 node is refused with the cap named
  const flat = LF17({ E6: OFF }); // E6 levels: recursive (first), flat (second)
  answerTickets(flat);
  await flat.start(ROOT17);
  assert.equal((await flat.start({ parent: "auth", slug: "form", goal: "form", check: "true", estimate: { kind: "code", lines: 5 } })).isError, undefined);
  const deep = await flat.start({ parent: "auth.form", slug: "x", goal: "x", check: "true", estimate: { kind: "code", lines: 5 } });
  assert.equal(deep.isError, true);
  assert.match(deep.content[0]!.text, /maxDepth 1 allows no node below it/);
  const rec = LF17({});
  answerTickets(rec);
  await rec.start(ROOT17);
  await rec.start({ parent: "auth", slug: "form", goal: "form", check: "true", estimate: { kind: "code", lines: 5 } });
  assert.equal((await rec.start({ parent: "auth.form", slug: "x", goal: "x", check: "true", estimate: { kind: "code", lines: 5 } })).isError, undefined, "no E6: recursive");
});

test("stage 4: every node's lines carry its request's and its own units' arms (RND-6, D131)", async () => {
  const s = LF17({ E6: OFF, E7: ON, E8: ON, E9: OFF, E10: OFF }); // E6 flat, E7 on, E8 on, E9 off, E10 1
  answerTickets(s);
  const root = await s.start(ROOT17);
  s.r.commit("docs/auth.md", "one\ntwo\n", "plan", root.details.worktree);
  const child = await s.start({ parent: "auth", slug: "form", goal: "form", check: "true", estimate: { kind: "code", lines: 5 } });
  s.r.commit("src/form.ts", code(160), "form", child.details.worktree);
  for (const b of [child, root]) assert.equal((await s.call("request_merge", { branch: b.details.branch })).details.status, "merged");
  const snap = s.h.router.arms.snapshot()!;
  // E6, E7, E9: the request's (root `auth`); E8, E10: the node's own (`auth` and `auth.form`)
  const want = (node: string, root = "auth") => [
    ...["E6", "E7", "E9"].map((id) => `${id}=${assign(snap, id as FactorId, `s-main:${root}`)}`),
    ...["E8", "E10"].map((id) => `${id}=${assign(snap, id as FactorId, `s-main:${node}`)}`),
  ].sort();
  const nodes = s.h.lines().filter((l) => l.event === "node") as Record<string, any>[];
  assert.ok(nodes.length >= 2);
  for (const l of nodes) assert.deepEqual(l.arms, want(l.taskId), JSON.stringify(l));
  const reviews = s.h.lines().filter((l) => l.event === "review") as Record<string, any>[];
  for (const l of reviews.filter((x) => x.role === "integration")) assert.deepEqual(l.arms, want("auth"), JSON.stringify(l));
  // the leaf's review: E10 of the package `auth.form` on its line
  const leaf = reviews.find((x) => x.role === "merge" && x.branch === child.details.branch);
  assert.deepEqual(leaf?.arms, expectArms(snap, "auth.form", "auth"), JSON.stringify(leaf));
});

// LF17.T2 review M2 (D131, TREE-2, TREE-13, CON-1, CON-9): the shell paths that read a request's or a node's unit arms, each seen red
// against a planted mutant (E6 read from the session's arms; E10 read from the session's arms; unit arms off the lines).
/** The arms a line about `node` (in request `root`) must carry: the snapshot's enabled factors of its request and of its own units. */
function expectArms(snap: ExperimentsSnapshot, node: string, root: string): string[] {
  return [...armsOf(snap, "request", `s-main:${root}`), ...armsOf(snap, "node", `s-main:${node}`), ...armsOf(snap, "package", `s-main:${node}`)].sort();
}

test("stage 4: E6 flat reaches the package's tools and the split of its depth-1 node (TREE-2, TREE-13)", async () => {
  /** A request `auth` split into `form` (started, depth 1) and `docs`; the split's plan review (E7 default on) is approved. */
  const planned = async (factors: Record<string, unknown>) => {
    const s = LF17(factors);
    answerTickets(s);
    await s.start(ROOT17);
    const sp = await s.call("split", { summary: "two", children: [
      { slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 5, kind: "code" }, check: "true" },
      { slug: "docs", goal: "document it", files: ["docs/login.md"], estimate: { lines: 0, kind: "inert" }, check: "true" },
    ] } as never);
    assert.equal(sp.isError, undefined, sp.content[0]!.text);
    assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
    return s;
  };
  const flat = await planned({ E6: OFF });
  // the split of the depth-1 node is refused, the cap named (TREE-2)
  const sp = await flat.call("split", { node: "auth.form", summary: "s", children: [{ slug: "a", goal: "g", files: ["src/a/**"], estimate: { lines: 5, kind: "code" }, check: "true" }] });
  assert.equal(sp.isError, true, sp.content[0]!.text);
  assert.match(sp.content[0]!.text, /would exceed maxDepth 1/);
  // a package child of the depth-1 node is offered no submit_split under flat, and is under the settings' depth
  const pkg = async (s: ReturnType<typeof LF17>) => {
    const placed = accepted(await s.h.a.spawn({ name: "form-1", task: card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never) } as never)) as { childTools?: unknown[] };
    return [placed.childTools?.length ?? 0];
  };
  assert.deepEqual(await pkg(flat), [0], "flat: no submit_split");
  assert.deepEqual(await pkg(await planned({})), [1], "no E6 level: the depth-1 package may split");
});

test("stage 4: E10 is the leaf's review rounds (CON-1) and the batch's (CON-9), and the ladder's lines carry the units' arms", async () => {
  // E10 1 (OFF's level): the leaf's first rejection uses up its rounds and enters the ladder; E10 2: a plain revise
  const revise = { ...REVISE, findings: [finding("F1", true, "src/form.ts:1")] };
  const leaf = async (factors: Record<string, unknown>) => {
    const s = LF17(factors);
    answerTickets(s, revise);
    const root = await s.start(ROOT17);
    s.r.commit("docs/auth.md", "one\n", "plan", root.details.worktree);
    const child = await s.start({ parent: "auth", slug: "form", goal: "form", check: "true", estimate: { kind: "code", lines: 5 } });
    s.r.commit("src/form.ts", code(5), "form", child.details.worktree);
    const m = (await s.call("request_merge", { branch: child.details.branch })).details;
    return { s, m };
  };
  const one = await leaf({ E10: OFF });
  assert.equal(one.m.status, "revise", one.m.detail);
  assert.match(one.m.detail, /the review rounds are used up \(1\)/);
  const ladder = one.s.h.lines().filter((l) => l.event === "ladder") as Record<string, any>[];
  assert.ok(ladder.length >= 1, "E10 1: the ladder is entered");
  const snap1 = one.s.h.router.arms.snapshot()!;
  for (const l of ladder) assert.deepEqual(l.arms, expectArms(snap1, l.node, "auth"), JSON.stringify(l));
  const two = await leaf({ E10: ON });
  assert.equal(two.m.status, "revise", two.m.detail);
  assert.doesNotMatch(two.m.detail, /used up/, "E10 2: one rejection is not the rounds' end");
  // the batch: E4 batches the leaf, the parent's review rejects it, E10 1 (the parent's rounds) ends it
  const batch = async (e10: Record<string, unknown>) => {
    const revise = { ...REVISE, findings: [finding("F1", true, "src/l0.ts:1")] }; // the batch's changed files: src/l0.ts, src/l1.ts
    const s = LF17({ E4: OFF, ...e10 }); // E4 levels: off (first), on (second)
    answerTickets(s, revise, (sp) => String(sp.args.message).includes("batch review"));
    const root = await s.start(ROOT17);
    s.r.commit("docs/auth.md", "one\n", "plan", root.details.worktree);
    for (const slug of ["l0", "l1"]) { // two 50-line leaves: one open batch, reviewed once at the parent's merge up
      const child = await s.start({ parent: "auth", slug, goal: slug, check: "true", estimate: { kind: "code", lines: 50 } });
      s.r.commit(`src/${slug}.ts`, code(50), slug, child.details.worktree);
      assert.equal((await s.call("request_merge", { branch: child.details.branch })).details.status, "merged");
    }
    const up = (await s.call("request_merge", { branch: root.details.branch })).details;
    // the batch's review line (its unit: the parent `auth`): the parent's arms, E10 included
    const bl = s.h.lines().filter((l) => l.event === "review" && l.batch !== undefined) as Record<string, any>[];
    assert.equal(bl.length, 1, JSON.stringify(bl));
    assert.deepEqual(bl[0]!.arms, [...expectArms(s.h.router.arms.snapshot()!, "auth", "auth"), "E4=on"].sort(), JSON.stringify(bl[0])); // + the session's E4
    return up;
  };
  assert.match((await batch({ E10: OFF })).detail, /the review rounds are used up \(1\)/);
  assert.doesNotMatch((await batch({ E10: ON })).detail, /used up/);
});

test("stage 4: the split, contact and ladder lines of a node carry its request's and its own units' arms (RND-6, D131)", async () => {
  const s = LF17({ E6: OFF, E7: ON, E8: ON, E9: OFF, E10: OFF });
  answerTickets(s, { ...REVISE, findings: [finding("F1", true, "src/form/a.ts:1")] });
  const root = await s.start(ROOT17);
  // the root's plan: two children, a plan review (E7 on): a split line and a plan-review contact on `auth`
  const split = await s.call("split", { summary: "two", children: [
    { slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 5, kind: "code" }, check: "true" },
    { slug: "docs", goal: "document it", files: ["docs/login.md"], estimate: { lines: 0, kind: "inert" }, check: "true" },
  ] } as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  const child = await s.start({ parent: "auth", child: "form" });
  assert.equal(child.isError, undefined, child.content[0]!.text);
  s.r.commit("src/form/a.ts", code(5), "form", child.details.worktree);
  const m = (await s.call("request_merge", { branch: child.details.branch })).details;
  assert.equal(m.status, "revise", m.detail);
  const snap = s.h.router.arms.snapshot()!;
  const lines = s.h.lines().filter((l) => ["split", "contact", "ladder"].includes(l.event) && ["auth", "auth.form"].includes(l.node ?? l.taskId)) as Record<string, any>[];
  assert.deepEqual([...new Set(lines.map((l) => l.event))].sort(), ["contact", "ladder", "split"], JSON.stringify(lines.map((l) => l.event)));
  for (const l of lines) assert.deepEqual(l.arms, expectArms(snap, l.node ?? l.taskId, "auth"), JSON.stringify(l));
  void root;
});

// LF18.T8 (spec §2.8 E11, E14–E18, RND-6, REV-11; plan decision lf18 T8): stage 5 end to end. Each factor is drawn per its unit, from the
// session's snapshot, and sits on the lines of that unit: E14c/m/f/b and E15 (the session) on every line of the local-first session; E17
// (the review) on the review's lines, and its shadow's; E18 (the package child) on the child's spawn line; E11 (a ladder entry) and E16
// (the request) by their own units. E17 enabled without `localFirst.e17ShadowShare` in (0, 1] is a settings problem and stays at its default.
const SECOND = (levels: number) => ({ enabled: true, weights: Array.from({ length: levels }, (_, k) => (k === levels - 1 ? 1 : 0)) });
/** Every stage-5 factor at its last level (E16 at `local`: the main's `split` must stay open for the rig). */
const FIVE = { E11: SECOND(3), E14c: SECOND(2), E14m: SECOND(2), E14f: SECOND(2), E14b: SECOND(2), E15: SECOND(2), E16: { enabled: true, weights: [1, 0] },
  E17: SECOND(2), E18: SECOND(2) };
const SESSION = ["E14b=32k", "E14c=32k", "E14f=150k", "E14m=64k", "E15=3x80"];
/** A local-first session with an actor that approves every review (the stage-1 rig with `localFirst` settings of its own). */
function stage5(factors: Record<string, unknown>, lf: Record<string, unknown> = {}) {
  const raw = { ...LF, localFirst: { ...LF.localFirst, ...lf }, experiments: { cloudOnlyShare: 0, factors } };
  const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, LATER).settings } });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(APPROVE);
  };
  const lines = (event: string) => s.h.lines().filter((l) => l.event === event) as Record<string, any>[];
  return { ...s, lines, models: () => s.h.a.apiSpawns.map((x) => (x.policy as { model?: string } | undefined)?.model) };
}
type Stage5 = ReturnType<typeof stage5>;
const arm = (l: Record<string, any>, id: string): string | undefined => (l.arms as string[] | undefined)?.find((x) => x.startsWith(`${id}=`));

test("stage 5: each factor is drawn per its unit and sits on the lines of that unit", async () => {
  const a = stage5(FIVE, { e17ShadowShare: 1 });
  // the session: E14c/m/f/b and E15 (and only they) on the session line
  assert.deepEqual(a.lines("session")[0]!.arms, SESSION);
  // E15 3x80 at the shell: a split of 4 children is refused with the cap, 3 are taken
  const root = await a.start({ slug: "auth", goal: "plan", check: "true", estimate: { kind: "plan", lines: 0 } });
  assert.equal(root.isError, undefined, root.content[0]!.text);
  const kid = (slug: string) => ({ slug, goal: `do ${slug}`, files: [`src/${slug}/**`], estimate: { lines: 30, kind: "code" }, check: "true" });
  const four = await a.call("split", { summary: "four", children: ["a", "b", "c", "d"].map(kid) });
  assert.equal(four.isError, true);
  assert.match(four.content[0]!.text, /maxChildren 3/);
  const three = await a.call("split", { summary: "three", children: ["a", "b", "c"].map(kid) });
  assert.equal(three.isError, undefined, three.content[0]!.text);
  // E17: a small change's review is drawn qwen: the review's line carries it with the session's arms, and the shadow review (Opus, sample
  // `shadow`, share 1) carries the shadowed review's arm; the merge line carries the session's arms only
  const started = await a.start({ parent: "auth", child: "a" });
  assert.equal(started.isError, undefined, started.content[0]!.text);
  a.r.commit("src/a/x.ts", code(30), "work", started.details.worktree);
  assert.equal((await a.call("request_merge", { branch: started.details.branch })).details.status, "merged");
  for (let i = 0; i < 100 && !a.lines("review").some((l) => l.sample === "shadow"); i++) await new Promise((res) => setImmediate(res)); // the shadow runs after the merge
  const review = a.lines("review").find((l) => l.role === "merge")!, shadow = a.lines("review").find((l) => l.role === "spot")!;
  assert.deepEqual([review!.role, review!.member, review!.reviewer, review!.binding, review!.actualTier], ["merge", "qwen-local", "qwen", true, "small"]);
  assert.equal(arm(review!, "E17"), "E17=qwen");
  assert.deepEqual([shadow!.role, shadow!.sample, shadow!.of, arm(shadow!, "E17")], ["spot", "shadow", review!.taskId, "E17=qwen"]);
  assert.deepEqual(a.models().slice(-2), ["llama/qwen3.8", "anthropic/claude-opus-5-5"]);
  for (const l of [review!, shadow!, a.lines("merge")[0]!, ...a.lines("node")]) for (const x of SESSION) assert.ok(l.arms.includes(x), `${x} on ${l.event}: ${JSON.stringify(l.arms)}`);
  assert.deepEqual(a.lines("merge")[0]!.arms.filter((x: string) => x.startsWith("E17=")), [], "E17's unit is the review: not on the merge line");
  // the other units: no line of a review or of the session carries E11 (a ladder entry's) or E18 (a child's)
  for (const l of a.h.lines()) for (const id of ["E11", "E18"]) assert.equal(arm(l, id), undefined, `${id} on ${l.event}`);
  // the draws by unit, from the snapshot: the review's, the request's, the ladder entry's
  const snap = a.h.router.arms.snapshot()!;
  assert.deepEqual(a.h.router.arms.armsFor("review", `s-main:auth.a:${review!.commit}`), ["E17=qwen"]);
  assert.deepEqual(a.h.router.arms.armsFor("request", "s-main:auth"), ["E16=local"]);
  assert.deepEqual(a.h.router.arms.armsFor("ladder", "s-main:auth.a:0"), ["E11=steer"]);
  assert.deepEqual(a.h.router.arms.armsFor("session", "s-main"), SESSION);
  assert.equal(assign(snap, "E16", "s-main:auth"), "local");
  // E16's other level is the request's too (a throwaway store with the weight on `opus`)
  const st = createArmStore(() => undefined);
  st.start("s-main", [], parseSettings({ experiments: { factors: { E16: SECOND(2) } } }, LATER).settings.experiments, LATER);
  assert.deepEqual(st.armsFor("request", "s-main:auth"), ["E16=opus"]);
  assert.deepEqual(st.armsFor("session", "s-main"), []);
});

test("stage 5: E18 is the package child's, on its spawn line with the session's arms", async () => {
  const r = await stage2(FIVE);
  const c = await spawnPkg(r, "c1");
  assert.deepEqual(c.line.arms, [...SESSION, "E18=lean"].sort());
  for (const id of ["E11", "E16", "E17"]) assert.equal(arm(c.line, id), undefined, id);
});

test("stage 5: E17 enabled without a share in (0, 1] is a settings problem and stays at its default", async () => {
  const on = { E17: SECOND(2) };
  for (const share of [0, -0.25, 1.5]) {
    const { settings, problems } = parseSettings({ ...LF, localFirst: { ...LF.localFirst, e17ShadowShare: share }, experiments: { cloudOnlyShare: 0, factors: on } }, LATER);
    assert.deepEqual(problems, ["experiments.factors.E17 needs localFirst.e17ShadowShare in (0, 1]"], String(share));
    assert.equal(settings.experiments.factors.E17!.enabled, false, "E17 stays at its default level");
    const st = createArmStore(() => undefined);
    st.start("s-main", [], settings.experiments, LATER);
    assert.deepEqual(st.armsFor("review", "s-main:auth:abc"), [], String(share));
  }
  // the session runs on: a small review goes to Sonnet as without E17, its line without the arm
  const a = stage5(on, { e17ShadowShare: 0 });
  const n = await a.start({ slug: "feat", goal: "do", check: "true", estimate: { kind: "code", lines: 30 } });
  a.r.commit("src/feat.ts", code(30), "work", n.details.worktree);
  assert.equal((await a.call("request_merge", { branch: n.details.branch })).details.status, "merged");
  assert.deepEqual([a.lines("review")[0]!.reviewer, a.lines("review")[0]!.arms ?? []], ["sonnet", []]);
  // a valid share (the default 0.5, 1, a small one) or E17 off: no problem
  for (const lf of [{}, { e17ShadowShare: 1 }, { e17ShadowShare: 0.01 }]) {
    assert.deepEqual(parseSettings({ ...LF, localFirst: { ...LF.localFirst, ...lf }, experiments: { factors: on } }, LATER).problems, [], JSON.stringify(lf));
  }
  assert.deepEqual(parseSettings({ ...LF, localFirst: { ...LF.localFirst, e17ShadowShare: 0 }, experiments: { factors: { E17: { enabled: false } } } }, LATER).problems, []);
});

// rv-lf18 m4: E17's qwen arm needs the local reviewer member (`localFirst.reviewers.local`, default qwen-local): a setup without it would run
// cloud against cloud (every qwen review falls back, REV-6) and call the result an experiment. Same outcome as the share's: one problem, E17 off.
test("stage 5: E17 enabled without a live local reviewer member is a settings problem and stays at its default (m4)", async () => {
  const on = { E17: SECOND(2) };
  const cases: [string, Record<string, unknown>, string][] = [
    ["a blank member", { models: { "qwen-local": { model: "" } } }, "experiments.factors.E17 needs localFirst.reviewers.local to name an enabled local member"],
    ["a cloud member", { localFirst: { ...LF.localFirst, reviewers: { local: "sonnet" } } }, "experiments.factors.E17 needs localFirst.reviewers.local to name an enabled local member"],
    ["an unknown member", { localFirst: { ...LF.localFirst, reviewers: { local: "nope" } } }, "experiments.factors.E17 needs localFirst.reviewers.local to name an enabled local member"],
  ];
  for (const [why, more, problem] of cases) {
    const { settings, problems } = parseSettings({ ...LF, ...more, experiments: { cloudOnlyShare: 0, factors: on } }, LATER);
    assert.deepEqual(problems, [problem], why);
    assert.equal(settings.experiments.factors.E17!.enabled, false, `${why}: E17 stays at its default level`);
    const st = createArmStore(() => undefined);
    st.start("s-main", [], settings.experiments, LATER);
    assert.deepEqual(st.armsFor("review", "s-main:auth:abc"), [], why);
  }
  // both causes: one problem each, E17 off once
  const both = parseSettings({ ...LF, models: { "qwen-local": { model: "" } }, localFirst: { ...LF.localFirst, e17ShadowShare: 0 }, experiments: { cloudOnlyShare: 0, factors: on } }, LATER);
  assert.deepEqual(both.problems, ["experiments.factors.E17 needs localFirst.e17ShadowShare in (0, 1]", "experiments.factors.E17 needs localFirst.reviewers.local to name an enabled local member"]);
  // the default member (qwen-local, a local route), or E17 off: no problem
  assert.deepEqual(parseSettings({ ...LF, experiments: { factors: on } }, LATER).problems, []);
  assert.deepEqual(parseSettings({ ...LF, models: { "qwen-local": { model: "" } }, experiments: { factors: { E17: { enabled: false } } } }, LATER).problems, []);
});

// rv-lf18 m5 (RND-5): E17 is frozen in the session's snapshot, so is the shadow share its measurement stands on: a resumed session whose
// settings changed the share (to 0, or out of range) keeps the share it began with, not an unmeasured E17.
test("RND-5: the shadow share is in the session's snapshot with E17 (m5)", () => {
  const e: { type: string; data: any }[] = [];
  const first = createArmStore((type, data) => e.push({ type, data }));
  const settings = parseSettings({ ...LF, experiments: { factors: { E17: SECOND(2) } } }, LATER).settings;
  first.start("s-main", [], settings.experiments, LATER, 0.7);
  assert.equal(first.e17ShadowShare(), 0.7);
  assert.equal(e.length, 1);
  assert.equal(e[0]!.data.e17ShadowShare, 0.7);
  // a resume after the share was edited: the entry is written once, the snapshot's share stands
  const branch = e.map((x) => ({ type: "custom", customType: x.type, data: x.data }));
  for (const live of [0, 1.5, 0.2, undefined]) {
    const again = createArmStore(() => { throw new Error("the snapshot is written once"); });
    again.start("s-main", branch, settings.experiments, LATER, live);
    assert.equal(again.e17ShadowShare(), 0.7, String(live));
  }
  // an entry without it (a snapshot taken before the field), or no snapshot at all: none (the caller reads the live setting)
  const { e17ShadowShare: _, ...old } = e[0]!.data;
  const legacy = createArmStore(() => undefined);
  legacy.start("s-main", [{ type: "custom", customType: e[0]!.type, data: old }], settings.experiments, LATER, 0.4);
  assert.equal(legacy.e17ShadowShare(), undefined);
  assert.equal(createArmStore(() => undefined).e17ShadowShare(), undefined);
  // a malformed share in an entry is no share
  const bad = createArmStore(() => undefined);
  bad.start("s-main", [{ type: "custom", customType: e[0]!.type, data: { ...old, e17ShadowShare: "all" } }], settings.experiments, LATER, 0.4);
  assert.equal(bad.e17ShadowShare(), undefined);
});

// rv-lf18m nit 2 (D133, RND-5): whether E16 is inert is frozen with the snapshot, in the direction that changes draws: a session that began with
// E16 inert (no plans component) stays so after a resume with plans on (no arm appears mid-request); one that began with it active loses it
// at once when plans turn off (its `plan_request` is gone: the main's `split` of the root must stay open, D133's liveness), and has it back with plans.
test("D133 (nit 2): E16's inertness is frozen at the session's start: inert stays inert; an active E16 follows the plans component off and on", () => {
  let plans = false;
  const inert = (id: FactorId): boolean => id === "E16" && !plans;
  const settings = parseSettings({ ...LF, experiments: { factors: { E16: SECOND(2) } } }, LATER).settings;
  const unit = ["request", "s-main:auth"] as const, e: { type: string; data: any }[] = [];
  const first = createArmStore((type, data) => e.push({ type, data }), FACTORS, inert);
  first.start("s-main", [], settings.experiments, LATER);
  assert.deepEqual(first.armsFor(...unit), [], "plans off at the start: inert");
  assert.deepEqual(e[0]!.data.inert, ["E16"], "the entry freezes it");
  const branch = e.map((x) => ({ type: "custom", customType: x.type, data: x.data }));
  plans = true; // the resume with plans on
  const resumed = createArmStore(() => { throw new Error("the snapshot is written once"); }, FACTORS, inert);
  resumed.start("s-main", branch, settings.experiments, LATER);
  assert.deepEqual(resumed.armsFor(...unit), [], "still inert: no arm appears in a session that began without it");
  // a session that began with plans on: E16 is drawn; the entry freezes nothing
  const on: { type: string; data: any }[] = [];
  const live = createArmStore((type, data) => on.push({ type, data }), FACTORS, inert);
  live.start("s-main", [], settings.experiments, LATER);
  assert.deepEqual(live.armsFor(...unit), ["E16=opus"]);
  assert.equal(on[0]!.data.inert, undefined);
  const kept = on.map((x) => ({ type: "custom", customType: x.type, data: x.data }));
  for (const [now, want] of [[false, []], [true, ["E16=opus"]]] as const) {
    plans = now;
    const again = createArmStore(() => { throw new Error("the snapshot is written once"); }, FACTORS, inert);
    again.start("s-main", kept, settings.experiments, LATER);
    assert.deepEqual(again.armsFor(...unit), want, `plans ${now ? "on" : "off"} after the start`);
  }
  // an entry without the field (taken before it) or a malformed one: only the live reading
  plans = true;
  const { inert: _, ...old } = e[0]!.data;
  for (const data of [old, { ...old, inert: "E16" }]) {
    const legacy = createArmStore(() => undefined, FACTORS, inert);
    legacy.start("s-main", [{ type: "custom", customType: e[0]!.type, data }], settings.experiments, LATER);
    assert.deepEqual(legacy.armsFor(...unit), ["E16=opus"]);
  }
});

test("stage 5: without the settings no stage-5 factor is drawn: no arm on any line, the defaults", async () => {
  const a = stage5({});
  const n = await a.start({ slug: "feat", goal: "do", check: "true", estimate: { kind: "code", lines: 30 } });
  a.r.commit("src/feat.ts", code(30), "work", n.details.worktree);
  assert.equal((await a.call("request_merge", { branch: n.details.branch })).details.status, "merged");
  for (const l of a.h.lines()) assert.deepEqual(l.arms ?? [], [], JSON.stringify(l));
  assert.deepEqual(a.models(), [MODEL.sonnet], "a small change: Sonnet, no qwen; no shadow at spotCheckShare 0");
  for (const unit of [["session", "s-main"], ["review", "s-main:feat:x"], ["request", "s-main:feat"], ["ladder", "s-main:feat:0"], ["child", "s-main:feat"]] as const) {
    assert.deepEqual(a.h.router.arms.armsFor(unit[0], unit[1]), [], unit.join(" "));
  }
});
