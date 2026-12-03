// Local-first batching (spec CON-9; design §5.5 "Batching"; plan LF8.T17, T18): consecutive small or inert leaves of one parent
// merge into it with their checks only and are reviewed together, up to the cap, before the parent merges up; elevated never.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BATCH_CAP, batchable, select, type Batch, type BatchLeaf } from "../core/local/batch.ts";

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
    assert.equal(r.batches.flatMap((b) => b.leaves).length, r.batched.filter(Boolean).length);
  }
});
