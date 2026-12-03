// Local-first plan LF8.T4a (spec CON-12 a, §2.3; plan S49): the plan-review verdict, pure. `approve` keeps the plan; a valid
// `amend` (validated as the split it replaces, `validateSplit`) is the new plan; anything else is invalid with its reasons. The
// reviewer is Opus for an elevated node, else Sonnet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planReviewer, planReviewVerdict } from "../core/local/planreview.ts";
import type { Node, SplitChild, SplitPlan } from "../core/local/tree.ts";
import { renderSplit } from "../core/local/split.ts";
import { LF, treeRig, type Reply } from "./tree-rig.ts";

const CAPS = { maxDepth: 3, maxChildren: 5, planLines: 150 };
const kid = (slug: string, over: Partial<SplitChild> = {}): SplitChild =>
  ({ slug, goal: "add the parser", files: ["src/form/parse.ts"], estimate: { lines: 80, kind: "code" }, check: "npm test", ...over });
const plan = (over: Partial<SplitPlan> = {}): SplitPlan => ({ summary: "parser, then the CLI", children: [kid("parser"), kid("cli")], ...over });
/** The node under review: its split is committed (state `split`), as when the ticket runs. */
const node = (over: Partial<Node> = {}): Node => ({ id: "auth.form", parent: "auth", depth: 1, kind: "plan", branch: "lm/auth.form",
  worktree: "/r/w/auth.form", base: "0".repeat(40), profile: "local-first", estimate: { lines: 0, kind: "plan" }, state: "split",
  split: plan(), started: [], merged: [], contacts: {}, ladder: [], effort: "xhigh", ...over });
const CONTRACT: SplitChild = { slug: "form", goal: "the form", files: ["src/form/**", "test/form.test.ts"], estimate: { lines: 200, kind: "plan" },
  check: "npm test", forbidden: ["src/db/**"] };
const ctx = { caps: CAPS, contract: CONTRACT };

test("verdict: approve keeps the plan", () => {
  assert.deepEqual(planReviewVerdict({ verdict: "approve", reasons: ["the split is fine"] }, node(), ctx), { ok: true, plan: null, reasons: ["the split is fine"] });
  assert.deepEqual(planReviewVerdict({ verdict: "approve", reasons: [] }, node(), ctx), { ok: true, plan: null, reasons: [] });
});

test("verdict: a valid amendment is the new plan, normalised", () => {
  const amend = plan({ summary: "parser, form, CLI", children: [kid("parser"), kid("form-ui", { files: ["src/form/ui/**"] }), kid("cli")] });
  const r = planReviewVerdict({ verdict: "amend", amend: { ...amend, extra: 1 }, reasons: ["the UI is its own package"] }, node(), ctx);
  // an unknown key of the amendment is not schema-valid: the verdict is invalid
  assert.equal(r.ok, false);
  const v = planReviewVerdict({ verdict: "amend", amend, reasons: ["the UI is its own package"] }, node(), ctx);
  assert.deepEqual(v, { ok: true, plan: amend, reasons: ["the UI is its own package"] });
  // the amendment is validated as the split it replaces: the node being split already is no violation
  assert.deepEqual(planReviewVerdict({ verdict: "amend", amend, reasons: [] }, node({ split: plan() }), ctx).ok, true);
  // without a contract (a root) only the S37 rules apply
  assert.equal(planReviewVerdict({ verdict: "amend", amend: plan({ children: [kid("a", { files: ["lib/x.ts"] })] }), reasons: [] },
    node({ id: "auth", parent: undefined, depth: 0, branch: "lm/auth" }), { caps: CAPS }).ok, true);
});

test("verdict: an invalid amendment is invalid with the split's reasons", () => {
  const six = plan({ children: ["a", "b", "c", "d", "e", "f"].map((s) => kid(s)) });
  const r = planReviewVerdict({ verdict: "amend", amend: six, reasons: ["more packages"] }, node(), ctx);
  assert.equal(r.ok, false);
  assert.deepEqual(r.ok ? [] : r.reasons, ["amend: children: 6; a split has 1 to maxChildren 5"]);
  // a child outside the node's contract (TREE-15) or inside its forbidden
  const out = planReviewVerdict({ verdict: "amend", amend: plan({ children: [kid("other", { files: ["src/other.ts"] })] }), reasons: [] }, node(), ctx);
  assert.deepEqual(out.ok ? [] : out.reasons, ["amend: children[0].files: src/other.ts is outside the contract of auth.form (src/form/**, test/form.test.ts)"]);
  const db = planReviewVerdict({ verdict: "amend", amend: plan({ children: [kid("db", { files: ["src/db/x.ts"] })] }), reasons: [] }, node(), { caps: CAPS, contract: { ...CONTRACT, files: ["src/**"] } });
  assert.match(db.ok ? "" : db.reasons.join("\n"), /^amend: children\[0\]\.files: src\/db\/x\.ts is in the forbidden of auth\.form/);
  // a node past its plan (merged, blocked) takes no amendment
  const merged = planReviewVerdict({ verdict: "amend", amend: plan(), reasons: [] }, node({ state: "merged" }), ctx);
  assert.deepEqual(merged.ok ? [] : merged.reasons, ["amend: node auth.form is merged: only an active node splits"]);
  // an amendment too deep for the caps
  const deep = planReviewVerdict({ verdict: "amend", amend: plan(), reasons: [] }, node({ depth: 3 }), ctx);
  assert.match(deep.ok ? "" : deep.reasons.join("\n"), /maxDepth 3/);
});

test("verdict: a malformed verdict is invalid", () => {
  const reasons = (x: unknown) => { const r = planReviewVerdict(x, node(), ctx); assert.equal(r.ok, false, JSON.stringify(x)); return r.ok ? [] : r.reasons; };
  assert.deepEqual(reasons({ verdict: "amend", reasons: [] }), ["amend: an amend verdict needs the amended plan"]);
  assert.deepEqual(reasons({ verdict: "approve", amend: plan(), reasons: [] }), ["amend: an approve verdict carries no amendment"]);
  assert.match(reasons({ verdict: "revise", reasons: [] }).join("\n"), /^\$\.verdict: must be one of approve, amend/);
  assert.match(reasons({ verdict: "approve" }).join("\n"), /^\$\.reasons: is required/);
  assert.match(reasons({ verdict: "approve", reasons: ["1", "2", "3", "4", "5", "6"] }).join("\n"), /\$\.reasons: /);
  assert.match(reasons({ verdict: "approve", reasons: ["x".repeat(201)] }).join("\n"), /\$\.reasons\[0\]: /);
  assert.match(reasons(null).join("\n"), /^\$: must be object/);
  assert.match(reasons("approve").join("\n"), /^\$: must be object/);
});

test("verdict: the reviewer is Opus iff the node is elevated, else Sonnet (S49)", () => {
  assert.equal(planReviewer("elevated"), "opus");
  assert.equal(planReviewer("standard"), "sonnet");
  assert.equal(planReviewer("inert"), "sonnet");
});

// LF8.T4b (spec CON-12 b; plan S49): at a plan-review point (CON-3), after `split` commits the plan: one bounded ticket, role
// `plan-review`, Sonnet (Opus for an elevated node); payload = the canonical split JSON, the node's goal and contract, the caps;
// the overseer's read-only tools; no child starts before the verdict (TREE-5: the split op marks the node `pendingPlanReview`,
// the verdict's contact op clears it); one counted `contact` line. A 1-child standard split is no plan-review point.
const ROOT = { slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } };
const TWO: SplitPlan = { summary: "form, then docs", children: [
  { slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" },
  { slug: "docs", goal: "document it", files: ["docs/login.md"], estimate: { lines: 0, kind: "inert" }, check: "true" },
] };
/** A local-first session whose actor answers a plan review with the next scripted verdict (default approve), after `during`. */
function reviewed() {
  const s = treeRig(LF, undefined, { apiExt: true });
  const verdicts: unknown[] = [], spawns = () => s.h.a.apiSpawns;
  const hooks: { during?: () => Promise<unknown> } = {};
  let answered = 0, busy: Promise<unknown> | undefined;
  s.h.hooks.onSleep = () => {
    if (spawns().length <= answered) return;
    if (hooks.during && !busy) { busy = hooks.during().finally(() => { hooks.during = undefined; }); return; }
    if (hooks.during) return; // wait for `during` to settle
    const sp = spawns()[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(verdicts.shift() ?? { verdict: "approve", reasons: ["fine"] });
  };
  return { ...s, verdicts, spawns, hooks, contacts: () => s.h.lines().filter((l) => l.event === "contact") };
}

test("ticket", async () => {
  const s = reviewed();
  assert.equal((await s.start(ROOT)).isError, undefined);
  let during: Reply | undefined;
  s.hooks.during = async () => { during = await s.start({ parent: "auth", child: "form" }); };
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  // no child before the verdict
  assert.equal(during?.isError, true);
  assert.match(during!.content[0]!.text, /plan review of auth is pending/);
  // one bounded ticket: role plan-review, Sonnet (a standard node), the overseer's read-only tools, submit_plan_review
  assert.equal(s.spawns().length, 1);
  const sp = s.spawns()[0]!, policy = sp.policy as { model?: string; tools?: string[]; childTools?: { name: string }[] };
  assert.match(sp.args.name, /^ovs-plan-review-/);
  assert.equal(policy.model, s.h.router.settings.models.sonnet!.model);
  assert.deepEqual(policy.tools, s.h.router.settings.overseer.tools);
  assert.deepEqual(policy.childTools?.map((t) => t.name), ["submit_plan_review"]);
  assert.ok(String(sp.args.systemPrompt).includes("submit_plan_review"));
  // the payload: the node, its goal and contract (none: the root), the caps, the canonical split JSON
  const input = String(sp.args.message).split("\n");
  assert.ok(input[0]!.startsWith("Plan review of node auth "), input[0]);
  assert.ok(input.some((l) => l.startsWith("Goal: add a login form")));
  assert.ok(input.some((l) => l.startsWith("Contract: none (the root)")));
  assert.ok(input.some((l) => l.startsWith("Caps: maxDepth 3, maxChildren 5, planLines 150")));
  assert.ok(String(sp.args.message).endsWith(renderSplit("auth", TWO)), "the canonical split JSON closes the payload");
  // the review line and the counted contact
  const rv = s.h.lines().filter((l) => l.event === "review");
  assert.deepEqual(rv.map((l) => [l.role, l.member, l.outcome]), [["plan-review", "sonnet", "approve"]]);
  assert.deepEqual(s.contacts().map((l) => [l.node, l.kind, l.shape, l.member, l.round, l.outcome, l.class, l.reviewId]),
    [["auth", "plan-review", "bounded", "sonnet", 1, "approve", "standard", rv[0]!.taskId]]);
  const auth = s.h.router.tree.tree().nodes.auth!;
  assert.equal(auth.contacts["plan-review"], 1);
  assert.equal(auth.pendingPlanReview, undefined);
  // after the verdict the children start
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  // the split's reply names the verdict
  assert.deepEqual(split.details.review, { verdict: "approve", reasons: ["fine"] });
});

test("ticket: no plan-review point, no ticket", async () => {
  const s = reviewed();
  await s.start(ROOT);
  const one = await s.call("split", { summary: "one", children: [TWO.children[0]!] } as never);
  assert.equal(one.isError, undefined, one.content[0]!.text);
  assert.equal(s.spawns().length, 0);
  assert.deepEqual(s.contacts(), []);
  assert.equal(s.h.router.tree.tree().nodes.auth!.pendingPlanReview, undefined);
  assert.equal(one.details.review, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
});
