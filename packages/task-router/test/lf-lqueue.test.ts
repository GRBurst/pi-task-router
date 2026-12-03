// Local-first plan LF10.T3 (spec LOC-6 a; design §5.7; plan S44, D69): the local queue, pure. One session holds the local
// stream; others wait in FIFO order; the holder keeps the stream while it requests again within `affinitySec` of its last
// request's end; a kill (or error) of the holder hands over at once. A fake clock drives it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_LQUEUE, type LQueue, type LQueueEvent, lqueueStep } from "../core/local/lqueue.ts";
import { seeded } from "./rand.ts";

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
