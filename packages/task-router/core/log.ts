// Outcome log with verdict tracking: a task killed without a verdict is logged `unjudged`.
import { lqueueEvent, type LQueueInput } from "./outcome.ts";
import { quotaEvent, type QuotaInput } from "./outcome.ts";
import { mqueueEvent, type MQueueInput } from "./outcome.ts";
import { checkEvent, contactEvent, correctiveEvent, crossingEvent, ladderEvent, escalateEvent, forceEvent, gatebypassEvent, hintEvent, mergeEvent, nodeEvent, planEvent, refuseEvent, splitEvent, rerouteEvent, reviewEvent, spawnEvent, spotcheckEvent, ticketSpawnEvent, verdictEvent } from "./outcome.ts";
import type { ContactInput, CrossingInput, EscalateFields, LadderInput, HintStage, MergeInput, NodeLogInput, OutcomeEvent, PlanLogInput, SplitLogInput, ReviewInput, Verdict } from "./outcome.ts";
import type { LoggedTrip } from "./local/tripwires.ts";

export type OutcomeLogDeps = {
  append: (e: OutcomeEvent) => void; now: () => Date;
  /** Local-first spec §2.4, RND-6 (S33): an armed (local-first) session's lines carry `arms`, its session's `id=level`. */
  armed?: () => boolean; arms?: () => string[];
  /** LF17.T2 (D131): the unit arms (`id=level`, E6–E10) of a node, written on the lines about that node in an armed session. */
  unitLines?: (node: string) => readonly string[];
};

export function createOutcomeLog(d: OutcomeLogDeps) {
  const open = new Set<string>(); // spawned, no verdict yet
  const known = new Set<string>();
  /** S33: the session's arms and the line's unit's (`unit`: a review's E3), sorted, on an armed session's lines. */
  const w = (e: OutcomeEvent, unit: readonly string[] = []) => d.append(d.armed?.() ? { ...e, arms: [...new Set([...(d.arms?.() ?? []), ...unit])].sort() } : e);
  /** `w`, but a unit's own arms are written in an unarmed session too. */
  const wa = (e: OutcomeEvent, unit: readonly string[] = []) => (d.armed?.() || !unit.length ? w(e, unit) : d.append({ ...e, arms: [...unit].sort() }));
  return {
    // E0 v2 (D98): `arms` (E0b's, a cloud-first spawn's) are written whatever `armed()` (a local-first session's)
    /** E0 v2 (D106): a spawn refused after its E0b level applied; no child, so no open task. */
    refuse(i: Omit<Parameters<typeof refuseEvent>[0], "now">, arms: readonly string[]) { wa(refuseEvent({ ...i, now: d.now() }), arms); },
    spawn(i: Omit<Parameters<typeof spawnEvent>[0], "now">, arms?: readonly string[]) {
      known.add(i.taskId); open.add(i.taskId); wa(spawnEvent({ ...i, now: d.now() }), arms);
    },
    reroute(taskId: string, from: string, to: string, reason: string, fromModel?: string, toModel?: string) {
      w(rerouteEvent({ now: d.now(), taskId, from, to, reason, fromModel, toModel }));
    },
    check(taskId: string, exit: number, durationMs: number) { w(checkEvent({ now: d.now(), taskId, exit, durationMs })); },
    corrective(taskId: string) { w(correctiveEvent({ now: d.now(), taskId })); },
    escalate(taskId: string, from: string, to: string, attemptOf?: string, f: EscalateFields = {}) {
      w(escalateEvent({ ...f, now: d.now(), taskId, from, to, attemptOf }));
    },
    /** false (nothing written) for a task this log never saw spawn. */
    verdict(taskId: string, verdict: Verdict, note?: string, reviewOf?: string): boolean {
      if (!known.has(taskId)) return false;
      open.delete(taskId);
      w(verdictEvent({ now: d.now(), taskId, verdict, note, reviewOf }));
      return true;
    },
    spotcheck(taskId: string) { w(spotcheckEvent({ now: d.now(), taskId })); },
    force(i: Omit<Parameters<typeof forceEvent>[0], "now">) { w(forceEvent({ ...i, now: d.now() })); },
    hint(taskId: string, trip: LoggedTrip, stage: HintStage, count?: number, sessionId?: string) { w(hintEvent({ now: d.now(), taskId, trip, stage, count, sessionId })); },
    review(i: ReviewInput, unitArms?: readonly string[]) { w(reviewEvent({ ...i, now: d.now() }), unitArms); },
    merge(i: MergeInput) { w(mergeEvent({ ...i, now: d.now() })); },
    gatebypass(i: Omit<Parameters<typeof gatebypassEvent>[0], "now">) { w(gatebypassEvent({ ...i, now: d.now() })); },
    plan(i: PlanLogInput) { w(planEvent({ ...i, now: d.now() })); },
    /** A node's state change and a split (TREE-11). */
    node(i: Omit<NodeLogInput, "now">) { w(nodeEvent({ ...i, now: d.now() }), d.unitLines?.(i.node)); },
    split(i: Omit<SplitLogInput, "now">) { w(splitEvent({ ...i, now: d.now() }), d.unitLines?.(i.node)); },
    crossing(i: Omit<CrossingInput, "now">) { w(crossingEvent({ ...i, now: d.now() })); },
    /** A wait in the local queue (LOC-6). */
    lqueue(i: Omit<LQueueInput, "now">) { w(lqueueEvent({ ...i, now: d.now() })); },
    /** A contact counted on a node (CON-2) and a ladder step taken (CON-4). */
    // m6: LF17's unit arms of the node (E6–E10, E16 of its request) and LF18's entry arms (E11) both ride the line; `w` dedupes
    contact(i: Omit<ContactInput, "now">, unitArms?: readonly string[]) { w(contactEvent({ ...i, now: d.now() }), [...(d.unitLines?.(i.node) ?? []), ...(unitArms ?? [])]); },
    ladder(i: Omit<LadderInput, "now">, unitArms?: readonly string[]) { w(ladderEvent({ ...i, now: d.now() }), [...(d.unitLines?.(i.node) ?? []), ...(unitArms ?? [])]); },
    /** A quota reading's threshold, a quota-wait event seen, a fallback decision (LF9, spec §2.4). */
    quota(i: Omit<QuotaInput, "now">) { w(quotaEvent({ ...i, now: d.now() })); },
    /** A queued request_merge's turn in the merge queue (MQ-5). */
    mqueue(i: Omit<MQueueInput, "now">) { w(mqueueEvent({ ...i, now: d.now() })); },
    /** A ticket child (D26): no verdict slot, so its kill logs no `unjudged`. */
    ticketSpawn(i: Omit<Parameters<typeof ticketSpawnEvent>[0], "now">) { w(ticketSpawnEvent({ ...i, now: d.now() })); },
    killed(taskId: string) { if (open.delete(taskId)) w(verdictEvent({ now: d.now(), taskId, verdict: "unjudged" })); },
  };
}
