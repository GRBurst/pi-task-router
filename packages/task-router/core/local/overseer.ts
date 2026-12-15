// Local mode L4 (design §3.2, plan S19–S20): the overseer. The router spawns it itself through the actor's spawn API
// (spawnPolicyApi ≥ 2) with a ticket in `task`; its own spawn policy answers a known ticket first, single use, with the
// ticket's model, cwd, read-only tools, the submit tool and a guard (D25). An unknown ticket falls through to card routing.
import { isAbsolute, relative } from "node:path";
import type { ChildTool, PolicyResult, SubagentsApiV1 } from "../api.ts";
import type { Guard, SyncGuard } from "../toolguard.ts";
import type { RouterSettings, ThinkingLevel } from "../types.ts";
import type { Forced, ReviewFields, ReviewInput } from "../outcome.ts";
import type { ContactKind, ReviewerChoice, ReviewerName, RiskClass } from "../strategy/types.ts";
import { cloudOf } from "../strategy/local-first.ts";
import { QUOTA_RECHECK_MS, type ContactGate } from "./contacts.ts";
import { holds, quotaProvider } from "../quota.ts";
import type { ForcePort } from "../forceinstall.ts";
import type { Schema } from "./schema.ts";
import { approve, inconsistent, VERDICT_SCHEMA, validateVerdict, type Verdict } from "./verdict.ts";

/** The overseer roles; token-meter's contract keeps a copy (`ROLES`), compared by the log-contract check. */
export const ROLES = ["merge", "plan-author", "delta", "plan-review", "steer", "spot", "fit", "corrective", "integration"] as const;
export type Role = (typeof ROLES)[number];
/** The roles a ticket runs with a prompt here (`corrective`: LF8.T10; `integration`: LF11.T8b; `fit`: LF11.T9). */
export type RunRole = Role;
export type TicketRole = Role | "fixer";
/** The roles that submit a review verdict, and so the ones a `/force reviewer` override governs (owner, 2026-12-15; `delta` is the
 *  non-full `plan-review`). It does not reach `plan-author`, `corrective`, `steer` or `fit` (they write, fix, steer or check),
 *  nor the fixer, nor routed spawns. */
export const REVIEW_ROLES: readonly RunRole[] = ["merge", "delta", "plan-review", "spot", "integration"];
export type Ticket = { role: TicketRole; reviewId: string; member: string; model: string; effort: ThinkingLevel; cwd: string;
  tools?: string[]; childTools: ChildTool[]; toolGuard?: Guard; briefAppend?: string;
  forced?: { source: "command" | "settings"; routedModel: string; routedEffort: ThinkingLevel };
  /** rv-lf8 M4: the node a hand-off works on, in its policy meta (the actor keeps it across a reload: `stop` kills it). */
  node?: string;
  /** Set by `take`: the spawning caller's session (the spawn line's `parentSessionId`) and when (ms; the child holds a
   *  slot of `member` from then on while it is pending, like a routed child's reservation). */
  parentSession?: string; takenAt?: number };

/** `hex(bytes)`: a random hex string of 2·bytes characters (crypto in the shell, scripted in tests). */
export function createTickets(hex: (bytes: number) => string) {
  const open = new Map<string, Ticket>(), byName = new Map<string, Ticket>();
  return {
    /** A fresh ticket id (128 bits, 32 hex). */
    issue(t: Ticket): string {
      const id = hex(16);
      open.set(id, t);
      return id;
    },
    /** Single use: the ticket of `id` once, remembered under the child's name with the caller's session. */
    take(id: unknown, name: string, parentSession?: string, at?: number): Ticket | undefined {
      const t = typeof id === "string" ? open.get(id) : undefined;
      if (!t) return undefined;
      open.delete(id as string);
      byName.set(name, { ...t, ...(parentSession !== undefined && { parentSession }), ...(at !== undefined && { takenAt: at }) });
      return t;
    },
    /** The ticket children not forgotten yet, by name (their member's slots and daily cap count them). */
    held: (): [string, Ticket][] => [...byName],
    /** The ticket a child was spawned with (its spawn line, its events). */
    owner: (name: string): Ticket | undefined => byName.get(name),
    forget(name: string): void { byName.delete(name); },
    /** Closes a ticket no policy took (review F4: a spawn that failed before the policy ran); a taken one is gone already. */
    revoke(id: string): void { open.delete(id); },
  };
}
export type Tickets = ReturnType<typeof createTickets>;

export const hasSpawnApi = (a: SubagentsApiV1): a is SubagentsApiV1 & Required<Pick<SubagentsApiV1, "spawn" | "kill">> =>
  typeof a.spawn === "function" && typeof a.kill === "function";
/** The warning in a local session without the spawn API (design §3.0.4; the local-first preview below API 2), once per session start
 *  of the process. rv-lf19 n5: it names local-first, the retired local mode's successor (RET-1 a). */
export const NO_SPAWN_API = "task-router: local-first needs actor-subagents with spawnPolicyApi ≥ 2 for its overseer; merges are refused and plans are unavailable";

/** Blocks every tool outside `allowed` (the orchestration tools too); the last allowed tool is the submit tool. */
export const overseerGuard = (allowed: readonly string[]): SyncGuard => (tool) =>
  allowed.includes(tool) ? undefined : `overseer: ${tool} is not available; report with ${allowed[allowed.length - 1]}`;

export const ticketPolicy = (t: Ticket): PolicyResult => ({
  model: t.model, thinkingLevel: t.effort, cwd: t.cwd, childTools: t.childTools,
  ...(t.tools && { tools: t.tools }), ...(t.toolGuard && { toolGuard: t.toolGuard }), ...(t.briefAppend && { briefAppend: t.briefAppend }),
  meta: { taskId: t.reviewId, role: t.role, ...(t.node !== undefined && { node: t.node }) },
});

// ── Running an overseer (plan S20, design §3.2.2) ──
/** `resubmits`: the attempt's resubmits for invalid input, if not `overseer.resubmits` (`submit_plan`: `plans.rounds`, L7).
 *  `check` gets the attempt's number (1, the fallback 2): a spec that counts submissions counts them per attempt (review L7 F3). */
export type SubmitSpec<T> = { name: "submit_verdict" | "submit_plan" | "submit_split" | "submit_plan_review" | "submit_correction" | "submit_fit"; description: string; parameters: Schema; resubmits?: number;
  check(input: unknown, attempt?: number): Promise<{ ok: true; value: T } | { ok: false; reasons: string[] }>;
  /** The review line's outcome of a submitted value that is no `Verdict` (CON-12: an amendment is `revise`); absent: `approve`. */
  outcome?(value: T): "approve" | "revise" };
export type Budget = { opusUsed: number; steerUsed: number };
/** `why`: the spawn refusals of the attempts that did not start (a member at its dailyCap or without a free slot).
 *  `forced` (owner, 2026-12-15): the `/force reviewer` override this run ran under — the pick it replaced — and nothing else
 *  does, so a caller can tell a review the override moved from one the class, the ladder or the quota fallback put there. */
export type RunResult<T> = { ok: true; value: T; reviewId: string; member: string; model: string; forced?: Forced }
                         | { ok: false; outcome: "timeout" | "error" | "invalid" | "skipped" | "aborted"; why?: string };
/** LD14 (review F5): `cwd` is the child session's (default `base()`, the main checkout), never inside `worktree`, the tree under
 *  review, which the brief names by its absolute path: pi loads AGENTS.md and project settings from the cwd, and a branch must
 *  not write its reviewer's instructions. */
/** `overCap`: the local-first gate's over-cap review (SIZE-8), on its review lines. `choice`: the local-first gate's reviewer
 *  (REV-1, LF6.T8), which replaces `pickMember` and the Opus budget (CON-11); `line`: its review line's fields (LF6.T7). */
export type RunArgs<T> = { role: RunRole; input: string; cwd?: string; worktree?: string; submit: SubmitSpec<T>; commit?: string; branch?: string;
  signal?: AbortSignal; overCap?: boolean; choice?: ReviewerChoice; line?: ReviewFields;
  /** The review's own arms (LF14.T1, E3): on each of its review lines, with the session's. */
  arms?: readonly string[];
  /** Local-first (REV-9): an attempt ended by a transient provider error is retried on its member after a backoff. */
  retryTransient?: boolean;
  /** CON-2 (LF8.T3): told the member and model of each attempt as it starts (a failed run's contact names its last); `reviewId`: its line's
   *  id (rv-lf18 M2: the shadow of a failed advisory review points at its last attempt), apart so that a contact keeps `a` as it was. */
  onAttempt?(a: { member: string; model: string }, reviewId?: string): void;
  /** The child's system prompt (CON-12: the local-first plan review's); absent: the role's `PROMPT`. */
  prompt?: string;
  /** CON-12: an invalid attempt ends the run (its re-ask is the submit's resubmit): no attempt 2. */
  invalidEnds?: boolean };
export type OverseerDeps = {
  api(): SubagentsApiV1 | undefined; settings: RouterSettings; tickets: Tickets;
  /** The router's own spawn policy is registered (review F1): without it a ticket reaches no one, so nothing is spawned. */
  policyOn(): boolean;
  /** A one-line warning (a child the router's policy did not route). */
  warn(text: string): void;
  /** The repository's main checkout (LD14): an overseer's default cwd. */
  base(): string;
  /** Random hex of 2·bytes characters (review ids, D34). */
  hex(bytes: number): string;
  now(): number; sleep(ms: number): Promise<void>;
  /** Mutable: counted at spawn (D30). */
  budget: Budget;
  /** CON-11 (LF8.T14): whether the session cap (`overseer.budget`, `steerBudget`) applies; absent → yes. A local-first session's
   *  contacts have per-node budgets and no session cap: nothing is charged, no pick falls back for the budget. */
  capped?(): boolean;
  /** `pi.appendEntry` (design §3.0.2). */
  append(customType: string, data: unknown): void;
  /** The outcome log's `review` line, one per attempt (design §3.0.3). */
  log: { review(i: ReviewInput, arms?: readonly string[]): void };
  /** The force override (design §3.6.3): the fixer runs under an active force (D47); overseers never do (AC-F6). */
  force?: ForcePort;
  /** Q-4 b (LF9.T7): the quota fallback at the start of each attempt and hand-off on a cloud member; absent: every one goes. */
  gate?: ContactGate;
  /** REV-9 b (LF9.T8): quota-wait's active waits and its next `end` (the shell's quota state); absent: no episode is ever waited out. */
  episodes?: { waits(): readonly { provider: string; waitId: string; model: string; scope?: string }[]; nextEnd(): Promise<void> };
  /** D125 (review rv-lf9 M1): quota-wait holds the child `name` now (its `waits()` lists the child's session); absent: never. */
  waiting?(name: string): boolean;
  /** rv-lf18 M1 (REV-6): the child `name`'s request waits in the local queue now (`holds`); absent: never. Its time is off the run clock
   *  (rv-lf18m minor 1, as D125's quota holds are). */
  queued?(name: string): boolean;
  /** rv-lf18m minor 1 (REV-6's slot timeout): a request of the child `name` left the local queue by the actor's hook timeout
   *  (`holds.timedOut`); absent: never. A qwen review's attempt ends there, as an outage. */
  slotTimedOut?(name: string): boolean;
};
/** Q-4 b (LF9.T7): a role's contact kind for the quota fallback (S43's reviews: a leaf's or an integration's, a plan's, a spot-check). rv-lf18 n2: a steer
 *  is the corrective's slot (its contact line says `corrective`); both are outside S43's reviews. */
const CONTACT_KIND: Record<RunRole, ContactKind> = { merge: "review", delta: "plan-review", "plan-review": "plan-review", spot: "spot",
  corrective: "corrective", steer: "corrective", "plan-author": "worker", integration: "integration", fit: "fit" };
/** D123, D127: the tiers a review can drop to, by `localFirst.reviewers`, nearest first (Opus → Sonnet → Haiku); none below Haiku or for
 *  another member; a tier whose member has no model ends the list. */
const tiersBelow = (s: RouterSettings, member: string): Exclude<ReviewerName, "qwen" | "opus">[] => {
  const names: Exclude<ReviewerName, "qwen" | "opus">[] = member === s.localFirst.reviewers.opus ? ["sonnet", "haiku"] : member === s.localFirst.reviewers.sonnet ? ["haiku"] : [];
  const have = names.findIndex((n) => !s.models[s.localFirst.reviewers[n]]?.model);
  return have < 0 ? names : names.slice(0, have);
};
/** The fixer's system prompt (Q18). */
export const FIXER_PROMPT = "You fix a branch that a merge review rejected. Work only in the worktree you are given, change what the blocking findings name, commit there, and report to main. Nothing merges without a new review.";

export const AUDITOR = `You are an auditor, not an author. Before reading the diff or plan, derive the invariants the goal implies; then check the work against them.
Report only through the submit tool. Every finding names a target (path[:line] or a plan task id) and a fix criterion: a checkable condition, not code.
Write no code and no replacement plan. You cannot edit files or run commands.`;
/** Review F3: the actor gives a quiet child no agent preamble (no handshake); the prompt still says so, so a model that expects
 *  one starts anyway, and that the run ends with the submit tool (else the reminder, then an error). */
const start = (tool: string): string => `No one answers you and no go-ahead comes: start at once, and end by calling ${tool}.`;
export const PROMPT: Record<RunRole, string> = {
  merge: `${AUDITOR}\nReview the branch below for merging into the main branch. A finding is blocking when the branch must not merge without its fix.\n${start("submit_verdict")}`,
  delta: `${AUDITOR}\nReview the plan amendment below against its trigger and evidence. A finding is blocking when the amendment must not be applied as proposed.\n${start("submit_verdict")}`,
  "plan-review": `${AUDITOR}\nReview the whole plan below with the amendment applied. A finding is blocking when work must not continue on this plan.\n${start("submit_verdict")}`,
  spot: `${AUDITOR}\nA spot-check: an independent review of work the router already accepted (it measures how often that holds). A finding is blocking when the work as accepted is wrong.\n${start("submit_verdict")}`,
  steer: `${AUDITOR}\nA local model is stuck; the call records below show how. Name the cause and what to do next. Mark a finding blocking only when the current approach cannot work.\n${start("submit_verdict")}`,
  corrective: `A local model could not finish one package of a task tree: its children failed the check or tripped a breaker, and
a split did not help. Read the goal, the check, the failures and the focal diff below (and the worktree's files by their absolute paths),
name the root cause, and write a revised card for a fresh local child: the package's own slug, files inside its contract, the contract's
check, and a goal and an estimate a small model can do. Write no code. You cannot edit files or run commands.\n${start("submit_correction")}`,
  integration: `${AUDITOR}\nReview the integration below for merging into its target branch: a task-tree node's combined changes, its own and those of the children merged into it. A file named as batch-reviewed was read with its batch; it is in the numstat, not in the diff. A finding is blocking when the node must not merge without its fix.\n${start("submit_verdict")}`,
  fit: `A fit check (advisory: it blocks no merge): every package of a task-tree node has merged into the node's branch. Compare the
combined result below (and the worktree's files by their absolute paths) with the node's goal: does it meet the goal as a whole? Answer
fit, or miss with up to 5 short reasons, each naming what is missing. Write no code. You cannot edit files or run commands.\n${start("submit_fit")}`,
  "plan-author": `You are the planner. Write the plan skeleton for the request below and submit it with submit_plan.
Each task is small: few files, and one check command that fails before the task and passes after it. Write no code.\n${start("submit_plan")}`,
};

/** `submit_verdict` (design §3.2.3): the schema and the V1 rules; `targets` per role (D33). */
export const verdictSubmit = (targets?: ReadonlySet<string>): SubmitSpec<Verdict> => ({
  name: "submit_verdict",
  description: "Submit your review: a verdict, a summary and findings. Each finding names a target and a checkable fix criterion. This ends the review.",
  parameters: VERDICT_SCHEMA,
  check: async (x) => validateVerdict(x, targets),
});

/** The member for a run's first attempt (design §3.2.2 step 1): the Opus member while the budget lasts, else the fallback;
 *  a `steer` is skipped instead (it also needs `steerBudget`). Without the session cap (`capped` false, CON-11) the budget
 *  always has room. */
export function pickMember(s: RouterSettings, role: Role, b: Budget, choice?: ReviewerChoice, capped = true):
  { member: string; effort: ThinkingLevel; fallback?: "budget"; chosen?: true } | "skip" {
  if (choice && choice.reviewer !== "none") { const member = reviewerMember(s, choice.reviewer); return { member, effort: memberEffort(s, member), chosen: true }; }
  const room = !capped || (b.opusUsed < s.overseer.budget && (role !== "steer" || b.steerUsed < s.overseer.steerBudget));
  if (room) return { member: s.overseer.member, effort: s.overseer.effort };
  return role === "steer" ? "skip" : { member: s.overseer.fallbackMember, effort: s.overseer.fallbackEffort, fallback: "budget" };
}

/** LF6.T8: the member `localFirst.reviewers` names for a reviewer (`qwen` → `local`). */
export const reviewerMember = (s: RouterSettings, r: ReviewerName): string => s.localFirst.reviewers[r === "qwen" ? "local" : r];
/** decision (lf56): a chosen member's effort: the overseer's effort for its member, the fallback effort for its fallback member,
 *  else the member's highest effort. */
const memberEffort = (s: RouterSettings, member: string): ThinkingLevel =>
  member === s.overseer.member ? s.overseer.effort : member === s.overseer.fallbackMember ? s.overseer.fallbackEffort
    : s.models[member]?.efforts.at(-1) ?? s.overseer.effort;

/** REV-9 (LF6.T13): a provider error that passes (a rate limit, an overload, a 503, a dropped connection: review lf56 nit);
 *  retried, never a closed gate. */
export const isTransient = (text: string): boolean =>
  /\b(?:429|502|503|504|529)\b|overloaded|rate[ _-]?limit|too many requests|service unavailable|temporarily unavailable|ECONNRESET|fetch failed|socket hang up/i.test(text);
/** A backoff that an Esc (`signal`) ends at once (review lf56 nit). */
const pause = (sleep: (ms: number) => Promise<void>, ms: number, signal?: AbortSignal): Promise<void> => {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.resolve();
  let stop = (): void => undefined;
  const abort = new Promise<void>((res) => { stop = res; signal.addEventListener("abort", stop, { once: true }); });
  return Promise.race([sleep(ms), abort]).finally(() => signal.removeEventListener("abort", stop));
};
/** The backoffs before the retries of a transient error (REV-9: at most two retries). */
export const RETRY_MS = [5000, 20000] as const;

/** Polls between the child's events (D27: the API has no idle event), the verify gate's interval. */
const POLL_MS = 2000;
export const REVIEW_TYPE = "task-router/review";
/** One entry per budget change (D30), rebuilt at session_start (design §3.0.2). */
export const BUDGET_TYPE = "task-router/budget";
const count = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;
/** The last well-formed budget entry on the branch, else nothing used. */
export function budgetOf(branch: readonly unknown[]): Budget {
  const last = branch.filter((e: any) => e?.type === "custom" && e.customType === BUDGET_TYPE && count(e.data?.opusUsed) && count(e.data?.steerUsed))
    .at(-1) as { data: Budget } | undefined;
  return last ? { opusUsed: last.data.opusUsed, steerUsed: last.data.steerUsed } : { opusUsed: 0, steerUsed: 0 };
}
/** `unrouted` (review F1): the spawn succeeded, but not through the router's policy; logged as an `error`, never retried. */
type Settled<T> = { kind: "ok"; value: T } | { kind: "invalid" | "aborted" | "unrouted" }
  /** `slot` (rv-lf18m minor 1, REV-6): the request left the local queue by the hook timeout, the run did not time out: an outage. */
  | { kind: "timeout"; slot?: true }
  /** `down` (rv-lf18 M1, REV-6): the member could not run it (a refused spawn, a provider error): an outage, not the model's own result. */
  | { kind: "error"; why?: string; transient?: true; down?: true };
type SpawnApi = SubagentsApiV1 & Required<Pick<SubagentsApiV1, "spawn" | "kill">>;
/** `dir` is `root` or below it (both absolute). */
const inside = (dir: string, root: string): boolean => { const p = relative(root, dir); return p !== ".." && !p.startsWith("../") && !isAbsolute(p); };
/** LD14: the run with its cwd and brief, or why it may not start. */
function placed<T>(r: RunArgs<T>, base: string): (RunArgs<T> & { cwd: string }) | string {
  const cwd = r.cwd ?? base, wt = r.worktree;
  if (!isAbsolute(cwd) || (wt !== undefined && (!isAbsolute(wt) || inside(cwd, wt)))) return `cwd ${cwd}, worktree ${wt ?? "none"}`;
  return { ...r, cwd, ...(wt !== undefined && { input: `The worktree under review: ${wt} (read its files by this absolute path; your cwd is the main checkout).\n\n${r.input}` }) };
}

export function createOverseer(d: OverseerDeps) {
  let n = 0;
  /** One overseer child: spawn with a ticket, await its submit tool (reminder, timeout, events, abort), kill it. `charge`
   *  runs once the spawn succeeded (D30: an attempt that later times out still cost). */
  async function attempt<T>(a: SpawnApi, r: RunArgs<T> & { cwd: string }, no: number, member: string, model: string, effort: ThinkingLevel, reviewId: string,
    charge: () => void): Promise<Settled<T>> {
    const s = d.settings.overseer, name = `ovs-${r.role}-${++n}`;
    let settled: Settled<T> | undefined, wake!: () => void;
    const done = new Promise<void>((res) => { wake = res; });
    const finish = (o: Settled<T>): void => { if (!settled) { settled = o; wake(); } };
    let invalid = 0;
    /** A submission being checked (plan_request's red runs take real time): the deadline waits for it, and its time is `held`
     *  off the clock (review L7 F9: the child's timeoutSec is its own time). */
    let checking: Promise<unknown> | undefined, held = 0;
    const tool: ChildTool = {
      name: r.submit.name, description: r.submit.description, parameters: r.submit.parameters,
      async execute(x) {
        if (settled) return { text: "review closed", isError: true, terminate: true };
        const from = d.now(), pending = (checking = r.submit.check(x, no));
        let c: Awaited<typeof pending>;
        try { c = await pending; } finally { held += d.now() - from; if (checking === pending) checking = undefined; }
        if (c.ok) { finish({ kind: "ok", value: c.value }); return { text: "recorded", terminate: true }; }
        const why = `invalid: ${c.reasons.join("; ")}`;
        if (++invalid <= (r.submit.resubmits ?? s.resubmits)) return { text: `${why}; resubmit`, isError: true };
        finish({ kind: "invalid" });
        return { text: `${why}; no resubmits left`, isError: true, terminate: true };
      },
    };
    // D27: a `turn` event marks the child busy; `idle` in the list after it is one idle.
    let busy = false, idles = 0;
    const off = a.subscribe((e) => {
      if (!("name" in e) || e.name !== name) return;
      if (e.type === "turn") busy = true;
      if (e.type === "kill") finish({ kind: "error" });
      if (e.type === "error") finish({ kind: "error", down: true, ...(isTransient(e.reason) && { transient: true as const }) });
    });
    const abort = (): void => finish({ kind: "aborted" });
    r.signal?.addEventListener("abort", abort, { once: true });
    let ticket: string | undefined;
    try {
      ticket = d.tickets.issue({ role: r.role, reviewId, member, model, effort, cwd: r.cwd, tools: s.tools, childTools: [tool],
        toolGuard: overseerGuard([...s.tools, tool.name]) });
      const sp = await a.spawn({ name, systemPrompt: r.prompt ?? PROMPT[r.role], message: r.input, task: { ticket } }, { by: "main", quiet: true })
        .catch((err: Error) => ({ ok: false as const, reason: err.message }));
      if (!sp.ok) { d.tickets.forget(name); return settled?.kind === "aborted" ? settled : { kind: "error", why: sp.reason, down: true }; }
      // Review F1: only the router's policy takes a ticket. A child it did not route (a foreign policy, none) may run with
      // every default tool and no guard, so it is killed before its first turn can act (fail closed), and nothing is charged.
      if (d.tickets.owner(name) === undefined) {
        await a.kill([name]).catch(() => []);
        d.warn(`task-router: ${name} was not spawned through the task-router policy; killed, the review fails`);
        return { kind: "unrouted" };
      }
      charge();
      const t0 = d.now();
      let holdFrom: number | undefined;
      while (!settled) {
        await Promise.race([done, d.sleep(POLL_MS)]);
        if (settled) break;
        const state = a.list().find((x) => x.name === name)?.state;
        // D125: while quota-wait holds the child (a failed turn kept until the reset) its time is off the clock and nothing nudges it;
        // rv-lf18m minor 1: so is the time its request waits in the local queue (the stream is another session's, not the model's)
        if (state !== undefined && (d.waiting?.(name) || d.queued?.(name))) { holdFrom ??= d.now(); continue; }
        if (holdFrom !== undefined) { held += d.now() - holdFrom; holdFrom = undefined; }
        if (state === undefined) finish({ kind: "error" });
        // REV-6's slot timeout: a qwen review's request left the queue by the hook timeout (it would go on against a busy server)
        else if (r.choice?.reviewer === "qwen" && d.slotTimedOut?.(name)) finish({ kind: "timeout", slot: true });
        else if (d.now() - t0 - held >= s.timeoutSec * 1000) {
          if (checking) await Promise.race([done, checking]).catch(() => undefined); // a submission made in time is judged first
          else finish({ kind: "timeout" });
        }
        else if (busy && state === "idle") {
          busy = false;
          if (++idles > 1) finish({ kind: "error" });
          else await a.send(name, `Submit with ${tool.name}.`, "router").catch(() => undefined);
        }
      }
      await a.kill([name]).catch(() => []);
      d.tickets.forget(name);
      // review L7 F3: a check still running (a kill or error event ended the attempt) settles first, so the fallback's checks
      // never run beside it
      while (checking) await checking.catch(() => undefined);
      return settled;
    } finally {
      if (ticket !== undefined) d.tickets.revoke(ticket); // review F4: never left open
      off();
      r.signal?.removeEventListener("abort", abort);
    }
  }
  /** The spawn API is there and the router's policy is registered (review F1). */
  const ready = (): boolean => { const a = d.api(); return !!a && hasSpawnApi(a) && d.policyOn(); };
  // Review L5: an Opus pick is held from the pick to its charge (or its failed spawn), so concurrent runs cannot both take the
  // last unit of `budget` or `steerBudget`.
  const held = { opus: 0, steer: 0 };
  const budget = (): Budget => ({ opusUsed: d.budget.opusUsed + held.opus, steerUsed: d.budget.steerUsed + held.steer });
  const capped = (): boolean => d.capped?.() ?? true;
  return {
    ready,
    /** CON-11: whether the session cap applies (what a pick passes to `pickMember`). */
    capped,
    /** The budget with the picks in flight counted as used (what the next pick sees). */
    budget,
    /** The merge fixer (design §3.4.4, D45–D47): a ticket on `fixerMember` at `fixerEffort` (or the active force), cwd the worktree,
     *  every tool with `toolGuard`, the card as its brief; not quiet, so its report and its death reach main. A child the router's
     *  policy did not route is killed (review F1). No Opus budget (D47); like every ticket spawn it counts toward
     *  `fixerMember`'s dailyCap and slots, and the policy refuses it on a capped or full member (L4 note, decided in L6).
     *  CON-4 (LF8.T11): the ladder's hand-off is this ticket on `member` (one tier up; its effort as a chosen reviewer's), with its
     *  own `name` and `prompt`. */
    async fixer(x: { worktree: string; reviewId: string; brief: string; message: string; toolGuard?: Guard; member?: string; name?: string; prompt?: string;
      node?: string;
      /** Q-4 b (D124): the ladder's hand-off, an open-ended contact: its class and whether its card claims a `t2` trigger. */
      ask?: { cls: RiskClass; t2: boolean } }):
      Promise<{ ok: true; name: string } | { ok: false; reason: string }> {
      const a = d.api();
      if (!a || !hasSpawnApi(a) || !ready()) return { ok: false, reason: "the actor's spawn API is not available" };
      const g = d.settings.mergeGate, member = x.member ?? g.fixerMember, routed = d.settings.models[member]?.model;
      if (!routed) return { ok: false, reason: `${x.member === undefined ? "mergeGate.fixerMember " : ""}${member} is no member` };
      const f = d.force?.active(), own = member === g.fixerMember ? g.fixerEffort : memberEffort(d.settings, member);
      const model = f?.model ?? routed, effort = f?.thinkingLevel ?? own, name = x.name ?? `fixer-${d.hex(3)}`;
      // D124: the quota fallback at the hand-off's start (deny, or a queue for a slot); it holds no slot (its life is open-ended)
      const m = d.settings.models[member]!;
      if (x.ask && d.gate && m.route !== "local") {
        const adm = await d.gate.enter({ name, provider: quotaProvider(m.model), ask: { kind: "handoff", open: true, ...x.ask }, hold: false, canDrop: false });
        if (adm.decision === "deny") return { ok: false, reason: "the quota fallback denies an open-ended contact while the 5h window is at "
          + `quotaFallback.q5hOpenEnded (${d.settings.localFirst.quotaFallback.q5hOpenEnded}) or above (Q-4)` };
      }
      const ticket = d.tickets.issue({ role: "fixer", reviewId: x.reviewId, member, model, effort, cwd: x.worktree, childTools: [],
        ...(x.toolGuard && { toolGuard: x.toolGuard }), briefAppend: x.brief, ...(x.node !== undefined && { node: x.node }),
        ...(f && { forced: { source: f.source, routedModel: routed, routedEffort: own } }) });
      try {
        const sp = await a.spawn({ name, systemPrompt: x.prompt ?? FIXER_PROMPT, message: x.message, task: { ticket } }, { by: "main", quiet: false })
          .catch((err: Error) => ({ ok: false as const, reason: err.message }));
        if (!sp.ok) { d.tickets.forget(name); return { ok: false, reason: sp.reason }; }
        if (d.tickets.owner(name) === undefined) {
          await a.kill([name]).catch(() => []);
          d.warn(`task-router: ${name} was not spawned through the task-router policy; killed`);
          return { ok: false, reason: `${name} was not routed by the task-router policy` };
        }
        if (f) d.force?.used(name);
        return { ok: true, name };
      } finally { d.tickets.revoke(ticket); }
    },
    /** Design §3.2.2: two attempts (`steer` one), the second on the fallback member (D28); `invalid` is a failed attempt.
     *  With `retryTransient` (REV-9) an attempt ended by a transient error is retried on its member (`RETRY_MS`); once the
     *  retries ran out, the second attempt is logged with `fallback: transient`. */
    async run<T>(args: RunArgs<T>): Promise<RunResult<T>> {
      const a = d.api();
      if (!a || !hasSpawnApi(a) || !ready()) return { ok: false, outcome: "error" };
      const r = placed(args, d.base());
      if (typeof r === "string") {
        d.warn(`task-router: an overseer runs in the main checkout with absolute paths (LD14); refused ${r}`);
        return { ok: false, outcome: "error" };
      }
      const s = d.settings.overseer;
      /** `/force reviewer` (Q1): the reviewer override this run reviews under, pinned for every attempt and retry of it and read
       *  once, before the ladder. It changes *who* reviews, never *whether*: on the legacy gate it replaces the budget ladder's
       *  pick and is never held or charged; on the local-first gate it sits below the class selection and above the class →
       *  tier → `localFirst.reviewers` map, REV-6's reroute and the quota downgrade. */
      const ov = REVIEW_ROLES.includes(r.role) ? d.force?.reviewer?.() : undefined;
      /** Q5: the countdown is consumed once per run, at its first started attempt (`charge`), so a `next:N` override survives N
       *  reviews and a run whose spawns are all refused uses none. */
      let usedOnce = false;
      const use = (): void => { if (ov !== undefined && !usedOnce) { usedOnce = true; d.force?.reviewerUsed?.(ov); } };
      let last: "timeout" | "error" | "invalid" = "error";
      const whys: string[] = [];
      /** rv-lf9 m6: the episodes (quota-wait's `waitId`s) this run waited out: each reruns a step once. */
      const outwaited = new Set<string>();
      /** REV-9 b (LF9.T8): with `retryTransient`, the waits quota-wait lists that hold `member` now (`fresh`: those not waited out). */
      const listed = (member: string, fresh = false): string[] => {
        const m = d.settings.models[member];
        if (!r.retryTransient || !m || !d.episodes) return [];
        return d.episodes.waits().filter((w) => holds(w, m.model) && !(fresh && outwaited.has(w.waitId))).map((w) => w.waitId);
      };
      /** Until no wait holding `member` is listed: re-checked at each `end` and every `QUOTA_RECHECK_MS`; an Esc ends it. */
      const waitOut = async (member: string): Promise<void> => {
        while (listed(member).length > 0 && !r.signal?.aborted) await Promise.race([d.episodes!.nextEnd(), pause(d.sleep, QUOTA_RECHECK_MS, r.signal)]);
      };
      /** REV-6 (LF18.T6): the reviewer now asked for, qwen until its server proves unavailable, then its stratum's cloud reviewer (`fell`);
       *  the review's lines keep the unit's arm (RND-7) and name the reviewer that ran. */
      let choice = r.choice, fell = false;
      const line = (): ReviewFields | undefined => (fell && r.line && choice ? { ...r.line, reviewer: choice.reviewer as ReviewFields["reviewer"] } : r.line);
      /** `episode`: the episodes (`waitId`s, not waited out yet) an attempt's error waits out before its step reruns (REV-9 b). */
      type Attempted = Settled<T> & { reviewId: string; member: string; model: string; episode?: string[]; forced?: Forced };
      /** One attempt on `p`'s member, held and charged against the Opus budget unless a fallback or chosen, and its line. */
      /** `spent`: the last retry of a run that ends with it; a transient error then gets `fallback: transient` on its line. */
      const once = async (p0: { member: string; effort: ThinkingLevel; fallback?: "budget" | "error" | "transient" | "local-unavailable"; chosen?: true; forced?: Forced }, model0: string,
        no: number, spent = false): Promise<Attempted> => {
        const reviewId = `rv-${d.hex(4)}`;
        // Q-4 b (LF9.T7, D123): the quota fallback on a cloud member: a queue for a slot, a wait for the reset, or a tier down
        // Q1: the override sits above the tier map, so no D123/D127 downgrade is offered under it (`below` is empty, `canDrop` false)
        const m0 = d.settings.models[p0.member], below = p0.forced !== undefined ? [] : tiersBelow(d.settings, p0.member), g0 = d.now();
        // D127: the models it may run on, its own first: a scoped reading binds the reviewers of its family, a downgrade steps past a tier exhausted itself
        const models = [model0, ...below.map((n) => d.settings.models[d.settings.localFirst.reviewers[n]]!.model)];
        const adm = d.gate && m0 && m0.route !== "local" ? await d.gate.enter({ name: reviewId, provider: quotaProvider(m0.model), hold: true, signal: r.signal,
          ask: { kind: CONTACT_KIND[r.role], open: false, cls: (r.line?.class ?? "standard") as RiskClass, t2: false, models },
          canDrop: below.length > 0 }) : undefined;
        try { // rv-lf9 nit: from the admission on, nothing can leak the slot
          if (adm?.decision === "aborted" || adm?.decision === "deny") {
            // rv-lf9 m5: an attempt the fallback held and an Esc (or a deny) ended has its review line, `error` as an aborted attempt's,
            // so its `fallback` line joins one; it never spawned
            d.log.review({ reviewId, role: r.role, member: p0.member, model: model0, attempt: no, durationMs: d.now() - g0, fallback: p0.fallback, outcome: "error",
              commit: r.commit, branch: r.branch, ...(r.overCap && { overCap: true }), ...(p0.forced && { forced: p0.forced }), ...line() }, r.arms);
            return adm.decision === "aborted" ? { kind: "aborted", reviewId, member: p0.member, model: model0 }
              : { kind: "error", why: "the quota fallback denied the contact", reviewId, member: p0.member, model: model0 };
          }
          const dropped = adm?.decision === "downgrade" ? below[(adm.tier ?? 1) - 1] : undefined, lower = dropped && d.settings.localFirst.reviewers[dropped];
          const p = lower ? { ...p0, member: lower, effort: memberEffort(d.settings, lower) } : p0, model = lower ? d.settings.models[lower]!.model : model0;
          const steer = r.role === "steer" ? 1 : 0;
          // CON-11: a chosen reviewer and a local-first session are outside it; Q1: so is a review under the override
          const free = !!p.fallback || "chosen" in p || p.forced !== undefined || !capped();
          let holding = !free;
          const unhold = (): void => { if (holding) { holding = false; held.opus -= 1; held.steer -= steer; } };
          if (holding) { held.opus += 1; held.steer += steer; }
          const charge = (): void => {
            if (p.forced !== undefined) use(); // Q5: the run's first started attempt spends its one use, held or not
            if (free) return;
            unhold();
            d.budget.opusUsed += 1;
            if (r.role === "steer") d.budget.steerUsed += 1;
            d.append(BUDGET_TYPE, { opusUsed: d.budget.opusUsed, steerUsed: d.budget.steerUsed });
          };
          const t0 = d.now();
          r.onAttempt?.({ member: p.member, model }, reviewId);
          const o = await attempt(a, r, no, p.member, model, p.effort, reviewId, charge).finally(unhold);
          // The line's outcome: a verdict's approval (V2), else how the attempt ended; an aborted attempt is an `error`.
          const v = o.kind === "ok" && r.submit.name === "submit_verdict" ? o.value as Verdict : undefined;
          // rv-lf9 m6: a spawn the actor refused (`why`) waits out nothing; an episode reruns the step once
          const episode = o.kind === "error" && o.why === undefined ? listed(p.member, true) : [];
          // rv-lf18 n4: a fallen-back review keeps `local-unavailable` on every line, its last retry's too (RND-7: the unit's identity)
          const fallback = spent && o.kind === "error" && o.transient && !episode.length && p.fallback !== "local-unavailable" ? "transient" as const : p.fallback;
          d.log.review({ reviewId, role: r.role, member: p.member, model, attempt: no, durationMs: d.now() - t0, fallback,
            outcome: o.kind === "ok" ? (v ? (approve(v.findings) ? "approve" : "revise") : r.submit.outcome?.(o.value) ?? "approve") : o.kind === "aborted" || o.kind === "unrouted" ? "error" : o.kind,
            ...(v && { findings: v.findings.length, blocking: v.findings.filter((f) => f.blocking).length, ...(inconsistent(v) && { inconsistent: true }) }),
            commit: r.commit, branch: r.branch, ...(r.overCap && { overCap: true }), ...(p.forced && { forced: p.forced }), ...line(),
            ...(dropped && r.line?.reviewer !== undefined && { reviewer: dropped }) }, r.arms); // D123: the reviewer that ran, the E3 arm kept
          return { ...o, reviewId, member: p.member, model, ...(p0.forced && { forced: p0.forced }), ...(episode.length > 0 && { episode }) }; // rv-lf9 M2: the member that ran (a downgrade's), and the override it ran under (owner, 2026-12-15)
        } finally { adm?.leave(); }
      };
      const backoff = r.retryTransient ? RETRY_MS : [];
      let retries = 0, gaveUp = false, waited = 0;
      /** REV-6 (rv-lf18 M1): the attempt of a qwen choice that its server could not run: a refused spawn, a provider error, a request that left
       *  the local queue by the hook timeout (`slot`, rv-lf18m minor 1). An idle child without a verdict, a run timeout, a kill, a child gone from
       *  the list are qwen's own result (as `invalid`). */
      const outage = (o: Attempted): boolean => (o.kind === "error" && o.down === true) || (o.kind === "timeout" && o.slot === true);
      /** REV-6: qwen could not run: the step reruns on its stratum's cloud reviewer (a step of its own to the attempt numbers). */
      const unavailable = (ran = true): boolean => {
        if (ov !== undefined) return false; // Q1: the override's member is what was asked for; no reviewer of its own reroutes it
        if (choice?.reviewer !== "qwen") return false;
        choice = cloudOf(choice); fell = true;
        if (ran) waited += 1; // rv-lf18 n3: an attempt that never started takes no number
        return true;
      };
      const steps = r.role === "steer" ? [1] : [1, 2];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        if (r.signal?.aborted) return { ok: false, outcome: "aborted" };
        // local-first (LF6.T8): attempt 2 keeps the chosen member (never weaker than the class and size ask for), `fallback: error`
        const first = step === 1 || choice ? pickMember(d.settings, r.role, budget(), choice, capped()) : undefined;
        const fallback = gaveUp ? "transient" as const : "error" as const;
        const stepP = step === 1 ? first! : first && first !== "skip" && first.chosen ? { ...first, fallback }
          : { member: s.fallbackMember, effort: s.fallbackEffort, fallback };
        if (stepP === "skip") return { ok: false, outcome: "skipped" };
        // Q1: the override replaces the pick — its member and its effort — and its line names the pick the ladder or the class had
        // made instead. Attempt 2 keeps the override member, with the step's `fallback` as it keeps a chosen member's.
        const p0 = ov === undefined ? stepP : { member: ov.member, effort: ov.thinkingLevel ?? memberEffort(d.settings, ov.member),
          ...(step > 1 && { fallback }), forced: { source: "command" as const, routedModel: d.settings.models[stepP.member]?.model ?? "", routedEffort: stepP.effort } };
        const p = fell ? { ...p0, fallback: "local-unavailable" as const } : p0;
        const model = d.settings.models[p.member]?.model;
        if (!model) { if (unavailable(false)) i--; continue; } // a qwen member without a model is unavailable too
        // review lf56 m3: a step 1 whose step 2 would rerun the same member ends with its last retry: never a third retry. A
        // chosen member does; so does a run under the override (Q1: its step 2 asks for the override's member again).
        const ends = step === 1 && (("chosen" in p && p.chosen === true) || ov !== undefined);
        let o: Attempted;
        for (;;) {
          const spent = backoff.length > 0 && retries === backoff.length;
          o = await once(p, model, step + retries + waited, spent && ends); // the step, then the retries (a skipped step keeps its number)
          // REV-9 b (LF9.T8): an attempt that errs while quota-wait waits for its provider waits the episode out, then reruns its
          // step: no retry spent, no fallback; once per episode, never for a refused spawn (rv-lf9 m6)
          if (o.kind === "error" && o.episode) {
            for (const id of o.episode) outwaited.add(id);
            await waitOut(o.member);
            if (r.signal?.aborted) return { ok: false, outcome: "aborted" };
            waited += 1;
            continue;
          }
          if (o.kind !== "error" || !o.transient || !backoff.length || (ov === undefined && choice?.reviewer === "qwen")) break; // REV-6: no retry on a failed local server
          if (spent) { gaveUp = true; break; }
          await pause(d.sleep, backoff[retries++]!, r.signal);
          if (r.signal?.aborted) return { ok: false, outcome: "aborted" };
        }
        if (gaveUp && ends) return { ok: false, outcome: "error", ...(o.kind === "error" && o.why && { why: o.why }) };
        if (o.kind === "aborted") return { ok: false, outcome: "aborted" };
        if (o.kind === "unrouted") return { ok: false, outcome: "error" }; // a second attempt would meet the same policy
        if (o.kind === "invalid" && r.invalidEnds) return { ok: false, outcome: "invalid" };
        if (outage(o) && unavailable()) { i--; continue; } // REV-6: the same step, on the cloud reviewer
        if (o.kind !== "ok") { last = o.kind; if (o.kind === "error" && o.why) whys.push(o.why); continue; }
        d.append(REVIEW_TYPE, { reviewId: o.reviewId, role: r.role, member: o.member, ...(r.commit && { commit: r.commit }), verdict: o.value,
          ...(r.submit.name === "submit_verdict" && { approved: approve((o.value as Verdict).findings) }), ts: d.now() });
        return { ok: true, value: o.value, reviewId: o.reviewId, member: o.member, model: o.model, ...(o.forced && { forced: o.forced }) };
      }
      return { ok: false, outcome: last, ...(whys.length && { why: [...new Set(whys)].join("; ") }) };
    },
  };
}
