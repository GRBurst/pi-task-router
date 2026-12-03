// The plan-review contact, its pure part (local-first spec CON-12 a, §2.3; plan S49, D83): the reviewer of a node's split and
// the verdict it returns. `approve` keeps the plan; `amend` carries a new plan, validated as the split it replaces (S37,
// `validateSplit`, the node's contract included: TREE-15); anything else is invalid, with one reason per violation. The ticket,
// the re-ask and the amendment's tree op are LF8.T4b–c. Pure: no I/O.
import type { RiskClass } from "../strategy/types.ts";
import { check, type Schema } from "./schema.ts";
import { normalizeSplit, type SplitBudget, validateSplit } from "./split.ts";
import type { Caps, Node, SplitChild, SplitPlan } from "./tree.ts";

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
  return bad.length > 0 ? { ok: false, reasons: bad.map((r) => `amend: ${r}`) } : { ok: true, plan: normalizeSplit(v.amend as SplitPlan), reasons: [...v.reasons] };
}
