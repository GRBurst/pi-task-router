// E0 v2, factor E0b (local-first spec MEAS-5…MEAS-13, plan LF20, D94–D111): the cloud-only reference per task chain, drawn only at
// a triggered spawn. Pure: the trigger predicate. Here, not under core/strategy/: E0 is the mechanism's measurement, not a strategy
// part, and the policy and the shell read it directly (NR-6 keeps strategy files behind the seam).
import { atLeast } from "./settings.ts";

/** A spawn's trigger inputs (MEAS-4, MEAS-5): `forced` a force is active, `explicit` an explicit `model`, `plannedLocal` the as-used
 *  plan's member is a `route: "local"` member, `localUp` it is up (`memberState`), `cloudPlanOk` the plan without local members succeeds. */
export type TriggerIn = { forced: boolean; explicit: boolean; plannedLocal: boolean; localUp: boolean; cloudPlanOk: boolean };
/** R3A's predicate (policy.ts `counterfactual`), extracted so the line and the E0b draw read one function; ticket and unrouted spawns
 *  return before planning and never reach it (MEAS-4). */
export const triggerOf = (t: TriggerIn): boolean => !t.forced && !t.explicit && t.plannedLocal && t.localUp && t.cloudPlanOk;

/** E0b's levels (D99): the as-used plan, or the plan on the table without local members. */
export type E0bLevel = "as-used" | "cloud-only";
export const E0B_LEVELS: readonly E0bLevel[] = ["as-used", "cloud-only"];

/** A session's E0 design (D99, D108): `v1` per session (its snapshot taken before 0.5.0), `v2` per task chain (E0b, from 0.5.0), `off`. */
export type E0Mode = "off" | "v1" | "v2";
/** `snapVersion`: the router version that took the session's snapshot; undefined without one (a child, the legacy local mode). An
 *  unparsable version ("" = an unreadable package.json) proves neither design: off. Eligibility is D93 a. */
export const e0Mode = (eligible: boolean, share: number, snapVersion: string | undefined): E0Mode =>
  !eligible || !(share > 0) || snapVersion === undefined || !/^\d+\.\d+\.\d+/.test(snapVersion) ? "off"
  : atLeast(snapVersion, V2_FROM) ? "v2" : "v1";
/** The first release whose sessions are E0 v2 (D99). */
export const V2_FROM = "0.5.0";
