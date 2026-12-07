// Local-first plan LF9.T3 (spec Q-1 b; design §5.6; plan S43, D73, D122): the router reads the rate-limit headers of the main's
// `after_provider_response` and of each child's API 3 `afterResponse` (the child's provider from the model its placement runs, review
// rv-lfb3 M3) into one state per provider and window; a reading crossing `quotaFallback.q5hOpenEnded` upward writes one `quota` line
// `kind: "threshold"`; a reading leaves the view at its `resetAt` (S43: a stale 1.0 never keeps "exhausted").
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PolicyResult } from "../core/api.ts";
import { parseSettings } from "../core/settings.ts";
import { verdictSubmit } from "../core/local/overseer.ts";
import { createContactGate } from "../core/local/contacts.ts";
import { createQuotaRule } from "../core/strategy/quota-rule.ts";
import { accepted, card, harness, provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";
import type { QuotaWindow } from "../core/strategy/types.ts";

type Placed = Extract<PolicyResult, { model: string }>;
const XP = { profile: "local-first", localFirst: { experimental: true } } as const;
const H = "anthropic-ratelimit-unified-";
/** The headers of one response: a window's utilization and its reset `resetIn` ms from the harness' clock start. */
const T0 = Date.UTC(2026, 9, 2, 12, 0, 0);
const hdr = (window: "5h" | "7d", u: number, resetIn = 3_600_000): Record<string, string> =>
  ({ [`${H}${window}-utilization`]: String(u), [`${H}${window}-reset`]: String((T0 + resetIn) / 1000) });
const iso = (resetIn = 3_600_000) => new Date(T0 + resetIn).toISOString();
/** A rejection claiming `family`'s weekly window (D127), the unified reset `resetIn` ms from the clock start. */
const claim = (family: string, resetIn = 3_600_000): Record<string, string> =>
  ({ [`${H}status`]: "rejected", [`${H}representative-claim`]: `seven_day_${family}`, [`${H}reset`]: String((T0 + resetIn) / 1000) });

/** A main session (its id `s-x`) on an actor at `policyApi`, `raw` settings. */
function session(raw: Record<string, unknown>, policyApi?: number) {
  const h = harness({ apiExt: true, ...(policyApi !== undefined && { policyApi }),
    extra: { settings: parseSettings({ experiments: { cloudOnlyShare: 0 }, ...raw }, "0.4.0").settings, argv: ["--model"] } as never });
  const ctx = { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, model: { provider: "anthropic", id: "claude-opus-5-5" },
    sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  /** One response of the main session with `headers` (its provider the ctx model's). */
  const main = (headers: Record<string, string>, provider = "anthropic") =>
    h.f.fire("after_provider_response", { status: 200, headers }, { ...ctx, model: { provider, id: "m" } });
  const quota = () => h.lines().filter((l) => l.event === "quota").map(({ ts, v, arms, ...l }) => l);
  return { h, ctx, main, quota };
}

test("Q-1 the main's responses update the state; crossing 0.8 writes one threshold line, re-armed below it", () => {
  const s = session(XP, 3);
  s.main(hdr("5h", 0.5));
  assert.deepEqual(s.quota(), []);
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["5h", 0.5]]);
  s.main({ ...hdr("5h", 0.81), ...hdr("7d", 0.3, 86_400_000) });
  s.main(hdr("5h", 0.85));
  const line = { event: "quota", taskId: "main", provider: "anthropic", window: "5h", source: "headers", kind: "threshold", resetAt: iso(),
    sessionId: "s-x" };
  assert.deepEqual(s.quota(), [{ ...line, utilization: 0.81 }]);
  assert.deepEqual([...s.h.router.quota.view("anthropic").util].sort(), [["5h", 0.85], ["7d", 0.3]]);
  // below the threshold re-arms it; the 7d window crosses on its own
  s.main(hdr("5h", 0.6));
  s.main({ ...hdr("5h", 0.9), ...hdr("7d", 0.8, 86_400_000) });
  assert.deepEqual(s.quota(), [{ ...line, utilization: 0.81 }, { ...line, utilization: 0.9 },
    { ...line, window: "7d", utilization: 0.8, resetAt: iso(86_400_000) }]);
  // another provider's headers are unknown: no reading, no line
  s.main(hdr("5h", 0.95), "openai");
  assert.deepEqual([...s.h.router.quota.view("openai").util], []);
  assert.equal(s.quota().length, 3);
});

test("Q-1 the threshold is quotaFallback.q5hOpenEnded", () => {
  const s = session({ ...XP, localFirst: { ...XP.localFirst, quotaFallback: { q5hOpenEnded: 0.5 } } }, 3);
  s.main(hdr("5h", 0.55));
  assert.deepEqual(s.quota().map((l) => [l.kind, l.utilization]), [["threshold", 0.55]]);
});

test("Q-1 a child's afterResponse updates the state, its provider from the model it runs", async () => {
  const s = session(XP, 3);
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  const review = accepted(await s.h.a.spawn({ name: "k2", task: card({ kind: "review" }) } as never)) as Placed;
  assert.ok(review.model.startsWith("anthropic/"), review.model);
  assert.equal(typeof review.afterResponse, "function", "a cloud child gets afterResponse (it keeps its cache warming: no beforeRequest)");
  assert.equal(review.beforeRequest, undefined);
  await s.h.a.request("k2", review, {}, { status: 200, headers: hdr("7d", 0.82, 86_400_000) });
  assert.deepEqual(s.quota(), [{ event: "quota", taskId: "k2", provider: "anthropic", window: "7d", source: "headers", kind: "threshold",
    utilization: 0.82, resetAt: iso(86_400_000), sessionId: "s-x" }]);
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["7d", 0.82]]);
  // a local child's responses carry no Anthropic headers that count: its provider is not anthropic
  const local = accepted(await s.h.a.spawn({ name: "k1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.ok(!local.model.startsWith("anthropic/"), local.model);
  await s.h.a.request("k1", local, {}, { status: 200, headers: hdr("5h", 0.99) });
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["7d", 0.82]]);
  // a ticket child (an overseer's review on Opus) too
  const id = s.h.router.tickets.issue({ role: "merge", reviewId: "rv", member: "opus", model: "anthropic/claude-opus-5-5", effort: "high", cwd: "/work", childTools: [] });
  const t = accepted(await s.h.a.spawn({ name: "ovs-merge-1", task: { ticket: id } } as never)) as Placed;
  await s.h.a.request("ovs-merge-1", t, {}, { status: 429, headers: { ...hdr("5h", 1), [`${H}5h-status`]: "rejected" } });
  assert.deepEqual(s.quota().map((l) => [l.taskId, l.window, l.utilization]), [["k2", "7d", 0.82], ["ovs-merge-1", "5h", 1]]);
});

test("Q-1 a 1.0 reading past its resetAt is absent from the view (S43)", () => {
  const s = session(XP, 3);
  s.main({ ...hdr("5h", 1, 60_000), ...hdr("7d", 0.4, 86_400_000) });
  assert.deepEqual([...s.h.router.quota.view("anthropic").util].sort(), [["5h", 1], ["7d", 0.4]]);
  s.h.clock.t = T0 + 59_999;
  assert.equal(s.h.router.quota.view("anthropic").util.get("5h"), 1);
  s.h.clock.t = T0 + 60_000;
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["7d", 0.4]]);
  // the next window crosses again: a reading after the reset re-arms the threshold
  s.main(hdr("5h", 0.9, 4 * 3_600_000));
  assert.deepEqual(s.quota().map((l) => [l.window, l.utilization]), [["5h", 1], ["5h", 0.9]]);
});

test("Q-1 below API 3 only the main's headers are read; a cloud-first session writes no quota line", async () => {
  const p = session(XP); // the degraded preview (API 2): no hooks for a child
  const r = accepted(await p.h.a.spawn({ name: "k1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.equal(r.afterResponse, undefined);
  p.main(hdr("5h", 0.9));
  assert.deepEqual(p.quota().map((l) => l.taskId), ["main"]);
  const c = session({}, 3);
  const cr = accepted(await c.h.a.spawn({ name: "k1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.equal(cr.afterResponse, undefined, "cloud-first: no hooks");
  c.main(hdr("5h", 0.9));
  assert.deepEqual(c.quota(), []);
});

// LF9.T4 (spec Q-2; plan D121): quota-wait's published v1 (its docs/events.md). `globalThis.__quotaWait_v1` with `version: 1` → the
// fallback off and the active waits read from `waits()`; its events through `subscribe` (never the session bus) → `quota` lines,
// `source: "quota-wait"`; read lazily (load order is not fixed); absent or another version at the first `before_agent_start` → one
// notice per process, the fallback on.
type Ev = Record<string, unknown>;
const g = globalThis as { __quotaWait_v1?: unknown; __piEconomicsWarned_v1?: Set<string> };
/** A fake registry: `waits()` returns `active`; `emit` delivers to the subscribers. */
function registry(version: number = 1) {
  const fns = new Set<(e: Ev) => void>(), active: Ev[] = [];
  let calls = 0;
  const r = { version, waits: () => { calls++; return Object.freeze([...active]); },
    subscribe(fn: (e: Ev) => void) { fns.add(fn); return () => void fns.delete(fn); } };
  return { r, active, fns, calls: () => calls, emit: (e: Ev) => { for (const f of [...fns]) f(e); } };
}
const WAIT = { waitId: "w1", sessionId: "s-k2", provider: "anthropic", model: "claude-opus-5-5", window: "5h", resetAt: iso(), wakeAt: iso(60_000 + 3_600_000),
  since: new Date(T0).toISOString(), role: "lead", mode: "hold" };
const base = { v: 1, ts: new Date(T0).toISOString(), provider: "anthropic", model: "claude-opus-5-5" };
const reset = (): void => { delete g.__quotaWait_v1; g.__piEconomicsWarned_v1?.delete("quota-wait:task-router"); };

test("Q-2 present at session_start: fallback off, waits() is the active set, events through subscribe → quota lines", async () => {
  reset();
  const q = registry();
  q.active.push(WAIT);
  g.__quotaWait_v1 = q.r;
  try {
    const s = session(XP, 3);
    const notes: string[] = [];
    s.h.f.fire("before_agent_start", {}, { ...s.ctx, ui: { notify: (t: string) => void notes.push(t), setStatus: () => {} } });
    assert.deepEqual(notes, []);
    assert.equal(q.fns.size, 1, "one subscription");
    const v = s.h.router.quota.view("anthropic");
    assert.equal(v.quotaWait, true);
    assert.deepEqual(v.active, [{ provider: "anthropic", window: "5h", resetAt: iso() }]);
    assert.deepEqual(s.h.router.quota.view("openai").active, []);
    // a child's wait and the main's: start, end and skip lines; `taskId` the session's name (else its id)
    assert.equal((await s.h.a.api.spawn!({ name: "k2", systemPrompt: "s", message: "m", task: card({ kind: "scout" }) } as never)).ok, true);
    q.emit({ ...base, type: "start", sessionId: "s-k2", waitId: "w1", window: "5h", resetAt: iso(), wakeAt: iso(3_660_000), source: "failure-headers",
      role: "lead", mode: "hold" });
    q.emit({ ...base, type: "end", sessionId: "s-k2", waitId: "w1", window: "5h", resetAt: iso(), waitedMs: 3_660_000.4, rearms: 0, role: "lead",
      mode: "hold", outcome: "resumed" });
    q.emit({ ...base, type: "skip", sessionId: "s-x", reason: "no-reset" });
    q.emit({ ...base, type: "skip", sessionId: "s-other", reason: "beyond-max-wait", window: "7d", resetAt: iso(86_400_000) });
    const l = { event: "quota", provider: "anthropic", source: "quota-wait", sessionId: "s-x" };
    assert.deepEqual(s.quota(), [
      { ...l, taskId: "k2", window: "5h", kind: "start", resetAt: iso() },
      { ...l, taskId: "k2", window: "5h", kind: "end", waitedMs: 3_660_000, resetAt: iso() },
      { ...l, taskId: "main", kind: "skip" },
      { ...l, taskId: "s-other", window: "7d", kind: "skip", resetAt: iso(86_400_000) },
    ]);
    // the session bus is not read (D121: the main's events would count twice)
    s.h.f.emit("quota-wait:v1", { ...base, type: "start", sessionId: "s-x", waitId: "w2", window: "5h", resetAt: iso(), wakeAt: iso() });
    assert.equal(s.quota().length, 4);
    // an unknown event or a malformed one writes nothing and throws nothing
    q.emit({ ...base, type: "other", sessionId: "s-x" });
    q.emit(null as never);
    assert.equal(s.quota().length, 4);
    // shutdown unsubscribes
    s.h.f.fire("session_shutdown", {}, s.ctx);
    assert.equal(q.fns.size, 0);
  } finally { reset(); }
});

test("Q-2 read lazily: a registry that appears after the router's session_start is found at before_agent_start", () => {
  reset();
  const q = registry();
  try {
    const s = session(XP, 3);
    assert.equal(s.h.router.quota.view("anthropic").quotaWait, false);
    g.__quotaWait_v1 = q.r; // quota-wait's own session_start ran after the router's
    const notes: string[] = [];
    s.h.f.fire("before_agent_start", {}, { ...s.ctx, ui: { notify: (t: string) => void notes.push(t), setStatus: () => {} } });
    assert.deepEqual([notes, q.fns.size, s.h.router.quota.view("anthropic").quotaWait], [[], 1, true]);
    // and at a view, before any before_agent_start
    reset();
    const t = session(XP, 3), r = registry();
    g.__quotaWait_v1 = r.r;
    assert.equal(t.h.router.quota.view("anthropic").quotaWait, true);
    assert.equal(r.fns.size, 1);
  } finally { reset(); }
});

test("Q-2 absent or version 2: one notice per process (two sessions, one notice), the fallback on", () => {
  for (const present of [undefined, registry(2)]) {
    reset();
    if (present) g.__quotaWait_v1 = present.r;
    try {
      const notes: string[][] = [];
      for (const n of [0, 1]) {
        const s = session(XP, 3);
        notes[n] = [];
        s.h.f.fire("before_agent_start", {}, { ...s.ctx, ui: { notify: (t: string) => void notes[n]!.push(t), setStatus: () => {} } });
        s.h.f.fire("before_agent_start", {}, { ...s.ctx, ui: { notify: (t: string) => void notes[n]!.push(t), setStatus: () => {} } });
        assert.equal(s.h.router.quota.view("anthropic").quotaWait, false);
      }
      assert.equal(notes[0]!.length, 1, JSON.stringify(notes));
      assert.ok(notes[0]![0]!.startsWith("task-router: quota-wait"), notes[0]![0]);
      assert.ok(notes[0]![0]!.includes("the quota fallback is on"), notes[0]![0]);
      assert.ok(notes[0]![0]!.includes("an exhausted window makes a review wait, except one model's weekly window, which drops a standard review of that model a tier; a standard review also drops to a tier on another provider whose window is free)"), notes[0]![0]);
      assert.deepEqual(notes[1], [], "the second session: no notice");
      if (present) assert.deepEqual([present.calls(), present.fns.size], [0, 0], "a version-2 registry is not read");
    } finally { reset(); }
  }
  // a cloud-first session tells nothing (the fallback is local-first's)
  const c = session({}, 3), notes: string[] = [];
  c.h.f.fire("before_agent_start", {}, { ...c.ctx, ui: { notify: (t: string) => void notes.push(t), setStatus: () => {} } });
  assert.deepEqual(notes, []);
  reset();
});

// LF9.T5 (spec Q-3; design §5.6): a child with an active quota wait is not stuck: its breakers count nothing and trip nothing, its
// node's ladder answers `wait` (no hand-off, no stop message to the main; a local-first child has no tripwire alarm: those are the
// legacy local mode's). Another session's wait does not hold it.
test("Q-3 a waiting child: a turn-budget overrun trips nothing, the ladder waits, no message to the main", async () => {
  reset();
  const q = registry();
  g.__quotaWait_v1 = q.r;
  try {
    const s = treeRig(LF, undefined, { apiExt: true, policyApi: 3 });
    provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
    await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } });
    assert.equal((await s.call("split", { summary: "one package", children: [
      { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" }] } as never)).isError, undefined);
    assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
    assert.equal((await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "do the form",
      task: card({ kind: "implement", files: ["lib/form/a.ts"], package: "auth.form" } as never) })).ok, true);
    const settle = async () => { await s.h.router.settled(); for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    const toMain = () => [...s.h.a.sent.filter((m) => m.to === "main").map((m) => m.text),
      ...s.h.f.sent.map((m) => (m.msg as { customType?: string }).customType)];
    const sent0 = toMain().length;
    q.active.push({ ...WAIT, sessionId: "s-p1" }); // p1's turn is held by quota-wait
    for (let i = 0; i < 20; i++) s.h.a.emit({ type: "turn", name: "p1", ts: 0 });
    await settle();
    assert.deepEqual(s.h.lines().filter((l) => l.event === "hint" && l.trip === "turns"), [], "no breaker trip");
    assert.deepEqual(s.h.lines().filter((l) => l.event === "ladder"), []);
    assert.deepEqual((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "red" })).step, "wait");
    assert.deepEqual(s.h.lines().filter((l) => l.event === "ladder"), [], "a wait takes no step");
    assert.deepEqual(toMain().slice(sent0), [], "no message to the main");
    assert.equal(s.h.a.killed.includes("p1"), false);
    // another session's wait (the main's) does not hold p1's node
    q.active.splice(0, 1, { ...WAIT, sessionId: "s-main" });
    for (let i = 0; i < 12; i++) s.h.a.emit({ type: "turn", name: "p1", ts: 0 });
    for (let i = 0; i < 100 && !s.h.lines().some((l) => l.event === "ladder"); i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(s.h.lines().filter((l) => l.event === "hint" && l.trip === "turns").map((l) => [l.taskId, l.count]), [["p1", 12]],
      "the turns of the wait were not counted");
    assert.deepEqual(s.h.lines().filter((l) => l.event === "ladder").map((l) => [l.node, l.reason, l.trip]), [["auth.form", "breaker", "turns"]]);
  } finally { reset(); }
});

// LF9.T7 (spec Q-4 b; S43; D123, D124): without quota-wait the fallback runs at each cloud contact of a local-first session: at
// most `maxCloud` overseer attempts in flight (the rest queue, first come first served), an exhausted unified window holds every review
// until the reading leaves the view, and a model-scoped one drops a standard review a tier (Opus → Sonnet: the reviewer that ran on its
// line, its E3 arm kept; D127, which amends the first rule: any exhausted window dropped it) and holds an elevated one. Each contact the
// rule does not let go writes one `quota` line `kind: fallback` with its `outcome`.
const OPUS_CHOICE = { reviewer: "opus", binding: true, fresh: true, orthogonal: false } as const;
const VERDICT = { verdict: "APPROVE", summary: "fine", findings: [] };
function reviews(s: ReturnType<typeof session>) {
  const run = (cls: "standard" | "elevated", reviewer: "opus" | "sonnet" = "opus") => s.h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work",
    submit: verdictSubmit(), choice: { ...OPUS_CHOICE, reviewer }, line: { class: cls, reviewer }, arms: ["E3=opus"], retryTransient: true });
  const spawns = () => s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-"));
  const submit = (i: number) => void (spawns()[i]!.policy as Placed).childTools![0]!.execute(VERDICT as never);
  const lines = () => s.h.lines().filter((l) => l.event === "review").map((l) => [l.taskId, l.member, l.reviewer, l.outcome, l.arms]);
  return { run, spawns, submit, lines };
}

test("Q-4 three concurrent reviews without quota-wait: the third waits until one ends", async () => {
  reset();
  const s = session(XP, 3), r = reviews(s);
  let queuedAt: number | undefined;
  s.h.hooks.onSleep = () => {
    if (queuedAt === undefined && s.quota().some((l) => l.outcome === "queue")) { queuedAt = r.spawns().length; r.submit(0); }
    else if (queuedAt !== undefined && r.spawns().length === 3) { r.submit(1); r.submit(2); }
  };
  const out = await Promise.all([r.run("standard"), r.run("standard"), r.run("standard")]);
  assert.deepEqual(out.map((o) => o.ok), [true, true, true]);
  assert.equal(queuedAt, 2, "the third attempt spawned only after one ended");
  const third = r.lines().find((l) => l[0] === s.quota()[0]?.taskId);
  assert.ok(third, JSON.stringify([s.quota(), r.lines()]));
  assert.deepEqual(s.quota(), [{ event: "quota", taskId: third[0], sessionId: "s-x", provider: "anthropic", source: "headers", kind: "fallback", outcome: "queue" }]);
  // quota-wait present: no queue
  const q = registry();
  g.__quotaWait_v1 = q.r;
  try {
    const t = session(XP, 3), w = reviews(t);
    let most = 0;
    t.h.hooks.onSleep = () => { most = Math.max(most, w.spawns().length); if (w.spawns().length === 3) for (const i of [0, 1, 2]) w.submit(i); };
    assert.deepEqual((await Promise.all([w.run("standard"), w.run("standard"), w.run("standard")])).map((o) => o.ok), [true, true, true]);
    assert.equal(most, 3);
    assert.deepEqual(t.quota(), []);
  } finally { reset(); }
});

// D127 (amends S43, D113 and LF9.T7's downgrade): Anthropic's 5h window is unified across models, so a lower tier lands on the same
// exhausted window: an exhausted unified window (5h, or the unscoped 7d) makes every review wait for the reading to leave the view,
// the standard one too; only a model-scoped reading (a rejection claiming one model's weekly window) drops a standard review a tier.
test("Q-4 D127 an exhausted unified window: a standard review waits for the reset like an elevated one, on its own reviewer", async () => {
  for (const [which, window, h] of [["5h", "5h", hdr("5h", 1.0)], ["7d", "7d", hdr("7d", 1.0)]] as const) {
    reset();
    const s = session(XP, 3), r = reviews(s);
    s.main(h);
    const t0 = s.h.clock.t, sleeps0 = s.h.sleeps.length;
    s.h.hooks.onSleep = () => { if (r.spawns().length === 1) r.submit(0); };
    const out = await r.run("standard");
    assert.equal(out.ok, true, which);
    assert.equal((r.spawns()[0]!.policy as Placed).model, "anthropic/claude-opus-5-5", `${which}: no lower tier`);
    assert.ok(s.h.clock.t - t0 >= 3_600_000, `${which}: it waited for the reset`);
    assert.ok(s.h.sleeps.slice(sleeps0).includes(60_000), JSON.stringify(s.h.sleeps.slice(sleeps0, sleeps0 + 3)));
    const [line] = r.lines();
    assert.deepEqual(line!.slice(1, 4), ["opus", "opus", "approve"], which);
    assert.ok((line![4] as string[]).includes("E3=opus"), JSON.stringify(line));
    assert.deepEqual(s.quota().filter((l) => l.kind === "fallback"), [{ event: "quota", taskId: line![0], sessionId: "s-x", provider: "anthropic", window,
      source: "headers", kind: "fallback", utilization: 1, outcome: "wait" }], `${which}: one wait line, no downgrade`);
    // the elevated review does the same
    const t1 = s.h.clock.t;
    s.main(hdr(window, 1.0, 7_200_000));
    s.h.hooks.onSleep = () => { if (r.spawns().length === 2) r.submit(1); };
    assert.equal((await r.run("elevated")).ok, true);
    assert.equal((r.spawns()[1]!.policy as Placed).model, "anthropic/claude-opus-5-5");
    assert.ok(s.h.clock.t - t1 >= 3_600_000, `${which}: the elevated one waited too`);
    assert.deepEqual(s.quota().filter((l) => l.kind === "fallback").map((l) => l.outcome), ["wait", "wait"], which);
  }
});

test("Q-4 D127 a model-scoped exhaustion: a standard review on Sonnet, its E3 arm kept; an elevated one waits for the reset", async () => {
  reset();
  const s = session(XP, 3), r = reviews(s);
  s.main(claim("opus"));
  // the reading is the view's scoped one, writes no threshold line, leaves at its reset
  assert.deepEqual([[...s.h.router.quota.view("anthropic").util], [...s.h.router.quota.view("anthropic").scoped]], [[], [["opus", 1]]]);
  assert.deepEqual(s.quota(), [], "a scoped reading writes no threshold line");
  s.h.hooks.onSleep = () => { if (r.spawns().length === 1) r.submit(0); };
  const out = await r.run("standard");
  assert.equal(out.ok, true);
  assert.equal((r.spawns()[0]!.policy as Placed).model, "anthropic/claude-sonnet-5-5");
  const [line] = r.lines();
  assert.deepEqual(line!.slice(1, 4), ["sonnet", "sonnet", "approve"]);
  assert.ok((line![4] as string[]).includes("E3=opus"), JSON.stringify(line));
  assert.deepEqual(out.ok && [out.member, out.model, out.reviewId], ["sonnet", "anthropic/claude-sonnet-5-5", line![0]]);
  assert.deepEqual(s.quota().filter((l) => l.kind === "fallback"), [{ event: "quota", taskId: line![0], sessionId: "s-x", provider: "anthropic", window: "7d",
    source: "headers", kind: "fallback", utilization: 1, outcome: "downgrade" }]);
  // elevated: waits (re-checking every 60 s) until the scoped reading's reset, then runs on Opus
  const t0 = s.h.clock.t, sleeps0 = s.h.sleeps.length;
  s.h.hooks.onSleep = () => { if (r.spawns().length === 2) r.submit(1); };
  assert.equal((await r.run("elevated")).ok, true);
  assert.equal((r.spawns()[1]!.policy as Placed).model, "anthropic/claude-opus-5-5");
  assert.ok(s.h.clock.t - t0 >= 3_600_000, "it waited for the reset");
  assert.ok(s.h.sleeps.slice(sleeps0).includes(60_000));
  assert.deepEqual(s.quota().filter((l) => l.kind === "fallback").at(-1), { event: "quota", taskId: r.lines()[1]![0], sessionId: "s-x", provider: "anthropic",
    window: "7d", source: "headers", kind: "fallback", utilization: 1, outcome: "wait" });
  assert.deepEqual([...s.h.router.quota.view("anthropic").scoped], [], "the reading left the view at its reset");
});

// D127 (the main's refinement): a scoped reading binds the reviewers of its own family: an opus reading drops an opus reviewer, a sonnet or
// haiku reviewer goes with no line; a downgraded tier that is itself exhausted steps further, or waits when none is left.
test("Q-4 D127 a scoped reading applies to its own family's reviewers alone", async () => {
  const MODEL = (r: ReturnType<typeof reviews>, i: number) => (r.spawns()[i]!.policy as Placed).model;
  reset();
  // a sonnet reading, an opus reviewer: no line, runs on Opus
  const a = session(XP, 3), ra = reviews(a);
  a.main(claim("sonnet"));
  a.h.hooks.onSleep = () => { if (ra.spawns().length === 1) ra.submit(0); };
  assert.equal((await ra.run("standard")).ok, true);
  assert.deepEqual([MODEL(ra, 0), a.quota()], ["anthropic/claude-opus-5-5", []], "an opus reviewer under a sonnet reading");
  // an opus reading, a sonnet reviewer: no line, runs on Sonnet; a sonnet reading drops it to Haiku
  const b = session(XP, 3), rb = reviews(b);
  b.main(claim("opus"));
  b.h.hooks.onSleep = () => { if (rb.spawns().length === 1) rb.submit(0); };
  assert.equal((await rb.run("standard", "sonnet")).ok, true);
  assert.deepEqual([MODEL(rb, 0), b.quota()], ["anthropic/claude-sonnet-5-5", []], "a sonnet reviewer under an opus reading");
  const c = session(XP, 3), rc = reviews(c);
  c.main(claim("sonnet"));
  c.h.hooks.onSleep = () => { if (rc.spawns().length === 1) rc.submit(0); };
  const oc = await rc.run("standard", "sonnet");
  assert.deepEqual([oc.ok && oc.member, MODEL(rc, 0), c.quota().map((l) => [l.outcome, l.window, l.utilization])], ["haiku", "anthropic/claude-haiku-5-5", [["downgrade", "7d", 1]]]);
  // opus and sonnet exhausted: an opus reviewer steps down to Haiku, its line names haiku and keeps the arm
  const d = session(XP, 3), rd = reviews(d);
  d.main(claim("opus"));
  d.main(claim("sonnet"));
  d.h.hooks.onSleep = () => { if (rd.spawns().length === 1) rd.submit(0); };
  const od = await rd.run("standard");
  assert.deepEqual([od.ok && od.member, MODEL(rd, 0), rd.lines()[0]!.slice(1, 4)], ["haiku", "anthropic/claude-haiku-5-5", ["haiku", "haiku", "approve"]]);
  assert.deepEqual(d.quota().map((l) => [l.outcome, l.window]), [["downgrade", "7d"]], "one line for the one contact");
  // every tier exhausted: the standard review waits for the reset, then runs on its own reviewer
  const e = session(XP, 3), re = reviews(e);
  for (const f of ["opus", "sonnet", "haiku"]) e.main(claim(f));
  const t0 = e.h.clock.t;
  e.h.hooks.onSleep = () => { if (re.spawns().length === 1) re.submit(0); };
  assert.equal((await re.run("standard")).ok, true);
  assert.deepEqual([MODEL(re, 0), e.h.clock.t - t0 >= 3_600_000, e.quota().map((l) => [l.outcome, l.window])], ["anthropic/claude-opus-5-5", true, [["wait", "7d"]]]);
});

// The gate asks the rule again for the tiers below: the first tier the rule lets go is the one the attempt runs on (`tier`).
test("Q-4 D127 the gate names the tier to run on: the first below the reviewer that the rule lets go", async () => {
  const rule = createQuotaRule({ maxCloud: 2, q5hOpenEnded: 0.8 });
  const OP = "anthropic/claude-opus-5-5", SO = "anthropic/claude-sonnet-5-5", HA = "anthropic/claude-haiku-5-5";
  const enter = async (scoped: [string, number][], models: string[], cls: "standard" | "elevated" = "standard") => {
    const told: { window?: string; utilization?: number; outcome: string }[] = [], m = new Map(scoped);
    const g = createContactGate({ on: () => true, view: () => ({ active: [], util: new Map(), scoped: m, cloudInFlight: 0, quotaWait: false }), rule,
      sleep: async () => void m.clear(), log: (i) => void told.push(i) });
    const adm = await g.enter({ name: "rv", provider: "anthropic", ask: { kind: "review", open: false, cls, t2: false, models }, hold: false, canDrop: models.length > 1 });
    return { decision: adm.decision, tier: (adm as { tier?: number }).tier, told: told.map(({ window, utilization, outcome }) => [window, utilization, outcome]) };
  };
  assert.deepEqual(await enter([["opus", 1]], [OP, SO, HA]), { decision: "downgrade", tier: 1, told: [["7d", 1, "downgrade"]] });
  assert.deepEqual(await enter([["opus", 1.4], ["sonnet", 1]], [OP, SO, HA]), { decision: "downgrade", tier: 2, told: [["7d", 1.4, "downgrade"]] }, "the reviewer's own reading names the line");
  assert.deepEqual(await enter([["sonnet", 1]], [SO, HA]), { decision: "downgrade", tier: 1, told: [["7d", 1, "downgrade"]] });
  assert.deepEqual(await enter([["sonnet", 1]], [OP, SO, HA]), { decision: "go", tier: undefined, told: [] }, "another family's reading");
  // every tier exhausted: a wait (re-checked each 60 s; here the reading leaves at the first), then go on the reviewer itself
  assert.deepEqual(await enter([["opus", 1], ["sonnet", 1], ["haiku", 1]], [OP, SO, HA]), { decision: "go", tier: undefined, told: [["7d", 1, "wait"]] });
  assert.deepEqual(await enter([["opus", 1.2]], [OP, SO, HA], "elevated"), { decision: "go", tier: undefined, told: [["7d", 1.2, "wait"]] });
});

// D127: the `quota` line names the reading that decided: a unified window first (a `wait`), the scoped one (a `downgrade`, or the `wait` of
// an elevated review at a scoped reading alone) as window 7d.
test("Q-4 D127 the gate's quota line names the deciding reading: the unified window before a scoped one", async () => {
  const run = async (util: [QuotaWindow, number][], scoped: [string, number][], first: "wait" | "downgrade") => {
    const told: { window?: string; utilization?: number; outcome: string }[] = [];
    let calls = 0;
    const g = createContactGate({ on: () => true, view: () => ({ active: [], util: new Map(util), scoped: new Map(scoped), cloudInFlight: 0, quotaWait: false }),
      rule: () => (calls++ === 0 ? first : "go"), sleep: async () => {}, log: (i) => void told.push(i) });
    await g.enter({ name: "rv", provider: "anthropic", ask: { kind: "review", open: false, cls: "standard", t2: false }, hold: false, canDrop: true });
    return told.map(({ window, utilization, outcome }) => [window, utilization, outcome]);
  };
  assert.deepEqual(await run([["5h", 0.5], ["7d", 1.1]], [["opus", 1]], "wait"), [["7d", 1.1, "wait"]], "unified first");
  assert.deepEqual(await run([["5h", 1], ["7d", 1.1]], [], "wait"), [["5h", 1, "wait"]]);
  assert.deepEqual(await run([["5h", 0.5]], [["opus", 1.2]], "downgrade"), [["7d", 1.2, "downgrade"]], "a scoped reading alone");
  assert.deepEqual(await run([["5h", 0.5]], [["opus", 1.2]], "wait"), [["7d", 1.2, "wait"]], "an elevated review at a scoped reading");
});

// D124: the hand-off is the open-ended contact: at the 5h window's `q5hOpenEnded` it is denied (unless its card claims a `t2`
// trigger): the ladder's step cannot run and the next one (stop) tells the main. It never counts in flight.
async function climb(t2: string[]) {
  const s = treeRig(LF, undefined, { apiExt: true });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } });
  const form = { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" };
  assert.equal((await s.call("split", { summary: "one package", children: [form] } as never)).isError, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  assert.equal((await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "do the form",
    task: card({ kind: "implement", files: ["lib/form/a.ts"], package: "auth.form", t2 } as never) })).ok, true);
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-corrective-"));
    if (ovs.length <= answered) return;
    void (ovs[answered++]!.policy as Placed).childTools![0]!.execute({ rootCause: "no fixture", card: { ...form, goal: "the form with a fixture" } } as never);
  };
  for (const f of ["f1", "f2"]) await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: f });
  s.h.router.quota.read("main", "anthropic", hdr("5h", 0.85));
  const r = await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f3" });
  const fallback = s.h.lines().filter((l) => l.event === "quota" && l.kind === "fallback").map(({ ts, v, arms, ...l }) => l);
  return { s, r, fallback, handoffs: s.h.a.apiSpawns.filter((x) => /-handoff-/.test(x.args.name)) };
}

test("Q-4 the hand-off at q5h ≥ q5hOpenEnded: denied, the ladder stops; a t2 card's goes", async () => {
  reset();
  const x = await climb([]);
  assert.equal(x.r.step, "stop", x.r.detail);
  assert.deepEqual(x.s.h.lines().filter((l) => l.event === "ladder").slice(-2).map((l) => [l.step, l.outcome]), [["handoff", "error"], ["stop", "done"]]);
  assert.deepEqual(x.handoffs, []);
  assert.equal(x.fallback.length, 1, JSON.stringify(x.fallback));
  assert.match(x.fallback[0]!.taskId, /^form-handoff-/);
  assert.deepEqual({ ...x.fallback[0], taskId: "" }, { event: "quota", taskId: "", sessionId: "s-main", provider: "anthropic", window: "5h",
    source: "headers", kind: "fallback", utilization: 0.85, outcome: "deny" });
  assert.ok(x.s.h.f.sent.some((m) => (m.msg as { customType?: string }).customType === "task-router/ladder"), "the main is told");
  const y = await climb(["interface-change"]);
  assert.equal(y.r.step, "handoff", y.r.detail);
  assert.equal(y.handoffs.length, 1);
  assert.deepEqual(y.fallback, []);
});

// review rv-lf9 M3 (D124): one ordered queue: a freed slot goes to the earliest waiter, with an abort signal or without; an
// arrival while others wait queues behind them; a waiter that an Esc ends leaves its place and holds no slot.
function gate1(rule: (q: { cloudInFlight: number }) => "go" | "queue" = (q) => (q.cloudInFlight >= 1 ? "queue" : "go")) {
  const told: string[] = [], order: string[] = [];
  const g = createContactGate({ on: () => true, view: () => ({ active: [], util: new Map(), scoped: new Map(), cloudInFlight: 0, quotaWait: false }), rule, sleep: async () => {},
    log: (i) => void told.push(`${i.name} ${i.outcome}`) });
  const ask = { kind: "review", open: false, cls: "standard", t2: false } as const;
  const enter = (name: string, signal?: AbortSignal, hold = true) => g.enter({ name, provider: "anthropic", ask, hold, canDrop: false, ...(signal && { signal }) })
    .then((x) => { order.push(`${name} ${x.decision}`); return x; });
  return { g, told, order, enter };
}
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

test("Q-4 the queue is first come, first served: mixed signals, a late arrival behind, an Esc leaves its place (rv-lf9 M3)", async () => {
  const x = gate1();
  const h = await x.enter("h");
  const a = x.enter("a", new AbortController().signal), b = x.enter("b");
  const esc = new AbortController(), c = x.enter("c", esc.signal), e = x.enter("e");
  await flush();
  assert.deepEqual(x.order, ["h go"]);
  h.leave();
  const late = x.enter("late"); // arrives while the slot is handed on: behind the queue
  await flush();
  assert.deepEqual(x.order, ["h go", "a go"]);
  esc.abort();
  await flush();
  assert.deepEqual(x.order, ["h go", "a go", "c aborted"]);
  (await a).leave();
  await flush();
  assert.deepEqual(x.order, ["h go", "a go", "c aborted", "b go"]);
  (await b).leave();
  await flush();
  (await e).leave();
  await flush();
  (await late).leave();
  assert.deepEqual(x.order, ["h go", "a go", "c aborted", "b go", "e go", "late go"]);
  assert.equal(x.g.inFlight(), 0);
  assert.deepEqual(x.told, ["a queue", "b queue", "c queue", "e queue", "late queue"]);
  void c;
});

// review rv-lf9 m2: `session_shutdown` ends the subscription for good: a later view, wait list or detect (a gate re-check, a queued
// spot-check, a T8 poll) does not subscribe again (the ended instance would log every event beside the next session's router);
// a waiter for the next `end` is released. The next session start subscribes again.
test("Q-2 shutdown is final until the next session start (rv-lf9 m2)", async () => {
  reset();
  const q = registry();
  g.__quotaWait_v1 = q.r;
  try {
    const s = session(XP, 3);
    assert.equal(q.fns.size, 1);
    let ended = false;
    void s.h.router.quota.nextEnd().then(() => { ended = true; });
    s.h.f.fire("session_shutdown", {}, s.ctx);
    await flush();
    assert.equal(ended, true, "the waiter for the next end is released");
    s.h.router.quota.view("anthropic");
    s.h.router.quota.waits();
    s.h.router.quota.detect();
    s.h.router.quota.waiting("s-k2");
    assert.equal(q.fns.size, 0, "nothing subscribes after the shutdown");
    q.emit({ ...base, type: "skip", sessionId: "s-x", reason: "no-reset" });
    assert.deepEqual(s.quota(), []);
    s.h.f.fire("session_start", { reason: "new" }, s.ctx);
    assert.equal(q.fns.size, 1, "the next session start subscribes again");
  } finally { reset(); }
});

// review rv-lf9 m3: a child session that loads the router never subscribes to quota-wait (the main's instance logs every session's
// events; a child's would log them again, its own as "main").
test("Q-2 a child session that loads the router does not subscribe (rv-lf9 m3)", () => {
  reset();
  const q = registry();
  g.__quotaWait_v1 = q.r;
  try {
    const h = harness({ apiExt: true, policyApi: 3,
      extra: { settings: parseSettings({ experiments: { cloudOnlyShare: 0 }, ...XP }, "0.4.0").settings, argv: ["--model"] } as never });
    h.a.agents.push({ name: "c1", parent: "main", sessionId: "s-c1", model: "m", thinkingLevel: undefined, state: "running" } as never);
    const ctx = { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, model: { provider: "anthropic", id: "claude-opus-5-5" },
      sessionManager: { getSessionId: () => "s-c1", getBranch: () => [] } };
    h.f.fire("session_start", { reason: "startup" }, ctx);
    h.f.fire("before_agent_start", {}, ctx);
    h.router.quota.view("anthropic");
    h.router.quota.waits();
    assert.equal(q.fns.size, 0);
  } finally { reset(); }
});

// review rv-lf9 m4: one provider key for the readings, the waits and the gate: pi's provider id, the model's prefix (a member's own
// `provider`, a failover group, is no quota key).
test("Q-4 the gate keys a member by its model's provider, not its failover group (rv-lf9 m4)", async () => {
  reset();
  const s = session({ ...XP, models: { opus: { provider: "team" } } }, 3), r = reviews(s);
  s.main(claim("opus")); // D127: only a model-scoped exhaustion drops a tier
  s.h.hooks.onSleep = () => { if (r.spawns().length === 1) r.submit(0); };
  const out = await r.run("standard");
  assert.deepEqual(out.ok && out.member, "sonnet");
  assert.deepEqual(s.quota().filter((l) => l.kind === "fallback").map((l) => [l.provider, l.outcome]), [["anthropic", "downgrade"]]);
});

// review rv-lf9 m5: an Esc while a review attempt waits in the fallback's queue ends the run `aborted` and still writes the attempt's
// `review` line (`error`, as an aborted attempt's), so its `fallback` line joins one; the attempt never spawned.
test("Q-4 an Esc while queued: the fallback line joins the attempt's review line (rv-lf9 m5)", async () => {
  reset();
  const s = session({ ...XP, localFirst: { ...XP.localFirst, quotaFallback: { maxCloud: 1 } } }, 3), r = reviews(s);
  const esc = new AbortController();
  let second: Promise<unknown> | undefined;
  s.h.hooks.onSleep = () => {
    if (second === undefined && r.spawns().length === 1) {
      second = s.h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work", submit: verdictSubmit(), choice: OPUS_CHOICE,
        line: { class: "standard", reviewer: "opus" }, retryTransient: true, signal: esc.signal });
    } else if (second !== undefined && !esc.signal.aborted && s.quota().length === 1) { esc.abort(); r.submit(0); }
  };
  const first = await r.run("standard");
  assert.equal(first.ok, true);
  assert.deepEqual(await second, { ok: false, outcome: "aborted" });
  assert.equal(r.spawns().length, 1, "the queued attempt never spawned");
  const [queued] = s.quota();
  assert.equal(queued!.outcome, "queue");
  const joined = s.h.lines().filter((l) => l.event === "review" && l.taskId === queued!.taskId).map((l) => [l.member, l.outcome, l.attempt]);
  assert.deepEqual(joined, [["opus", "error", 1]]);
});

// review rv-lf9 m7: the slot of an attempt that throws is freed (the next contact goes without a queue line); a hand-off (D124:
// `hold: false`) never counts in flight.
test("Q-4 a throwing attempt frees its slot; the hand-off never counts in flight (rv-lf9 m7)", async () => {
  reset();
  const s = session({ ...XP, localFirst: { ...XP.localFirst, quotaFallback: { maxCloud: 1 } } }, 3), r = reviews(s);
  await assert.rejects(s.h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work", submit: verdictSubmit(), choice: OPUS_CHOICE,
    line: { class: "standard", reviewer: "opus" }, retryTransient: true, onAttempt: () => { throw new Error("boom"); } }), /boom/);
  s.h.hooks.onSleep = () => { if (r.spawns().length === 1) r.submit(0); };
  assert.equal((await r.run("standard")).ok, true);
  assert.deepEqual(s.quota(), [], "no queue: the thrown attempt's slot was freed");
  const x = gate1();
  assert.equal((await x.enter("handoff", undefined, false)).decision, "go");
  assert.equal(x.g.inFlight(), 0);
  const a = await x.enter("a");
  assert.deepEqual([a.decision, x.g.inFlight(), x.told], ["go", 1, []]);
});

// D128 (amends D127): each reviewer tier is bound by its own provider's view: an exhausted Anthropic window drops a standard review to a
// tier on another provider that is free; an elevated one waits; every tier's provider exhausted: wait. The `quota` line names the first tier's reading.
test("Q-4 D128 a mixed-provider chain: a standard review drops to a free tier on another provider; an elevated one waits", async () => {
  const rule = createQuotaRule({ maxCloud: 2, q5hOpenEnded: 0.8 });
  const OP = "anthropic/claude-opus-5-5", SO = "anthropic/claude-sonnet-5-5", OA = "openai/gpt-5-mini", HA = "anthropic/claude-haiku-5-5";
  type V = { util?: [QuotaWindow, number][]; scoped?: [string, number][] };
  const enter = async (by: Record<string, V>, models: string[], cls: "standard" | "elevated" = "standard") => {
    const told: { window?: string; utilization?: number; outcome: string }[] = [];
    const g = createContactGate({ on: () => true, rule, sleep: async () => void (Object.keys(by).forEach((k) => delete by[k])),
      view: (p) => ({ active: [], util: new Map(by[p]?.util ?? []), scoped: new Map(by[p]?.scoped ?? []), cloudInFlight: 0, quotaWait: false }),
      log: (i) => void told.push(i) });
    const adm = await g.enter({ name: "rv", provider: "anthropic", ask: { kind: "review", open: false, cls, t2: false, models }, hold: false, canDrop: models.length > 1 });
    return { decision: adm.decision, tier: (adm as { tier?: number }).tier, told: told.map(({ window, utilization, outcome }) => [window, utilization, outcome]) };
  };
  // (1) the first provider's 5h window exhausted, the tier below on openai free: downgrade to it; the line names the 5h window
  assert.deepEqual(await enter({ anthropic: { util: [["5h", 1]] } }, [OP, OA, HA]), { decision: "downgrade", tier: 1, told: [["5h", 1, "downgrade"]] });
  // (2) the same, elevated: waits for the reset (the sleep clears the view), then goes on its own reviewer
  assert.deepEqual(await enter({ anthropic: { util: [["5h", 1]] } }, [OP, OA, HA], "elevated"), { decision: "go", tier: undefined, told: [["5h", 1, "wait"]] });
  // (3) every tier's provider exhausted: the standard one waits too
  assert.deepEqual(await enter({ anthropic: { util: [["5h", 1]] }, openai: { util: [["7d", 1]] } }, [OP, OA, HA]),
    { decision: "go", tier: undefined, told: [["5h", 1, "wait"]] });
  // (4) the same-provider chain is D127's: the unified window binds every tier, a standard review waits
  assert.deepEqual(await enter({ anthropic: { util: [["5h", 1]] } }, [OP, HA]), { decision: "go", tier: undefined, told: [["5h", 1, "wait"]] });
  // (5) two steps: Sonnet (Anthropic, exhausted too) is passed, the OpenAI tier below it lands: tier 2
  assert.deepEqual(await enter({ anthropic: { util: [["5h", 1]] } }, [OP, SO, OA]), { decision: "downgrade", tier: 2, told: [["5h", 1, "downgrade"]] });
});

// D128 at the shell (the wiring of `peers`, shell.ts): a standard review whose reviewer (Opus) is bound by an Anthropic 5h rejection drops
// to the tier below, Sonnet's member, which runs on OpenAI and is free; an elevated one waits for the reset (on its own reviewer).
test("Q-4 D128 the shell: an Anthropic 5h rejection drops a standard review to an OpenAI tier; an elevated one waits", async () => {
  const OAI = "openai/gpt-5-mini";
  reset();
  const s = session({ ...XP, models: { sonnet: { model: OAI } } }, 3), r = reviews(s);
  s.main(hdr("5h", 1.0));
  s.h.hooks.onSleep = () => { if (r.spawns().length === 1) r.submit(0); };
  assert.equal((await r.run("standard")).ok, true);
  assert.deepEqual([(r.spawns()[0]!.policy as Placed).model, r.lines().map((l) => l.slice(1, 4))], [OAI, [["sonnet", "sonnet", "approve"]]], "the OpenAI tier ran");
  assert.deepEqual(s.quota().filter((l) => l.kind === "fallback"), [{ event: "quota", taskId: r.lines()[0]![0], sessionId: "s-x", provider: "anthropic",
    window: "5h", source: "headers", kind: "fallback", utilization: 1, outcome: "downgrade" }]);
  const e = session({ ...XP, models: { sonnet: { model: OAI } } }, 3), re = reviews(e);
  e.main(hdr("5h", 1.0));
  const t0 = e.h.clock.t;
  e.h.hooks.onSleep = () => { if (re.spawns().length === 1) re.submit(0); };
  assert.equal((await re.run("elevated")).ok, true);
  assert.deepEqual([(re.spawns()[0]!.policy as Placed).model, e.h.clock.t - t0 >= 3_600_000], ["anthropic/claude-opus-5-5", true], "it waited for the reset");
  assert.deepEqual(e.quota().filter((l) => l.kind === "fallback").map((l) => [l.provider, l.window, l.outcome]), [["anthropic", "5h", "wait"]]);
});

// r081 item 3 (rv-r3 L1): a rejection that names its window (`five_hour`) but carries no utilization binds the fallback rule through the
// derived reading (1 until the unified reset, else retry-after), and writes one threshold line; a retry-after alone (a per-minute limit)
// derives none.
test("Q-1 r081 a claim-only rejection derives its window's reading; a retry-after alone none", () => {
  const s = session(XP, 3);
  s.main({ [`${H}status`]: "rejected", "retry-after": "30" });
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], []);
  assert.deepEqual(s.quota(), []);
  s.main({ [`${H}status`]: "rejected", [`${H}representative-claim`]: "five_hour", "retry-after": "3600" });
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["5h", 1]]);
  assert.deepEqual(s.quota(), [{ event: "quota", taskId: "main", provider: "anthropic", window: "5h", source: "headers", kind: "threshold", utilization: 1,
    resetAt: iso(), sessionId: "s-x" }]);
});
