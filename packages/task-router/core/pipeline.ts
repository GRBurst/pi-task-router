// The plan layer of one spawn as one pure function (spec §4; plan T1.1, T2.9): verified card → requirement → importance legs →
// randomization → attempts → labels → explicit model/effort. `createPolicy` runs it; the golden grid and the host replay run it too.
import { respawn } from "./attempts.ts";
import type { AttemptState, Escalation } from "./attempts.ts";
import { acceptModel } from "./explicit.ts";
import type { Accepted } from "./explicit.ts";
import { randomizeLeg } from "./randomize.ts";
import { requirementLabel, requirementOf } from "./requirement.ts";
import { createHash } from "node:crypto";
import { candidates, labelLeg, preferring } from "./select.ts";
import { levels } from "./members.ts";
import { beyondTop, capToTable, planLegs } from "./table.ts";
import type { Verified } from "./verify.ts";
import type { Card, Importance, Plan, Profile, Result, RouterSettings, ThinkingLevel } from "./types.ts";

export type SpawnIn = { taskId: string; card: Card; verified: Verified; profile: Profile; importance: Importance; model?: string; effort?: ThinkingLevel };
/** `cands`: the worker leg's candidate names in (cost, order, name) order, on this plan's capped settings and need (D12); the
 *  policy selects over them, so plan and selection never disagree on a member the plan clamped. */
export type SpawnPlan = { plan: Plan; start: Accepted; esc?: Escalation; cands: string[] };
export type PlanDeps = { settings: RouterSettings; attempts: AttemptState; rng: () => number };

export function planSpawn(d: PlanDeps, i: SpawnIn): Result<SpawnPlan> {
  const s = capToTable(d.settings, i.profile); // the member cap is per table, for this plan only (review G2 M2 (b))
  // qf MP-3: the worker leg's view, the kind's preferred member first in its cost group (the same object without one); the
  // requirement and the review leg keep the table's own order (rv-qf-t9 L4). An explicit model plans on the table's order: its
  // effort and the level it is checked against are 0.8.1's (rv-qf-final M1)
  const w = i.model === undefined ? preferring(s, i.profile.member) : s;
  const req = requirementOf(i.card, i.verified, i.profile, s);
  const a = req.ability, need = i.verified.tokens ?? 0; // the files' tokens: the context filter's need (T3.1)
  const T = levels(s.models, a).at(-1); // a requirement above top(a) (a floor; spec "never a crash") is rejected (review G2 M1)
  if (T === undefined || req.level > T) return { ok: false, errors: [beyondTop(a, req.level, T)] };
  const legs = planLegs(req, i.importance, i.profile, w, need);
  if (legs.error !== undefined) return { ok: false, errors: [legs.error] };
  const reasons = [...req.reasons, ...i.verified.reasons, ...legs.reasons];
  let worker = legs.worker, assigned: "router" | "random" = "router", routeBase: string | undefined;
  // A re-spawn escalates and a pinned profile is a pin: neither is randomized. Before respawn, so a failure escalates from where it ran.
  if (i.card.attemptOf === undefined && !req.pinned) {
    const r = randomizeLeg(w, a, worker, need, d.rng);
    if (r) { worker = r.worker; assigned = "random"; routeBase = r.from; reasons.push(r.reason); }
  }
  const att = respawn(d.attempts, w, { taskId: i.taskId, attemptOf: i.card.attemptOf, a, worker, need, fromRan: true }); // D7 (T5.7)
  if (!att.ok) return att;
  worker = att.value.worker; reasons.push(...att.value.reasons);
  const W = labelLeg(w, a, worker, need);
  const cands = candidates(w, a, worker.level, need).cands.map((m) => m.name);
  // MP-5 (M5): the plan names the preference when its worker leg's candidates hold the member and the caller chose no model
  const P = i.profile.member, preferred = i.model === undefined && P !== undefined && w !== s && cands.includes(P) ? P : undefined;
  if (preferred !== undefined) reasons.push(`member: kind ${i.card.kind} prefers ${preferred}`);
  if (W.reason) reasons.push(W.reason);
  const plan: Plan = {
    ability: a, level: req.level, ...(req.draft ? { draft: true as const } : {}), worker: W.leg, ...(preferred !== undefined && { preferred }),
    ...(legs.review ? { review: labelLeg(s, a, legs.review, 0).leg } : {}), // static review leg (mi5)
    base: requirementLabel(s, req), importance: i.importance, reasons, assigned, routeBase: routeBase ?? W.leg.tier,
  };
  const acc = acceptModel(plan, i.model, i.effort, w);
  return acc.ok ? { ok: true, value: { plan, start: acc.value, ...(att.value.esc ? { esc: att.value.esc } : {}), cands } } : acc;
}

/** R3A.T3: `planSpawn` for the spawn line only (what another table's plan would pick). It plans on a copy of `d.attempts` and returns
 *  that copy, so no map the caller owns is written (R3A review M3); the policy keeps the copy as the lineage of that other plan. The
 *  random source replays `draws` (the real plan's, in order), then a hash of the task id, the card and the call's index: the real plan's routing
 *  and the router's random stream are untouched. E0 v2 (LF20.T1, D97): a `live` source (the router's own) replaces the hash past `draws`,
 *  for a plan that may run; `used` is every value the plan drew, in order, to replay on another table. */
export function dryPlan(d: Omit<PlanDeps, "rng">, i: SpawnIn, draws: readonly number[], live?: () => number):
  { plan: Result<SpawnPlan>; attempts: AttemptState; used: number[] } {
  const attempts: AttemptState = new Map([...d.attempts].map(([k, v]) => [k, { ...v }]));
  const spare = (k: number): number => createHash("sha256").update(`dry-plan\0${i.taskId}\0${JSON.stringify(i.card)}\0${k}`).digest().readUIntBE(0, 6) / 2 ** 48;
  const used: number[] = [];
  let k = 0;
  const rng = (): number => { const u = k < draws.length ? draws[k]! : live ? live() : spare(k); k++; used.push(u); return u; };
  return { plan: planSpawn({ ...d, attempts, rng }, i), attempts, used };
}
