// Local-first plan LF9.T3 (spec Q-1 b; design §5.6; plan S43, D73, D122): the router reads the rate-limit headers of the main's
// `after_provider_response` and of each child's API 3 `afterResponse` (the child's provider from the model its placement runs, review
// rv-lfb3 M3) into one state per provider and window; a reading crossing `quotaFallback.q5hOpenEnded` upward writes one `quota` line
// `kind: "threshold"`; a reading leaves the view at its `resetAt` (S43: a stale 1.0 never keeps "exhausted").
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PolicyResult } from "../core/api.ts";
import { parseSettings } from "../core/settings.ts";
import { accepted, card, harness, provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

type Placed = Extract<PolicyResult, { model: string }>;
const XP = { profile: "local-first", localFirst: { experimental: true } } as const;
const H = "anthropic-ratelimit-unified-";
/** The headers of one response: a window's utilization and its reset `resetIn` ms from the harness' clock start. */
const T0 = Date.UTC(2026, 9, 2, 12, 0, 0);
const hdr = (window: "5h" | "7d", u: number, resetIn = 3_600_000): Record<string, string> =>
  ({ [`${H}${window}-utilization`]: String(u), [`${H}${window}-reset`]: String((T0 + resetIn) / 1000) });
const iso = (resetIn = 3_600_000) => new Date(T0 + resetIn).toISOString();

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
