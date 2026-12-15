// Outcome log events (spec §5.2.7, R2): allowlisted keys, bounded strings, no card or prompt text.
import { createHash } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import type { MergeReason } from "./local/merge.ts";
import type { Role, TicketRole } from "./local/overseer.ts";
import type { TriggerKind } from "./local/plan.ts";
import { BREAKER_TRIPS, type BreakerTrip, type LoggedTrip } from "./local/tripwires.ts";
import type { ContactKind, LadderStep, QuotaDecision, QuotaWindow } from "./strategy/types.ts";
import type { Card, LoggedPlan, Start, ThinkingLevel } from "./types.ts";

export type OutcomeEvent = Record<string, string | number | boolean | string[]>;
export type Verdict = "accepted" | "partial" | "rejected" | "unjudged";

/** Schema version of an outcome event (docs/outcome-log.md); readers treat an absent `v` as 0 (legacy). 2: the
 *  experiments `arm` is retired (local-first spec RND-8, NR-3). */
export const SCHEMA_VERSION = 2;
const KEYS = [
  "v", "ts", "event", "taskId", "cardHash", "kind", "workerTier", "workerEffort", "reviewTier", "reviewEffort",
  "base", "importance", "reasons", "sessionId", "parentSessionId", "attemptOf", "from", "to", "reason",
  "exit", "durationMs", "verdict", "note",
  // optional, T5.20
  "unresolved", "assigned", "routeBase", "reviewOf", "requested",
  // optional, router 2026-10-17 (spec §6.4): requirement, levels, started member, model, effort, wait; reroute/escalate models, levels
  "ability", "level", "draft", "workerLevel", "reviewLevel", "workerMember", "workerModel", "startEffort", "waitMs",
  "fromModel", "toModel", "fromLevel", "toLevel",
  // local mode L2 (design §3.0.3): the force line; a forced spawn's source and what routing would have chosen
  "action", "source", "model", "effort", "forced", "forceSource", "routedModel", "routedEffort",
  // local mode L3 (design §3.0.3): the hint line
  "trip", "stage", "count",
  // local mode L4 (design §3.0.3): the review line; a ticket child's spawn line names its ticket role
  "role", "member", "outcome", "blocking", "findings", "fallback", "inconsistent", "attempt", "commit", "branch", "ticket",
  // local mode L6 (design §3.0.3): the merge and gatebypass lines
  "nLines", "nFiles", "reviewId", "pushed", "repo",
  // local mode L7 (design §3.0.3): the plan line
  "trigger", "nTasks", "full",
  // outcome log v2 (local-first spec §2.4): the session line
  "profile", "mainModel", "startSet", "localMembers", "routerVersion",
  // the session line, router 0.5.0 (R3A.T1): the share E0 drew with
  "cloudOnlyShare",
  // the spawn line, router 0.5.0 (R3A.T3): the counterfactual of the as-used plan
  "planned", "localUp", "triggered",
  // the spawn and refuse lines, router 0.5.0 (LF20.T9, D103): the card files' estimate
  "estTokens",
  // the profile line (LF3.T4)
  "by",
  // outcome log v2: what a revert needs on a merge line (LOG-1); class, tier, actualTier, node from LF5/LF6
  "target", "repoId", "class", "tier", "actualTier", "node",
  // the node and split lines (LF4.T6, TREE-11)
  "parent", "depth", "fanout", "children", "planLines",
  // the crossing line (LF5.T5, SIZE-6): a size stage's lines, budget, estimate and when
  "lines", "budget", "estimate", "turn", "call", "sinceStartMs",
  // the review line (LF5.T10, SIZE-8): an over-cap review
  "overCap",
  // the review and merge lines (LF6.T7, spec §2.4): the reviewer chosen, binding or advisory, a re-review, what it reviews, a
  // sample stratum, a batch, the classifier proxies that fired; `sessionId` (the main session) also on plan and gatebypass lines
  "reviewer", "binding", "rereview", "of", "sample", "batch", "classBy",
  // the lqueue line (LF10.T4, LOC-6): who waited behind whom, how long; `outcome` above
  "waiter", "holder", "waitedMs",
  // the contact and ladder lines (LF8.T1, spec §2.4): a contact's shape and review round, a ladder step
  "shape", "round", "step",
  // the quota line (LF9.T2, spec §2.4; D122, D123): the provider and window, the reading, the window's reset; `source`, `kind`,
  // `waitedMs`, `outcome` above
  "provider", "window", "utilization", "resetAt",
  // the spawn line, router 0.9.0 (qf MP-6): the kind's preferred member, when the plan's preference applied (MP-5)
  "preferred",
  // NOT listed: `arms` (RND-6, S33) is added by log.ts after the builders, and is not clipped to MAX_ITEMS: the registry has 21
  // factors, so a line can carry 21 `id=level` items, one more than the cap.
];
const MAX_STR = 256;
const MAX_ITEMS = 20;
const clip = (s: string) => s.slice(0, MAX_STR);

/** Only allowlisted keys, strings clipped, undefined dropped. */
function finish(raw: Record<string, unknown>): OutcomeEvent {
  const out: OutcomeEvent = {};
  for (const k of KEYS) {
    const v = raw[k];
    if (typeof v === "string") out[k] = clip(v);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, MAX_ITEMS).map((x) => clip(String(x)));
  }
  return out;
}

const base = (event: string, now: Date, taskId: string) => ({ v: SCHEMA_VERSION, ts: now.toISOString(), event, taskId });

/** Hash of the card; the card text itself is never logged. */
export const cardHash = (c: Card): string => createHash("sha256").update(JSON.stringify(c)).digest("hex").slice(0, 16);

/** R3A.T3 (owner): what the as-used plan (before E0's filter and any health fallback) picked: `planned` the member, `localUp` its
 *  `up` (health ∧ ¬blocked ∧ ¬capped) when it is a `route: "local"` member, `triggered` as `counterfactual` in policy.ts defines it.
 *  No `planned` when the as-used plan fails in a cloud-only session (nothing picked): `{ triggered: false }`. */
export type Counterfactual = { planned?: string; localUp?: boolean; triggered: boolean };
/** `workerTier`/`workerEffort` are the planned leg (RD2); `start` is what the child started on (a routed spawn only; a forced
 *  non-member has no member, so no `workerMember`, plan D10); `forced`: the force it ran under and the routed counterfactual. */
export const spawnEvent = (i: { now: Date; taskId: string; card: Card; plan: LoggedPlan; start?: Start; sessionId?: string; parentSessionId?: string; attemptOf?: string; unresolved?: boolean; forced?: Forced; cf?: Counterfactual;
  estTokens?: number }) =>
  finish({
    ...base("spawn", i.now, i.taskId), cardHash: cardHash(i.card), kind: i.card.kind,
    workerTier: i.plan.worker.tier, workerEffort: i.plan.worker.effort,
    reviewTier: i.plan.review?.tier, reviewEffort: i.plan.review?.effort,
    ability: i.plan.ability, level: i.plan.level, draft: i.plan.draft, workerLevel: i.plan.worker.level, reviewLevel: i.plan.review?.level,
    workerMember: i.start?.member || undefined, workerModel: i.start?.model, startEffort: i.start?.effort, waitMs: i.start?.waitMs,
    base: i.plan.base, importance: i.plan.importance, reasons: i.plan.reasons,
    sessionId: i.sessionId, parentSessionId: i.parentSessionId, attemptOf: i.attemptOf ?? i.card.attemptOf,
    assigned: i.plan.assigned, routeBase: i.plan.routeBase, unresolved: i.unresolved || undefined, reviewOf: i.card.reviewOf,
    ...(i.cf ? { planned: i.cf.planned, localUp: i.cf.localUp, triggered: i.cf.triggered } : {}),
    estTokens: i.estTokens, preferred: i.plan.preferred,
    ...(i.forced ? { forced: true, forceSource: i.forced.source, routedModel: i.forced.routedModel, routedEffort: i.forced.routedEffort } : {}),
  });
/** E0 v2 (D106, MEAS-11): why a spawn was refused after its E0b level applied: its cloud plan failed (`no-plan`), or the selection's
 *  `none` (`select.ts`). `ENUMS_V2["refuse.reason"]`; the list only grows. */
export const REFUSE_REASONS = ["no-plan", "no-member-up", "no-member-free"] as const;
export type RefuseReason = (typeof REFUSE_REASONS)[number];
/** What the policy knows of a refused E0b spawn: its card, the plan's importance and ability (both arm-invariant), the as-used plan's
 *  counterfactual. The shell adds the main session's id and the time. */
export type RefuseIn = { taskId: string; card: Card; importance: string; ability: string; attemptOf?: string; reason: RefuseReason; cf: Counterfactual;
  estTokens?: number };
/** The line of a spawn refused after its E0b level applied (D106): no child, so no worker fields and no child session; `sessionId`
 *  is the main session's. `arms` are added by log.ts. */
export const refuseEvent = (i: RefuseIn & { now: Date; sessionId: string }) =>
  finish({ ...base("refuse", i.now, i.taskId), kind: i.card.kind, importance: i.importance, ability: i.ability, sessionId: i.sessionId,
    attemptOf: i.attemptOf ?? i.card.attemptOf, reason: i.reason, planned: i.cf.planned, localUp: i.cf.localUp, triggered: i.cf.triggered,
    estTokens: i.estTokens });
/** A failover's line: the routes and, when known, the models on both (spec §6.4). */
export const rerouteEvent = (i: { now: Date; taskId: string; from: string; to: string; reason: string; fromModel?: string; toModel?: string }) =>
  finish({ ...base("reroute", i.now, i.taskId), from: i.from, to: i.to, reason: i.reason, fromModel: i.fromModel, toModel: i.toModel });
export const checkEvent = (i: { now: Date; taskId: string; exit: number; durationMs: number }) =>
  finish({ ...base("check", i.now, i.taskId), exit: i.exit, durationMs: i.durationMs });
export const correctiveEvent = (i: { now: Date; taskId: string }) => finish(base("corrective", i.now, i.taskId));
/** The escalate line's router fields (spec §6.4): the models on both routes, the re-spawn's ability, the levels. */
export type EscalateFields = { fromModel?: string; toModel?: string; ability?: string; fromLevel?: number; toLevel?: number };
export const escalateEvent = (i: { now: Date; taskId: string; from: string; to: string; attemptOf?: string } & EscalateFields) =>
  finish({
    ...base("escalate", i.now, i.taskId), from: i.from, to: i.to, attemptOf: i.attemptOf,
    fromModel: i.fromModel, toModel: i.toModel, ability: i.ability, fromLevel: i.fromLevel, toLevel: i.toLevel,
  });
export const verdictEvent = (i: { now: Date; taskId: string; verdict: Verdict; note?: string; reviewOf?: string }) =>
  finish({ ...base("verdict", i.now, i.taskId), verdict: i.verdict, note: i.note, reviewOf: i.reviewOf });
export const spotcheckEvent = (i: { now: Date; taskId: string }) => finish({ ...base("spotcheck", i.now, i.taskId), requested: true });
export type ForceAction = "set" | "clear" | "used" | "expired" | "rejected";
export type ForceSource = "command" | "settings";
export type Forced = { source: ForceSource; routedModel: string; routedEffort: ThinkingLevel };
/** A session-level line (design §3.0.3): `taskId: ""`; `model` is a model reference, never the command's text. `target` and
 *  `member` name the reviewer override (`/force reviewer`, Q4) — the one force whose subject is a member rather than a model; a
 *  force for spawns carries neither. */
export const forceEvent = (i: { now: Date; action: ForceAction; source: ForceSource; model?: string; effort?: string; reason?: "unknown-model" | "usage";
  target?: "reviewer"; member?: string }) =>
  finish({ ...base("force", i.now, ""), action: i.action, source: i.source, model: i.model, effort: i.effort, reason: i.reason,
    target: i.target, member: i.member });

export type HintStage = "hint" | "steer" | "parent";
/** A hint (design §3.1.2, §3.0.3): `taskId` is "main" or the child's name; the trip and stage, never the hint's text. */
export const hintEvent = (i: { now: Date; taskId: string; trip: LoggedTrip; stage: HintStage; count?: number; sessionId?: string }) =>
  finish({ ...base("hint", i.now, i.taskId), trip: i.trip, stage: i.stage, count: i.count, sessionId: i.sessionId });

export type ReviewOutcome = "approve" | "revise" | "invalid" | "timeout" | "error";
export type ReviewInput = { reviewId: string; role: Role; member: string; model: string; outcome: ReviewOutcome; attempt: number; durationMs: number;
  fallback?: Fallback; findings?: number; blocking?: number; inconsistent?: boolean; commit?: string; branch?: string;
  /** SIZE-8: an over-cap review (local-first). */
  overCap?: boolean;
  /** The reviewer override the review ran under (`/force reviewer`, Q4): where it came from and what routing would have picked
   *  instead. `member` and `model` stay the override's own. */
  forced?: Forced } & ReviewFields & { sessionId?: string };
/** A local-first review's fields (LF6.T7, spec §2.4): the change's class and the proxies that fired, the drawn and the actual tier,
 *  the reviewer chosen and whether its verdict binds, a re-review, what it reviews (`of`: a branch, a child or a shadowed review
 *  id), a sample stratum and a batch (later stages). */
export type ReviewFields = { class?: Cls; classBy?: string[]; tier?: Tier; actualTier?: ActualTier; reviewer?: (typeof REVIEWERS)[number];
  binding?: boolean; rereview?: boolean; of?: string; sample?: (typeof SAMPLES)[number]; batch?: string[] };
/** One overseer attempt (design §3.0.3): `taskId` is the review id; the verdict's counts and flags, never its text. */
export const reviewEvent = (i: ReviewInput & { now: Date }) =>
  finish({
    ...base("review", i.now, i.reviewId), role: i.role, member: i.member, model: i.model, outcome: i.outcome, attempt: i.attempt,
    durationMs: i.durationMs, fallback: i.fallback, findings: i.findings, blocking: i.blocking, inconsistent: i.inconsistent,
    commit: i.commit, branch: i.branch, overCap: i.overCap, class: i.class, tier: i.tier, actualTier: i.actualTier, reviewer: i.reviewer,
    binding: i.binding, rereview: i.rereview, of: i.of, sample: i.sample, batch: i.batch, classBy: i.classBy, sessionId: i.sessionId,
    ...(i.forced ? { forced: true, forceSource: i.forced.source, routedModel: i.forced.routedModel, routedEffort: i.forced.routedEffort } : {}),
  });
/** A ticket child's spawn line (D26): no card, so no `cardHash`; kind `overseer` (a fixer: `implement`), `ticket` its role. */
export const ticketSpawnEvent = (i: { now: Date; taskId: string; role: TicketRole; member: string; tier: string; model: string; effort: ThinkingLevel; sessionId?: string; parentSessionId?: string; forced?: Forced }) =>
  finish({
    ...base("spawn", i.now, i.taskId), kind: i.role === "fixer" ? "implement" : "overseer", ticket: i.role,
    workerTier: i.tier, workerEffort: i.effort, workerMember: i.member, workerModel: i.model, sessionId: i.sessionId, parentSessionId: i.parentSessionId,
    ...(i.forced ? { forced: true, forceSource: i.forced.source, routedModel: i.forced.routedModel, routedEffort: i.forced.routedEffort } : {}),
  });
export type MergeOutcome = "merged" | "refused" | "revise" | "fixer" | "failed";
export type MergeInput = { branch: string; outcome: MergeOutcome; reason?: MergeReason; commit?: string; nLines?: number; nFiles?: number;
  reviewId?: string; pushed?: boolean;
  /** v2 (LOG-1): the target's tip before the merge, the branch merged into, the repository (a path: logged as its basename)
   *  and its root commit (12 hex); the node's size class and tiers. */
  base?: string; target?: string; repo?: string; repoId?: string; class?: Cls; tier?: Tier; actualTier?: ActualTier; node?: string;
  /** LF6.T7: the classifier proxies that fired; the main session's id (absent when unknown). */
  classBy?: string[]; sessionId?: string };
/** One `request_merge` call (design §3.0.3): `taskId` is the branch; the fixed reason code, never the detail text. */
export const mergeEvent = (i: MergeInput & { now: Date }) =>
  finish({ ...base("merge", i.now, i.branch), outcome: i.outcome, reason: i.reason, commit: i.commit, nLines: i.nLines, nFiles: i.nFiles,
    reviewId: i.reviewId, pushed: i.pushed, base: i.base, target: i.target, repo: i.repo === undefined ? undefined : basename(i.repo),
    repoId: i.repoId, class: i.class, classBy: i.classBy, tier: i.tier, actualTier: i.actualTier, node: i.node, sessionId: i.sessionId });
/** Main moved outside the gate (design §3.4.6): `taskId` is the main branch, `from`/`to` its shas, `repo` the repository's
 *  basename, never a path (D35). */
export const gatebypassEvent = (i: { now: Date; branch: string; from: string; to: string; repo?: string; sessionId?: string }) =>
  finish({ ...base("gatebypass", i.now, i.branch), from: i.from, to: i.to, repo: i.repo === undefined ? undefined : basename(i.repo),
    sessionId: i.sessionId });
export type PlanAction = "skeleton" | "approve" | "trigger" | "amend" | "reject";
export type PlanLogInput = { slug: string; action: PlanAction; trigger?: TriggerKind; nTasks?: number; reviewId?: string; full?: boolean; sessionId?: string };
/** A plan event (design §3.0.3): `taskId` is the plan's slug; the plan author's skeleton accepted, the plan committed, a replan
 *  trigger opened (its code), an amendment applied or rejected (`full`: by a plan-review); never the plan's text. */
export const planEvent = (i: PlanLogInput & { now: Date }) =>
  finish({ ...base("plan", i.now, i.slug), action: i.action, trigger: i.trigger, nTasks: i.nTasks, reviewId: i.reviewId, full: i.full,
    sessionId: i.sessionId });

/** The events v2 added (local-first spec §2.4, LOG-2); a consumer reads the event list from here. */
export const EVENTS_V2 = ["session", "profile", "node", "split", "crossing", "refuse", "lqueue", "contact", "ladder", "quota", "mqueue"] as const;
/** The review line's `fallback` values (D86): `local-unavailable` = a local reviewer could not run, `transient` = the retries of a
 *  transient provider error ran out (REV-9). */
export const FALLBACKS = ["budget", "error", "local-unavailable", "transient"] as const;
export type Fallback = (typeof FALLBACKS)[number];
const PROFILES = ["cloud-first", "local-first", "local-mode"] as const;
const LOCAL_MEMBERS = ["on", "off"] as const;
export const ROUTING_PROFILES = ["cloud-first", "local-first"] as const;
const PROFILE_BY = ["settings", "command"] as const;
const NODE_KINDS = ["leaf", "plan", "integration", "fix"] as const;
const NODE_OUTCOMES = ["started", "split", "merged", "blocked", "abandoned"] as const;
const SPLIT_REASONS = ["estimate", "breaker", "check", "choice", "review"] as const;
const STAGES = [80, 100] as const;
/** A crossing's work kind: the node's estimate kind (spec §2.3); `plan` also for a split plan above `planLines` (SIZE-10). */
const WORK_KINDS = ["code", "plan", "inert"] as const;
/** A tier (S31 `Tier`): a session's drawn tier is one of the first three. */
const TIERS = ["small", "standard", "large", "inert"] as const;
const CLASSES = ["inert", "standard", "elevated"] as const;
type Cls = (typeof CLASSES)[number];
type Tier = (typeof TIERS)[number];
/** A diff's actual tier (`tierOfLines`): `over` = above the large budget. */
const ACTUAL_TIERS = ["small", "standard", "large", "over"] as const;
type ActualTier = (typeof ACTUAL_TIERS)[number];
const REVIEWERS = ["haiku", "sonnet", "opus", "qwen"] as const;
const SAMPLES = ["inert", "ungated", "shadow"] as const;
/** Who waits in or holds the local queue (LOC-6): the main session on a local model, a local child, a router's review ticket. */
const LQUEUE_ROLES = ["main", "child", "review"] as const;
const LQUEUE_OUTCOMES = ["granted", "aborted", "timeout"] as const;
/** The classifier's proxies (`core/strategy/classify.ts`) and the gate's fail-closed `error` (S38, CLS-2). */
const CLASS_BY = ["risk", "ci", "policy-edit", "gate-config", "public-api", "weakened-tests", "coupled", "multi-component-config", "error"] as const;
/** A contact's kind (spec §2.4, the strategy's `ContactKind`), its shape (a bounded ticket or an open-ended agent) and how it ended
 *  (`done`: a contact without a verdict, such as a hand-off, finished). */
const CONTACT_KINDS = ["review", "plan-review", "integration", "corrective", "handoff", "spot", "fit", "worker"] as const satisfies readonly ContactKind[];
const CONTACT_SHAPES = ["bounded", "open"] as const;
const CONTACT_OUTCOMES = ["approve", "revise", "amend", "invalid", "timeout", "error", "done"] as const;
/** S40's `LadderStep` (`steer`: an E11 arm); why the ladder was entered; what taking the step did: its action `started`, its action
 *  could not run (`error`: a refused spawn, a failed port), or the step is final and done (`done`: `stop`'s report sent). */
const LADDER_STEPS = ["retry-xhigh", "split", "corrective", "handoff", "steer", "stop"] as const satisfies readonly LadderStep[];
const LADDER_REASONS = ["breaker", "check", "fit", "conflict"] as const;
const LADDER_OUTCOMES = ["started", "error", "done"] as const;
/** A quota line (spec §2.4; D122, D123): the window (S43's `QuotaWindow`), where it came from (the rate-limit headers the router
 *  reads, or quota-wait's events), what it records (a wait's `start`, `end`, `skip`; a reading crossing its threshold; a fallback
 *  decision) and, on `kind: fallback`, the rule's decision that was not `go`. */
const QUOTA_WINDOWS = ["5h", "7d"] as const satisfies readonly QuotaWindow[];
const QUOTA_SOURCES = ["headers", "quota-wait"] as const;
const QUOTA_KINDS = ["start", "end", "skip", "threshold", "fallback"] as const;
const QUOTA_OUTCOMES = ["queue", "deny", "wait", "downgrade"] as const satisfies readonly Exclude<QuotaDecision, "go">[];
/** How a queued `request_merge`'s turn in the merge queue ended (MQ-5, spec §2.4): the spec's five, then D119's three (a review's
 *  revise, a refusal after the acquire, an error), so that every queued call writes one line. */
const MQUEUE_OUTCOMES = ["merged", "conflict", "red", "aborted", "left", "revise", "refused", "error"] as const;
/** The force line's `target` (Q4): the reviewer override, whose subject is a member and not a model. Only this one; the list
 *  grows. */
const FORCE_TARGETS = ["reviewer"] as const;
/** Where a spawn's or a review's override came from (Q4): the command's, or the settings' `force`. */
const FORCE_SOURCES = ["command", "settings"] as const;
/** Every v2 enumerated field's values, by `"<event>.<field>"` (LOG-4); the lists only grow. A key in `ARRAY_FIELDS_V2` is a
 *  `string[]` field: each of its items is one of the values; every other key holds one value. */
export const ENUMS_V2: Readonly<Record<string, readonly (string | number)[]>> = {
  "session.profile": PROFILES,
  "session.localMembers": LOCAL_MEMBERS,
  "profile.from": PROFILES,
  "profile.to": ROUTING_PROFILES,
  "profile.by": PROFILE_BY,
  "node.kind": NODE_KINDS,
  "node.outcome": NODE_OUTCOMES,
  "split.reason": SPLIT_REASONS,
  "crossing.stage": STAGES,
  "crossing.kind": WORK_KINDS,
  "crossing.tier": TIERS,
  "crossing.class": CLASSES,
  "review.class": CLASSES,
  "review.tier": TIERS,
  "review.actualTier": ACTUAL_TIERS,
  "review.reviewer": REVIEWERS,
  "review.sample": SAMPLES,
  "review.classBy": CLASS_BY,
  "merge.class": CLASSES,
  "merge.tier": TIERS,
  "merge.actualTier": ACTUAL_TIERS,
  "merge.classBy": CLASS_BY,
  "refuse.reason": REFUSE_REASONS,
  "lqueue.waiter": LQUEUE_ROLES,
  "lqueue.holder": LQUEUE_ROLES,
  "lqueue.outcome": LQUEUE_OUTCOMES,
  "contact.kind": CONTACT_KINDS,
  "contact.shape": CONTACT_SHAPES,
  "contact.class": CLASSES,
  "contact.tier": TIERS,
  "contact.outcome": CONTACT_OUTCOMES,
  "ladder.step": LADDER_STEPS,
  "ladder.reason": LADDER_REASONS,
  "ladder.trip": BREAKER_TRIPS,
  "ladder.outcome": LADDER_OUTCOMES,
  "quota.window": QUOTA_WINDOWS,
  "quota.source": QUOTA_SOURCES,
  "quota.kind": QUOTA_KINDS,
  "quota.outcome": QUOTA_OUTCOMES,
  "mqueue.outcome": MQUEUE_OUTCOMES,
  "force.target": FORCE_TARGETS,
  "review.forceSource": FORCE_SOURCES,
};
/** The `ENUMS_V2` keys whose field is a `string[]` (review lf56 M3): its values apply per item. Append-only, like `ENUMS_V2`. */
export const ARRAY_FIELDS_V2: readonly string[] = ["review.classBy", "merge.classBy"];
export type SessionInput = { now: Date; sessionId: string; profile: (typeof PROFILES)[number]; mainModel: string; startSet: boolean;
  localMembers?: (typeof LOCAL_MEMBERS)[number]; cloudOnlyShare?: number; routerVersion: string };
/** A session's start (MEAS-1): `taskId` is the session id; the profile, the main's model, whether a start set was
 *  configured, the router's version; `localMembers` (E0's arm): `off` = the router routed no spawn of the session to a local
 *  member (forced spawns excluded), `on` = it may; absent = the session is outside E0 (routing off, or no cloud member);
 *  `cloudOnlyShare` (R3A.T1): the snapshot's share, written while E0 is drawn. */
export const sessionEvent = (i: SessionInput) =>
  finish({ ...base("session", i.now, i.sessionId), profile: i.profile, mainModel: i.mainModel, startSet: i.startSet,
    localMembers: i.localMembers, cloudOnlyShare: i.cloudOnlyShare, routerVersion: i.routerVersion });

export type ProfileInput = { now: Date; sessionId: string; from: (typeof PROFILES)[number]; to: (typeof ROUTING_PROFILES)[number];
  by: (typeof PROFILE_BY)[number] };
/** A routing-profile switch (PRO-2, spec §2.4): `taskId` is the session id; `from` was the legacy local mode in older lines (RET-1 a). */
export const profileEvent = (i: ProfileInput) =>
  finish({ ...base("profile", i.now, i.sessionId), from: i.from, to: i.to, by: i.by });

export type NodeOutcome = (typeof NODE_OUTCOMES)[number];
export type SplitReason = (typeof SPLIT_REASONS)[number];
export type NodeLogInput = { now: Date; node: string; parent?: string; depth: number; kind: (typeof NODE_KINDS)[number]; fanout: number;
  outcome: NodeOutcome; tier: string; class?: string; profile: (typeof ROUTING_PROFILES)[number]; sessionId?: string };
/** A node's state change (TREE-11, spec §2.4): `taskId` is the node id; `fanout` its split's child count (0 unsplit); `sessionId`
 *  the main session's (review lf56 m5, as on the gate's lines). */
export const nodeEvent = (i: NodeLogInput) =>
  finish({ ...base("node", i.now, i.node), parent: i.parent, depth: i.depth, kind: i.kind, fanout: i.fanout, outcome: i.outcome,
    tier: i.tier, class: i.class, profile: i.profile, sessionId: i.sessionId });
export type SplitLogInput = { now: Date; node: string; reason: SplitReason; children: number; depth: number; planLines: number; sessionId?: string };
/** A split (TREE-11, spec §2.4): `taskId` and `node` are the split node; never the plan's text, only its counts. */
export const splitEvent = (i: SplitLogInput) =>
  finish({ ...base("split", i.now, i.node), node: i.node, reason: i.reason, children: i.children, depth: i.depth, planLines: i.planLines,
    sessionId: i.sessionId });

export type CrossingInput = { now: Date; node: string; stage: (typeof STAGES)[number]; lines: number; budget: number; estimate: number;
  tier: (typeof TIERS)[number]; class: (typeof CLASSES)[number]; depth: number; kind: (typeof WORK_KINDS)[number]; turn: number; call: number;
  sinceStartMs: number; sessionId?: string };
/** A size stage (SIZE-6, spec §2.4): `taskId` and `node` are the node; the changed lines against the drawn tier's budget, the
 *  estimate (its lines) and its kind, the class and depth, and when (the turn, the call, the time since the node was first measured);
 *  `sessionId` the main session's, whose router measures (review lf56 m5). */
export const crossingEvent = (i: CrossingInput) =>
  finish({ ...base("crossing", i.now, i.node), node: i.node, stage: i.stage, lines: i.lines, budget: i.budget, estimate: i.estimate, tier: i.tier,
    class: i.class, depth: i.depth, kind: i.kind, turn: i.turn, call: i.call, sinceStartMs: i.sinceStartMs, sessionId: i.sessionId });

export type LQueueRole = (typeof LQUEUE_ROLES)[number];
export type LQueueOutcome = (typeof LQUEUE_OUTCOMES)[number];
export type LQueueInput = { now: Date; name: string; waiter: LQueueRole; holder?: LQueueRole; waitedMs: number; outcome: LQueueOutcome;
  sessionId?: string };
/** A wait in the local queue (LOC-6, spec §2.4): `taskId` is the waiting session's name ("main" or the child's); `holder` the
 *  session it waited behind, `waitedMs` (whole ms) how long, `outcome` how it ended (granted the stream, its signal aborted, a
 *  hold timeout); `sessionId` the main session's. Never the request's payload. */
export const lqueueEvent = (i: LQueueInput) =>
  finish({ ...base("lqueue", i.now, i.name), waiter: i.waiter, holder: i.holder, waitedMs: Math.max(0, Math.round(i.waitedMs)), outcome: i.outcome,
    sessionId: i.sessionId });

export type ContactShape = (typeof CONTACT_SHAPES)[number];
export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];
export type LadderReason = (typeof LADDER_REASONS)[number];
export type LadderOutcome = (typeof LADDER_OUTCOMES)[number];
export type ContactInput = { now: Date; node: string; kind: ContactKind; shape: ContactShape; member: string; model: string; class: Cls;
  tier: Tier; round: number; durationMs: number; reviewId?: string; outcome: ContactOutcome; sessionId?: string };
/** One counted contact (CON-2, spec §2.4): `taskId` and `node` are the node it is counted on; the member and model asked, the node's
 *  class and tier, the review round (1 for a contact without rounds), how long it took, its review id, how it ended. */
export const contactEvent = (i: ContactInput) =>
  finish({ ...base("contact", i.now, i.node), node: i.node, kind: i.kind, shape: i.shape, member: i.member, model: i.model, class: i.class,
    tier: i.tier, round: i.round, durationMs: i.durationMs, reviewId: i.reviewId, outcome: i.outcome, sessionId: i.sessionId });
export type LadderInput = { now: Date; node: string; step: LadderStep; reason: LadderReason; trip?: BreakerTrip; outcome: LadderOutcome;
  sessionId?: string };
/** One ladder step taken (CON-4, spec §2.4): `taskId` and `node` are the node; the step, why the ladder was entered (the breaker's
 *  `trip`), and what taking it did. */
export const ladderEvent = (i: LadderInput) =>
  finish({ ...base("ladder", i.now, i.node), node: i.node, step: i.step, reason: i.reason, trip: i.trip, outcome: i.outcome,
    sessionId: i.sessionId });

export type QuotaSource = (typeof QUOTA_SOURCES)[number];
export type QuotaKind = (typeof QUOTA_KINDS)[number];
export type QuotaOutcome = (typeof QUOTA_OUTCOMES)[number];
export type QuotaInput = { now: Date; name: string; provider: string; window?: QuotaWindow; source: QuotaSource; kind: QuotaKind;
  utilization?: number; waitedMs?: number; resetAt?: string; outcome?: QuotaOutcome; sessionId?: string };
/** One quota line (spec §2.4, Q-1, Q-3; D122, D123): `taskId` is the session it concerns ("main", a child's name, else the quota-wait
 *  event's session id), on a `fallback` the contact's id (a review id, a hand-off's name: D124); `window` absent on a `skip` without one and on a `queue`; `waitedMs` whole ms (≥ 0); `resetAt` an ISO string
 *  (an unreadable time is dropped); `sessionId` the main session's. Never a header, a model or an error text. */
export const quotaEvent = (i: QuotaInput) => {
  const reset = i.resetAt === undefined ? undefined : new Date(i.resetAt);
  return finish({ ...base("quota", i.now, i.name), provider: i.provider, window: i.window, source: i.source, kind: i.kind,
    utilization: i.utilization, waitedMs: i.waitedMs === undefined ? undefined : Math.max(0, Math.round(i.waitedMs)),
    resetAt: reset && !Number.isNaN(reset.getTime()) ? reset.toISOString() : undefined, outcome: i.outcome, sessionId: i.sessionId });
};

export type MQueueOutcome = (typeof MQUEUE_OUTCOMES)[number];
export type MQueueInput = { now: Date; node: string; target: string; branch: string; waitMs: number; outcome: MQueueOutcome; rereview?: boolean;
  sessionId?: string };
/** One queued `request_merge` (MQ-5, spec §2.4, D119): `taskId` is the node; the target branch and the node's, how long it waited
 *  for the lock (whole ms), how its turn ended, whether its review was a re-review; `sessionId` the main session's. */
export const mqueueEvent = (i: MQueueInput) =>
  finish({ ...base("mqueue", i.now, i.node), target: i.target, branch: i.branch, waitMs: Math.max(0, Math.round(i.waitMs)), outcome: i.outcome,
    rereview: i.rereview, sessionId: i.sessionId });

export const serializeEvent = (e: OutcomeEvent): string => `${JSON.stringify(e)}\n`;

/** <agentDir>/task-router/outcomes/YYYY-MM.jsonl by UTC month; an absolute `dir` is used as is. */
export function outcomeFile(agentDir: string, now: Date, dir = "task-router/outcomes"): string {
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return join(isAbsolute(dir) ? dir : join(agentDir, dir), `${now.getUTCFullYear()}-${m}.jsonl`);
}
