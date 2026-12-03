// The plan-review contact, its pure part (local-first spec CON-12 a, §2.3; plan S49, D83): the reviewer of a node's split and
// the verdict it returns. `approve` keeps the plan; `amend` carries a new plan, validated as the split it replaces (S37,
// `validateSplit`, the node's contract included: TREE-15); anything else is invalid, with one reason per violation. The ticket,
// the re-ask and the amendment's tree op are LF8.T4b–c (below the pure part).
import type { ContactOutcome } from "../outcome.ts";
import type { RiskClass, Tier } from "../strategy/types.ts";
import type { RouterSettings } from "../types.ts";
import type { Contacts } from "./contacts.ts";
import type { OverseerPort } from "./merge.ts";
import { reviewerMember, type SubmitSpec } from "./overseer.ts";
import { check, type Schema } from "./schema.ts";
import { normalizeSplit, renderSplit, type SplitBudget, validateSplit } from "./split.ts";
import { amendedPlan, type Caps, type Node, type SplitChild, type SplitPlan } from "./tree.ts";

/** spec §2.3: `{verdict, amend?, reasons}`; the amendment's own rules are the split's (S37), checked after the shape. */
export const PLAN_REVIEW_SCHEMA: Schema = {
  type: "object", additionalProperties: false,
  required: ["verdict", "reasons"],
  properties: {
    verdict: { enum: ["approve", "amend"] },
    amend: { type: "object", additionalProperties: false, required: ["summary", "children"],
      properties: { summary: { type: "string" }, children: { type: "array" } } },
    reasons: { type: "array", maxItems: 5, items: { type: "string", maxLength: 200 } },
  },
};

/** `ok`: the plan to keep (`null`: the reviewed one stands) or the amendment; not ok: the verdict is invalid (the caller re-asks
 *  once, then the reviewed plan stands, `contact.outcome = invalid`). `reasons`: the reviewer's, or the violations. */
export type PlanReviewVerdict = { ok: true; plan: SplitPlan | null; reasons: string[] } | { ok: false; reasons: string[] };
/** What an amendment is validated against: the session's caps, the node's package budget and contract (absent for a root). */
export type PlanReviewContext = { caps: Caps; budget?: SplitBudget; contract?: SplitChild };

/** S49: Opus reviews an elevated node's plan, Sonnet every other. */
export const planReviewer = (cls: RiskClass): "opus" | "sonnet" => (cls === "elevated" ? "opus" : "sonnet");

export function planReviewVerdict(raw: unknown, node: Node, ctx: PlanReviewContext): PlanReviewVerdict {
  const shape = check(PLAN_REVIEW_SCHEMA, raw);
  if (shape.length > 0) return { ok: false, reasons: shape };
  const v = raw as { verdict: "approve" | "amend"; amend?: unknown; reasons: string[] };
  if (v.verdict === "approve") {
    return v.amend === undefined ? { ok: true, plan: null, reasons: [...v.reasons] } : { ok: false, reasons: ["amend: an approve verdict carries no amendment"] };
  }
  if (v.amend === undefined) return { ok: false, reasons: ["amend: an amend verdict needs the amended plan"] };
  // the reviewed split is committed (the node is `split`): the amendment replaces it, so it is validated as that split was
  const before: Node = node.state === "split" ? { ...node, state: "active", split: undefined } : node;
  const bad = validateSplit(v.amend, before, ctx.caps, ctx.budget, ctx.contract);
  if (bad.length > 0) return { ok: false, reasons: bad.map((r) => `amend: ${r}`) };
  // LF8.T4c: a started child stays (amendedPlan): the split it makes keeps the caps too (TREE-2)
  const plan = amendedPlan(node, normalizeSplit(v.amend as SplitPlan)), kept = plan.children.length - (v.amend as SplitPlan).children.length;
  if (plan.children.length > ctx.caps.maxChildren) {
    return { ok: false, reasons: [`amend: ${plan.children.length} children with the ${kept} started ones kept exceed maxChildren ${ctx.caps.maxChildren}`] };
  }
  return { ok: true, plan, reasons: [...v.reasons] };
}

// ── the ticket (CON-12 b, LF8.T4b) ──

/** The local-first plan reviewer's system prompt: an auditor that may answer with a whole replacement plan. */
export const PLAN_REVIEW_PROMPT = `You review a split plan before any of its packages starts. Derive what the node's goal and contract imply, then check the plan:
does it cover the goal within the contract, is each package small and independent, does each check prove its package?
Answer approve, or amend with a complete replacement plan (the same shape: summary and children; a started package keeps its slug).
Write no code. You cannot edit files or run commands. No one answers you and no go-ahead comes: start at once, and end by calling submit_plan_review.`;
/** A valid verdict: the plan to keep (`null`: the reviewed one) and the reviewer's reasons. */
export type PlanReviewOk = { plan: SplitPlan | null; reasons: string[] };
/** `submit_plan_review`: the verdict, checked as `planReviewVerdict`; one resubmit (the re-ask), then the run is invalid. */
export const planReviewSubmit = (node: Node, ctx: PlanReviewContext): SubmitSpec<PlanReviewOk> => ({
  name: "submit_plan_review",
  description: "Submit your plan review: approve, or amend with a complete replacement plan, and up to 5 short reasons. This ends the review.",
  parameters: PLAN_REVIEW_SCHEMA, resubmits: 1,
  async check(raw) {
    const v = planReviewVerdict(raw, node, ctx);
    return v.ok ? { ok: true, value: { plan: v.plan, reasons: v.reasons } } : { ok: false, reasons: v.reasons };
  },
  outcome: (v) => (v.plan === null ? "approve" : "revise"),
});
/** The payload (S49): the node, its goal and contract, the caps, then the canonical split JSON (its file's text). */
export function planReviewInput(n: Node, plan: SplitPlan, goal: string | undefined, ctx: PlanReviewContext): string {
  const budget = ctx.budget ? `; a code package at most ${ctx.budget.lines} changed lines (tier ${ctx.budget.tier})` : "";
  return [
    `Plan review of node ${n.id} (depth ${n.depth}, kind ${n.kind}): its split into ${plan.children.length} packages.`,
    `Goal: ${goal?.trim() ? goal : "none"}`,
    `Contract: ${ctx.contract ? JSON.stringify(ctx.contract) : "none (the root)"}`,
    `Caps: maxDepth ${ctx.caps.maxDepth}, maxChildren ${ctx.caps.maxChildren}, planLines ${ctx.caps.planLines}${budget}`,
    `The split plan (canonical JSON):`,
    renderSplit(n.id, plan),
  ].join("\n");
}
/** What the review needs: the overseer, the contacts, the session's drawn tier and the members' models. `amend`: applies an
 *  amendment (CON-12 c) before the verdict's contact clears the node's `pendingPlanReview`; its problem, else undefined. */
export type PlanReviewPorts = { overseer: Pick<OverseerPort, "run">; contacts: Contacts; settings: RouterSettings; tier: Tier;
  cwd: string; now(): number; amend(plan: SplitPlan): Promise<string | undefined> };
/** How the review ended: the contact's outcome, the plan to apply (`null`: the reviewed one stands) and the reasons. */
export type PlanReviewResult = { outcome: ContactOutcome; plan: SplitPlan | null; reasons: string[] };

/** S49: one bounded ticket for node `n`'s committed split `plan` of class `cls`; one counted contact (its op clears the node's
 *  `pendingPlanReview`). An amendment is applied first (no child starts from the replaced plan); a failed or invalid review, or an
 *  amendment that cannot be applied (outcome `error`), leaves the plan as it is. Review rv-lf8 M1: the contact is recorded whatever
 *  happens; a run or an amendment that throws is an `error` (the plan stands), and a contact the store refuses (a stale instance
 *  after a reload: the live one closed the review at its start) is dropped. */
export async function reviewSplit(n: Node, plan: SplitPlan, cls: RiskClass, goal: string | undefined, ctx: PlanReviewContext,
  p: PlanReviewPorts): Promise<PlanReviewResult> {
  const reviewer = planReviewer(cls), t0 = p.now();
  let tried = { member: reviewerMember(p.settings, reviewer), model: "" };
  tried.model = p.settings.models[tried.member]?.model ?? "";
  let r: PlanReviewResult = { outcome: "error", plan: null, reasons: [] }, done: { member: string; model: string; reviewId: string } | undefined;
  try {
    const out = await p.overseer.run({ role: "plan-review", input: planReviewInput(n, plan, goal, ctx), cwd: p.cwd, prompt: PLAN_REVIEW_PROMPT,
      submit: planReviewSubmit(n, ctx), invalidEnds: true, onAttempt: (a) => { tried = a; },
      choice: { reviewer, binding: true, fresh: true, orthogonal: false }, line: { class: cls, tier: p.tier, reviewer, binding: true } });
    if (out.ok) done = { member: out.member, model: out.model, reviewId: out.reviewId };
    r = out.ok ? { outcome: out.value.plan === null ? "approve" : "amend", plan: out.value.plan, reasons: out.value.reasons }
      : { outcome: out.outcome === "timeout" || out.outcome === "invalid" ? out.outcome : "error", plan: null, reasons: [] };
    const why = r.plan === null ? undefined : await p.amend(r.plan);
    if (why !== undefined) r = { outcome: "error", plan: null, reasons: [...r.reasons, `the amendment was not applied: ${why}`] };
  } catch (e) {
    r = { outcome: "error", plan: null, reasons: [...r.reasons, `the plan review failed: ${e instanceof Error ? e.message : String(e)}`] };
  } finally {
    try {
      p.contacts.record({ node: n.id, kind: "plan-review", shape: "bounded", member: done?.member ?? tried.member, model: done?.model ?? tried.model,
        class: cls === "inert" ? "standard" : cls, tier: p.tier, round: 1, durationMs: Math.max(0, p.now() - t0),
        ...(done && { reviewId: done.reviewId }), outcome: r.outcome });
    } catch { /* a stale instance's store (rv-lf8 M1): the live instance closed the review at its start */ }
  }
  return r;
}
/** Review rv-lf8 M1: the contact that closes a plan review a quit, a crash or a reload interrupted (restored `pendingPlanReview`):
 *  `error`, the chosen reviewer, no duration (CON-12: a failed review leaves the plan standing, one contact counted). */
export const interruptedReview = (n: Node, cls: RiskClass, s: RouterSettings, tier: Tier) => {
  const member = reviewerMember(s, planReviewer(cls));
  return { node: n.id, kind: "plan-review" as const, shape: "bounded" as const, member, model: s.models[member]?.model ?? "",
    class: cls === "inert" ? "standard" as const : cls, tier, round: 1, durationMs: 0, outcome: "error" as const };
};
