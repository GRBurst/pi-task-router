// Local-first plan LF11.T4– (spec MQ-1 b, MQ-2; design §5.2, §12.14; plan S45, D70): the merge queue against real git. A local-first
// node behind its target is rebased onto the target's tip in its own worktree, never refused as `behind`; a rebase that changes the
// tree is reviewed again (`rereview: true`); an unchanged commit and tree reuse their approval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeRig } from "./node-rig.ts";
import { startNode } from "../core/local/branchtool.ts";
import { createMergeQueue, MQUEUE_TYPE } from "../core/local/mqueue.ts";

test("MQ-2", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  // the parent moves while the child's first review runs (as a sibling's merge would): the review approves, the ff fails
  let moved = "";
  x.hooks.review = () => { x.hooks.review = undefined; moved = x.r.commit("docs/other.md", "x\n", "the parent moves", root.worktree); };
  const approvedTip = x.r.git(["rev-parse", child.branch]);
  const first = await x.merge({ branch: child.branch });
  assert.deepEqual([first.status, first.reason], ["error", "git"], first.detail);
  assert.equal(x.reviews.length, 1);
  assert.equal(x.reviews[0]!.line?.rereview, undefined);
  // the next request: the child is rebased onto the parent's tip in its worktree (a new commit and tree), reviewed again
  const second = await x.merge({ branch: child.branch });
  assert.equal(second.status, "merged", second.detail);
  const rebased = second.commit!; // the branch and worktree are cleaned up after the merge
  assert.notEqual(rebased, approvedTip);
  assert.equal(x.r.git(["rev-parse", `${rebased}~1`]), moved);
  assert.equal(x.reviews.length, 2, "a second ticket for the new tree");
  assert.equal(x.reviews[1]!.line?.rereview, true);
  assert.equal(x.reviews[1]!.commit, rebased);
  assert.ok(String(x.reviews[1]!.input).includes(`Diff ${moved}..${rebased}`), String(x.reviews[1]!.input));
  // ff-only into the parent: the merged tree is the reviewed one
  assert.equal(x.r.git(["rev-parse", root.branch]), rebased);
  assert.equal(x.r.git(["rev-parse", `${root.branch}^{tree}`]), x.r.git(["rev-parse", `${rebased}^{tree}`]));
});

test("MQ-2 unchanged: the approval is reused, no ticket", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  // the parent's worktree turns dirty while the first review runs: the review approves, the move into the parent is refused
  x.hooks.review = () => { x.hooks.review = undefined; writeFileSync(join(root.worktree, "docs/auth.md"), "changed\n"); };
  const tip = x.r.git(["rev-parse", child.branch]);
  const first = await x.merge({ branch: child.branch });
  assert.deepEqual([first.status, first.reason], ["refused", "dirty"], first.detail);
  assert.equal(x.reviews.length, 1);
  x.r.git(["checkout", "-q", "--", "docs/auth.md"], root.worktree);
  // the parent did not move: no rebase, the same commit and tree, the approval reused
  const second = await x.merge({ branch: child.branch });
  assert.equal(second.status, "merged", second.detail);
  assert.equal(x.reviews.length, 1, "no second ticket");
  assert.equal(second.commit, tip);
  assert.equal(x.r.git(["rev-parse", root.branch]), tip);
});


/** The root `auth` split into `form` and `docs`, both started, one commit each. */
async function twoKids(x: ReturnType<typeof nodeRig>) {
  const root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  x.r.commit("docs/auth.md", "one\n", "plan", root.worktree);
  const kid = (slug: string) => ({ slug, goal: `do ${slug}`, files: [`${slug}.ts`], estimate: { lines: 1, kind: "code" as const }, check: "true" });
  assert.equal(x.tree.apply({ op: "split", node: "auth", plan: { summary: "two", children: [kid("form"), kid("docs")] } }), undefined);
  const start = async (child: string) => {
    const r = await startNode({ git: x.git, store: x.store, settings: x.settings }, x.nodes, { parent: "auth", child }, x.r.dir);
    if (!r.ok) throw new Error(r.errors.join("; "));
    x.r.commit(`${child}.ts`, "a\n", child, r.value.worktree);
    return r.value;
  };
  return { root, form: await start("form"), docs: await start("docs") };
}

test("MQ-1 ff", async () => {
  // MQ-1 b (LF11.T5): two siblings ask at once; the first holds its parent's lock from the rebase to the ff-only merge, the
  // second waits, then is rebased onto the first's merge, reviewed and merged; each merged tree is the tree its review read
  const x = nodeRig();
  const { root, form, docs } = await twoKids(x);
  const id = (branch: string) => Object.values(x.tree.tree().nodes).find((n) => n.branch === branch)!.id;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  x.hooks.review = (a) => (a.branch === form.branch ? gate : undefined); // A's review waits for the test
  let enqueued!: () => void;
  const waiting = new Promise<void>((resolve) => { enqueued = resolve; });
  const queue = createMergeQueue({ append: (type, data) => {
    x.entries.push({ type, data: structuredClone(data) });
    if ((data as { op?: string }).op === "enqueue") enqueued();
  } });
  x.nodes.mqueue = queue;
  let clock = 1000;
  x.ports.now = () => clock; // waitMs: from the acquire call to the grant
  const a = x.merge({ branch: form.branch });
  while (x.reviews.length === 0) await new Promise<void>((resolve) => setImmediate(resolve)); // A is in its review
  const b = x.merge({ branch: docs.branch });
  // the barrier: B's enqueue entry (without the lock B runs on and finishes first)
  const first = await Promise.race([waiting.then(() => "queued"), b.then(() => "B finished")]);
  assert.equal(first, "queued", "B waits for A's lock");
  assert.equal(x.reviews.length, 1, "no review of B while A holds the lock");
  clock += 250;
  open();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.status, "merged", ra.detail);
  assert.equal(rb.status, "merged", rb.detail);
  // B was rebased onto A's merge: the parent is A's commit, then B's; ff-only, each merged tree = its reviewed tree
  assert.equal(x.r.git(["rev-parse", `${rb.commit}~1`]), ra.commit);
  assert.equal(x.r.git(["rev-parse", root.branch]), rb.commit);
  assert.deepEqual(x.reviews.map((r) => r.commit), [ra.commit, rb.commit]);
  assert.equal(x.r.git(["rev-parse", `${root.branch}^{tree}`]), x.r.git(["rev-parse", `${x.reviews[1]!.commit}^{tree}`]));
  // the order on the queue's entries and lines
  const target = root.branch;
  assert.deepEqual(x.entries.filter((e) => e.type === MQUEUE_TYPE).map((e) => [e.data.target, e.data.child, e.data.op]), [
    [target, id(form.branch), "acquire"], [target, id(docs.branch), "enqueue"], [target, id(form.branch), "release"],
    [target, id(docs.branch), "acquire"], [target, id(docs.branch), "release"]]);
  assert.deepEqual(x.mqueueLines.map((l) => [l.node, l.target, l.branch, l.outcome]), [
    [id(form.branch), target, form.branch, "merged"], [id(docs.branch), target, docs.branch, "merged"]]);
  assert.equal(x.mqueueLines[0]!.waitMs, 0);
  assert.equal(x.mqueueLines[1]!.waitMs, 250);
  assert.deepEqual(queue.snapshot(), {});
});
