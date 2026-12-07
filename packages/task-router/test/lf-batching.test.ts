// Local-first batching (spec CON-9; design §5.5 "Batching"; plan LF8.T17, T18): consecutive small or inert leaves of one parent
// merge into it with their checks only and are reviewed together, up to the cap, before the parent merges up; elevated never.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BATCH_CAP, batchCap, batchable, joins, select, type Batch, type BatchLeaf } from "../core/local/batch.ts";
import type { Arms } from "../core/strategy/types.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nodeRig } from "./node-rig.ts";
import { APPROVE, REVISE } from "./merge-rig.ts";

const text = (n: number, tag: string): string => Array.from({ length: n }, (_, k) => `export const ${tag}${k} = ${k};\n`).join("");

const leaf = (id: string, cls: BatchLeaf["cls"], actual: BatchLeaf["actual"], lines: number, base: string, head: string): BatchLeaf =>
  ({ id, cls, actual, lines, base, head });
const run = (leaves: readonly BatchLeaf[], cap = BATCH_CAP): { batches: Batch[]; batched: boolean[] } => {
  let batches: Batch[] = [];
  const batched: boolean[] = [];
  for (const l of leaves) {
    const r = select(batches, l, cap);
    batches = r.batches;
    batched.push(r.batched);
  }
  return { batches, batched };
};

test("select: consecutive small/inert merged leaves of one parent accumulate until the cap; elevated never, it closes the batch", () => {
  assert.equal(BATCH_CAP, 150); // design §5.5: the standard tier's 150 lines (E5's default)
  assert.equal(batchable(leaf("a", "standard", "small", 40, "s0", "s1")), true);
  assert.equal(batchable(leaf("a", "inert", "standard", 120, "s0", "s1")), true);
  assert.equal(batchable(leaf("a", "standard", "standard", 120, "s0", "s1")), false);
  assert.equal(batchable(leaf("a", "elevated", "small", 3, "s0", "s1")), false);
  const r = run([
    leaf("p.a", "standard", "small", 40, "s0", "s1"), leaf("p.b", "inert", "small", 30, "s1", "s2"),
    leaf("p.c", "standard", "small", 50, "s2", "s3"), // 120 lines: one batch
    leaf("p.d", "standard", "small", 40, "s3", "s4"), // 160 > 150: the batch closes, d opens the next
    leaf("p.e", "elevated", "small", 5, "s4", "s5"), // never batched: closes d's batch
    leaf("p.f", "standard", "small", 10, "s5", "s6"),
    leaf("p.g", "standard", "small", 10, "s9", "s10"), // not consecutive (the parent moved in between): a new batch
    leaf("p.h", "standard", "standard", 90, "s10", "s11"), // a standard-size leaf: reviewed on its own, closes g's batch
    leaf("p.i", "inert", "large", 400, "s11", "s12"), // above the cap on its own: not batched
  ]);
  assert.deepEqual(r.batched, [true, true, true, true, false, true, true, false, false]);
  assert.deepEqual(r.batches, [
    { leaves: ["p.a", "p.b", "p.c"], lines: 120, base: "s0", head: "s3", closed: true },
    { leaves: ["p.d"], lines: 40, base: "s3", head: "s4", closed: true },
    { leaves: ["p.f"], lines: 10, base: "s5", head: "s6", closed: true },
    { leaves: ["p.g"], lines: 10, base: "s9", head: "s10", closed: true },
  ]);
  // an open batch takes the next consecutive leaf; the input is never changed
  const open = run([leaf("p.a", "standard", "small", 40, "s0", "s1")]).batches;
  assert.deepEqual(open, [{ leaves: ["p.a"], lines: 40, base: "s0", head: "s1", closed: false }]);
  const next = select(open, leaf("p.b", "standard", "small", 40, "s1", "s2"), BATCH_CAP);
  assert.deepEqual(next.batches, [{ leaves: ["p.a", "p.b"], lines: 80, base: "s0", head: "s2", closed: false }]);
  assert.deepEqual(open, [{ leaves: ["p.a"], lines: 40, base: "s0", head: "s1", closed: false }]);
  assert.deepEqual(run([leaf("p.a", "standard", "small", 40, "s0", "s1"), leaf("p.b", "standard", "small", 40, "s1", "s2")], 60).batches.map((b) => b.leaves),
    [["p.a"], ["p.b"]]); // the cap is a parameter (E5, LF16.T1)
});

// LF16.T1 (spec CON-9, E5; design §5.5): the cap is the session's E5 level: 150 by default (E5 off or `150`), 300 when drawn.
test("E5: the batch closes at the drawn cap, 150 by default", () => {
  assert.equal(batchCap({}), 150);
  assert.equal(batchCap({ E2: "small" }), 150);
  assert.equal(batchCap({ E5: "150" }), 150);
  assert.equal(batchCap({ E5: "300" }), 300);
  const leaves = Array.from({ length: 8 }, (_, i) => leaf(`p.${i}`, "standard", "small", 40, `s${i}`, `s${i + 1}`));
  assert.deepEqual(run(leaves, batchCap({})).batches.map((b) => b.leaves.length), [3, 3, 2], "40-line leaves: 120 lines per 150 cap");
  const big = run(leaves, batchCap({ E5: "300" })).batches;
  assert.deepEqual(big.map((b) => b.leaves.length), [7, 1], "300 lines: seven 40-line leaves");
  assert.ok(big.every((b) => b.lines <= 300));
  // a batch closes at exactly the cap: six 50-line leaves are 300 lines, one batch at E5=300 (three per batch at 150)
  const six = Array.from({ length: 6 }, (_, i) => leaf(`p.${i}`, "standard", "small", 50, `s${i}`, `s${i + 1}`));
  assert.deepEqual(run(six, batchCap({ E5: "300" })).batches.map((b) => b.lines), [300]);
  assert.deepEqual(run(six, batchCap({})).batches.map((b) => b.leaves.length), [3, 3]);
});

test("select: property: no batch above the cap, no elevated or standard-size leaf in one, each batch consecutive, every batchable leaf in one", () => {
  let seed = 7;
  const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const classes = ["inert", "standard", "elevated"] as const, tiers = ["small", "standard", "large", "over"] as const;
  for (let k = 0; k < 300; k++) {
    let head = 0;
    const leaves = Array.from({ length: 1 + rnd(12) }, (_, i) => {
      const base = rnd(5) === 0 ? head + 100 : head; // now and then the parent moved in between
      head = base + 1;
      return leaf(`p.l${i}`, classes[rnd(3)]!, tiers[rnd(4)]!, rnd(200), `s${base}`, `s${head}`);
    });
    const r = run(leaves);
    const byId = new Map(leaves.map((l) => [l.id, l]));
    for (const b of r.batches) {
      assert.ok(b.lines <= BATCH_CAP && b.leaves.length > 0);
      assert.equal(b.lines, b.leaves.reduce((s, id) => s + byId.get(id)!.lines, 0));
      const ls = b.leaves.map((id) => byId.get(id)!);
      assert.ok(ls.every((l) => batchable(l)));
      assert.equal(b.base, ls[0]!.base);
      assert.equal(b.head, ls.at(-1)!.head);
      ls.slice(1).forEach((l, i) => assert.equal(l.base, ls[i]!.head));
    }
    assert.ok(r.batches.slice(0, -1).every((b) => b.closed));
    leaves.forEach((l, i) => assert.equal(r.batched[i], batchable(l) && l.lines <= BATCH_CAP));
    // rv-lf8 m4: the decision is the leaf's and the cap's alone (`joins`): the gate decides once, before its merge, no tree read
    leaves.forEach((l, i) => assert.equal(r.batched[i], joins(l, BATCH_CAP)));
    assert.equal(r.batches.flatMap((b) => b.leaves).length, r.batched.filter(Boolean).length);
  }
});

// ── LF8.T18: the batch merges and its review (CON-9 b) ──
/** A root `app` (a plan node) over the node rig, the session's arms `arms`; `leaf(slug, files)` starts a child of `app` at the
 *  parent's tip, commits `files` (path → lines) and asks for its merge. */
async function family(arms: Arms, settings: Record<string, unknown> = {}) {
  const x = nodeRig(settings);
  x.nodes.arms = () => arms;
  const app = await x.node({ slug: "app", estimate: { kind: "plan", lines: 0 } });
  const tip = (): string => x.r.git(["rev-parse", "HEAD"], app.worktree);
  const leaf = async (slug: string, files: Record<string, number>) => {
    const n = await x.node({ parent: "app", slug, estimate: { kind: "code", lines: 20 } });
    for (const [p, k] of Object.entries(files)) {
      mkdirSync(dirname(join(n.worktree, p)), { recursive: true });
      writeFileSync(join(n.worktree, p), text(k, p.replace(/\W/g, "")));
    }
    x.r.git(["add", "-A"], n.worktree); x.r.git(["commit", "-q", "-m", slug], n.worktree);
    return { n, commit: x.r.git(["rev-parse", "HEAD"], n.worktree), r: await x.merge({ branch: n.branch }) };
  };
  return { ...x, app, tip, leaf, mergeApp: () => x.merge({ branch: app.branch }) };
}

test("CON-9", async () => {
  const x = await family({ E4: "on" });
  const base = x.tip();
  const a = await x.leaf("a", { "src/a.ts": 20 }), b = await x.leaf("b", { "src/b.ts": 10 });
  // two small leaves merge into the parent with their checks only: no review, the merge line without a review id
  assert.deepEqual([a.r.status, b.r.status, x.reviews.length], ["merged", "merged", 0], `${a.r.detail} | ${b.r.detail}`);
  assert.ok(b.r.detail.includes("batched (CON-9)"), b.r.detail);
  assert.deepEqual(x.lines.map((l) => [l.node, l.outcome, l.reviewId]), [["app.a", "merged", undefined], ["app.b", "merged", undefined]]);
  assert.ok(x.runs.some((r) => r.cwd === b.n.worktree), "the leaf's checks ran");
  assert.deepEqual(x.tree.tree().nodes.app!.batches, [{ leaves: ["app.a", "app.b"], lines: 30, base, head: b.commit, closed: false }]);
  assert.equal(x.contactLines.length, 0);
  // the parent's own work makes its integration review due (> 150 lines, CON-13); its merge up: one review of the batch's
  // accumulated diff, `review.batch` = its leaves, then the integration review (it asks for changes once: the parent's second
  // request does not review the batch again), whose diff leaves out what only the batch touched (D120, LF11.T8b)
  x.r.commit("src/own.ts", text(150, "own"), "the parent's own work", x.app.worktree);
  x.verdicts.push(APPROVE, REVISE);
  assert.equal((await x.mergeApp()).status, "revise");
  const r = await x.mergeApp();
  assert.equal(r.status, "merged", r.detail);
  const batched = x.reviews.filter((v) => v.line?.batch !== undefined);
  assert.equal(batched.length, 1);
  const v = batched[0]!, input = String(v.input);
  assert.deepEqual([v.role, v.line!.batch, v.commit, v.branch, v.line!.class, v.line!.actualTier], ["merge", ["app.a", "app.b"], b.commit, x.app.branch, "standard", "small"]);
  assert.ok(input.includes(`Diff ${base}..${b.commit}`) && input.includes("+++ b/src/a.ts") && input.includes("+++ b/src/b.ts"), input.slice(0, 800));
  assert.equal(x.reviews.indexOf(v), 0, "before the parent's own review");
  assert.deepEqual(x.tree.tree().nodes.app!.batches, [{ leaves: ["app.a", "app.b"], lines: 30, base, head: b.commit, closed: true, reviewed: true }]);
  // the batch review is a contact of the parent; it does not move the parent's reviewed commit (its integration review does)
  assert.deepEqual(x.contactLines.map((l) => [l.node, l.kind, l.reviewId, l.outcome]),
    [["app", "review", "rv-1", "approve"], ["app", "integration", "rv-2", "revise"], ["app", "integration", "rv-3", "approve"]]);
  assert.equal(x.tree.tree().nodes.app!.reviewed, r.commit);
  assert.deepEqual(x.reviews.map((w) => [w.role, w.line?.batch]), [["merge", ["app.a", "app.b"]], ["integration", undefined], ["integration", undefined]]);
  const own = String(x.reviews[2]!.input);
  assert.ok(own.includes("+++ b/src/own.ts") && !own.includes("+++ b/src/a.ts") && !own.includes("+++ b/src/b.ts"), own.slice(0, 800));
  assert.ok(own.includes("Batch-reviewed (CON-9: in the numstat, not in the diff): src/a.ts, src/b.ts"), own.slice(0, 800));
});

test("CON-9: E4 off: per-leaf reviews, no batch", async () => {
  const x = await family({});
  const a = await x.leaf("a", { "src/a.ts": 20 }), b = await x.leaf("b", { "src/b.ts": 10 });
  assert.deepEqual([a.r.status, b.r.status, x.reviews.length], ["merged", "merged", 2]);
  assert.deepEqual(x.reviews.map((v) => v.branch), [a.n.branch, b.n.branch]);
  assert.equal(x.tree.tree().nodes.app!.batches, undefined);
  assert.equal((await x.mergeApp()).status, "merged");
  assert.ok(x.reviews.every((v) => v.line?.batch === undefined));
  assert.equal(x.reviews.length, 2, "the parent's 30 lines merge on its checks only (CON-14)");
});

test("CON-9: an elevated leaf is reviewed on its own and closes the batch; a standard-size leaf too", async () => {
  const x = await family({ E4: "on" }, { mergeGate: { extraChecks: ["true"] } });
  const a = await x.leaf("a", { "src/a.ts": 10 });
  const e = await x.leaf("e", { "src/auth/e.ts": 5 }); // elevated (riskGlobs **/auth/**)
  const c = await x.leaf("c", { "src/c.ts": 10 });
  const s = await x.leaf("s", { "src/s.ts": 120 }); // standard size: reviewed on its own
  assert.deepEqual([a, e, c, s].map((l) => l.r.status), ["merged", "merged", "merged", "merged"]);
  assert.deepEqual(x.reviews.map((v) => [v.branch, v.line?.class]), [[e.n.branch, "elevated"], [s.n.branch, "standard"]]);
  assert.deepEqual(x.tree.tree().nodes.app!.batches!.map((b) => [b.leaves, b.closed]), [[["app.a"], true], [["app.c"], true]]);
  assert.equal((await x.mergeApp()).status, "merged");
  assert.deepEqual(x.reviews.filter((v) => v.line?.batch).map((v) => v.line!.batch), [["app.a"], ["app.c"]]);
});

test("CON-9: a batch review that asks for changes refuses the parent's merge up; the fix is reviewed with the batch", async () => {
  const x = await family({ E4: "on" });
  const base = x.tip();
  const a = await x.leaf("a", { "src/a.ts": 20 });
  x.verdicts.push(REVISE);
  const r1 = await x.mergeApp();
  assert.equal(r1.status, "revise", r1.detail);
  assert.ok(r1.detail.includes("the batch review of app.a"), r1.detail);
  assert.equal(x.reviews.length, 1, "the parent's own review waits for the batch's");
  assert.deepEqual(x.tree.tree().nodes.app!.batches!.map((b) => [b.revised, b.reviewed]), [[true, undefined]]);
  // the parent fixes on its branch; the re-review reads the batch's base up to the parent's tip
  x.r.commit("src/a.ts", "export const fixed = 1;\n", "fix", x.app.worktree);
  const fix = x.tip();
  const r2 = await x.mergeApp();
  assert.equal(r2.status, "merged", r2.detail);
  const v = x.reviews[1]!;
  assert.deepEqual([v.line!.batch, v.commit], [["app.a"], fix]);
  assert.ok(String(v.input).includes(`Diff ${base}..${fix}`));
  // the parent's own merge up has no review point (CON-14): checks only
  assert.deepEqual(x.contactLines.map((l) => [l.node, l.round, l.outcome]), [["app", 1, "revise"], ["app", 2, "approve"]]);
  void a;
});

// Review rv-lf8 m1: the batches are tree ops (`batch`, `batch-review`): a resume replays them, and the parent's merge up still
// reviews the batch once.
test("CON-9: after a resume the open batch is still reviewed once at the parent's merge up", async () => {
  const x = await family({ E4: "on" });
  const base = x.tip();
  await x.leaf("a", { "src/a.ts": 20 });
  const b = await x.leaf("b", { "src/b.ts": 10 });
  const live = structuredClone(x.tree.tree().nodes.app!.batches);
  x.tree.restore(x.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }))); // the resume: the replay only
  assert.deepEqual(x.tree.tree().nodes.app!.batches, live);
  x.verdicts.push(APPROVE, APPROVE);
  assert.equal((await x.mergeApp()).status, "merged");
  assert.deepEqual(x.reviews.map((w) => w.line?.batch), [["app.a", "app.b"]], "no review of the parent's 30 lines (CON-14)");
  assert.deepEqual(x.tree.tree().nodes.app!.batches, [{ leaves: ["app.a", "app.b"], lines: 30, base, head: b.commit, closed: true, reviewed: true }]);
});
