// Local-first plan LF10.T3 (spec LOC-6 a; design §5.7; plan S44, D69): the local queue, pure. One session holds the local
// stream; others wait in FIFO order; the holder keeps the stream while it requests again within `affinitySec` of its last
// request's end; a kill (or error) of the holder hands over at once. A fake clock drives it. LF10.T5, T6 (LOC-6 b, c, XR-3): the
// shell's holds (`core/local/holds.ts`) for the main and for the hooked children and qwen reviews.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_LQUEUE, type LQueue, type LQueueEvent, lqueueStep } from "../core/local/lqueue.ts";
import { seeded } from "./rand.ts";
import type { PolicyResult } from "../core/api.ts";
import { parseSettings } from "../core/settings.ts";
import { accepted, card, harness } from "./harness.ts";
import { createHolds } from "../core/local/holds.ts";
import { MAX_TIMER_MS } from "../core/local/settings.ts";

const AFF = 10_000;
/** Runs events at times; returns every grant and the final queue. */
const run = (evs: readonly [number, LQueueEvent][]) => {
  let q: LQueue = EMPTY_LQUEUE;
  const grants: [number, string, number][] = [], timers: number[] = [];
  for (const [t, e] of evs) {
    const s = lqueueStep(q, e, t, AFF);
    q = s.queue;
    for (const g of s.granted) grants.push([t, g.sid, g.waitedMs]);
    if (s.timer !== undefined) timers.push(s.timer);
  }
  return { q, grants, timers };
};
const acq = (sid: string): LQueueEvent => ({ type: "acquire", sid });
const end = (sid: string): LQueueEvent => ({ type: "end", sid });
const kill = (sid: string): LQueueEvent => ({ type: "kill", sid });
const TIMER: LQueueEvent = { type: "timer" };

test("LOC-6 a free stream is granted at once; a second session waits until the holder's affinity ends", () => {
  const r = run([[0, acq("main")], [5, acq("c1")], [100, end("main")], [100 + AFF, TIMER]]);
  assert.deepEqual(r.grants, [[0, "main", 0], [100 + AFF, "c1", 100 + AFF - 5]]);
  assert.deepEqual(r.timers, [100 + AFF]);
  assert.deepEqual(r.q, { holder: { sid: "c1", since: 100 + AFF }, waiters: [] });
});

test("LOC-6 the holder's re-acquire within affinitySec keeps the stream; at the deadline it is handed over", () => {
  const keep = run([[0, acq("main")], [1, acq("c1")], [10, end("main")], [10 + AFF - 1, acq("main")], [10 + AFF, TIMER]]);
  assert.deepEqual(keep.grants, [[0, "main", 0], [10 + AFF - 1, "main", 0]]);
  assert.equal(keep.q.holder?.sid, "main");
  const late = run([[0, acq("main")], [1, acq("c1")], [10, end("main")], [10 + AFF, acq("main")]]);
  // the deadline passed (its timer not yet run): the waiter is first, the late holder queues behind it
  assert.deepEqual(late.grants, [[0, "main", 0], [10 + AFF, "c1", 10 + AFF - 1]]);
  assert.deepEqual(late.q.waiters, [{ sid: "main", since: 10 + AFF }]);
});

test("LOC-6 the holder's acquire with a request in flight is granted at once (S44; a missed end never stalls it)", () => {
  const r = run([[0, acq("a")], [1, acq("b")], [5, acq("a")]]);
  assert.deepEqual(r.grants, [[0, "a", 0], [5, "a", 0]]);
  assert.deepEqual(r.q, { holder: { sid: "a", since: 0 }, waiters: [{ sid: "b", since: 1 }] });
  // the re-acquire clears an idle holder's lastEnd: its affinity starts again at its next end
  const idle = run([[0, acq("a")], [1, acq("b")], [2, end("a")], [3, acq("a")], [3 + AFF, TIMER]]);
  assert.deepEqual(idle.grants, [[0, "a", 0], [3, "a", 0]]);
  assert.equal(idle.q.holder?.sid, "a");
});

test("LOC-6 FIFO hand-over", () => {
  const r = run([[0, acq("a")], [1, acq("b")], [2, acq("c")], [3, acq("b")], [4, end("a")], [4 + AFF, TIMER], [5 + AFF, end("b")], [5 + 2 * AFF, TIMER]]);
  assert.deepEqual(r.grants.map((g) => g[1]), ["a", "b", "c"]);
  assert.deepEqual(r.grants.map((g) => g[2]), [0, 4 + AFF - 1, 5 + 2 * AFF - 2]);
});

test("LOC-6 kill: the holder hands over at once (no affinity); a waiter leaves the queue", () => {
  const holder = run([[0, acq("a")], [1, acq("b")], [2, acq("c")], [3, kill("a")]]);
  assert.deepEqual(holder.grants, [[0, "a", 0], [3, "b", 2]]);
  const idle = run([[0, acq("a")], [1, acq("b")], [2, end("a")], [3, kill("a")]]);
  assert.deepEqual(idle.grants, [[0, "a", 0], [3, "b", 2]]);
  const waiter = run([[0, acq("a")], [1, acq("b")], [2, acq("c")], [3, kill("b")], [4, end("a")], [4 + AFF, TIMER]]);
  assert.deepEqual(waiter.grants, [[0, "a", 0], [4 + AFF, "c", 4 + AFF - 2]]);
  // a waiter killed after the holder's deadline passed (its timer not yet run) is never granted: the next one is
  const late = run([[0, acq("a")], [1, acq("b")], [2, acq("c")], [3, end("a")], [5 + AFF, kill("b")]]);
  assert.deepEqual(late.grants, [[0, "a", 0], [5 + AFF, "c", 3 + AFF]]);
  // the last holder killed, nobody waiting: the stream is free
  assert.deepEqual(run([[0, acq("a")], [1, kill("a")]]).q, EMPTY_LQUEUE);
  // an idle holder's affinity ending with nobody waiting frees the stream
  assert.deepEqual(run([[0, acq("a")], [1, end("a")], [1 + AFF, TIMER]]).q, EMPTY_LQUEUE);
});

test("LOC-6 ignored events: an end or kill of a stranger, a waiter's second acquire, an early timer", () => {
  const r = run([[0, acq("a")], [1, acq("b")], [2, acq("b")], [3, end("x")], [4, kill("x")], [5, end("b")], [6, TIMER]]);
  assert.deepEqual(r.grants, [[0, "a", 0]]);
  assert.deepEqual(r.q, { holder: { sid: "a", since: 0 }, waiters: [{ sid: "b", since: 1 }] });
});

test("LOC-6 the step is pure: the queue given is never changed", () => {
  const q = run([[0, acq("a")], [1, acq("b")]]).q, copy = structuredClone(q);
  lqueueStep(q, end("a"), 2, AFF);
  lqueueStep(q, kill("a"), 2, AFF);
  lqueueStep(q, acq("c"), 2, AFF);
  assert.deepEqual(q, copy);
});

const SIDS = ["main", "c1", "c2", "r1"];

test("LOC-6 property over random interleavings: never two holders, FIFO, the affinity is the holder's only", () => {
  const rnd = seeded(10301);
  for (let runNo = 0; runNo < 400; runNo++) {
    let q: LQueue = EMPTY_LQUEUE, now = 0, deadline: number | undefined;
    // the sessions' view: requesting (granted, not ended), waiting (in acquire order), idle; the last holder's end
    const requesting = new Set<string>(), waiting: string[] = [];
    let last: { sid: string; end?: number } | undefined;
    const log: string[] = [];
    for (let i = 0; i < 80; i++) {
      const sid = SIDS[rnd(SIDS.length)]!, roll = rnd(10);
      let e: LQueueEvent;
      if (roll < 2 && deadline !== undefined) { now = Math.max(now, deadline); e = TIMER; }
      else {
        now += [0, 1, 50, AFF / 2, AFF][rnd(5)]!;
        if (roll < 6) { if (waiting.includes(sid) || (requesting.has(sid) && rnd(3) > 0)) continue; e = acq(sid); }
        else if (roll < 9) { const r = [...requesting][0]; if (!r) continue; e = end(r); }
        else e = kill(sid);
      }
      log.push(`${now} ${JSON.stringify(e)}`);
      const ctx = () => log.join("\n");
      const before = last, wasRequesting = e.type === "acquire" && requesting.has(e.sid);
      const s = lqueueStep(q, e, now, AFF);
      q = s.queue;
      if (s.timer !== undefined) deadline = s.timer;
      // the sessions' side of the event
      if (e.type === "acquire") waiting.push(e.sid);
      if (e.type === "end") { requesting.delete(e.sid); if (last?.sid === e.sid) last = { sid: e.sid, end: now }; }
      if (e.type === "kill") { requesting.delete(e.sid); waiting.splice(waiting.indexOf(e.sid) >>> 0, waiting.includes(e.sid) ? 1 : 0); if (last?.sid === e.sid) last = undefined; }
      for (const g of s.granted) {
        if (g.sid !== before?.sid) {
          // FIFO: a stranger is granted only as the first waiter
          assert.equal(g.sid, waiting[0], `FIFO\n${ctx()}`);
          // the previous holder's stream ended: no request in flight, and its affinity over (or it was killed)
          assert.equal(requesting.size, 0, `two holders\n${ctx()}`);
          if (last?.end !== undefined) assert.ok(now >= last.end + AFF, `affinity extended to ${g.sid}\n${ctx()}`);
        }
        assert.equal(g.waitedMs >= 0, true);
        const at = waiting.indexOf(g.sid);
        if (at >= 0) waiting.splice(at, 1);
        requesting.add(g.sid);
        last = { sid: g.sid };
      }
      // never two requests in flight; the one in flight is the queue's holder; the queue's waiters are the waiting sessions
      assert.ok(requesting.size <= 1, `two holders\n${ctx()}`);
      for (const r of requesting) assert.equal(q.holder?.sid, r, ctx());
      assert.deepEqual(q.waiters.map((w) => w.sid), waiting, ctx());
      // the holder re-acquiring within its affinity is granted at once
      if (e.type === "acquire" && before?.sid === e.sid && before.end !== undefined && now < before.end + AFF) {
        assert.deepEqual(s.granted.map((g) => g.sid), [e.sid], ctx());
      }
      // the holder's acquire with a request in flight (a missed end) is granted at once, never queued (S44)
      if (wasRequesting && e.type === "acquire") assert.deepEqual([s.granted, q.holder?.sid], [[{ sid: e.sid, waitedMs: 0 }], e.sid], `re-acquire in flight\n${ctx()}`);
    }
  }
});

// LF10.T6 (LOC-6 c, XR-3; plan S51, D69, D114): local children and the router's qwen reviews in the queue, through the API 3
// `beforeRequest` a local placement gets. A request waits while another session holds the stream; its `usage` (the same
// `requestId`) ends it and starts the holder's affinity (the harness' sleep runs the affinity at once, on its clock); a kill,
// pause or error of the holder hands over at once; a waiter whose signal aborts leaves the queue (`aborted`), or ends with the
// actor's hook timeout (`timeout`) and proceeds. Each wait: one `lqueue` line.
type Placed = Extract<PolicyResult, { model: string }>;
const QWEN = "llama/qwen3.8";
const SONNET = "anthropic/claude-sonnet-5";
function session(raw: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const h = harness({ apiExt: true, policyApi: 3, extra: { settings: parseSettings({ experiments: { cloudOnlyShare: 0 }, profile: "local-first",
    localFirst: { experimental: true }, models: { "qwen-local": { slots: 4 } }, ...raw }, "0.4.0").settings, argv: ["--model"], ...extra } as never });
  const c = { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } };
  h.f.fire("session_start", { reason: "startup" }, c);
  const scout = async (name: string) => accepted(await h.a.spawn({ name, task: card({ kind: "scout" }) } as never)) as Placed;
  const ticket = async (name: string) => {
    const id = h.router.tickets.issue({ role: "merge", reviewId: "rv", member: "qwen-local", model: QWEN, effort: "high", cwd: "/work", childTools: [] });
    return accepted(await h.a.spawn({ name, task: { ticket: id } } as never)) as Placed;
  };
  const lq = () => h.lines().filter((l) => l.event === "lqueue").map(({ v: _v, ts: _t, event: _e, arms: _a, ...l }) => l);
  return { h, c, scout, ticket, lq };
}
const tick = () => new Promise((r) => setImmediate(r));
const line = (taskId: string, waiter: string, holder: string, waitedMs: number, outcome: string) =>
  ({ taskId, waiter, holder, waitedMs, outcome, sessionId: "s-x" });

test("LOC-6 c two local children are serialised; the usage of the same requestId ends a request; a cloud model passes", async () => {
  const s = session();
  const p1 = await s.scout("c1"), p2 = await s.scout("c2");
  assert.deepEqual([p1.model, p2.model], [QWEN, QWEN]);
  assert.deepEqual(await s.h.a.request("c1", p1, { n: 1 }), { name: "c1", requestId: "r1", outcome: "sent", payload: { n: 1 } }, "a free stream");
  const r2 = s.h.a.request("c2", p2, { n: 2 });
  await tick();
  assert.deepEqual(s.h.a.held(), ["r2"], "c2 waits while c1 holds");
  // D114's limit (review rv-lf7 I1): the hook decides per request from `info.model`: a hooked child retuned to the cloud passes at once
  assert.deepEqual(await s.h.a.request("c1", p1, { n: 3 }, { model: SONNET }), { name: "c1", requestId: "r3", outcome: "sent", payload: { n: 3 } });
  s.h.a.usage("c1", "r3");
  s.h.a.usage("c1", "r9");
  await tick();
  assert.deepEqual(s.h.a.held(), ["r2"], "another requestId's usage ends nothing");
  s.h.clock.t += 2000;
  s.h.a.usage("c1", "r1");
  assert.deepEqual(await r2, { name: "c2", requestId: "r2", outcome: "sent", payload: { n: 2 } });
  assert.deepEqual(s.lq(), [line("c2", "child", "child", 12_000, "granted")], "the wait: 2 s, then c1's affinity (10 s)");
  // the queue off: no wait
  const off = session({ localFirst: { experimental: true, localQueue: { enabled: false } } });
  const q1 = await off.scout("c1"), q2 = await off.scout("c2");
  await off.h.a.request("c1", q1, {});
  assert.equal((await off.h.a.request("c2", q2, {})).outcome, "sent");
  assert.deepEqual(off.lq(), []);
});

test("XR-3 a qwen review waits behind a child; an aborted waiter leaves; the holder's kill or pause hands over at once", async () => {
  const s = session();
  const p1 = await s.scout("c1"), p2 = await s.scout("c2"), pr = await s.ticket("rv-merge");
  assert.equal(pr.model, QWEN);
  await s.h.a.request("c1", p1, {});
  const w2 = s.h.a.request("c2", p2, {}), wr = s.h.a.request("rv-merge", pr, {});
  await tick();
  assert.deepEqual(s.h.a.held(), ["r2", "r3"]);
  s.h.clock.t += 1500;
  s.h.a.abort("r2"); // S51: Esc, kill, pause, shutdown of c2
  assert.equal((await w2).outcome, "aborted");
  s.h.clock.t += 500;
  s.h.a.emit({ type: "kill", name: "c1", ts: 0 });
  await tick();
  assert.deepEqual(s.h.a.held(), [], "the next waiter is granted at once");
  assert.deepEqual(await wr, { name: "rv-merge", requestId: "r3", outcome: "sent", payload: {} }, "granted at once, no affinity");
  assert.deepEqual(s.lq(), [line("c2", "child", "child", 1500, "aborted"), line("rv-merge", "review", "child", 2000, "granted")]);
  // a paused holder hands over at once too
  const w4 = s.h.a.request("c2", p2, {});
  await tick();
  assert.deepEqual(s.h.a.held(), ["r4"], "c2 waits behind the review");
  s.h.a.emit({ type: "pause", names: ["rv-merge"], ts: 0 });
  assert.equal((await w4).outcome, "sent");
  assert.deepEqual(s.lq().at(-1), line("c2", "child", "review", 0, "granted"));
});

test("XR-3 a hold past hookTimeoutMs ends with timeout and the request proceeds", async () => {
  const s = session();
  const p1 = await s.scout("c1"), p2 = await s.scout("c2");
  await s.h.a.request("c1", p1, {});
  s.h.a.control.hookTimeoutMs = 30;
  const w2 = s.h.a.request("c2", p2, { n: 2 });
  await tick();
  s.h.clock.t += 600_000;
  assert.deepEqual(await w2, { name: "c2", requestId: "r2", outcome: "timeout", payload: { n: 2 } });
  assert.deepEqual(s.lq(), [line("c2", "child", "child", 600_000, "timeout")]);
  // it left the queue: c1's end frees the stream, and c2's next request is granted at once
  s.h.a.control.hookTimeoutMs = undefined;
  s.h.a.usage("c1", "r1");
  await tick();
  assert.equal((await s.h.a.request("c2", p2, {})).outcome, "sent");
  assert.equal(s.lq().length, 1);
});

// LF10.T5 (LOC-6 b, X45; plan S51): the main on a local model waits in pi's `before_provider_request` (pi awaits it) while another
// session holds the stream; its assistant `message_end` ends its request. `ctx.signal` aborted (Esc) → it leaves, `aborted`;
// `mainHoldSec` bounds its wait, with a signal or without (D115), then `timeout` and the request proceeds. A cloud main never waits. Here
// the timers are manual: the shell's sleep resolves when the test moves the clock past its time (`early` ms before it: node's timers
// run on a monotonic clock and may wake before `Date.now()` reaches their time, rv-lf10 M1).
function manual(early = 0, raw: Record<string, unknown> = {}) {
  const due: { at: number; r: () => void }[] = [];
  let s!: ReturnType<typeof session>;
  const sleep = (ms: number) => new Promise<void>((r) => void due.push({ at: s.h.clock.t + ms - early, r }));
  const advance = async (ms: number) => {
    s.h.clock.t += ms;
    for (const d of due.filter((x) => x.at <= s.h.clock.t)) { due.splice(due.indexOf(d), 1); d.r(); }
    await tick();
  };
  s = session(raw, { sleep });
  return { ...s, advance };
}
const mainCtx = (model: string, signal?: AbortSignal) => {
  const [provider, ...id] = model.split("/");
  return { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, sessionManager: { getSessionId: () => "s-x" },
    model: { provider, id: id.join("/") }, ...(signal ? { signal } : {}) };
};
/** The main's request: the handlers' results (pi awaits each), and whether they all settled. */
const mainRequest = (s: ReturnType<typeof session>, ctx: unknown) => {
  const rs = s.h.f.fire("before_provider_request", { type: "before_provider_request", payload: { m: 1 } }, ctx);
  const st = { done: false, results: [] as unknown[] };
  void Promise.all(rs).then((x) => { st.done = true; st.results = x; });
  return st;
};
const OPUS = "anthropic/claude-opus-5-5";

test("LOC-6 b the main on a local model waits behind a child until its end and the affinity", async () => {
  const s = manual();
  assert.ok(s.h.f.hookNames().includes("before_provider_request"), "a local-first session registers the main's hold");
  const p1 = await s.scout("c1");
  await s.h.a.request("c1", p1, {});
  // a cloud main never waits
  const cloud = mainRequest(s, mainCtx(OPUS, new AbortController().signal));
  await tick();
  assert.ok(cloud.done, "the cloud main passes");
  assert.ok(cloud.results.every((x) => x === undefined), "the payload unchanged");
  const m = mainRequest(s, mainCtx(QWEN, new AbortController().signal));
  await s.advance(3000);
  assert.equal(m.done, false, "the main waits while c1 holds");
  s.h.a.usage("c1", "r1");
  await s.advance(9999);
  assert.equal(m.done, false, "c1 keeps the stream within its affinity");
  await s.advance(1);
  assert.ok(m.done, "granted at the affinity's end");
  assert.ok(m.results.every((x) => x === undefined), "the payload unchanged");
  assert.deepEqual(s.lq(), [line("main", "main", "child", 13_000, "granted")]);
  // the main holds: c1 waits until the main's assistant message ends its request and the affinity passes
  const w = s.h.a.request("c1", p1, {});
  await tick();
  assert.deepEqual(s.h.a.held(), ["r2"]);
  s.h.f.fire("message_end", { message: { role: "user" } }, mainCtx(QWEN));
  await s.advance(20_000);
  assert.deepEqual(s.h.a.held(), ["r2"], "a user message ends nothing");
  s.h.f.fire("message_end", { message: { role: "assistant" } }, mainCtx(QWEN));
  await s.advance(10_000);
  assert.equal((await w).outcome, "sent");
  assert.deepEqual(s.lq().at(-1), line("c1", "child", "main", 30_000, "granted"));
});

test("LOC-6 b Esc while the main waits: it leaves (aborted); without a signal mainHoldSec bounds it (timeout)", async () => {
  const s = manual();
  const p1 = await s.scout("c1");
  await s.h.a.request("c1", p1, {});
  const esc = new AbortController(), m = mainRequest(s, mainCtx(QWEN, esc.signal));
  await s.advance(700);
  esc.abort();
  await tick();
  assert.ok(m.done, "Esc ends the wait");
  assert.deepEqual(s.lq(), [line("main", "main", "child", 700, "aborted")]);
  const bare = mainRequest(s, mainCtx(QWEN));
  await s.advance(599_999);
  assert.equal(bare.done, false);
  await s.advance(1);
  assert.ok(bare.done, "mainHoldSec (600 s) passed: the request proceeds");
  assert.ok(bare.results.every((x) => x === undefined));
  assert.deepEqual(s.lq().at(-1), line("main", "main", "child", 600_000, "timeout"));
  // the main left the queue: c1's end and affinity free the stream; the main's next request is granted at once
  s.h.a.usage("c1", "r1");
  await s.advance(10_000);
  const next = mainRequest(s, mainCtx(QWEN, new AbortController().signal));
  await tick();
  assert.ok(next.done);
  assert.equal(s.lq().length, 2);
});

// D115 (owner, after LF10.T5): `mainHoldSec` bounds the main's wait whether or not pi gives it a signal; a signal only ends it sooner
// (G17: an Esc's abort of `ctx.signal` is unverified, and an unbounded main could hang).
test("LOC-6 b mainHoldSec bounds the main's wait with a signal too (D115)", async () => {
  const s = manual();
  const p1 = await s.scout("c1");
  await s.h.a.request("c1", p1, {});
  const sig = new AbortController(), m = mainRequest(s, mainCtx(QWEN, sig.signal));
  await s.advance(599_999);
  assert.equal(m.done, false, "the main waits while c1 holds");
  await s.advance(1);
  assert.ok(m.done, "mainHoldSec (600 s) passed: the request proceeds, signal or not");
  assert.ok(m.results.every((x) => x === undefined), "the payload unchanged");
  assert.deepEqual(s.lq(), [line("main", "main", "child", 600_000, "timeout")]);
  sig.abort();
  await tick();
  assert.equal(s.lq().length, 1, "a later abort writes nothing");
});

// rv-lf10 M1: node's timers may wake ≤ 1 ms before `Date.now()` reaches their time. A timer before the holder's deadline re-arms it
// (else the stream moves only at the next queue event, and an idle holder's waiters stall until their 600 s bound).
test("LOC-6 an early timer re-arms the holder's deadline (rv-lf10 M1)", () => {
  const r = run([[0, acq("a")], [1, acq("b")], [2, end("a")], [1 + AFF, TIMER], [2 + AFF, TIMER]]);
  assert.deepEqual(r.timers, [2 + AFF, 2 + AFF], "the early timer re-arms the same deadline");
  assert.deepEqual(r.grants, [[0, "a", 0], [2 + AFF, "b", 1 + AFF]]);
});

test("LOC-6 b a sleep that wakes 1 ms early still hands the stream over (rv-lf10 M1)", async () => {
  const s = manual(1);
  const p1 = await s.scout("c1");
  await s.h.a.request("c1", p1, {});
  const m = mainRequest(s, mainCtx(QWEN, new AbortController().signal));
  s.h.a.usage("c1", "r1");
  await s.advance(9_999);
  assert.equal(m.done, false, "the affinity's timer woke 1 ms early");
  await s.advance(1);
  assert.ok(m.done, "re-armed: granted at the deadline");
  assert.deepEqual(s.lq(), [line("main", "main", "child", 10_000, "granted")]);
});

test("rv-lf10 M1 the affinity's sleep is capped at node's largest timer", async () => {
  const sleeps: number[] = [];
  const h = createHolds({ now: () => 0, sleep: (ms) => { sleeps.push(ms); return new Promise(() => {}); }, affinityMs: () => 2 ** 32,
    queued: () => true, roleOf: () => "child", log: () => {} });
  assert.equal(await h.hold("a"), "held");
  h.end("a");
  assert.deepEqual(sleeps, [MAX_TIMER_MS]);
});

// rv-lf18 M1 (REV-6): the overseer asks whether a qwen review's request still waits in the queue (a timeout then is a slot timeout).
test("LOC-6 `queued`: a session's request waits in the queue now; not once granted or left", async () => {
  let t = 0;
  const h = createHolds({ now: () => t, sleep: () => new Promise(() => {}), affinityMs: () => 1000, queued: () => true, roleOf: () => "child", log: () => {} });
  assert.equal(await h.hold("a"), "held");
  assert.equal(h.queued("a"), false, "a holder waits for nothing");
  const ac = new AbortController(), w = h.hold("b", ac.signal);
  assert.equal(h.queued("b"), true);
  assert.equal(h.queued("a"), false);
  ac.abort();
  assert.equal(await w, "aborted");
  assert.equal(h.queued("b"), false, "a waiter that left");
  const w2 = h.hold("b");
  assert.equal(h.queued("b"), true);
  h.drop("a");
  assert.equal(await w2, "held");
  assert.equal(h.queued("b"), false, "granted");
});

// rv-lf18m minor 1: the overseer asks whether a session's request left the queue by the actor's hook timeout (REV-6's slot timeout); an Esc,
// a kill or a grant is not one, and a session's kill or re-spawn forgets it.
test("LOC-6 `timedOut`: a request that left the queue by the hook timeout, until the session is killed or spawned again", async () => {
  const h = createHolds({ now: () => 0, sleep: () => new Promise(() => {}), affinityMs: () => 1000, queued: () => true, roleOf: () => "child", log: () => {} });
  assert.equal(await h.hold("a"), "held");
  assert.equal(h.timedOut("b"), false);
  const esc = new AbortController(), w1 = h.hold("b", esc.signal);
  esc.abort();
  assert.equal(await w1, "aborted");
  assert.equal(h.timedOut("b"), false, "an abort is no timeout");
  const hook = new AbortController(), w2 = h.hold("b", hook.signal);
  assert.equal(h.timedOut("b"), false, "still waiting");
  hook.abort("timeout");
  assert.equal(await w2, "timeout");
  assert.equal(h.timedOut("b"), true);
  assert.equal(h.timedOut("a"), false, "the holder");
  h.onEvent({ type: "kill", name: "b", ts: 0 });
  assert.equal(h.timedOut("b"), false, "a kill forgets it");
  const w3 = h.hold("c", AbortSignal.abort("timeout"));
  assert.equal(await w3, "timeout");
  assert.equal(h.timedOut("c"), true, "a signal already aborted by the timeout");
  h.onEvent({ type: "spawn", name: "c", by: "main", parent: "main", childSessionId: "s", ts: 0 });
  assert.equal(h.timedOut("c"), false, "a re-spawn under the name forgets it");
});

// rv-lf10 m2 (LOC-6: "a holder releases without affinity"): Esc on a main that holds the stream ends its request with an aborted
// assistant message; the stream goes to the next waiter at once, not after the affinity.
test("LOC-6 b an aborted assistant message of the holding main releases at once (rv-lf10 m2)", async () => {
  const s = manual();
  const p1 = await s.scout("c1");
  const m = mainRequest(s, mainCtx(QWEN, new AbortController().signal));
  await tick();
  assert.ok(m.done, "a free stream: the main holds");
  const w = s.h.a.request("c1", p1, {});
  await s.advance(400);
  assert.deepEqual(s.h.a.held(), ["r1"]);
  s.h.f.fire("message_end", { message: { role: "assistant", stopReason: "aborted" } }, mainCtx(QWEN));
  await tick();
  assert.deepEqual(s.h.a.held(), [], "granted at once, no affinity");
  assert.equal((await w).outcome, "sent");
  assert.deepEqual(s.lq(), [line("c1", "child", "main", 400, "granted")]);
});

// rv-lf10 n1: a name the actor reuses (a re-spawn) may carry another role: the role taken at a session's first request is forgotten
// at its kill (after the kill's lines) and at a spawn of the name.
test("LOC-6 c a reused name logs its new role (rv-lf10 n1)", async () => {
  const s = session();
  const p1 = await s.scout("c1");
  await s.h.a.request("c1", p1, {});
  // kill: x waited as a child, then a review ticket takes the name
  const wx = s.h.a.request("x", await s.scout("x"), {});
  await tick();
  s.h.a.emit({ type: "kill", name: "x", ts: 0 });
  s.h.a.abort("r2");
  await wx;
  const wr = s.h.a.request("x", await s.ticket("x"), {});
  // spawn: z waited as a child and left; its name is spawned again as a review ticket
  const wz = s.h.a.request("z", await s.scout("z"), {});
  await tick();
  s.h.a.abort("r4");
  await wz;
  const pz = await s.ticket("z");
  s.h.a.emit({ type: "spawn", name: "z", by: "main", parent: "main", childSessionId: "s-z", ts: 0 });
  const wz2 = s.h.a.request("z", pz, {});
  await tick();
  s.h.a.emit({ type: "kill", name: "c1", ts: 0 });
  assert.equal((await wr).outcome, "sent");
  s.h.a.emit({ type: "kill", name: "x", ts: 0 });
  assert.equal((await wz2).outcome, "sent");
  assert.deepEqual(s.lq().map((l) => [l.taskId, l.waiter, l.holder, l.outcome]), [
    ["x", "child", "child", "aborted"], ["z", "child", "child", "aborted"], ["x", "review", "child", "granted"], ["z", "review", "review", "granted"],
  ]);
});

// rv-lf10 m4: the cases the review found untested.
test("XR-3 an error of the holder hands over at once (rv-lf10 m4)", async () => {
  const s = session();
  const p1 = await s.scout("c1"), p2 = await s.scout("c2");
  await s.h.a.request("c1", p1, {});
  const w = s.h.a.request("c2", p2, {});
  await tick();
  s.h.clock.t += 250;
  s.h.a.emit({ type: "error", name: "c1", reason: "provider", ts: 0 });
  await tick();
  assert.deepEqual(s.h.a.held(), [], "granted at once, no affinity");
  assert.equal((await w).outcome, "sent");
  assert.deepEqual(s.lq(), [line("c2", "child", "child", 250, "granted")]);
});

test("LOC-6 b the main's hooks are registered once across profile switches (rv-lf10 m4)", async () => {
  const count = (s: ReturnType<typeof session>) => s.h.f.hookNames().filter((n) => n === "before_provider_request").length;
  const s = session();
  assert.equal(count(s), 1);
  const profile = (to: string) => s.h.f.commands.get("profile")!.handler(to, s.c);
  for (const to of ["cloud-first", "local-first", "cloud-first", "local-first"]) await profile(to);
  assert.equal(s.h.router.profile.current(), "local-first");
  assert.equal(count(s), 1, "one handler: no duplicate lines");
  // a cloud-first start registers none until its first switch
  const cf = session({ profile: "cloud-first" });
  assert.equal(count(cf), 0);
  await cf.h.f.commands.get("profile")!.handler("local-first", cf.c);
  await cf.h.f.commands.get("profile")!.handler("cloud-first", cf.c);
  await cf.h.f.commands.get("profile")!.handler("local-first", cf.c);
  assert.equal(count(cf), 1);
});

test("LOC-6 b the main never waits with the queue off, nor in a child session (rv-lf10 m4)", async () => {
  // the queue off: the main on the local model passes while c1 requests
  const off = manual(0, { localFirst: { experimental: true, localQueue: { enabled: false } } });
  await off.h.a.request("c1", await off.scout("c1"), {});
  const m = mainRequest(off, mainCtx(QWEN, new AbortController().signal));
  await tick();
  assert.ok(m.done, "enabled: false");
  // a child session that loads the router: its own before_provider_request never queues it as the main
  const s = manual();
  await s.h.a.request("c1", await s.scout("c1"), {});
  s.h.a.agents.push({ name: "k", parent: "main", sessionId: "s-k", model: QWEN, thinkingLevel: "high", state: "running" } as never);
  const child = { ...mainCtx(QWEN, new AbortController().signal), sessionManager: { getSessionId: () => "s-k" } };
  const k = mainRequest(s, child);
  await tick();
  assert.ok(k.done, "a child session's ctx");
  assert.deepEqual([off.lq(), s.lq()], [[], []]);
});
