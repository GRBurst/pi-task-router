// The reviewer table (local-first spec REV-1, SIZE-7, design §5.4, plan S39): the stronger of the class's reviewer and the
// actual-size tier's. Strength: none 0 < haiku 1 < sonnet 2 < opus 3. The tier is the ACTUAL changed lines' tier
// (`tierOfLines`), never the session's drawn one. The inert cells are normalised here, not left to the caller (LF6 review M1):
// the class `inert` gets no review at any size (design §5.3, REV-10: S39's small/inert cell is corrected), and a non-inert class
// never reads the actual tier `inert`, which would be a model-declared exemption (MGS §2.1): it is read as small. Pure: no I/O.
import { inFamily } from "./types.ts";
import type { Arms, ReviewerChoice, ReviewerName, RiskClass, Tier } from "./types.ts";

type Part = { reviewer: ReviewerName | "none"; binding: boolean; stratum?: "small" | "inert-like" };
const STRENGTH: Record<Exclude<ReviewerName, "qwen"> | "none", number> = { none: 0, haiku: 1, sonnet: 2, opus: 3 };
/** S39: qwen is the strength of its role, `qwen-advisory` 1 (= haiku), `qwen-binding` 2 (= sonnet); LF18 returns it (E17). */
export const strength = (reviewer: ReviewerName | "none", binding: boolean): number =>
  reviewer === "qwen" ? (binding ? STRENGTH.sonnet : STRENGTH.haiku) : STRENGTH[reviewer];

/** The families by the strength of their role, strongest first: an id that names two of them is read as the strongest.
 *  Owner, 2026-12-15 (the `/force reviewer` override, Q1): the reviewer a model *is*, by D127's one family rule (`inFamily`,
 *  the seam's types file) over the closed `ReviewerName` set. `undefined` when no name is in the id: a model whose family
 *  cannot be detected carries no strength, so an approval of a review it ran is reused only where none is asked. */
const FAMILIES: readonly ReviewerName[] = ["opus", "sonnet", "haiku", "qwen"];
export const familyOf = (model: string): ReviewerName | undefined => FAMILIES.find((f) => inFamily(model, f));
const NONE: Part = { reviewer: "none", binding: false };
const OPUS: Part = { reviewer: "opus", binding: true };

/** The reviewer the class asks for: elevated needs Opus; every other class asks for nothing by itself. */
const byClass = (cls: RiskClass): Part => (cls === "elevated" ? OPUS : NONE);

/** The reviewer the actual size asks for. Small: Sonnet binding, or Haiku advisory for an inert-like standard-class change, either
 *  of them qwen (at its strength) when the review's E17 is `qwen` (REV-5: these two strata only); standard: the E3 level of the review's arms. */
const byTier = (actual: Tier | "over", advisory: boolean, review: Arms): Part => {
  switch (actual) {
    case "inert": return NONE;
    case "small": {
      const qwen = review.E17 === "qwen";
      return advisory ? { reviewer: qwen ? "qwen" : "haiku", binding: false, stratum: "inert-like" } : { reviewer: qwen ? "qwen" : "sonnet", binding: true, stratum: "small" };
    }
    // REV-2: the standard tier is randomized per review (E3, default Opus)
    case "standard": return review.E3 === "sonnet" ? { reviewer: "sonnet", binding: true } : OPUS;
    case "large": case "over": return OPUS;
    default: { const _: never = actual; return _; }
  }
};

/** REV-5 (RND-1: no draw, no arm): a review's arms for its lines: E17 only when the review is in an E17 stratum (small, inert-like). */
export const reviewLineArms = (arms: Arms, c: Pick<ReviewerChoice, "stratum">): Arms => {
  if (c.stratum !== undefined || arms.E17 === undefined) return arms;
  const { E17: _, ...rest } = arms;
  return rest;
};

/** REV-6 (RND-7): the reviewer a qwen review goes to when its server cannot run it: its stratum's cloud reviewer (small: Sonnet, binding;
 *  inert-like: Haiku, advisory; `binding` is the stratum's, the same for both). Any other choice is its own. */
export const cloudOf = (c: ReviewerChoice): ReviewerChoice =>
  c.reviewer !== "qwen" ? c : { ...c, reviewer: c.stratum === "inert-like" ? "haiku" : "sonnet" };

export function reviewer(i: { cls: RiskClass; actual: Tier | "over"; inertLike: boolean; review: Arms }): ReviewerChoice {
  const actual = i.cls === "inert" ? "inert" : i.actual === "inert" ? "small" : i.actual;
  const c = byClass(i.cls), t = byTier(actual, i.inertLike && i.cls === "standard", i.review);
  const pick = strength(c.reviewer, c.binding) >= strength(t.reviewer, t.binding) ? c : t;
  return { reviewer: pick.reviewer, binding: pick.binding, fresh: true, orthogonal: i.cls === "elevated", ...(pick.stratum ? { stratum: pick.stratum } : {}) };
}
