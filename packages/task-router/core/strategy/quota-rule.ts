// The quota fallback (local-first spec Q-4 a; design §5.6; plan S43): only while quota-wait is absent (with it every contact
// goes: quota-wait holds a request at an exhausted window itself). In order: `maxCloud` cloud contacts in flight → queue; the 5h
// window at `q5hOpenEnded` or above → no open-ended contact (deny), except an elevated review and a `t2` card; a window exhausted
// (utilization ≥ 1) → an elevated review waits, any other review drops a tier (Opus → Sonnet); else go. The limits are
// `localFirst.quotaFallback`, given by the composition (D60). Pure: no I/O.
import type { ContactAsk, ContactKind, QuotaDecision, QuotaView } from "./types.ts";

export interface QuotaLimits { maxCloud: number; q5hOpenEnded: number }

/** The contacts that are reviews (S43's "review": the leaf's, a plan's, an integration's and a spot-check). */
const REVIEWS: ReadonlySet<ContactKind> = new Set<ContactKind>(["review", "plan-review", "integration", "spot"]);

export const createQuotaRule = (l: QuotaLimits) => (q: QuotaView, ask: ContactAsk): QuotaDecision => {
  if (q.quotaWait) return "go";
  if (q.cloudInFlight >= l.maxCloud) return "queue";
  const review = REVIEWS.has(ask.kind), elevatedReview = review && ask.cls === "elevated";
  if ((q.util.get("5h") ?? 0) >= l.q5hOpenEnded && ask.open && !(elevatedReview || ask.t2)) return "deny";
  const exhausted = [...q.util.values()].some((u) => u >= 1);
  if (exhausted && review) return elevatedReview ? "wait" : "downgrade";
  return "go";
};
