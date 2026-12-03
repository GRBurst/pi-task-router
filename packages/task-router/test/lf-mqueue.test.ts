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
