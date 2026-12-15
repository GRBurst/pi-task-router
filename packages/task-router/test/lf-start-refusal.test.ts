// Local-first plan LF5.T4 (spec SIZE-4, design §5.3): `start_branch` refuses a package whose estimate is above the session
// tier's budget (`tierBudget(sessionTier, "standard")`); the text names the budget, `maxChildren` and `split`. An `inert` or a
// `plan` estimate is never refused. Size blocks in two places only: here and in the split tool, which refuses such a child
// (review lf56 M2, `lf-split` "SIZE-4 split children"). The gate never refuses on size (`lf-overcap` "no size refusal") and the
// size stages never block (`lf-size-hints`); the property below covers the start replies (review lf56 nit). Real git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SIZE_REFUSAL, startNode, type NodeDeps } from "../core/local/branchtool.ts";
import { createBranchStore } from "../core/local/branches.ts";
import { createGit, gitRunner } from "../core/local/git.ts";
import { createTreeStore } from "../core/local/treestore.ts";
import { parseSettings } from "../core/settings.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { tempRepo } from "./git-repo.ts";
import { LF, treeRig, type Reply } from "./tree-rig.ts";
import { createMergeQueue } from "../core/local/mqueue.ts";

const est = (lines: number, kind = "code") => ({ goal: "do it", check: "true", estimate: { lines, kind } });

test("SIZE-4", async () => {
  const s = treeRig();
  const replies: Reply[] = [];
  const start = async (p: Record<string, unknown>) => { const r = await s.start(p); replies.push(r); return r; };
  // standard (E2 disabled): 150 lines; one more is refused, naming the budget, maxChildren and split
  const no = await start({ slug: "big", ...est(151) });
  assert.equal(no.isError, true);
  const text = no.content[0]!.text;
  assert.ok(text.startsWith(SIZE_REFUSAL), text);
  assert.ok(text.includes("150 changed lines") && text.includes("5 children") && text.includes("split"), text);
  assert.deepEqual(s.nodes(), [], "a refusal starts no node");
  // at the budget, inert and plan estimates of any size start
  for (const [slug, p] of [["fits", est(150)], ["docs", est(5000, "inert")], ["req", est(9000, "plan")]] as const) {
    const r = await start({ slug, ...p });
    assert.equal(r.isError, undefined, `${slug}: ${r.content[0]!.text}`);
  }
  // a package of a split brings its estimate: above the budget it is refused too (a backstop: the split tool refuses such a child
  // already, review lf56 M2, `lf-split` "SIZE-4 split children"; this split is applied to the store directly)
  assert.equal(s.h.router.tree.apply({ op: "split", node: "req", plan: { summary: "s", children: [
    { slug: "a", goal: "g", files: ["a.ts"], estimate: { lines: 200, kind: "code" }, check: "true" },
    { slug: "b", goal: "g", files: ["b.ts"], estimate: { lines: 20, kind: "code" }, check: "true" }] } }), undefined);
  assert.ok((await start({ parent: "req", child: "a" })).content[0]!.text.startsWith(SIZE_REFUSAL));
  assert.equal((await start({ parent: "req", child: "b" })).isError, undefined);
  // property: only the refused starts carry the refusal's prefix
  assert.deepEqual(replies.map((r) => r.content[0]!.text.startsWith(SIZE_REFUSAL)), [true, false, false, false, true, false]);
});

// Issue docs/local-mode/issue-split-tree-entry-friction.md §1: the refusal an operator entering a split tree meets, and `split`
// then answers "no active node", names the way through — start the node with an estimate of kind `plan`, which is never refused
// and which `startNode` classifies as a plan node. Every start whose estimate the call gives gets it (the code's predicate is
// `pkg === undefined`); only a package of a recorded split, whose estimate the plan holds and the call may not replace, keeps
// the plain split advice.
test("SIZE-4 the refusal of a request node names the way through", async () => {
  const s = treeRig();
  const no = await s.start({ slug: "big", ...est(151) });
  assert.equal(no.isError, true);
  const text = no.content[0]!.text;
  assert.ok(text.includes('estimate {lines: 0, kind: "plan"}'), text);
  assert.ok(text.includes("never refused"), text);
  assert.ok(text.includes("5 children") && text.includes("split"), text);
  assert.deepEqual(s.nodes(), [], "a refusal starts no node");
  // the same refusal of a package child of a split: the plan gives its estimate, so no plan-estimate escape there
  assert.equal((await s.start({ slug: "req", ...est(9000, "plan") })).isError, undefined);
  assert.equal(s.h.router.tree.apply({ op: "split", node: "req", plan: { summary: "s", children: [
    { slug: "a", goal: "g", files: ["a.ts"], estimate: { lines: 200, kind: "code" }, check: "true" },
    { slug: "b", goal: "g", files: ["b.ts"], estimate: { lines: 20, kind: "code" }, check: "true" }] } }), undefined);
  const pkg = (await s.start({ parent: "req", child: "a" })).content[0]!.text;
  assert.ok(pkg.startsWith(SIZE_REFUSAL), pkg);
  assert.ok(!pkg.includes('kind: "plan"'), pkg);
  assert.ok(pkg.includes("split it"), pkg);
  // review F2: the escape belongs to every start whose estimate the call gives — a slug that is no package of the parent's split
  // takes its estimate from the call too, and would otherwise keep the circular "split it" text
  const loose = (await s.start({ parent: "req", slug: "extra", ...est(900) })).content[0]!.text;
  assert.ok(loose.startsWith(SIZE_REFUSAL), loose);
  assert.ok(loose.includes('estimate {lines: 0, kind: "plan"}'), loose);
  assert.deepEqual(s.nodes().map((l) => l.taskId), ["req"], "no node started");
});

// Issue docs/local-mode/issue-split-tree-entry-friction.md §1, review F3: the plan-estimate route is offered only for a node
// the tree does not hold yet. Re-activating a node adds no tree op, so it keeps its recorded estimate and kind: for one the
// "the node is then a plan node" claim is false and the next over-budget start would be refused again. It keeps the plain advice.
test("SIZE-4 the plan-estimate route is not offered to a node the tree already holds", async () => {
  const s = treeRig();
  assert.equal((await s.start({ slug: "big", ...est(150) })).isError, undefined);
  const again = await s.start({ slug: "big", ...est(900) });
  assert.equal(again.isError, true);
  const text = again.content[0]!.text;
  assert.ok(text.startsWith(SIZE_REFUSAL), text);
  assert.ok(!text.includes('kind: "plan"'), text);
  assert.ok(text.includes("split it"), text);
  // the re-activation kept the recorded estimate and kind: that is why the route would be false for this node
  assert.deepEqual((s.h.router.tree.tree().nodes as Record<string, any>)["big"]!.estimate, { lines: 150, kind: "code" });
});

test("SIZE-4 the session's tier: E2 large → 300 lines", async () => {
  const r = tempRepo(), settings = parseSettings({ ...LF }).settings;
  const nodes: NodeDeps = { tree: createTreeStore(() => undefined), localFirst: () => true, caps: () => settings.localFirst.tree,
    strategy: localFirst(settings), arms: () => ({ E2: "large" }), reviewArms: () => ({}), units: () => ({}), childArms: () => ({}),
    ladderArms: () => ({}), requestArms: () => ({}),
    mqueue: createMergeQueue(), log: { node() {}, split() {}, contact() {}, ladder() {}, mqueue() {} } };
  const d = { git: createGit(gitRunner("git", r.env)), store: createBranchStore(() => undefined), settings };
  assert.equal((await startNode(d, nodes, { slug: "x", ...est(300) }, r.dir)).ok, true);
  const no = await startNode(d, nodes, { slug: "y", ...est(301) }, r.dir);
  assert.ok(!no.ok && no.errors[0]!.startsWith(SIZE_REFUSAL) && no.errors[0]!.includes("300 changed lines (tier large)"), JSON.stringify(no));
});
