// The quota fallback (local-first spec Q-4 a; design §5.6; plan S43): only while quota-wait is absent (with it every contact
// goes: quota-wait holds a request at an exhausted window itself). In order: `maxCloud` cloud contacts in flight → queue; the 5h
// window at `q5hOpenEnded` or above → no open-ended contact (deny), except an elevated review and a `t2` card; a review whose
// reviewer tier is bound by its own provider's view (D128: a unified window exhausted, the 5h or the unscoped 7d, or a model-scoped
// reading of its family at 1 or more; D127's families) → an elevated one waits; a standard one drops to the first tier below that no
// provider's view binds (any provider), or waits when none is; any other reviewer goes; else go. The lower tiers' views come from
// `peers` (the gate's lookup per provider; a same-provider chain passes the contact's view for every provider, D127).
// The limits are `localFirst.quotaFallback`, given by the composition (D60). Pure: no I/O.
import { inFamily, modelProvider, type ContactAsk, type ContactKind, type QuotaDecision, type QuotaView } from "./types.ts";

export interface QuotaLimits { maxCloud: number; q5hOpenEnded: number }

/** The contacts that are reviews (S43's "review": the leaf's, a plan's, an integration's and a spot-check). */
const REVIEWS: ReadonlySet<ContactKind> = new Set<ContactKind>(["review", "plan-review", "integration", "spot"]);

export const createQuotaRule = (l: QuotaLimits) => (q: QuotaView, ask: ContactAsk, peers: (provider: string) => QuotaView): QuotaDecision => {
  if (q.quotaWait) return "go";
  if (q.cloudInFlight >= l.maxCloud) return "queue";
  const review = REVIEWS.has(ask.kind), elevatedReview = review && ask.cls === "elevated";
  if ((q.util.get("5h") ?? 0) >= l.q5hOpenEnded && ask.open && !(elevatedReview || ask.t2)) return "deny";
  if (!review) return "go";
  const tiers = ask.models ?? [];
  if (tiers.length === 0) return [...q.util.values()].some((u) => u >= 1) ? "wait" : "go";
  /** D128: a tier is bound by its own provider's view: a unified window at 1 or more, or a scoped reading of its family at 1 or more. */
  const bound = (model: string): boolean => {
    const v = peers(modelProvider(model));
    return [...v.util.values()].some((u) => u >= 1) || [...v.scoped].some(([family, u]) => u >= 1 && inFamily(model, family));
  };
  if (!bound(tiers[0]!)) return "go";
  return elevatedReview || tiers.slice(1).every(bound) ? "wait" : "downgrade";
};
