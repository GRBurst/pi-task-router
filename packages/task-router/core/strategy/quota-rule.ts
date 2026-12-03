// The quota fallback (local-first spec Q-4 a; design §5.6; plan S43): only while quota-wait is absent (with it every contact
// goes: quota-wait holds a request at an exhausted window itself). In order: `maxCloud` cloud contacts in flight → queue; the 5h
// window at `q5hOpenEnded` or above → no open-ended contact (deny), except an elevated review and a `t2` card; a unified window
// exhausted (utilization ≥ 1; the 5h window, or the unscoped 7d) → every review waits (D127: a lower tier would land on the same
// window); a model-scoped window exhausted (one model's weekly limit) binds the reviewers of that family alone (`ask.models[0]`): a
// standard review drops to the first tier below it that is not exhausted itself, or waits when none is, an elevated one waits; any other
// reviewer goes; else go. The limits are `localFirst.quotaFallback`, given by the composition (D60). Pure: no I/O.
import { inFamily, type ContactAsk, type ContactKind, type QuotaDecision, type QuotaView } from "./types.ts";

export interface QuotaLimits { maxCloud: number; q5hOpenEnded: number }

/** The contacts that are reviews (S43's "review": the leaf's, a plan's, an integration's and a spot-check). */
const REVIEWS: ReadonlySet<ContactKind> = new Set<ContactKind>(["review", "plan-review", "integration", "spot"]);

export const createQuotaRule = (l: QuotaLimits) => (q: QuotaView, ask: ContactAsk): QuotaDecision => {
  if (q.quotaWait) return "go";
  if (q.cloudInFlight >= l.maxCloud) return "queue";
  const review = REVIEWS.has(ask.kind), elevatedReview = review && ask.cls === "elevated";
  if ((q.util.get("5h") ?? 0) >= l.q5hOpenEnded && ask.open && !(elevatedReview || ask.t2)) return "deny";
  /** A scoped reading at 1 or more binds `model`. */
  const bound = (model: string): boolean => [...q.scoped].some(([family, u]) => u >= 1 && inFamily(model, family));
  const unified = [...q.util.values()].some((u) => u >= 1), tiers = ask.models ?? [];
  if (!review || !(unified || (tiers.length > 0 && bound(tiers[0]!)))) return "go";
  return unified || elevatedReview || tiers.slice(1).every(bound) ? "wait" : "downgrade";
};
