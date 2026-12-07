// Local-first plan LF4.T9 (spec §2.3, TREE-4, TREE-12 a, TREE-11): the main's `split` tool. E16 = `local` (the default): the
// main's split of the root is the top-level plan. It validates, commits the canonical file on the node's branch in the node's
// worktree (never on the main branch), sets the node `split`, writes one `split` line and one `node` line. Real git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderSplit } from "../core/local/split.ts";
import type { SplitPlan } from "../core/local/tree.ts";
import { parseSettings } from "../core/settings.ts";
import { provideSkills } from "./harness.ts";
import { topPlanFlow, type SplitDeps } from "../core/local/splittool.ts";
import { createTreeStore } from "../core/local/treestore.ts";
import type { Node } from "../core/local/tree.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { LF, treeRig } from "./tree-rig.ts";

const ROOT = { slug: "auth", goal: "add a login", check: "true", estimate: { kind: "plan", lines: 0 } };
const PLAN: SplitPlan = { summary: "two packages", children: [
  { slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "true", forbidden: ["src/db/**"] },
  { slug: "docs", goal: "document it", files: ["docs/login.md"], estimate: { lines: 0, kind: "inert" }, check: "true" },
] };
const FILE = "docs/plans/split/auth.json";

test("TREE-12 local", async () => {
  const s = treeRig();
  assert.ok(s.h.f.tools.has("split") && s.h.f.active.has("split"), "a local-first tool (S34a)");
  await s.start(ROOT);
  const mainTip = s.r.git(["rev-parse", "main"]);
  // node absent = the root
  const x = await s.call("split", { summary: PLAN.summary, children: PLAN.children });
  assert.equal(x.isError, undefined, x.content[0]!.text);
  assert.deepEqual([x.details.node, x.details.file, x.details.children], ["auth", FILE, ["form", "docs"]]);
  // committed on the root's branch, by itself; the main branch did not move
  assert.equal(s.r.git(["rev-parse", "main"]), mainTip, "not on the main branch");
  assert.equal(s.r.git(["rev-parse", "lm/auth"]), x.details.commit);
  assert.equal(s.r.git(["show", `lm/auth:${FILE}`]) + "\n", renderSplit("auth", PLAN));
  assert.equal(s.r.git(["diff", "--name-only", `${mainTip}..lm/auth`]), FILE);
  // the op, the state, the lines (TREE-11)
  assert.deepEqual(s.ops().at(-1), { v: 1, op: "split", node: "auth", plan: PLAN });
  assert.deepEqual(s.h.router.tree.tree().nodes.auth!.state, "split");
  const planLines = renderSplit("auth", PLAN).trimEnd().split("\n").length;
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => [l.taskId, l.node, l.reason, l.children, l.depth, l.planLines]),
    [["auth", "auth", "choice", 2, 0, planLines]]);
  assert.deepEqual(s.nodes().map((l) => [l.taskId, l.outcome, l.fanout]), [["auth", "started", 0], ["auth", "split", 2]]);
  // review lf56 m5: the main session's id
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split" || l.event === "node").map((l) => l.sessionId), ["s-main", "s-main", "s-main"]);
  // a second split of the same node is refused, and changes nothing
  const again = await s.call("split", { node: "auth", ...PLAN });
  assert.deepEqual([again.isError, again.content[0]!.text], [true, "node auth is split: only an active node splits"]);
  assert.equal(s.r.git(["rev-parse", "lm/auth"]), x.details.commit);
  // a named node: a package splits on its own branch
  await s.start({ parent: "auth", child: "form" });
  const sub = await s.call("split", { node: "auth.form", summary: "one", children: [{ ...PLAN.children[0]!, slug: "inputs" }] });
  assert.equal(sub.isError, undefined, sub.content[0]!.text);
  assert.equal(s.r.git(["diff", "--name-only", "lm/auth..lm/auth.form"]), "docs/plans/split/auth.form.json");
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => [l.node, l.depth]), [["auth", 0], ["auth.form", 1]]);
});

test("TREE-12 local refusals: one reason per violation, nothing written", async () => {
  const s = treeRig();
  const reason = async (p: Record<string, unknown>) => { const x = await s.call("split", p); assert.equal(x.isError, true, JSON.stringify(p)); return x.content[0]!.text; };
  assert.equal(await reason(PLAN), "no active node: start the request node with start_branch, or give node");
  await s.start(ROOT);
  assert.equal(await reason({ summary: "", children: [] }), "summary: must be 1 to 400 characters; children: 0; a split has 1 to maxChildren 5");
  assert.equal(await reason({ node: "nope", ...PLAN }), "unknown node");
  assert.deepEqual([s.ops().length, s.h.lines().filter((l) => l.event === "split").length], [1, 0]);
});

// LF19.T1 (local mode retired, D59; superseded by RET-1 a, TREE-12): `mode: "local"` starts local-first, so it has split (the legacy
// local mode had none)
test("TREE-12 local: cloud-first takes split out of the active set; `mode: \"local\"` has split", async () => {
  const s = treeRig();
  await s.h.f.commands.get("profile")!.handler("cloud-first", s.ctx);
  assert.equal(s.h.f.active.has("split"), false);
  const m = treeRig({ mode: "local" }, undefined, { policyApi: 3 });
  assert.ok(m.h.f.tools.has("split") && m.h.f.active.has("split"));
});

// LF18.T4 (spec TREE-12 b, §2.8 E16): E16 = `opus`: the root's plan comes from a `plan_request` ticket (an Opus plan author, a
// `submit_split` child tool) and is stored as the root's split (op `split`, `reason: "choice"`) with no plan review (S49 runs on the
// `split` path only); the main's `split` of the root is refused with the reason.
test("TREE-12 opus", async () => {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors: { E16: { enabled: true, weights: [0, 1] } } } };
  const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, "9.9.9").settings } });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s.start(ROOT);
  assert.deepEqual(s.h.router.arms.armsFor("request", "s-main:auth"), ["E16=opus"]);
  // the main's split of the root is refused with the reason: nothing written
  const no = await s.call("split", { summary: PLAN.summary, children: PLAN.children } as never);
  assert.equal(no.isError, true);
  assert.match(no.content[0]!.text, /the root's plan comes from plan_request/);
  assert.deepEqual([s.ops().filter((o) => o.op === "split").length, s.h.lines().filter((l) => l.event === "split").length], [0, 0]);
  // the ticket: invalid first (6 children: the author's own re-ask), then the plan
  const six = Array.from({ length: 6 }, (_, i) => ({ ...PLAN.children[0]!, slug: `p${i}`, files: [`src/p${i}/**`] }));
  const submitted: { text: string; isError?: boolean }[] = [];
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-plan-author-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { name: string; execute(v: unknown): Promise<{ text: string; isError?: boolean }> }[] }).childTools?.[0];
    assert.equal(submit?.name, "submit_split");
    void (async () => {
      submitted.push(await submit!.execute({ summary: "too many", children: six }));
      submitted.push(await submit!.execute({ summary: PLAN.summary, children: PLAN.children }));
    })();
  };
  const x = await s.call("plan_request", { slug: "auth", request: "add a login", acceptance: ["a user can log in"], files: ["README"] });
  assert.equal(x.isError, undefined, x.content[0]!.text);
  assert.deepEqual(submitted.map((r) => r.isError), [true, undefined]);
  assert.match(submitted[0]!.text, /maxChildren 5/);
  // one ticket: the Opus plan author, E16's arm on its review line
  const tickets = s.h.a.apiSpawns.filter((t) => t.args.name.startsWith("ovs-"));
  assert.deepEqual(tickets.map((t) => t.args.name.replace(/-[0-9a-f]+$/, "").replace(/-\d+$/, "")), ["ovs-plan-author"]);
  assert.equal((tickets[0]!.policy as { model?: string }).model, s.h.router.settings.models.opus!.model);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review").map((l) => [l.role, l.arms]), [["plan-author", ["E16=opus"]]]);
  // rv-lf18m nit 3: the root's branch is on it (D131's join), so a consumer tells the author's root from the main's (D133 b) without time order
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review").map((l) => l.branch), ["lm/auth"]);
  // stored as the root's split, like the main's: the op without a review mark, one `choice` split line, no plan review
  const planLines = renderSplit("auth", PLAN).trimEnd().split("\n").length;
  assert.deepEqual(s.ops().filter((o) => o.op === "split"), [{ v: 1, op: "split", node: "auth", plan: PLAN }]);
  assert.equal(s.h.router.tree.tree().nodes.auth!.state, "split");
  assert.equal(s.h.router.tree.tree().nodes.auth!.pendingPlanReview, undefined);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => [l.node, l.reason, l.children, l.depth, l.planLines]), [["auth", "choice", 2, 0, planLines]]);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "contact"), [], "no plan-review contact (S49 runs on the split path only)");
  assert.equal(s.r.git(["show", `lm/auth:${FILE}`]) + "\n", renderSplit("auth", PLAN));
  assert.deepEqual([x.details.status, x.details.path], ["approved", FILE]);
  // a second plan_request for the split root is refused
  const again = await s.call("plan_request", { slug: "auth", request: "add a login", acceptance: ["a user can log in"], files: ["README"] });
  assert.match(again.content[0]!.text, /only an active node splits/);
  // rv-lf18 m2: a package's own split (not the root) stays the main's: the refusal is the root's
  await s.start({ parent: "auth", child: "form" });
  const sub = await s.call("split", { node: "auth.form", summary: "one", children: [{ ...PLAN.children[0]!, slug: "inputs" }] });
  assert.equal(sub.isError, undefined, sub.content[0]!.text);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => [l.node, l.reason]), [["auth", "choice"], ["auth.form", "choice"]]);
});

const opusRig = (more: Record<string, unknown> = {}, o: { apiExt?: boolean } = {}) => {
  const raw = { ...LF, ...more, experiments: { cloudOnlyShare: 0, factors: { E16: { enabled: true, weights: [0, 1] } } } };
  const s = treeRig(raw, undefined, { apiExt: o.apiExt ?? true, extra: { settings: parseSettings(raw, "9.9.9").settings } });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  const ask = () => s.call("plan_request", { slug: "auth", request: "add a login", acceptance: ["a user can log in"], files: ["README"] });
  const arms = () => s.h.lines().filter((l) => l.event !== "session" && Array.isArray(l.arms)).flatMap((l) => l.arms as string[]).filter((a) => a.startsWith("E16"));
  return { ...s, ask, arms };
};

// rv-lf18 m1 (D133): E16 acts only where its mechanism does: `plan_request` is live only while the plans component is active. Without it the
// factor is inert for the request, as a review outside E17's strata is for E17 (RND-1: no draw, no arm): no arm on any line, and the
// main's `split` of the root is the top-level plan, as with E16 = local.
test("TREE-12 opus needs the plans component: with plans off E16 is not drawn and the main's split of the root stands", async () => {
  const s = opusRig({ plans: { enabled: "off" } });
  assert.equal(s.h.f.active.has("plan_request"), false, "plan_request is not live without plans");
  await s.start(ROOT);
  assert.deepEqual(s.h.router.arms.armsFor("request", "s-main:auth"), [], "no draw, no arm");
  const x = await s.call("split", { summary: PLAN.summary, children: PLAN.children } as never);
  assert.equal(x.isError, undefined, x.content[0]!.text);
  assert.deepEqual([x.details.node, x.details.file], ["auth", FILE]);
  assert.deepEqual(s.arms(), [], "no line of the request carries E16");
  // with plans on (the default of a local-first session) the same settings draw the arm and refuse the main's split
  const on = opusRig();
  await on.start(ROOT);
  assert.deepEqual(on.h.router.arms.armsFor("request", "s-main:auth"), ["E16=opus"]);
  assert.match((await on.call("split", { summary: PLAN.summary, children: PLAN.children } as never)).content[0]!.text, /the root's plan comes from plan_request/);
});

// rv-lf18 m2 (D133): an unavailable Opus author (the ticket fails, or the spawn API is not ready) is no dead end: the main's `split` of
// the root stands (the default plan author), the unit keeps its drawn arm (ITT) and the author's own review lines tell it: its failed
// attempts, the second on the fallback member with the existing `fallback: error` (no new enum value).
test("TREE-12 opus: an unavailable author → the main's split of the root stands, E16 stays opus", async () => {
  const s = opusRig();
  await s.start(ROOT);
  s.h.a.control.spawnFail = "boom"; // both attempts of the author ticket are refused
  const x = await s.ask();
  assert.equal(x.details.status, "error");
  assert.equal(x.details.reason, "author-unavailable");
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review").map((l) => [l.role, l.attempt, l.member, l.outcome, l.fallback ?? null, l.arms]),
    [["plan-author", 1, "opus", "error", null, ["E16=opus"]], ["plan-author", 2, "sonnet", "error", "error", ["E16=opus"]]]);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review").map((l) => l.branch), ["lm/auth", "lm/auth"], "the failed author's lines join the root too (nit 3)");
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split"), [], "nothing stored by the author");
  // the main's split of the root now stands; the request is still in its drawn arm
  const y = await s.call("split", { summary: PLAN.summary, children: PLAN.children } as never);
  assert.equal(y.isError, undefined, y.content[0]!.text);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => [l.node, l.reason]), [["auth", "choice"]]);
  assert.deepEqual(s.h.router.arms.armsFor("request", "s-main:auth"), ["E16=opus"]);
  assert.equal(s.r.git(["show", `lm/auth:${FILE}`]) + "\n", renderSplit("auth", PLAN));
  // no new enum: every review line's fallback is in the existing list
  for (const l of s.h.lines().filter((l) => l.event === "review")) assert.ok([undefined, "budget", "error", "local-unavailable", "transient"].includes(l.fallback as string | undefined));
  // the spawn API not ready (no actor extension): the same, without any ticket
  const n = opusRig({}, { apiExt: false });
  await n.start(ROOT);
  assert.equal((await n.ask()).details.reason, "author-unavailable");
  assert.equal((await n.call("split", { summary: PLAN.summary, children: PLAN.children } as never)).isError, undefined);
  // a root whose author is still available is not released: a failed grounding is no author failure
  const g = opusRig();
  await g.start(ROOT);
  const bad = await g.call("plan_request", { slug: "auth", request: "add a login", acceptance: ["a user can log in"], files: ["no/such/file.ts"] });
  assert.equal(bad.details.reason, "grounding");
  assert.match((await g.call("split", { summary: PLAN.summary, children: PLAN.children } as never)).content[0]!.text, /the root's plan comes from plan_request/);
});

// rv-lf18 m6 (the merge with LF17, D131): the root's plan author is bound by the caps of the root's request (`caps(root.id)`: E6's depth
// with E15's budgets, as `split` of a node reads them), not the session's (`caps()`). Fakes: the flow reads the caps, then the author is aborted.
test("TREE-12 opus: the author's caps are the root's request's (m6)", async () => {
  const tree = createTreeStore(() => undefined);
  const root: Node = { id: "auth", parent: undefined, depth: 0, kind: "plan", branch: "lm/auth", worktree: "/r/w/auth", base: "0".repeat(40), profile: "local-first",
    estimate: { lines: 0, kind: "plan" }, state: "active", started: [], merged: [], contacts: {}, ladder: [], effort: "xhigh" };
  tree.apply({ op: "add", node: root });
  const asked: (string | undefined)[] = [], settings = parseSettings({ ...LF }).settings, strategy = localFirst(settings);
  const d = { git: {}, settings, branches: { active: () => ({ branch: root.branch, worktree: root.worktree }), all: () => [] },
    nodes: { tree, localFirst: () => true, requestArms: () => ({ E16: "opus" }), arms: () => ({}), strategy, caps: (n?: string) => { asked.push(n); return strategy.treeCaps({}); } },
    review: { overseer: { ready: () => true, run: async () => ({ ok: false, outcome: "aborted" }) }, now: () => 0, base: () => "/r" } } as unknown as SplitDeps;
  const r = await topPlanFlow(d)({ slug: "auth", request: "r", acceptance: ["a"], files: [] } as never);
  assert.deepEqual([r?.status, r?.status === "error" && r.reason], ["error", "aborted"]);
  assert.deepEqual(asked, ["auth"], "the root's request's caps");
});
