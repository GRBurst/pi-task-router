// Local-first plan LF11.T1 (spec MQ-1 a; design §5.2, §12.14; plan S45, D70): the merge queue's lock, in-process. One holder per
// target; waiters are granted in the order they asked; a waiter whose signal aborts leaves the queue and never holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Acquired, createMergeQueue } from "../core/local/mqueue.ts";
import { seeded } from "./rand.ts";
import { nodeRig } from "./node-rig.ts";
import { APPROVE } from "./merge-rig.ts";
import { provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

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

// rv-lf11 N1: a holding outlives a restore of its queue (the map replaced under it): its release neither throws nor touches the
// target's new lock
test("MQ-4: a release after a restore under the holder is harmless", async () => {
  const q = createMergeQueue();
  const a = await q.acquire("main", "a");
  assert.ok(a.ok);
  q.restore([]);
  const b = await q.acquire("main", "b");
  assert.ok(b.ok);
  assert.doesNotThrow(() => a.release());
  assert.deepEqual(q.snapshot(), { main: { holder: "b", waiters: [] } });
  b.release();
  assert.deepEqual(q.snapshot(), {});
});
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

// ── MQ-3 (LF11.T6; design §5.2, §12.14; plan D70): a conflict or a red check releases the lock; one bounded fix by a fresh local
// child on the node's branch (no cloud contact); its failure enters the ladder at its first step ──

const TWO = { summary: "two packages", children: [
  { slug: "form", goal: "build the login form", files: ["lib/shared.ts", "lib/form/**"], estimate: { lines: 2, kind: "code" }, check: "true" },
  { slug: "docs", goal: "document the form", files: ["lib/shared.ts", "lib/docs/**"], estimate: { lines: 2, kind: "code" }, check: "true" }] };

test("MQ-3", async () => {
  const s = treeRig(LF, undefined, { apiExt: true });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  let answered = 0; // every review ticket approves
  s.h.hooks.onSleep = () => {
    while (s.h.a.apiSpawns.length > answered) {
      const sp = s.h.a.apiSpawns[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
      if (sp.result.ok && submit && sp.args.name.startsWith("ovs-")) void submit.execute(APPROVE);
    }
  };
  assert.equal((await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } })).isError, undefined);
  assert.equal((await s.call("split", TWO as never)).isError, undefined);
  const form = await s.start({ parent: "auth", child: "form" }), docs = await s.start({ parent: "auth", child: "docs" });
  s.r.commit("lib/shared.ts", "form\n", "form", form.details.worktree);
  s.r.commit("lib/shared.ts", "docs\n", "docs", docs.details.worktree);
  const docsTip = s.r.git(["rev-parse", "HEAD"], docs.details.worktree);
  assert.equal((await s.call("request_merge", { branch: form.details.branch })).details.status, "merged");
  const spawns = s.h.a.apiSpawns.length, reviews = s.h.lines().filter((l) => l.event === "review").length;
  // docs is behind its parent: the rebase conflicts, is aborted, the merge refused; the lock is free again
  const m = await s.call("request_merge", { branch: docs.details.branch });
  assert.deepEqual([m.details.status, m.details.reason], ["refused", "conflict"], m.content[0]!.text);
  assert.ok(m.content[0]!.text.includes("lib/shared.ts"), m.content[0]!.text);
  assert.equal(s.r.git(["rev-parse", "HEAD"], docs.details.worktree), docsTip, "the rebase was aborted");
  assert.equal(s.r.git(["status", "--porcelain"], docs.details.worktree), "");
  assert.deepEqual(s.h.router.mqueue.snapshot(), {});
  // one fresh local child on the node's package, in its worktree; no cloud contact (no ticket, no review)
  const fresh = s.h.a.apiSpawns.slice(spawns);
  assert.deepEqual(fresh.map((x) => x.args.name.replace(/-[0-9a-f]+$/, "")), ["docs-mqfix"]);
  const fix = fresh[0]!, policy = fix.policy as { model?: string; cwd?: string };
  assert.equal(fix.result.ok, true, JSON.stringify(fix.result));
  assert.equal((fix.args.task as { package?: string }).package, "auth.docs");
  assert.equal(policy.cwd, docs.details.worktree);
  assert.equal(policy.model, s.h.router.settings.models["qwen-local"]!.model);
  assert.ok(fix.args.message.includes("conflicts") && fix.args.message.includes("lib/shared.ts"), fix.args.message);
  assert.ok(m.content[0]!.text.includes(fix.args.name), m.content[0]!.text);
  assert.equal(s.h.lines().filter((l) => l.event === "review").length, reviews);
  assert.equal(s.h.router.tree.tree().nodes["auth.docs"]!.mqfix, true);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "mqueue").map((l) => [l.taskId, l.outcome]), [["auth.form", "merged"], ["auth.docs", "conflict"]]);
  // the fix fails (the branch conflicts again): the ladder at its first step, no second fix
  const again = await s.call("request_merge", { branch: docs.details.branch });
  assert.deepEqual([again.details.status, again.details.reason], ["refused", "conflict"], again.content[0]!.text);
  const ladder = s.h.lines().filter((l) => l.event === "ladder");
  assert.deepEqual(ladder.map((l) => [l.node, l.step, l.reason]), [["auth.docs", s.h.router.tree.tree().nodes["auth.docs"]!.ladder[0], "conflict"]]);
  assert.equal(s.h.a.apiSpawns.slice(spawns).filter((x) => x.args.name.startsWith("docs-mqfix")).length, 1);
  assert.deepEqual(s.h.router.mqueue.snapshot(), {});
});

test("MQ-3 red: the lock is released, the next waiter proceeds; the second red enters the ladder", async () => {
  const x = nodeRig();
  const root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  x.r.commit("docs/auth.md", "one\n", "plan", root.worktree);
  const red = await x.node({ parent: "auth", slug: "red", estimate: { kind: "code", lines: 1 }, check: "false" });
  x.r.commit("red.ts", "a\n", "red", red.worktree);
  const ok = await x.node({ parent: "auth", slug: "ok", estimate: { kind: "code", lines: 1 } });
  x.r.commit("ok.ts", "a\n", "ok", ok.worktree);
  const fixes: Array<{ node: string; target: string; kind: string; failure: string }> = [], entered: Array<{ node: string; reason: string }> = [];
  x.ports.mqfix = async (f) => { fixes.push({ node: f.node.id, target: f.target, kind: f.kind, failure: f.failure }); return { ok: true, detail: "red-mqfix-0a works on auth.red" }; };
  x.ports.ladder = async (e) => { entered.push({ node: e.node, reason: e.reason }); return { detail: "the ladder took retry-xhigh" }; };
  // red's checks wait for the test; ok asks meanwhile and waits for the lock
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const run = x.ports.run;
  x.ports.run = async (cmd, cwd, ms, sig) => { if (cmd === "false") await gate; return run(cmd, cwd, ms, sig); };
  const a = x.merge({ branch: red.branch });
  while (!x.entries.some((e) => e.type === "task-router/mqueue" && e.data.op === "acquire")) await new Promise<void>((r) => setImmediate(r));
  const b = x.merge({ branch: ok.branch });
  while (!x.entries.some((e) => e.type === "task-router/mqueue" && e.data.op === "enqueue")) await new Promise<void>((r) => setImmediate(r));
  open();
  const [ra, rb] = await Promise.all([a, b]);
  assert.deepEqual([ra.status, ra.reason], ["refused", "check"], ra.detail);
  assert.equal(rb.status, "merged", rb.detail);
  assert.deepEqual(fixes, [{ node: "auth.red", target: root.branch, kind: "red", failure: "`false` exit 1" }]);
  assert.ok(ra.detail.includes("red-mqfix-0a works on auth.red"), ra.detail);
  assert.deepEqual(x.mqueueLines.map((l) => [l.node, l.outcome]), [["auth.red", "red"], ["auth.ok", "merged"]]);
  // the fix did not help: the second red run enters the ladder (its first step), no second fix
  x.r.git(["rebase", "-q", root.branch], red.worktree);
  const again = await x.merge({ branch: red.branch });
  assert.deepEqual([again.status, again.reason], ["refused", "check"], again.detail);
  assert.equal(fixes.length, 1);
  assert.deepEqual(entered, [{ node: "auth.red", reason: "check" }]);
  assert.ok(again.detail.endsWith("; the ladder took retry-xhigh"), again.detail);
});
