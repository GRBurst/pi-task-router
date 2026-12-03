// The review points (local-first spec CON-3, CON-1; design §5.5; plan S49, S50): where a node gets a plan review, an
// integration review, and how many review rounds a leaf has. A split with more than one child, or an elevated node, gets a
// plan review at the root iff E7 is on and at every level iff E9 is on (D112: E9 extends E7's point from the root to every
// depth, the "> 1 child or elevated" condition holds at each); a node's integration gets a review iff E8 is on and its
// combined diff has more than `INTEGRATION_LINES` lines or it is elevated; a leaf's rounds are E10. An absent factor
// (disabled, D63) or an unknown level reads as its default (spec §2.8): E7, E8, E9 on, E10 2, the design's review points.
// Pure: no I/O, no settings.
import type { Arms, NodeFacts } from "./types.ts";

/** Design §5.5: an integration whose combined diff exceeds this many lines (added + deleted) is reviewed (E8 on). */
export const INTEGRATION_LINES = 150;

/** `lines`: the combined diff's size (`target..node tip`, S50); read only where the node has merged children (S45). */
export type PointFacts = NodeFacts & { lines: number };

const on = (level: string | undefined): boolean => level !== "off";
const rounds = (level: string | undefined): number => (level === "1" ? 1 : 2);

export function points(n: PointFacts, a: Arms): { planReview: boolean; integrationReview: boolean; rounds: number } {
  const elevated = n.cls === "elevated";
  return {
    planReview: (n.children > 1 || elevated) && ((n.depth === 0 && on(a.E7)) || on(a.E9)),
    integrationReview: on(a.E8) && (n.lines > INTEGRATION_LINES || elevated),
    rounds: rounds(a.E10),
  };
}
