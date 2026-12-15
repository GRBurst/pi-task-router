// Local-first plan LF4.T11a–f, T12a (spec TREE-7, TREE-14; D65): a node merges into its parent node's branch. The target is
// the parent node's branch and tip (the root's and a nodeless branch's: the main branch); `behind`, the size, the red run and
// the review diff take the target's tip as base; a node→parent merge fast-forwards the parent in its worktree and never pushes
// or records a main-ref; the guard protects an open parent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAIN_REF_TYPE, reasonText, targetOf } from "../core/local/merge.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { replay, type Node, type TreeOp } from "../core/local/tree.ts";
import { startNode } from "../core/local/branchtool.ts";
import { fakeGit } from "./fake-git.ts";
import { REVISE } from "./merge-rig.ts";
import { nodeRig } from "./node-rig.ts";
import { treeRig } from "./tree-rig.ts";
import { MERGE_REASON } from "../core/local/gitcmd.ts";

const A = "a".repeat(40), B = "b".repeat(40);
const nodeAt = (id: string, parent?: string): Node => ({ id, ...(parent !== undefined && { parent }), depth: parent === undefined ? 0 : 1,
  kind: "leaf", branch: `lm/${id}`, worktree: `/r/x.worktrees/lm--${id}`, base: A, profile: "local-first", estimate: { lines: 1, kind: "code" },
  state: "active", started: [], merged: [], contacts: {}, ladder: [], effort: "medium" });

test("TREE-7 target", async () => {
  const g = fakeGit({ repos: [{ root: "/r/x" }] });
  g.repos.get("/r/x")!.refs.set("lm/auth", B);
  const tree = replay([{ op: "add", node: nodeAt("auth") }, { op: "add", node: nodeAt("auth.form", "auth") }] as TreeOp[]);
  const main = { name: "main", sha: A };
  // a child node → its parent node's branch and tip
  const t = await targetOf(g.git, "/r/x", tree, "lm/auth.form", main);
  assert.deepEqual([t?.name, t?.sha, t?.parent?.id], ["lm/auth", B, "auth"]);
  // the root, a nodeless branch, no tree → the main branch
  for (const [tr, branch] of [[tree, "lm/auth"], [tree, "lm/legacy"], [undefined, "lm/auth.form"]] as const)
    assert.deepEqual(await targetOf(g.git, "/r/x", tr, branch, main), main, branch);
  // a parent whose branch is gone: no target
  g.repos.get("/r/x")!.refs.delete("lm/auth");
  assert.equal(await targetOf(g.git, "/r/x", tree, "lm/auth.form", main), undefined);
});

test("TREE-7 base", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  const tips = [x.r.git(["rev-parse", root.branch]), x.r.git(["rev-parse", child.branch])] as const;
  const r = await x.merge({ branch: child.branch });
  assert.notEqual(r.reason, "behind", r.detail);
  // the size against the parent's tip: the child's two lines, not the root's plan or main's commit
  const st = await x.git.numstat(x.r.dir, ...tips);
  assert.deepEqual([x.lines[0]?.nLines, x.lines[0]?.nFiles], [st!.reduce((a, f) => a + f.added + f.deleted, 0), 1]);
  assert.equal(x.lines[0]?.nLines, 2);
});

test("TREE-7 red-run base", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  // the red run's base: the HEAD of its temporary worktree while the check runs
  const bases: string[] = [], run = x.ports.run;
  x.ports.run = (cmd, cwd, ms, signal) => { if (cwd.includes("/red-")) bases.push(x.r.git(["rev-parse", "HEAD"], cwd)); return run(cmd, cwd, ms, signal); };
  x.verdicts.push(REVISE);
  const r = await x.merge({ branch: child.branch });
  assert.equal(r.status, "revise", r.detail);
  const rootTip = x.r.git(["rev-parse", root.branch]), childTip = x.r.git(["rev-parse", child.branch]);
  assert.deepEqual(bases, [rootTip]);
  const input = String(x.reviews[0]?.input);
  assert.ok(input.includes(`Diff ${rootTip}..${childTip}`), input);
  assert.ok(input.includes("form.ts") && !input.includes("docs/auth.md") && !input.includes("main.txt"), input);
  assert.equal(x.store.get(x.r.dir, child.branch)?.base, rootTip);
});

/** The root `auth` with a plan commit and its child `auth.form` with one commit, main not moved; a bare remote `origin`. */
async function pushShape(x: ReturnType<typeof nodeRig>) {
  const remote = join(x.r.base, "remote.git");
  x.r.git(["init", "-q", "--bare", remote]);
  x.r.git(["remote", "add", "origin", remote]);
  const root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  x.r.commit("docs/auth.md", "one\n", "plan", root.worktree);
  const child = await x.node({ parent: "auth", slug: "form", estimate: { kind: "code", lines: 2 } });
  const tip = x.r.commit("form.ts", "a\nb\n", "form", child.worktree);
  const pushed = () => x.r.git(["for-each-ref", "--format=%(refname)"], remote);
  return { remote, root, child, tip, pushed };
}

test("TREE-7 no push", async () => {
  const x = nodeRig({ mergeGate: { push: true } });
  const { remote, root, child, tip, pushed } = await pushShape(x);
  const before = x.r.git(["rev-parse", root.branch]);
  const r = await x.merge({ branch: child.branch });
  // node → parent: the parent's branch fast-forwarded in its worktree (in sync, clean), nothing pushed
  assert.equal(r.status, "merged", r.detail);
  assert.equal(r.pushed, undefined);
  assert.equal(r.detail.startsWith(`merged ${child.branch} into ${root.branch} at ${tip.slice(0, 7)}`), true, r.detail);
  assert.equal(x.r.git(["rev-parse", root.branch]), tip);
  assert.equal(x.r.git(["rev-parse", "HEAD"], root.worktree), tip);
  assert.equal(x.r.git(["status", "--porcelain"], root.worktree), "");
  assert.equal(pushed(), "");
  assert.deepEqual([x.lines[0]?.target, x.lines[0]?.base], [root.branch, before]);
  // the node is merged: one op, the parent counts it
  assert.equal(x.tree.tree().nodes["auth.form"]?.state, "merged");
  assert.deepEqual(x.tree.tree().nodes["auth"]?.merged, ["form"]);
  assert.deepEqual(x.nodeLines.filter((l) => l.outcome === "merged").map((l) => l.node), ["auth.form"]);
  // root → main: pushed once, as today
  const m = await x.merge({ branch: root.branch });
  assert.equal(m.status, "merged", m.detail);
  assert.equal(m.pushed, true);
  assert.equal(x.r.git(["rev-parse", "main"], remote), tip);
});

test("TREE-7 no push: a dirty parent worktree", async () => {
  const x = nodeRig({ mergeGate: { push: true } });
  const { root, child, pushed } = await pushShape(x);
  const before = x.r.git(["rev-parse", root.branch]);
  writeFileSync(join(root.worktree, "scratch"), "s\n");
  const r = await x.merge({ branch: child.branch });
  assert.deepEqual([r.status, r.reason], ["refused", "dirty"], r.detail);
  assert.equal(r.detail, reasonText("dirty", { worktree: root.worktree }));
  assert.equal(x.r.git(["rev-parse", root.branch]), before);
  assert.equal(x.tree.tree().nodes["auth.form"]?.state, "active");
  assert.equal(pushed(), "");
});

test("TREE-7 parent without a worktree", async () => {
  // review m8: a parent whose worktree is gone moves by a compare-and-swap update-ref from its tip, never pushed
  const x = nodeRig({ mergeGate: { push: true } });
  const { root, child, tip, pushed } = await pushShape(x);
  x.r.git(["worktree", "remove", "--force", root.worktree]);
  const r = await x.merge({ branch: child.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.equal(x.r.git(["rev-parse", root.branch]), tip);
  assert.deepEqual([r.pushed, pushed()], [undefined, ""]);
});

test("TREE-7 main-ref", async () => {
  const x = nodeRig();
  const { root, child, tip } = await pushShape(x);
  const refs = () => x.entries.filter((e) => e.type === MAIN_REF_TYPE).map((e) => e.data);
  assert.equal((await x.merge({ branch: child.branch })).status, "merged");
  assert.deepEqual(refs(), []); // node → parent: none
  assert.equal((await x.merge({ branch: root.branch })).status, "merged");
  assert.deepEqual(refs(), [{ repo: x.r.dir, branch: "main", sha: tip }]); // root → main: one
});

test("TREE-7 guard", async () => {
  const s = treeRig();
  /** The main session's git guard on `git commit` in `cwd`: its block reasons. */
  const blocks = async (cwd: string) => (await Promise.all(s.h.f.fire("tool_call", { toolName: "bash", toolCallId: `t${Math.random()}`,
    input: { command: "git commit -qm x" } }, { ...s.ctx, cwd }))).filter((x) => x !== undefined).map((x) => (x as { reason: string }).reason);
  const root = (await s.start({ slug: "auth", goal: "add a login", check: "true", estimate: { kind: "plan", lines: 0 } })).details;
  assert.deepEqual(await blocks(root.worktree), [], "no child yet");
  assert.equal(s.h.router.tree.apply({ op: "split", node: "auth", plan: { summary: "two", children: [
    { slug: "form", goal: "the form", files: ["form.ts"], estimate: { lines: 2, kind: "code" }, check: "true" },
    { slug: "docs", goal: "the docs", files: ["docs.md"], estimate: { lines: 0, kind: "inert" }, check: "true" }] } }), undefined);
  const form = (await s.start({ parent: "auth", child: "form" })).details;
  await s.start({ parent: "auth", child: "docs" });
  // the parent has open children: the main's direct commit on its branch is blocked; the child's own branch is not
  assert.deepEqual(await blocks(root.worktree), [MERGE_REASON("lm/auth")]);
  assert.deepEqual(await blocks(form.worktree), []);
  assert.equal(s.h.router.tree.apply({ op: "state", node: "auth.form", state: "merged" }), undefined);
  assert.deepEqual(await blocks(root.worktree), [MERGE_REASON("lm/auth")], "one child is still open");
  assert.equal(s.h.router.tree.apply({ op: "state", node: "auth.docs", state: "merged" }), undefined);
  assert.deepEqual(await blocks(root.worktree), [], "after the last child merged");
  assert.deepEqual(await blocks(s.r.dir), [MERGE_REASON("main")]);
});

/** The root `auth` with a plan commit, split into `form` and `docs`, both started; `kid(slug)` starts one by start_branch. */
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

test("TREE-7 open children", async () => {
  // review M1 (D65): a node with a started child not merged yet never merges; partial work never reaches main
  const x = nodeRig();
  const { root, form, docs } = await twoKids(x);
  const main = x.mainSha();
  assert.equal((await x.merge({ branch: form.branch })).status, "merged");
  const r = await x.merge({ branch: root.branch });
  assert.deepEqual([r.status, r.reason], ["refused", "blocked"], r.detail);
  assert.equal(r.detail, `${root.branch} has started children that are not merged: ${docs.branch}; merge them first (request_merge)`);
  assert.equal(x.mainSha(), main);
  assert.equal(x.tree.tree().nodes["auth"]?.state, "split");
  assert.equal(x.store.get(x.r.dir, root.branch)?.state, "active");
  // the last child merges (rebased onto its parent first), then the node does
  x.r.git(["rebase", "-q", root.branch], docs.worktree);
  assert.equal((await x.merge({ branch: docs.branch })).status, "merged");
  const tip = x.r.git(["rev-parse", root.branch]);
  const m = await x.merge({ branch: root.branch });
  assert.equal(m.status, "merged", m.detail);
  assert.equal(x.mainSha(), tip);
});

test("TREE-7 second sibling behind", async () => {
  // review M2: the second sibling is behind its parent after the first merged; the text names the parent, not main (a git port
  // without a rebase); MQ-2 (LF11.T4): with one, the sibling is rebased onto its parent's tip and merged
  const x = nodeRig();
  const { root, form, docs } = await twoKids(x);
  assert.equal((await x.merge({ branch: form.branch })).status, "merged");
  const git = x.ports.git, formTip = x.r.git(["rev-parse", root.branch]);
  x.ports.git = { ...git, rebase: undefined };
  const r = await x.merge({ branch: docs.branch });
  assert.deepEqual([r.status, r.reason], ["refused", "behind"], r.detail);
  assert.equal(r.detail, reasonText("behind", { main: root.branch }));
  assert.ok(r.detail.startsWith(`${root.branch} is not an ancestor`), r.detail);
  x.ports.git = git;
  const m = await x.merge({ branch: docs.branch });
  assert.equal(m.status, "merged", m.detail);
  assert.equal(x.r.git(["rev-parse", `${m.commit}~1`]), formTip);
  assert.equal(x.r.git(["rev-parse", root.branch]), m.commit);
});

test("TREE-14", async () => {
  const x = nodeRig();
  await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  const child = (slug: string) => ({ slug, goal: `do ${slug}`, files: [`src/${slug}/**`], estimate: { lines: 5, kind: "code" as const }, check: "true", forbidden: [`src/${slug}/secret.ts`] });
  assert.equal(x.tree.apply({ op: "split", node: "auth", plan: { summary: "three", children: [child("out"), child("bad"), child("ok")] } }), undefined);
  const kid = async (slug: string, files: string[]) => {
    const r = await startNode({ git: x.git, store: x.store, settings: x.settings }, x.nodes, { parent: "auth", child: slug }, x.r.dir);
    if (!r.ok) throw new Error(r.errors.join("; "));
    for (const f of files) x.r.commit(f, "a\n", f, r.value.worktree);
    return x.merge({ branch: r.value.branch });
  };
  // outside the split child's files; inside them but forbidden: refused scope, naming the path
  const out = await kid("out", ["src/out/a.ts", "src/other.ts"]);
  assert.deepEqual([out.status, out.reason], ["refused", "scope"], out.detail);
  assert.ok(out.detail.endsWith(": src/other.ts"), out.detail);
  const bad = await kid("bad", ["src/bad/secret.ts"]);
  assert.deepEqual([bad.reason, bad.detail.endsWith(": src/bad/secret.ts")], ["scope", true], bad.detail);
  // inside, and the router's own split file (its submit_split): no scope refusal
  const ok = await kid("ok", ["src/ok/a.ts", `${x.settings.plans.dir}/split/auth.ok.json`]);
  assert.equal(ok.status, "merged", ok.detail);
});

test("TREE-14 a contract entry that names a directory holds its subtree (design-split-dir-globs)", async () => {
  const x = nodeRig();
  await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  const child = (slug: string, files: string[], forbidden?: string[]) => ({ slug, goal: `do ${slug}`, files,
    estimate: { lines: 5, kind: "code" as const }, check: "true", ...(forbidden !== undefined && { forbidden }) });
  // a record written before the change: `src/dir/` names the directory, `src/keep/old/` forbids one below it, `src/bare` a path
  assert.equal(x.tree.apply({ op: "split", node: "auth", plan: { summary: "three", children: [
    child("dir", ["src/dir/"]), child("keep", ["src/keep/**"], ["src/keep/old/"]), child("bare", ["src/bare"])] } }), undefined);
  assert.deepEqual(x.tree.tree().nodes.auth!.split!.children[0]!.files, ["src/dir/"], "the tree keeps the record verbatim");
  const kid = async (slug: string, files: string[]) => {
    const r = await startNode({ git: x.git, store: x.store, settings: x.settings }, x.nodes, { parent: "auth", child: slug }, x.r.dir);
    if (!r.ok) throw new Error(r.errors.join("; "));
    for (const f of files) x.r.commit(f, "a\n", f, r.value.worktree);
    return x.merge({ branch: r.value.branch });
  };
  // read with the subtree: a file below `src/dir/` is inside the contract, however deep (the gate used to refuse it)
  assert.equal((await kid("dir", ["src/dir/a.ts", "src/dir/ui/b.ts"])).status, "merged");
  // a forbidden directory forbids its subtree: refused scope, naming the path
  const bad = await kid("keep", ["src/keep/old/x.ts"]);
  assert.deepEqual([bad.status, bad.reason, bad.detail.endsWith(": src/keep/old/x.ts")], ["refused", "scope", true], bad.detail);
  // a bare name is a literal path, not a guess: a file below it stays outside the contract
  const no = await kid("bare", ["src/bare/a.ts"]);
  assert.deepEqual([no.status, no.reason, no.detail.endsWith(": src/bare/a.ts")], ["refused", "scope", true], no.detail);
  // after the merges, not only before them: the read normalizes a copy, the tree keeps the record as it was written
  assert.deepEqual(x.tree.tree().nodes.auth!.split!.children.map((c) => c.files), [["src/dir/"], ["src/keep/**"], ["src/bare"]],
    "the tree keeps the record verbatim after contractOf read it");
});

// LF6.T12 (REV-8, D59): local-first refuses a dirty target checkout (main's, a parent node's worktree) before any contact; the
// legacy gate keeps its order (the review, then main-dirty at the move).
test("REV-8", async () => {
  const x = nodeRig();
  const n = await x.node({ slug: "solo", estimate: { kind: "code", lines: 10 } });
  x.r.commit("solo.ts", "a\n", "solo", n.worktree);
  writeFileSync(join(x.r.dir, "scratch"), "s\n");
  const r = await x.merge({ branch: n.branch });
  assert.deepEqual([r.status, r.reason, x.reviews.length], ["refused", "main-dirty", 0], r.detail);
  assert.equal(r.detail, reasonText("main-dirty", { checkout: x.r.dir }));
  // a node → parent merge with a dirty parent worktree: refused `dirty`, no ticket
  const y = nodeRig();
  const { root, child } = await y.shape();
  writeFileSync(join(root.worktree, "scratch"), "s\n");
  const c = await y.merge({ branch: child.branch });
  assert.deepEqual([c.status, c.reason, y.reviews.length], ["refused", "dirty", 0], c.detail);
  // a branch without a node: reviewed first, refused at the move
  const b = await x.start("legacy");
  x.r.commit("legacy.ts", "a\n", "legacy", b.worktree);
  const l = await x.merge({ branch: b.branch });
  assert.deepEqual([l.status, l.reason, x.reviews.length], ["refused", "main-dirty", 1], l.detail);
});
