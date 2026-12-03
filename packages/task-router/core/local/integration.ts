// The integration contact (local-first spec CON-13; design §5.5; plan S50, D83). LF11.T8a: its reviewer, pure. The combined
// diff `target..node tip` (rebased) is classified over its files (`classify`) and sized by its actual changed lines
// (`tierOfLines`, the router's split files dropped as for a leaf, D85); the reviewer is the leaf table's (S39) for that class
// and tier, with the review's arms (E3), never the session's drawn tier. The strategy arrives as a parameter: the mechanism
// reaches strategy parts only through the composition (NR-6). The contact itself (ticket, verdict, counting) is LF11.T8b.
import type { Arms, Classification, ClassifyContext, FileFact, Policy, ReviewerChoice, Strategy, Tier } from "../strategy/types.ts";
import { linesOf } from "./size.ts";

/** The combined diff `target..node tip`: its numstat. */
export interface CombinedDiff { files: readonly FileFact[] }
export interface IntegrationDeps { strategy: Pick<Strategy, "classify" | "tierOfLines" | "reviewer">; ctx: ClassifyContext }
/** The reviewer and what it was chosen from; `actual: "over"` asks for the over-cap input (LF11.T8d, SIZE-8). */
export interface IntegrationChoice { choice: ReviewerChoice; class: Classification; lines: number; actual: Exclude<Tier, "inert"> | "over" }

export function integrationReviewer(d: CombinedDiff, policy: Policy, arms: Arms, deps: IntegrationDeps): IntegrationChoice {
  const { strategy: s, ctx } = deps;
  const c = s.classify(d.files, policy, ctx);
  const lines = linesOf(d.files.filter((f) => !ctx.isSplit(f.path)));
  const actual = s.tierOfLines(lines);
  return { choice: s.reviewer({ cls: c.cls, actual, inertLike: c.inertLike, review: arms }), class: c, lines, actual };
}
