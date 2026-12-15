// The one composition the mechanism sees (local-first D60, D92, NR-6): the local-first strategy's parts behind `Strategy`.
// A part not built yet throws; its task replaces the stub here (one wiring task per lane, D92). Pure: no I/O.
import type { RouterSettings } from "../types.ts";
import type { Strategy } from "./types.ts";
import { createTiers, sessionTier } from "./tiers.ts";
import { classify } from "./classify.ts";
import { reviewer } from "./reviewer.ts";
import { points } from "./points.ts";
import { ladder } from "./ladder.ts";
import { breaker } from "./breakers.ts";
import { createQuotaRule } from "./quota-rule.ts";
import { child, context, planBudget } from "./limits.ts";

/** SIZE-9: the budgets line (`brief.ts`), and LF13's `lean` and `LEAN_TOOLS`, re-exported here: the mechanism reaches strategy files only through this one (NR-6). */
export { budgetLine, lean, LEAN_TOOLS } from "./brief.ts";
/** S39's reviewer strength, its family reading of a model (owner, 2026-12-15) and REV-5's E17-in-stratum arms filter and REV-6's
 *  cloud reviewer of a qwen choice, re-exported for the same reason: an approval is reused only for a choice no stronger
 *  (review lf56 m6). */
export { cloudOf, familyOf, reviewLineArms, strength } from "./reviewer.ts";
/** S42's counting (the breaker's input), re-exported for the same reason: the child's trips (LF8.T7) count its events here. */
export { count, countAll, EMPTY_COUNTS, type BreakerCounts, type BreakerEvent } from "./breakers.ts";
/** D79: the deterministic draw, re-exported for the same reason: spot-check sampling (LF8.T15) draws per unit with it. */
export { draw } from "./draw.ts";

export const localFirst = (settings: RouterSettings): Strategy => {
  const tiers = createTiers(settings.localFirst.tiers);
  return {
    sessionTier,
    tierBudget: tiers.tierBudget,
    tierOfLines: tiers.tierOfLines,
    // E6 (LF17.T1, spec §2.8): `flat` caps the tree at depth 1 (the request splits, its children do not); E15 (LF18.T3): the plan
    // budgets, `<children>x<lines>`, over the settings' caps. Independent fields: a request's E6 and the session's E15 both apply (m6)
    treeCaps: (a) => ({ ...settings.localFirst.tree, ...(a.E6 === "flat" && { maxDepth: 1 }), ...planBudget(a.E15) }),
    classify,
    reviewer,
    points,
    ladder,
    breaker,
    quota: createQuotaRule(settings.localFirst.quotaFallback),
    child,
    context: context(settings.localFirst.context),
  };
};
