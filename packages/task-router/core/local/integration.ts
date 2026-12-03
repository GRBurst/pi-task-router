// The integration contact (local-first spec CON-13; design §5.5; plan S50, D83). LF11.T8a: its reviewer, pure. The combined
// diff `target..node tip` (rebased) is classified over its files (`classify`) and sized by its actual changed lines
// (`tierOfLines`, the router's split files dropped as for a leaf, D85); the reviewer is the leaf table's (S39) for that class
// and tier, with the review's arms (E3), never the session's drawn tier. The strategy arrives as a parameter: the mechanism
// reaches strategy parts only through the composition (NR-6). The contact itself (ticket, verdict, counting) is the merge
// pipeline's review step (LF11.T8b); its diff body leaves out what batch reviews read already (D120: `batchOnly`, `withoutFiles`).
import type { Arms, Classification, ClassifyContext, FileFact, Policy, ReviewerChoice, Strategy, Tier } from "../strategy/types.ts";
import { linesOf } from "./size.ts";
import type { Batch } from "./batch.ts";
import type { Git, Stat } from "./git.ts";
import type { Node } from "./tree.ts";
import { fileHunks } from "./overcap.ts";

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

/** A stretch of a node's own history (`base..tip`) that no rebase of the router rewrote (rv-lf11 M4). */
export type Era = { base: string; tip: string };
/** The node's eras up to `commit` (its HEAD now): from its first base to the HEAD before the first rebase, from each rebase's
 *  result to the HEAD before the next, from the last result to `commit`. Without a rebase: one era, `base..commit`. */
export const erasOf = (n: Pick<Node, "base" | "rebases">, commit: string): Era[] => {
  const rb = n.rebases ?? [];
  return [rb[0]?.base ?? n.base, ...rb.map((r) => r.to)].map((base, i) => ({ base, tip: rb[i]?.from ?? commit }));
};

/** D120 (CON-9 against the integration contact; LF11.T8b): the files that only batch-reviewed commits touched, on the node's
 *  histories (`eras`: before, between and after the router's rebases, rv-lf11 M4). In each era the reviewed batches' ranges
 *  `base..head` (in merge order) that lie on it are segments; every other commit of it is in the segments between them (a
 *  rebase's result commits begin the next era: replayed, they are not read again). Such a file is left out of the integration
 *  review's diff body (it stays in the numstat). A batch on no era (a rebase outside the router rewrote it) covers nothing; a git
 *  failure: nothing is left out. */
export async function batchOnly(git: Pick<Git, "numstat" | "isAncestor">, repo: string,
  x: { eras: readonly Era[]; batches: readonly Batch[] }): Promise<Set<string>> {
  const covered = new Set<string>(), other = new Set<string>();
  const paths = async (a: string, b: string, into: Set<string>): Promise<boolean> => {
    if (a === b) return true;
    const st = await git.numstat(repo, a, b);
    if (st === undefined) return false;
    for (const f of st) into.add(f.path);
    return true;
  };
  for (const era of x.eras) {
    let prev = era.base;
    for (const b of x.batches.filter((y) => y.reviewed)) {
      if (!(await git.isAncestor(repo, prev, b.base)) || !(await git.isAncestor(repo, b.head, era.tip))) continue;
      if (!(await paths(prev, b.base, other)) || !(await paths(b.base, b.head, covered))) return new Set();
      prev = b.head;
    }
    if (!(await paths(prev, era.tip, other))) return new Set();
  }
  return new Set([...covered].filter((f) => !other.has(f)));
}

/** The unified diff without the file parts of `drop` (D120); the other parts as they were, in order. */
export function withoutFiles(diff: string, st: Stat, drop: ReadonlySet<string>): string {
  if (drop.size === 0) return diff;
  const head = diff.startsWith("diff --git ") ? "" : diff.slice(0, Math.max(0, diff.indexOf("\ndiff --git ")));
  return [...(head ? [head] : []), ...fileHunks(diff, st).filter((h) => !drop.has(h.path)).map((h) => h.text)].join("\n");
}
