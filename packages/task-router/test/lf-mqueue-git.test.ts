// Local-first plan LF11.T4– (spec MQ-1 b, MQ-2; design §5.2, §12.14; plan S45, D70): the merge queue against real git. A local-first
// node behind its target is rebased onto the target's tip in its own worktree, never refused as `behind`; a rebase that changes the
// tree is reviewed again (`rereview: true`); an unchanged commit and tree reuse their approval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeRig } from "./node-rig.ts";
import { startNode } from "../core/local/branchtool.ts";
import { commitSplit } from "../core/local/split.ts";
import { APPROVAL_TYPE } from "../core/local/merge.ts";
import { REVISE, finding } from "./merge-rig.ts";
import { createMergeQueue, MQUEUE_TYPE } from "../core/local/mqueue.ts";
import { tempBase } from "./git-repo.ts";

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

test("split files", async () => {
  // D85, Q26 (LF11.T5a): the router's split files never reach the main branch: after the rebase, one commit on the root's branch
  // removes `<plans.dir>/split/**`; the review and the approval are of that commit; a node→parent merge keeps them
  const x = nodeRig();
  const dir = x.settings.plans.dir, root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  x.r.commit("docs/auth.md", "one\n", "plan", root.worktree);
  const plan = { summary: "one", children: [{ slug: "form", goal: "do form", files: ["form.ts"], estimate: { lines: 2, kind: "code" as const }, check: "true" }] };
  assert.equal(x.tree.apply({ op: "split", node: "auth", plan }), undefined);
  assert.equal((await commitSplit(x.git, root.worktree, dir, "auth", plan)).ok, true);
  const s = await startNode({ git: x.git, store: x.store, settings: x.settings }, x.nodes, { parent: "auth", child: "form" }, x.r.dir);
  if (!s.ok) throw new Error(s.errors.join("; "));
  // more than 150 lines: the root's merge up takes its integration review (CON-13, LF11.T8b)
  x.r.commit("form.ts", Array.from({ length: 160 }, (_, i) => `l${i}\n`).join(""), "form", s.value.worktree);
  x.r.commit(`${dir}/split/auth.form.json`, "{}\n", "a child's split file", s.value.worktree);
  const kid = await x.merge({ branch: s.value.branch });
  assert.equal(kid.status, "merged", kid.detail);
  // a node→parent merge keeps its split files
  const files = (rev: string) => x.r.git(["ls-tree", "-r", "--name-only", rev]).split("\n");
  assert.deepEqual(files(root.branch).filter((f) => f.startsWith(`${dir}/split/`)), [`${dir}/split/auth.form.json`, `${dir}/split/auth.json`]);
  // main moves (the root is rebased first); the main checkout turns dirty while the root's review runs: approved, not merged
  x.r.commit("main.txt", "moved\n", "main moves");
  const before = x.reviews.length;
  x.hooks.review = () => { x.hooks.review = undefined; writeFileSync(join(x.r.dir, "main.txt"), "dirty\n"); };
  const first = await x.merge({ branch: root.branch });
  assert.deepEqual([first.status, first.reason], ["refused", "main-dirty"], first.detail);
  assert.equal(x.reviews.length, before + 1);
  const reviewed = x.reviews.at(-1)!;
  const tip = x.r.git(["rev-parse", root.branch]);
  assert.equal(reviewed.commit, tip, "the review reads the commit after the removal");
  assert.equal(x.r.git(["log", "-1", "--format=%s", tip]), `task-router: the split plans leave ${root.branch} (D85)`);
  assert.deepEqual(files(tip).filter((f) => f.startsWith(`${dir}/split/`)), []);
  assert.equal(x.r.git(["diff", "--name-only", `${tip}~1`, tip]), `${dir}/split/auth.form.json\n${dir}/split/auth.json`);
  assert.ok(!String(reviewed.input).includes("/split/"), String(reviewed.input));
  const approval = x.entries.filter((e) => e.type === APPROVAL_TYPE).at(-1)!.data;
  assert.deepEqual([approval.commit, approval.tree], [tip, x.r.git(["rev-parse", `${tip}^{tree}`])]);
  // the next request: no split file left, no new commit, the approval reused; the main branch's tree has no split path
  x.r.git(["checkout", "-q", "--", "main.txt"]);
  const second = await x.merge({ branch: root.branch });
  assert.equal(second.status, "merged", second.detail);
  assert.equal(second.commit, tip);
  assert.equal(x.reviews.length, before + 1, "no re-review after the approval");
  assert.deepEqual(files("main").filter((f) => f.includes("split/")), []);
});

// rv-lf11 N3: the root's split files are the tracked ones: an ignored stray under `<plans.dir>/split/` (and no tracked split file)
// is no split file to drop, never a `git` error
test("split files: an ignored stray is none", async () => {
  const x = nodeRig();
  const dir = x.settings.plans.dir, root = await x.node({ slug: "auth", estimate: { kind: "code", lines: 2 } });
  x.r.commit(".gitignore", "*.tmp\n", "ignore", root.worktree);
  x.r.commit("lib.ts", "a\n", "work", root.worktree);
  mkdirSync(join(root.worktree, dir, "split"), { recursive: true });
  writeFileSync(join(root.worktree, dir, "split", "stray.tmp"), "x\n");
  const tip = x.r.git(["rev-parse", "HEAD"], root.worktree);
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.equal(r.commit, tip, "no removal commit");
});

// rv-lf11 M1: the rebase and its abort are one port; an abort that fails leaves the worktree mid-rebase, and the answer says so
test("MQ-2: a failed rebase --abort is a git error naming the worktree", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  x.r.commit("form.ts", "the parent\n", "the parent moves", root.worktree);
  const real = x.ports.git.rebase!;
  let aborts = 0;
  x.ports.git = { ...x.ports.git, rebase: { run: real.run, abort: async () => { aborts++; return { ok: false, err: "index.lock exists" }; } } };
  const r = await x.merge({ branch: child.branch });
  assert.deepEqual([r.status, r.reason], ["error", "git"], r.detail);
  assert.equal(aborts, 1);
  assert.ok(r.detail.includes(child.worktree) && r.detail.includes("git rebase --abort") && r.detail.includes("index.lock exists"), r.detail);
  assert.ok(!r.detail.includes("the rebase was aborted"), r.detail);
  assert.equal(x.reviews.length, 0);
  // the worktree is mid-rebase as reported; an abort there restores the branch
  x.r.git(["rebase", "--abort"], child.worktree);
  assert.equal(x.r.git(["status", "--porcelain"], child.worktree), "");
});

// rv-lf11 M2: a ladder step is never taken inside the merge lock (its first step may be an awaited cloud contact): each site that
// enters the ladder from a merge (an integration revise, a leaf's rounds used up, a batch revise, a `verify` trip) does so after
// the target's lock is released, its detail unchanged
test("MQ-1: the ladder is entered after the lock's release", async () => {
  const body = (n: number, tag: string) => Array.from({ length: n }, (_, k) => `export const ${tag}${k} = ${k};`).join("\n") + "\n";
  const watch = (x: ReturnType<typeof nodeRig>) => {
    const held: Array<[string, string | null]> = [];
    const holder = () => Object.values(x.mqueue.snapshot()).find((l) => l.holder !== undefined)?.holder ?? null;
    x.ports.ladder = async (e) => { held.push([e.node, holder()]); return { detail: "the ladder: corrective" }; };
    x.ports.verify = async (node) => { held.push([node, holder()]); return "the ladder: split"; };
    return held;
  };
  // an integration revise (no rounds)
  {
    const x = nodeRig(), held = watch(x);
    const { root, child } = await x.shape();
    assert.equal((await x.merge({ branch: child.branch })).status, "merged");
    x.r.commit("src/own.ts", body(160, "own"), "own", root.worktree);
    x.verdicts.push({ ...REVISE, findings: [finding("F1", true, "src/own.ts:1")] });
    const r = await x.merge({ branch: root.branch });
    assert.equal(r.status, "revise", r.detail);
    assert.ok(r.detail.endsWith("an integration review has no rounds: the ladder: corrective"), r.detail);
    assert.deepEqual(held, [["auth", null]]);
  }
  // a leaf's review rounds used up
  {
    const x = nodeRig(), held = watch(x);
    const n = await x.node({ slug: "feat", estimate: { kind: "code", lines: 40 } });
    x.verdicts.push({ ...REVISE, findings: [finding("F1", true, "src/a.ts:1")] }, { ...REVISE, findings: [finding("F1", true, "src/b.ts:1")] });
    x.r.commit("src/a.ts", body(20, "a"), "a", n.worktree);
    assert.equal((await x.merge({ branch: n.branch })).status, "revise");
    x.r.commit("src/b.ts", body(5, "b"), "b", n.worktree);
    const r = await x.merge({ branch: n.branch });
    assert.ok(r.detail.endsWith("the review rounds are used up (2): the ladder: corrective"), r.detail);
    assert.deepEqual(held, [["feat", null]]);
  }
  // a batch revise (CON-9) with the parent's rounds used up
  {
    const x = nodeRig(), held = watch(x);
    x.nodes.arms = () => ({ E4: "on" });
    const app = await x.node({ slug: "app", estimate: { kind: "plan", lines: 0 } });
    const a = await x.node({ parent: "app", slug: "a", estimate: { kind: "code", lines: 20 } });
    x.r.commit("src/a.ts", body(20, "a"), "a", a.worktree);
    assert.equal((await x.merge({ branch: a.branch })).status, "merged");
    x.verdicts.push({ ...REVISE, findings: [finding("F1", true, "src/a.ts:1")] }, { ...REVISE, findings: [finding("F1", true, "src/a.ts:1")] });
    assert.equal((await x.merge({ branch: app.branch })).status, "revise");
    x.r.commit("src/a.ts", "export const fixed = 1;\n", "fix", app.worktree);
    const r = await x.merge({ branch: app.branch });
    assert.ok(r.detail.includes("the batch review of app.a") && r.detail.endsWith("the review rounds are used up (2): the ladder: corrective"), r.detail);
    assert.deepEqual(held, [["app", null]]);
  }
  // a red check that trips `verify`
  {
    const x = nodeRig(), held = watch(x);
    const n = await x.node({ slug: "feat", estimate: { kind: "code", lines: 40 }, check: "false" });
    x.r.commit("src/a.ts", body(20, "a"), "a", n.worktree);
    const r = await x.merge({ branch: n.branch });
    assert.deepEqual([r.status, r.reason], ["refused", "check"], r.detail);
    assert.ok(r.detail.endsWith("; the ladder: split"), r.detail);
    assert.deepEqual(held, [["feat", null]]);
  }
});

// rv-lf11 M3: the op `mqfix` spends the node's one fix before the spawn; a spawn that throws enters the ladder as one that fails
test("MQ-3: a fix whose spawn throws → the ladder", async () => {
  const x = nodeRig(), entered: Array<[string, string]> = [];
  x.ports.mqfix = async () => { throw new Error("no slot"); };
  x.ports.ladder = async (e) => { entered.push([e.node, e.reason]); return { detail: "the ladder: retry-xhigh" }; };
  const n = await x.node({ slug: "feat", estimate: { kind: "code", lines: 4 }, check: "false" });
  x.r.commit("src/a.ts", "a\n", "a", n.worktree);
  const r = await x.merge({ branch: n.branch });
  assert.deepEqual([r.status, r.reason], ["refused", "check"], r.detail);
  assert.equal(x.tree.tree().nodes.feat!.mqfix, true, "the fix is spent");
  assert.deepEqual(entered, [["feat", "check"]]);
  assert.ok(r.detail.endsWith("; the fix could not start: Error: no slot; the ladder: retry-xhigh"), r.detail);
});

// rv-lf11 M6: the router's rebase moves the node's base to the target's tip (tree op `rebase`, replayed on resume): the ladder's,
// the corrective's and the fit check's `base..HEAD` read the node's own work, never the target's newer commits
test("MQ-2: a rebase moves the node's base to the target's tip", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  const moved = x.r.commit("docs/other.md", "x\n", "the parent moves", root.worktree);
  x.verdicts.push({ ...REVISE, findings: [finding("F1", true, "form.ts:1")] });
  const r = await x.merge({ branch: child.branch });
  assert.equal(r.status, "revise", r.detail);
  const n = x.tree.tree().nodes["auth.form"]!;
  assert.equal(n.base, moved);
  assert.equal(x.r.git(["diff", "--name-only", `${n.base}..HEAD`], child.worktree), "form.ts");
  x.tree.restore(x.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }))); // the resume: the replay only
  assert.equal(x.tree.tree().nodes["auth.form"]!.base, moved);
});

// rv-lf11 N6: a request whose signal is aborted before it queues never joins the queue: `aborted`, no `mqueue` line or entry
test("MQ-5: a request aborted before it queues → aborted, no mqueue line", async () => {
  const x = nodeRig();
  const { child } = await x.shape();
  x.ports.signal = AbortSignal.abort();
  const r = await x.merge({ branch: child.branch });
  assert.deepEqual([r.status, r.reason], ["error", "aborted"], r.detail);
  assert.deepEqual(x.mqueueLines, []);
  assert.deepEqual(x.entries.filter((e) => e.type === MQUEUE_TYPE), []);
  assert.deepEqual(x.lines.map((l) => [l.outcome, l.reason]), [["failed", "aborted"]]);
});

// Issue §2.1 (the review's item 2): the queue and the pipeline resolve the repository of a named branch the same way, so a
// request from a session whose cwd is not a repository queues on its node's target instead of merging unqueued.
test("MQ-1 b: a named merge from a non-repository cwd takes the queue's lock", async () => {
  const x = nodeRig();
  const root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  x.r.commit("docs/auth.md", "one\n", "auth", root.worktree);
  const id = Object.values(x.tree.tree().nodes).find((n) => n.branch === root.branch)!.id;
  const r = await x.merge({ branch: root.branch }, tempBase().base);
  assert.equal(r.status, "merged", r.detail);
  assert.ok(r.detail.includes(x.r.dir), r.detail);
  assert.deepEqual(x.entries.filter((e) => e.type === MQUEUE_TYPE).map((e) => [e.data.target, e.data.child, e.data.op]),
    [["main", id, "acquire"], ["main", id, "release"]]);
  assert.deepEqual(x.mqueueLines.map((l) => [l.node, l.target, l.branch, l.outcome]), [[id, "main", root.branch, "merged"]]);
  assert.deepEqual(x.mqueue.snapshot(), {});
});
