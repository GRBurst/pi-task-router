// Local-first plan LF11.T1 (spec MQ-1 a; design §5.2, §12.14; plan S45, D70): the merge queue's lock, in-process. One holder per
// target; waiters are granted in the order they asked; a waiter whose signal aborts leaves the queue and never holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Acquired, createMergeQueue } from "../core/local/mqueue.ts";
import { seeded } from "./rand.ts";

const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const held = (a: Acquired) => { assert.equal(a.ok, true); return a.ok ? a.release : () => {}; };

test("MQ-1 one holder per target; FIFO; a release hands over", async () => {
  const q = createMergeQueue(), order: string[] = [];
  const a = held(await q.acquire("lm/root", "root.a"));
  const pb = q.acquire("lm/root", "root.b").then((x) => { order.push("b"); return x; });
  const pc = q.acquire("lm/root", "root.c").then((x) => { order.push("c"); return x; });
  // another target is its own lock
  const other = held(await q.acquire("main", "root"));
  await settle();
  assert.deepEqual(order, []);
  assert.deepEqual(q.snapshot(), { "lm/root": { holder: "root.a", waiters: ["root.b", "root.c"] }, main: { holder: "root", waiters: [] } });
  a();
  const b = held(await pb);
  assert.deepEqual(order, ["b"]);
  assert.deepEqual(q.snapshot()["lm/root"], { holder: "root.b", waiters: ["root.c"] });
  // a release is once: a second call does not release the next holder
  a();
  await settle();
  assert.deepEqual(order, ["b"]);
  b();
  held(await pc)();
  other();
  assert.deepEqual(q.snapshot(), {});
});

test("MQ-1 abort: a waiter leaves and never holds; an aborted signal never queues", async () => {
  const q = createMergeQueue();
  const a = held(await q.acquire("t", "a"));
  const ac = new AbortController(), pb = q.acquire("t", "b", ac.signal), pc = q.acquire("t", "c");
  ac.abort();
  assert.deepEqual(await pb, { ok: false, reason: "aborted" });
  assert.deepEqual(q.snapshot().t, { holder: "a", waiters: ["c"] });
  a();
  held(await pc)();
  const gone = new AbortController();
  gone.abort();
  assert.deepEqual(await q.acquire("t", "d", gone.signal), { ok: false, reason: "aborted" });
  assert.deepEqual(q.snapshot(), {});
  // a holder's abort does not release: its own execute releases (in a finally), after its steps
  const hc = new AbortController(), h = held(await q.acquire("t", "e", hc.signal));
  hc.abort();
  assert.deepEqual(q.snapshot().t, { holder: "e", waiters: [] });
  h();
  assert.deepEqual(q.snapshot(), {});
});

test("MQ-1 property over random interleavings across 3 targets: ≤ 1 holder, FIFO, an aborted waiter never holds", async () => {
  const rnd = seeded(11101), TARGETS = ["main", "lm/a", "lm/b"];
  for (let run = 0; run < 150; run++) {
    const q = createMergeQueue();
    type W = { id: string; target: string; ac: AbortController; state: "waiting" | "holding" | "released" | "aborted"; release?: () => void; leftWaiting?: boolean };
    const bad: string[] = [], all: W[] = [], granted = new Map<string, string[]>(), asked = new Map<string, string[]>(), log: string[] = [];
    for (let step = 0; step < 40; step++) {
      const roll = rnd(10);
      if (roll < 5) {
        const target = TARGETS[rnd(3)]!, w: W = { id: `n${step}`, target, ac: new AbortController(), state: "waiting" };
        all.push(w);
        asked.set(target, [...(asked.get(target) ?? []), w.id]);
        log.push(`acquire ${w.id} ${target}`);
        void q.acquire(target, w.id, w.ac.signal).then((r) => {
          if (r.ok) {
            if (w.leftWaiting) bad.push(`${w.id}: an aborted waiter holds`);
            w.state = "holding"; w.release = r.release;
            granted.set(target, [...(granted.get(target) ?? []), w.id]);
          } else if (w.state === "waiting") w.state = "aborted";
        });
      } else if (roll < 8) {
        const hs = all.filter((w) => w.state === "holding"), h = hs[rnd(hs.length)];
        if (!h) continue;
        log.push(`release ${h.id}`);
        h.state = "released"; h.release!();
      } else {
        const ws = all.filter((w) => w.state === "waiting" || w.state === "holding"), w = ws[rnd(ws.length)];
        if (!w) continue;
        log.push(`abort ${w.id}`);
        if (w.state === "waiting") w.leftWaiting = true;
        w.ac.abort();
      }
      await settle();
      const ctx = log.join("\n");
      assert.deepEqual(bad, [], ctx);
      for (const t of TARGETS) {
        const holders = all.filter((w) => w.target === t && w.state === "holding");
        assert.ok(holders.length <= 1, `two holders of ${t}\n${ctx}`);
        // FIFO: the grants are the askers in order, without the ones that left
        const left = new Set(all.filter((w) => w.state === "aborted").map((w) => w.id));
        const g = granted.get(t) ?? [], order = (asked.get(t) ?? []).filter((id) => !left.has(id));
        assert.deepEqual(g, order.slice(0, g.length), `FIFO on ${t}\n${ctx}`);
        // the queue's view agrees: its holder is the holding one, its waiters the waiting ones in order
        const snap = q.snapshot()[t];
        assert.equal(snap?.holder, holders[0]?.id, ctx);
        assert.deepEqual(snap?.waiters ?? [], all.filter((w) => w.target === t && w.state === "waiting").map((w) => w.id), ctx);
        // nobody waits on a free target
        if (!snap?.holder) assert.equal(snap, undefined, ctx);
      }
    }
  }
});

// LF11.T2 (spec MQ-4, §2.2; D118): every queue change is one `task-router/mqueue` entry `{v: 1, target, child, op, at}`. A restore
// (session_start) replays them: a lock whose holder wrote no `release` is released (its `release` entry written, so a second restore
// finds it free) and reported; the waiters come back in order as dormant reservations, never granted and never blocking; a node that
// asks again takes its restored place, ahead of later live waiters; a reservation of a node no longer live leaves (a `leave` entry).
test("MQ-4 restored: a stale holder released, the waiters dormant in order", async () => {
  const { MQUEUE_TYPE } = await import("../core/local/mqueue.ts");
  assert.equal(MQUEUE_TYPE, "task-router/mqueue");
  const entries: Array<{ type: string; customType: string; data: unknown }> = [];
  const append = (customType: string, data: unknown) => { entries.push({ type: "custom", customType, data }); };
  let t = 1000;
  const q = createMergeQueue({ append, now: () => t });
  held(await q.acquire("lm/root", "root.a"));
  t = 1100; void q.acquire("lm/root", "root.b");
  t = 1200; void q.acquire("lm/root", "root.c");
  const gone = new AbortController();
  t = 1250; void q.acquire("lm/root", "root.x", gone.signal);
  gone.abort();
  t = 1300; const m = held(await q.acquire("main", "root.z"));
  t = 1400; const pw = q.acquire("main", "root");
  t = 1500; m();
  held(await pw); // `root` waited 1400 → 1500, then the shutdown: no release
  await settle();
  const ops = entries.map((e) => { const d = e.data as Record<string, unknown>; return `${d.op} ${d.target} ${d.child} ${d.at}`; });
  assert.deepEqual(ops, ["acquire lm/root root.a 1000", "enqueue lm/root root.b 1100", "enqueue lm/root root.c 1200", "enqueue lm/root root.x 1250",
    "leave lm/root root.x 1250", "acquire main root.z 1300", "enqueue main root 1400", "release main root.z 1500", "acquire main root 1500"]);
  assert.ok(entries.every((e) => e.customType === MQUEUE_TYPE && (e.data as { v?: unknown }).v === 1));

  // the resume: other entries and malformed ones are ignored
  const r = createMergeQueue({ append, now: () => 9000 });
  const branch = [{ type: "message" }, ...entries, { type: "custom", customType: MQUEUE_TYPE, data: { v: 2, target: "t", child: "y", op: "acquire", at: 1 } },
    { type: "custom", customType: MQUEUE_TYPE, data: { v: 1, target: "t", child: "y", op: "steal", at: 1 } }];
  assert.deepEqual(r.restore(branch), [{ target: "lm/root", node: "root.a", waitMs: 0 }, { target: "main", node: "root", waitMs: 100 }]);
  assert.deepEqual(r.snapshot(), { "lm/root": { waiters: [], dormant: ["root.b", "root.c"] } });
  assert.deepEqual(entries.slice(-2).map((e) => e.data), [{ v: 1, target: "lm/root", child: "root.a", op: "release", at: 9000 },
    { v: 1, target: "main", child: "root", op: "release", at: 9000 }]);
  // released once: a second restore finds the locks free and the same reservations
  assert.deepEqual(createMergeQueue().restore(entries), []);

  // dormant reservations never block: d holds at once; c asks again while d holds and takes its place ahead of e, a later live waiter
  const d = held(await r.acquire("lm/root", "root.d"));
  const order: string[] = [];
  const pe = r.acquire("lm/root", "root.e").then((x) => { order.push("e"); return x; });
  const pc = r.acquire("lm/root", "root.c").then((x) => { order.push("c"); return x; });
  await settle();
  assert.deepEqual(r.snapshot()["lm/root"], { holder: "root.d", waiters: ["root.c", "root.e"], dormant: ["root.b"] });
  d();
  const c = held(await pc);
  assert.deepEqual(order, ["c"]);
  c();
  held(await pe)();
  // never granted: b is still a reservation, the lock is free
  assert.deepEqual(r.snapshot(), { "lm/root": { waiters: [], dormant: ["root.b"] } });
  // b asks again on a free lock: it holds at once, its reservation spent
  held(await r.acquire("lm/root", "root.b"))();
  assert.deepEqual(r.snapshot(), {});

  // a node no longer live (merged, abandoned, gone from the tree) leaves its reservation at the restore: one `leave` entry
  const at = entries.length, s = createMergeQueue({ append, now: () => 9500 });
  assert.deepEqual(s.restore(entries.slice(0, 9), (n) => n !== "root.b"), [{ target: "lm/root", node: "root.a", waitMs: 0 }, { target: "main", node: "root", waitMs: 100 }]);
  assert.deepEqual(s.snapshot(), { "lm/root": { waiters: [], dormant: ["root.c"] } });
  assert.deepEqual(entries.slice(at).map((e) => (e.data as { op: string; child: string }).op + " " + (e.data as { child: string }).child),
    ["release root.a", "release root", "leave root.b"]);
});

// MQ-4 in the shell: the queue is restored at session_start from the branch; a lock held at shutdown is released then, with one
// `mqueue` line `outcome: "aborted"` (the node's branch from the tree, the main session's id).
test("MQ-4 shell: a lock held at shutdown → released at session_start, one mqueue line aborted", async () => {
  const { harness } = await import("./harness.ts");
  const { MQUEUE_TYPE } = await import("../core/local/mqueue.ts");
  const LF = { profile: "local-first", localFirst: { experimental: true } } as never;
  const ctx = (branch: unknown[]) => ({ sessionManager: { getSessionId: () => "s-mq", getBranch: () => branch } });
  const node = (id: string, parent?: string) => ({ id, ...(parent !== undefined && { parent }), depth: parent === undefined ? 0 : 1,
    kind: parent === undefined ? "plan" : "leaf", branch: `lm/${id}`, worktree: `/r/.worktrees/${id}`, base: "0".repeat(40), profile: "local-first",
    estimate: { lines: 0, kind: "code" }, state: "active", started: [], merged: [], contacts: {}, ladder: [], effort: "high" });
  const live = harness({ settings: LF });
  live.f.fire("session_start", { reason: "startup" }, ctx([]));
  for (const n of [node("root"), node("root.a", "root"), node("root.b", "root")]) assert.equal(live.router.tree.apply({ op: "add", node: n as never }), undefined);
  const mq = (live.router as unknown as { mqueue: ReturnType<typeof createMergeQueue> }).mqueue;
  held(await mq.acquire("lm/root", "root.a"));
  void mq.acquire("lm/root", "root.b");
  await settle();
  const branch = live.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }));
  assert.equal(branch.filter((e) => e.customType === MQUEUE_TYPE).length, 2);
  assert.deepEqual(live.lines().filter((l) => l.event === "mqueue"), []);

  const resumed = harness({ settings: LF });
  resumed.f.fire("session_start", { reason: "resume" }, ctx(branch));
  const lines = resumed.lines().filter((l) => l.event === "mqueue");
  assert.deepEqual(lines.map((l) => [l.taskId, l.target, l.branch, l.waitMs, l.outcome, l.sessionId]), [["root.a", "lm/root", "lm/root.a", 0, "aborted", "s-mq"]]);
  const rmq = (resumed.router as unknown as { mqueue: ReturnType<typeof createMergeQueue> }).mqueue;
  assert.deepEqual(rmq.snapshot(), { "lm/root": { waiters: [], dormant: ["root.b"] } });
  assert.deepEqual((resumed.f.entries.at(-1)?.data as { op?: string }).op, "release");
});
