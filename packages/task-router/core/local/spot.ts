// Spot-checks in local-first (spec CON-8, design §5.5, §6; plan D79, D90): a share of inert merges, ungated local output and
// gate reviews gets a bounded shadow review after the fact; it never gates. Sampling is a deterministic draw per unit with
// `localFirst.spotCheckShare` (D79): the instrument, not a factor, so no `arms` entry and no experiments seed.
import { draw } from "../strategy/local-first.ts";

/** What a spot-check samples (spec §2.4 `review.sample`): an inert merge, ungated local output (D90), a gate review (shadow). */
export const SAMPLE_KINDS = ["inert", "ungated", "shadow"] as const;
export type SampleKind = (typeof SAMPLE_KINDS)[number];

/** D79: the draw's fixed seed; the factor id slot holds the kind, so the kinds draw independently. */
const SPOT_SEED = "task-router/spot";
/** Whether unit `unit` (a merge's session and branch, a child's name, a review's id) of `kind` is sampled at `share`: a pure
 *  function of the three (a replay samples the same units); share 0 never, 1 always. */
export const spotDue = (kind: SampleKind, unit: string, share: number): boolean => draw(SPOT_SEED, `spot:${kind}`, unit) < share;
