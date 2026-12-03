// Local-first plan LF8.T4a (spec CON-12 a, §2.3; plan S49): the plan-review verdict, pure. `approve` keeps the plan; a valid
// `amend` (validated as the split it replaces, `validateSplit`) is the new plan; anything else is invalid with its reasons. The
// reviewer is Opus for an elevated node, else Sonnet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planReviewer, planReviewVerdict } from "../core/local/planreview.ts";
import type { Node, SplitChild, SplitPlan } from "../core/local/tree.ts";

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
