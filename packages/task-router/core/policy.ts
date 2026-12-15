// The spawn policy (spec §5.2): task card → verified → routed plan → concrete model and effort.
import type { AgentInfo, Caller, SpawnPolicy, SubagentsApiV1 } from "./api.ts";
import type { AttemptState, Escalation } from "./attempts.ts";
import { briefAppend } from "./brief.ts";
import { forceRejection } from "./force.ts";
import { parseCard } from "./card.ts";
import type { ForcePort } from "./forceinstall.ts";
import { byModel, effortAt, enabled, lvl, named, poolCapacity, poolKey, poolOf, sameLadder } from "./members.ts";
import type { Named } from "./members.ts";
import type { MemberCounter } from "./counter.ts";
import type { Health } from "./health.ts";
import { importanceOf } from "./importance.ts";
import { componentOn } from "./local/mode.ts";
import { placement } from "./local/package.ts";
import type { LocalFirstView } from "./local/package.ts";
import { ticketPolicy } from "./local/overseer.ts";
import type { Tickets } from "./local/overseer.ts";
import { dryPlan, planSpawn } from "./pipeline.ts";
import type { SpawnIn, SpawnPlan } from "./pipeline.ts";
import { profileFor, skillBlocks, skillNames } from "./profile.ts";
import { pickMember } from "./select.ts";
import { NO_MEMBER, capToTable } from "./table.ts";
import type { MemberState } from "./select.ts";
import { cardRejection } from "./prompt.ts";
import type { SkillPort } from "./profile.ts";
import { composeGuards, toolsFor } from "./toolguard.ts";
import type { Guard, SyncGuard } from "./toolguard.ts";
import { resolveCwd, verifyT0 } from "./verify.ts";
import type { FsPort } from "./verify.ts";
import type { Counterfactual, Forced, RefuseIn, RefuseReason } from "./outcome.ts";
import { triggerOf } from "./e0.ts";
import type { E0Mode, E0bLevel } from "./e0.ts";
import type { ChainEntry } from "./chainstore.ts";
import type { Card, Importance, Member, Plan, Result, RouterSettings, Start, ThinkingLevel } from "./types.ts";

/** What the router remembers about a child it spawned (keyed by child name = task id). */
/** `cwd` is the task's (card `cwd`, else the caller's); `unresolved`: relative card files missing under it; `esc`: a re-spawn's
 *  escalation (the member the failed attempt ran on, the levels), for its escalate line; `forced`: the force it was spawned under
 *  and what routing chose instead (design §3.6.3), for its spawn line. */
export type ChildBase = {
  parent: string; parentSession: string; card: Card; plan: Plan; cwd: string; importance: Importance; unresolved?: true; esc?: Escalation;
  forced?: Forced;
  /** R3A.T3: the as-used plan's counterfactual, for the spawn line. */
  cf?: Counterfactual;
  /** E0 v2 (MEAS-6, D98): `["E0b=<level>"]` when its unit's level applies to the spawn, for the spawn line. */
  arms?: string[];
  /** E0 v2 (D103): the card files' estimate (`verifyT0`'s `tokens`, rounded), for the spawn line. */
  estTokens?: number;
  /** CON-8 (ii), D90 (LF8.T16): a child placed local by its kind (`meta.ungated`) and its brief, a spot unit when it ends. */
  ungated?: { brief: string; session?: string };
};
/** `member`/`model`: the member it runs on (its slot, counter, window); `route`: that member's log label; `reservedUntil`: its
 *  slot is held until then, listed or not (mi11); `failover`: the leg's candidate names, the targets of a move (spec §4.8);
 *  `prev`: while a move's `retune` is in flight, where the child ran (restored if the retune throws); `start`: where it started
 *  (the spawn line's, AC4; a move leaves it). */
export type Child = ChildBase & {
  member: string; route: string; model: string; effort: ThinkingLevel; at: number; reservedUntil: number; failover: string[]; start: Start;
  prev?: { member: string; route: string; model: string; effort: ThinkingLevel; reservedUntil: number };
};
export type PolicyDeps = {
  settings: RouterSettings; api: () => SubagentsApiV1 | undefined; fs: FsPort;
  /** The health of a member's server by its `health` URL; `counter`: requests per member and day; `blocks`: member → blocked until (ms). */
  probe: (url: string) => Promise<Health>; counter: MemberCounter; blocks: Map<string, number>;
  sleep: (ms: number) => Promise<void>; now: () => number; attempts: AttemptState; children: Map<string, Child>;
  /** R3A.T3, D107: the counterfactual lineage (per task id the attempt history of the table that did not run); the shell owns it (tests
   *  read it); absent = a private one. Written only at a spawn's own key (D111). */
  shadow?: AttemptState;
  skills: () => SkillPort | undefined;
  /** Random source in [0, 1) for randomize / spot checks; `home` expands `~` in a card cwd. */
  rng: () => number; home: string;
  /** The force override (design §3.6; plan D7): its owner is the shell; absent = never forced. */
  force?: ForcePort;
  /** A routed child's tripwire guard (design §3.1.3, plan S13): a local session with hints on; absent = none. */
  childGuard?: (child: string, parent: string) => SyncGuard;
  /** The router's own spawns (design §3.2.2, plan S19): a known ticket in `task.ticket` is answered first. */
  tickets?: Tickets;
  /** Local mode (design §2.2 item 2, LD2): the active worktree's directory, the default `cwd` of a card without one; absent = none.
   *  `guard`: the local guards of a child session in `cwd`: git (design §2.2 item 3, §3.4.5) while the merge gate is on, the plan
   *  guard (§3.5.6) while plans are active. `on`: the session's profile is a local one (RET-1 f: the profile, never the settings'
   *  `mode`); absent = no. */
  local?: { activeWorktree(): string | undefined; guard?(cwd: string): Guard | undefined; on?(): boolean };
  /** E0's `cloud-only` arm (local-first MEAS-2): the session drew it at its start; absent = as used. */
  cloudOnly?: () => boolean;
  /** E0 v2 (factor E0b, D94–D111): the session's design and its task chains; absent = E0 off. */
  e0?: E0Port;
  /** Local-first (TREE-6, PRO-10 b): the session's tree and start member while its profile is local-first; undefined otherwise. */
  localFirst?: () => LocalFirstView | undefined;
  /** qf SP-2 (L11): the table server pools are drawn from; absent = `settings.models`. E0's cloud view sets the base table, whose
   *  local members it blanks: a blank member would split its server's pool. */
  poolModels?: Record<string, Member>;
};

/** E0 v2's port (the shell implements it): `mode` fixed at session_start (D99, D108); `chain` a spawn's unit (`mainSid:root`, D94), root
 *  and the level its chain drew (`prior`, the previous attempt's `e0b`, D109); `record` keeps a spawn's chain entry (one per spawn of a v2
 *  session, once its level is known). */
export type E0Port = {
  mode(): E0Mode;
  /** The routing profile at the spawn is cloud-first (E0b draws in cloud-first only, D102). */
  cloudFirst(): boolean;
  /** `level`: the snapshot's draw for the unit, `assign(x, "E0b", u)`; it applies only to a triggered spawn (or a sticky chain). */
  chain(taskId: string, attemptOf: string | undefined): { u: string; root: string; level: E0bLevel; prior?: E0bLevel };
  record(e: ChainEntry): void;
  /** MEAS-11 (D106): a spawn refused after its level applied writes a `refuse` line in its arm; the shell adds the main session's id. */
  refuse(r: RefuseIn, level: E0bLevel): void;
};

/** The cause a cloud-only session (E0) gives for a refusal only its blank local members explain. */
export const E0_OFF = "cloud-only session (E0): local members are off";
/** The same for a task chain drawn cloud-only (E0b). */
export const E0B_OFF = "cloud-only task chain (E0b): local members are off";

const POLL_MS = 2000;
/** A spawned or moved child holds its slot this long, listed or not (mi11). */
export const PENDING_MS = 60_000;

/** A candidate's state at `now` (spec §4.5): up = its endpoint answers (no `health`: up), not blocked, under its daily cap;
 *  free = up, a slot left on its server (qf SP-2: running = the pool's children, listed `running` or reserved, below the pool's
 *  capacity) and the probe not busy. `agents`: the listing `listed` was built from, in the caller's synchronous step (strays read
 *  their models from it, rv-qf-t9 L3), required (rv-qf-final N1: an omitted listing would count no stray and no moved child). */
export function memberState(d: PolicyDeps, m: Named, listed: Map<string, string>, now: number, h: Health | undefined, agents: AgentInfo[]): MemberState {
  const blocked = (d.blocks.get(m.name) ?? 0) > now;
  const capped = m.dailyCap !== undefined && d.counter.today(m.name) >= m.dailyCap;
  const up = (m.health === undefined || h?.up === true) && !blocked && !capped;
  const pool = poolFor(d, m), cap = poolCapacity(pool);
  const running = load(d, pool, listed, now, agents);
  return { name: m.name, cost: m.cost, up, free: up && (cap === undefined || running < cap) && !(h?.busy ?? false) };
}
/** The members on `m`'s server (qf SP-2), from the pool table (`poolModels`, else the settings'), a one-member pool too (rv-qf-t9
 *  L1: E0's cloud view blanks the member, the base table keeps its model); `m` itself when the table lacks it. */
function poolFor(d: PolicyDeps, m: Named): Named[] {
  const p = poolOf(d.poolModels ?? d.settings?.models ?? {}, m.name);
  return p.length ? p : [m];
}
/** The children holding a slot of the pool's server, each once: a routed child by its record (its member) while listed
 *  `running` or reserved, a ticket child (an overseer, the fixer; L4 note, decided in L6) by its record while listed `running` or
 *  pending (taken less than PENDING_MS ago; a forced one's record is its model's pool, qf SP-3 H1 c). An agent listed `running` on
 *  another member's model than its record's counts where it runs, by its listed model (rv-qf-t9 L2: a child moved by
 *  `set_subagent_model`), its record only while reserved or pending (a router move retunes after its reservation); listed on no
 *  member's model (a spawning child, a model outside the table), its record counts as before. Strays (qf SP-3, H1 b) are agents the router neither routed nor ticketed (restored after `/reload`, unrouted),
 *  listed `running` on a pool member's model; the actor lists the main session too, which is none. `agents`: the listing of the
 *  caller's synchronous step (absent: every listed model is taken as its record's). `except`: the child being placed. */
function load(d: PolicyDeps, pool: Named[], listed: Map<string, string>, now: number, agents: AgentInfo[], except?: string): number {
  const names = new Set(pool.map((m) => m.name)), models = new Set(pool.map((m) => m.model).filter((x) => x !== ""));
  const held = d.tickets?.held() ?? [], model = new Map(agents.map((a) => [a.name, a.model]));
  const members = new Set(enabled(d.poolModels ?? d.settings?.models ?? {}).map((m) => m.model));
  const holds = (n: string, mine: string, rec: boolean, reserved: boolean): boolean => {
    if (n === except) return false;
    const at = model.get(n), moved = at !== undefined && at !== mine && members.has(at);
    return (reserved && rec) || (listed.get(n) === "running" && (moved ? models.has(at) : rec));
  };
  const routed = [...d.children].filter(([n, c]) => holds(n, c.model, names.has(c.member), c.reservedUntil > now)).length;
  const tickets = held.filter(([n, t]) => holds(n, t.model, t.forced ? models.has(t.model) : names.has(t.member),
    (t.takenAt ?? -Infinity) + PENDING_MS > now)).length;
  const known = new Set([...d.children.keys(), ...held.map(([n]) => n)]);
  const strays = agents.filter((a) => a.name !== except && a.name !== "main" && !known.has(a.name) &&
    a.state === "running" && models.has(a.model)).length;
  return routed + tickets + strays;
}
/** Why the ticket child `name` may not start on its member, as `memberState` judges a routed one but at once (no queue): a
 *  provider limit blocks the member (L8), its dailyCap is reached (L4 note, decided in L6), its server is down or busy (its
 *  `health`, L8) or its slots are taken. A refused ticket spawn takes the overseer's fallback or fails closed. */
async function ticketRoom(d: PolicyDeps, member: string, name: string): Promise<string | undefined> {
  const m = d.settings.models[member];
  if (!m) return undefined;
  const until = d.blocks.get(member) ?? 0;
  if (until > d.now()) return `task-router: ${member} is blocked until ${new Date(until).toISOString()}`;
  if (m.dailyCap !== undefined && d.counter.today(member) >= m.dailyCap) return `task-router: ${member} reached its dailyCap (${m.dailyCap}) today`;
  const h = m.health ? await d.probe(m.health) : undefined;
  if (h && !h.up) return `task-router: ${member} is down (its health check fails)`;
  if (h?.busy) return `task-router: ${member} has no free slot (its server is busy)`;
  const pool = poolFor(d, { ...m, name: member }), cap = poolCapacity(pool);
  if (cap !== undefined) {
    const now = d.now(), agents = d.api()?.list() ?? [], listed = new Map(agents.map((a) => [a.name, a.state]));
    if (load(d, pool, listed, now, agents, name) >= cap) {
      if (pool.length === 1) return `task-router: ${member} has no free slot (${cap})`;
      // qf SP-4: the server's other members and the server, so the refusal explains a slot taken by another member
      const others = pool.filter((p) => p.name !== member).map((p) => p.name).join(", ");
      return `task-router: ${member} has no free slot (${cap}, shared with ${others} on ${poolKey(pool[0]).slice("health:".length)})`;
    }
  }
  return undefined;
}

/** R3A.T3 (owner; review H1): the spawn line's counterfactual of the member the as-used plan picked. `localUp` is the member's `up` as the
 *  selection reads it (`memberState`: its cached health probe, no `health` URL = up, ∧ ¬blocked ∧ ¬capped), only for a `route: "local"`
 *  member. `triggered` = `triggerOf` (E0 v2 MEAS-5): ¬chosen ∧ it is local ∧ up ∧ `cloudPlanOk`: `chosen` = a force or an explicit model (the caller or the owner
 *  picked the member, so no arm can claim the spawn), `cloudPlanOk` = the same plan on the table without the local members succeeds
 *  (else a cloud-only session refuses the spawn). So the trigger is true only for a spawn both arms place by the router's own choice:
 *  the same function in both E0 arms; the probe is the selection's own (cached per URL). */
async function counterfactual(d: PolicyDeps, x: { planned: string; forced: boolean; explicit: boolean; cloudPlanOk: boolean }): Promise<Counterfactual> {
  const { planned } = x, m = named(d.settings.models, planned);
  if (m?.route !== "local") return { planned, triggered: false };
  const up = memberState(d, m, new Map(), d.now(), m.health ? await d.probe(m.health) : undefined, []).up; // `up` reads no listing
  return { planned, localUp: up, triggered: triggerOf({ forced: x.forced, explicit: x.explicit, plannedLocal: true, localUp: up, cloudPlanOk: x.cloudPlanOk }) };
}

/** The selection of one leg (spec §4.5): probe the candidates with a `health` URL, pick (`pickMember`), else poll every
 *  POLL_MS until `queueMaxSec`. The effort: a pinned start keeps its own; else the requested effort when the member shares the
 *  planned member's ladder, else the member's effort at the leg's step. From the listing to the reservation the step is
 *  synchronous (AC3, RD5): the pick writes the child's entry before any other spawn or move can look, and it sweeps the
 *  ghosts, entries pi does not list whose reservation has ended (mi11; only with an API, whose listing is the evidence). */
export type Selected = { member: Named; effort: ThinkingLevel; waitMs: number; why: string };
/** A leg's selection: the member, or the errors and, for an unpinned leg, the selection's `none` (E0 v2: a `refuse` line's reason, D106). */
export type LegResult = { ok: true; value: Selected } | { ok: false; errors: string[]; none?: string };
export async function resolveLeg(d: PolicyDeps, x: {
  name: string; cands: Named[]; planned: Named; step: number; effort?: ThinkingLevel; pinned: boolean; failover: string[]; entry: ChildBase;
  /** A pinned start's rejection from its cause ("down", "no free slot after N s"); default: the explicit model's. */
  explain?: (cause: string) => string;
}): Promise<LegResult> {
  const t0 = d.now(), deadline = t0 + d.settings.queueMaxSec * 1000;
  for (;;) {
    const health = await Promise.all(x.cands.map((m) => (m.health ? d.probe(m.health) : Promise.resolve(undefined))));
    // ---- one synchronous step from here to the reservation: no await (AC3, RD5) ----
    const now = d.now(), api = d.api();
    const agents = api?.list() ?? [], listed = new Map(agents.map((a) => [a.name, a.state]));
    if (api) for (const [n, c] of d.children) if (!listed.has(n) && c.reservedUntil <= now) d.children.delete(n);
    const p = pickMember(x.cands.map((m, i) => memberState(d, m, listed, now, health[i], agents)), now >= deadline);
    if ("pick" in p) {
      const m = x.cands.find((c) => c.name === p.pick)!;
      const effort = x.pinned ? x.effort! : x.effort !== undefined && sameLadder(m, x.planned) ? x.effort : effortAt(m, x.step);
      const waitMs = now - t0;
      d.children.set(x.name, { ...x.entry, member: m.name, route: m.route, model: m.model, effort, at: now, reservedUntil: now + PENDING_MS,
        failover: x.failover, start: { member: m.name, model: m.model, effort, waitMs } });
      const st = d.attempts.get(x.name);
      if (st) st.ranMember = m.name; // where the attempt runs (D9): a re-spawn's escalate line starts here
      const why = `selection: ${m.name}${waitMs ? ` after ${Math.round(waitMs / 1000)} s` : ""}${m.name !== x.planned.name ? ` (planned ${x.planned.name})` : ""}`;
      return { ok: true, value: { member: m, effort, waitMs, why } };
    }
    if ("none" in p) {
      const cause = p.none === "no member up" ? "down" : `no free slot after ${d.settings.queueMaxSec} s`;
      return { ok: false, ...(!x.pinned && { none: p.none }), errors: [!x.pinned ? `no member for this leg: ${p.none}`
        : x.explain ? x.explain(cause) : `explicit model ${x.cands[0].model}: ${cause}; leave \`model\` unset to let the router choose`] };
    }
    await d.sleep(POLL_MS);
  }
}

export function createPolicy(base: PolicyDeps): SpawnPolicy {
  // MEAS-2: in E0's cloud-only arm the `route: "local"` members do not exist (`model: ""`, like a blank member), for the
  // plan, the selection and the failover alike; a force still finds its member in the settings (a force is no routing).
  const models = Object.fromEntries(Object.entries(base.settings.models).map(([n, m]) => [n, m.route === "local" ? { ...m, model: "" } : m]));
  const cloud: PolicyDeps = { ...base, settings: { ...base.settings, models }, poolModels: base.settings.models };
  const reject = (errors: string[]) => ({ reject: errors.join("; ") });
  // R3A.T3: the attempt state of the logging plan in a cloud-only session (the as-used plan's own), never the router's
  const shadow: AttemptState = base.shadow ?? new Map();
  return async (args, caller: Caller) => {
    const cloudOnly = base.cloudOnly?.() === true;
    let d = cloudOnly ? cloud : base, s = d.settings; // E0b: a spawn drawn cloud-only selects on the cloud table (path C)
    // D25 (design §3.2.2 step 3): the router's own spawn first, whatever routing and a force say; an unknown ticket is no card field.
    const t = d.tickets?.take((args.task as { ticket?: unknown } | undefined)?.ticket, args.name, caller.sessionId, d.now());
    if (t) {
      const why = t.forced ? undefined : await ticketRoom(d, t.member, args.name);
      if (why !== undefined) { d.tickets!.forget(args.name); return { reject: why }; }
      return ticketPolicy(t);
    }
    if (!s.routing) return { model: args.model ?? caller.model, thinkingLevel: args.thinkingLevel ?? caller.thinkingLevel ?? "medium" };
    if (args.task === undefined) return { reject: cardRejection(s, "spawn_subagent needs a task card.") };
    const parsed = parseCard(args.task);
    if (!parsed.ok) return { reject: cardRejection(s, `Task card rejected: ${parsed.errors.join("; ")}.`) };
    const card = parsed.value;
    const prof = profileFor(card.kind, s);
    if (!prof.ok) return reject(prof.errors);
    // qf MP-4: a kind's preferred member applies in cloud-first only. A local session (its profile, RET-1 f) plans every spawn (as used,
    // the cloud and shadow plans, the placement) without it: a fast child would push the local main out of its server.
    const pv = d.local?.on?.() === true && prof.value.member !== undefined ? { ...prof.value, member: undefined } : prof.value;
    // Local-first (TREE-6, PRO-10 b): the tree places a package card, its kind a card without one; undefined = today's planning.
    // In E0's cloud-only arm there is no start member: a package keeps its worktree and contract on today's planning.
    const lf = d.localFirst?.(), view = lf && cloudOnly ? { ...lf, startMember: undefined } : lf;
    const pl = view ? placement(card, pv, view) : undefined;
    if (pl && !pl.ok) return reject(pl.errors);
    const place = pl?.value;
    // LD2: in a local session (its profile, RET-1 f) a card without `cwd` gets the active worktree, and the child session starts in
    // its task's directory.
    const local = d.local?.on?.() === true;
    const cwd = place?.cwd ?? resolveCwd(card.cwd, local ? d.local?.activeWorktree() ?? caller.cwd : caller.cwd, d.home);
    const v = verifyT0(card, cwd, d.fs, s);
    const parent = (caller.policyMeta as { importance?: Importance } | undefined)?.importance;
    // LD1 (design §2.2 item 1): in a local session the main's effort is no importance source (a Qwen main offers only xhigh).
    const importance = importanceOf({ mainEffort: local ? undefined : caller.thinkingLevel, parent, pathRules: s.pathRules, files: card.files, card: card.importance });
    // A force (design §3.6.3, LD4): routed as usual for the counterfactual and the card's errors, without the explicit
    // arguments (the force replaces them), then run on the forced model; routing is on here (plan D12).
    const f = d.force?.active();
    // A local member asked for by name in a cloud-only session: the cause is E0, not the settings (a force is the owner's override and skips this).
    // Only an E0 v1 cloud-only session refuses it: an E0 v2 session runs an explicit model as asked, never triggered (D96, MEAS-10, owner Q6).
    if (cloudOnly && !f && args.model !== undefined && byModel(base.settings.models, args.model)?.route === "local")
      return reject([`model ${args.model} is not available: ${E0_OFF}`]);
    const spIn: SpawnIn = { taskId: args.name, card, verified: v, profile: pv, importance, model: f ? undefined : args.model, effort: f ? undefined : args.thinkingLevel };
    // Its "blank or missing in the router settings" is untrue on a cloud table: the blank members are E0's (E0b's).
    const offErrors = (errors: string[], why: string) => errors.map((e) => (e.startsWith(NO_MEMBER) ? `${e.split(" (")[0]} (${why})` : e));
    const names = skillNames(pv, card);
    const skilled = () => (names.length ? skillBlocks(names, d.skills() ?? { find: () => undefined, read: () => "" }) : { ok: true as const, value: "" });
    // E0 v2 (D94, D107, D109, D111): every routed spawn of an E0 v2 session has a task chain (its entry keeps the chain's root and level);
    // an unchosen one whose profile is cloud-first (`drawn`) has the level its unit hashes to, which applies when the spawn is triggered
    // (paths A, C), or to every such spawn of a chain drawn cloud-only (path S, D107 c). A chosen spawn (a force, read once above and never
    // again, or an explicit model) takes R3A's path, as does every spawn of a v1 or off session.
    const e0 = base.e0, ch = e0?.mode() === "v2" ? e0.chain(args.name, card.attemptOf) : undefined;
    const drawn = ch && f === undefined && args.model === undefined && e0!.cloudFirst() ? ch : undefined;
    const ownKey = (m: AttemptState, src: AttemptState) => { const a = src.get(args.name); if (a) m.set(args.name, a); }; // D111: the spawn's own key
    const record = (e0b: E0bLevel | undefined) => ch && e0!.record({ v: 1, taskId: args.name, root: ch.root, ...(e0b ? { e0b } : {}) });
    // D106: the refusal of a spawn whose level applied (its kind, importance and ability are the card's and the profile's: arm-invariant)
    const estTokens = Math.round(v.tokens ?? 0); // D103: a pre-treatment covariate, the same in both arms
    const refuse = (cf: Counterfactual, level: E0bLevel, reason: RefuseReason) => e0!.refuse({ taskId: args.name, card, importance,
      ability: pv.ability ?? "write", reason, cf, estTokens }, level);
    let sp: Result<SpawnPlan>, cfIn: Promise<Counterfactual> | undefined, onCf: ((cf: Counterfactual, c?: ChildBase) => void) | undefined;
    let e0Arm: E0bLevel | undefined; // the level applied before the selection (path C): the entry's arm
    let blocks: ReturnType<typeof skilled>;
    if (drawn?.prior === "cloud-only") {
      // Path S (D107 c): a chain drawn cloud-only routes every later unchosen spawn on the cloud table from the real attempt state, as
      // R3A's v1 cloud-only session does (planSpawn commits its own key at once; a re-spawn draws no rng); the counterfactual's as-used
      // plan runs on `shadow` (the as-used lineage), the real draws replayed; its cloud plan is the one that runs (`sp`, the chain's cloud
      // lineage: review I1, a spawn whose cloud plan fails is not triggered).
      const draws: number[] = [];
      sp = planSpawn({ ...cloud, rng: () => { const u = cloud.rng(); draws.push(u); return u; } }, spIn);
      const dry = dryPlan({ settings: base.settings, attempts: shadow }, spIn, draws);
      ownKey(shadow, dry.attempts);
      cfIn = dry.plan.ok ? counterfactual(base, { planned: dry.plan.value.start.member, forced: false, explicit: false, cloudPlanOk: sp.ok })
        : Promise.resolve({ triggered: false });
      // the card's skills before the level applies, as on paths C and A (review M1): a skills refusal is in neither arm, so no line
      blocks = skilled();
      if (!blocks.ok) return reject(blocks.errors);
      record("cloud-only");
      if (!sp.ok) { refuse(await cfIn, "cloud-only", "no-plan"); return reject(offErrors(sp.errors, E0B_OFF)); }
      d = cloud; s = cloud.settings; e0Arm = "cloud-only";
    } else if (drawn?.level === "cloud-only") {
      // Path C: the only spawn that awaits the probe before its selection (D111). The as-used plan draws from the router's rng (recorded);
      // the counterfactual cloud plan (R3A's lineage, `shadow`) and the plan that would run (the real attempt state, D107 a) replay its draws.
      const asUsed = dryPlan({ settings: base.settings, attempts: base.attempts }, spIn, [], base.rng);
      if (!asUsed.plan.ok) return reject(asUsed.plan.errors);
      blocks = skilled();
      if (!blocks.ok) return reject(blocks.errors);
      const cfDry = dryPlan({ settings: cloud.settings, attempts: shadow }, spIn, asUsed.used);
      const run = dryPlan({ settings: cloud.settings, attempts: base.attempts }, spIn, asUsed.used);
      const cf = await counterfactual(base, { planned: asUsed.plan.value.start.member, forced: false, explicit: false, cloudPlanOk: cfDry.plan.ok });
      cfIn = Promise.resolve(cf);
      if (cf.triggered) {
        ownKey(base.attempts, run.attempts); ownKey(shadow, asUsed.attempts); record("cloud-only");
        if (!run.plan.ok) { refuse(cf, "cloud-only", "no-plan"); return reject(offErrors(run.plan.errors, E0B_OFF)); }
        sp = run.plan; d = cloud; s = cloud.settings; e0Arm = "cloud-only";
      } else {
        ownKey(base.attempts, asUsed.attempts); ownKey(shadow, cfDry.attempts); record(drawn.prior);
        sp = asUsed.plan;
      }
    } else {
      const draws: number[] = []; // R3A.T3: the real plan's random draws, kept for the logging plan
      sp = planSpawn({ ...d, rng: () => { const u = d.rng(); draws.push(u); return u; } }, spIn);
      if (!sp.ok) return reject(cloudOnly ? offErrors(sp.errors, E0_OFF) : sp.errors);
      blocks = skilled();
      if (!blocks.ok) return reject(blocks.errors);
      // R3A.T3 (owner; review H1): the counterfactual for the spawn line needs the other arm's plan too, one dry plan on the other table (a
      // private attempt store, the real plan's draws replayed); it never changes the routing below. In a cloud-only session the other is the
      // as-used plan (its pick is `planned`; the real plan, on the cloud table, is the cloud plan that succeeded); as used it is the cloud plan.
      const dry = dryPlan({ settings: cloudOnly ? base.settings : cloud.settings, attempts: shadow }, spIn, draws);
      ownKey(shadow, dry.attempts); // D111: the own key only (behaviour-preserving: a dry plan writes no other key)
      const asUsed = cloudOnly ? dry.plan : sp, cloudPlanOk = cloudOnly || dry.plan.ok;
      // R3A review M1: the placement's start member as the as-used arm has it (a cloud-only session's `view` has none)
      const planned = cloudOnly && lf ? placement(card, pv, lf) : pl, plannedPlace = planned?.ok ? planned.value.member : undefined;
      // an as-used plan that fails (a cloud-only session only: the real plan succeeded) picked nothing: untriggered, no `planned`.
      // The probe is started here and awaited after the child's entry is written (and a `next:N` force consumed): no await between reading
      // a force and using it (R3A review L1); the spawn line is written later, on the actor's spawn event.
      cfIn = asUsed.ok
        ? counterfactual(base, { planned: plannedPlace ?? asUsed.value.start.member, forced: f !== undefined, explicit: args.model !== undefined, cloudPlanOk })
        : Promise.resolve({ triggered: false });
      // Path A (E0 v2): a spawn whose unit is drawn as-used, or a chosen one: R3A's path; the level applies when a drawn spawn is triggered,
      // and its chain entry carries it (or the level its chain drew before, D109)
      if (ch) onCf = (cf, c) => {
        const applied = cf.triggered && drawn?.level === "as-used";
        if (applied && c) c.arms = [...(c.arms ?? []), "E0b=as-used"].sort(); // MEAS-6: the unit's arm on the spawn line
        record(applied ? "as-used" : ch.prior);
      };
    }
    // The selection runs on the plan's candidates (D12); a pinned start (an explicit model) runs on its member alone.
    // A pinned start (an explicit model, D14) runs on its member alone, whose window never rejects (OD17: a reason instead),
    // and fails over only at or above it, on the plan's capped levels (S8). The entry is written at the pick, inside resolveLeg;
    // its plan gets the selection's reason after.
    const st = sp.value.start, leg = sp.value.cands.map((n) => named(s.models, n)!), M = named(s.models, st.member)!;
    const plan: Plan = { ...sp.value.plan, reasons: [...sp.value.plan.reasons] }, a = plan.ability, need = v.tokens ?? 0;
    const capped = capToTable(s, pv).models, cappedLvl = (m: Named) => lvl(named(capped, m.name)!, a);
    const failover = (st.pinned ? leg.filter((m) => cappedLvl(m) >= cappedLvl(M)) : leg).map((m) => m.name);
    const cfP: Promise<Counterfactual> = cfIn!;
    void cfP.catch(() => undefined); // a spawn refused before the await below leaves the probe unobserved
    const withCf = async () => {
      const cf = await cfP, c = d.children.get(args.name);
      if (c) c.cf = cf;
      onCf?.(cf, c);
      // R3A review L2: a down local member made the as-used attempt fall back as the real selection did: the as-used lineage (the shadow
      // of a cloud-only session) ran where the real one ran, so a re-spawn's counterfactual escalates from there (`respawn`, `fromRan`)
      const sh = shadow.get(args.name);
      // (D107: a spawn of a chain drawn cloud-only too; the shadow holds its as-used lineage)
      if ((cloudOnly || e0Arm === "cloud-only") && cf.localUp === false && c?.member && sh) sh.ranMember = c.member;
    };
    const entry: ChildBase = {
      parent: caller.name, parentSession: caller.sessionId, card, plan, cwd, importance,
      ...(v.unresolved ? { unresolved: true as const } : {}), ...(sp.value.esc ? { esc: sp.value.esc } : {}),
      // the spawn line's unit arms: the package child's (LF15.T1) and E0b's level where it applies
      ...(place?.arms?.length || e0Arm ? { arms: [...(place?.arms ?? []), ...(e0Arm ? [`E0b=${e0Arm}`] : [])].sort() } : {}),
      estTokens,
      ...(place?.meta.ungated === true && { ungated: { brief: args.message } }),
    };
    // A local session (design §3.1.3, plan D19): the child's tripwires observe every call first and never block; then the local guards
    // (git §3.4.5 while the merge gate is on, plan §3.5.6 while plans are, in the child's own cwd), then toolsFor's guard; with neither, toolsFor's result stays.
    const own = local || place?.cwd ? cwd : caller.cwd;
    const guarded = (t: ReturnType<typeof toolsFor>) => {
      const trips = local && componentOn(s, "hints", local) ? d.childGuard?.(args.name, caller.name) : undefined;
      const lg = d.local?.guard?.(own), pg = place?.guard; // R26: a package child's remote rule (LF4.T12b)
      return trips || lg || pg ? { ...t, toolGuard: composeGuards(trips, pg, lg, t.toolGuard) } : t;
    };
    // LOC-7 (LF13, rv-lf13 m1): a lean child's tools are its profile's too: the lean list narrowed to toolsFor's list when toolsFor gives one
    const leaned = <T extends { tools?: string[] }>(t: T) => ({ ...t, ...(place?.lean && { ...place.lean, ...(t.tools && { tools: place.lean.tools.filter((x) => t.tools!.includes(x)) }) }) });
    const result = (model: string, thinkingLevel: ThinkingLevel) => ({
      model, thinkingLevel,
      briefAppend: [briefAppend(card, plan, v.t0.specified, pv, blocks.value, s.delegation.nudge !== "off"), place?.brief].filter(Boolean).join("\n\n"),
      ...leaned(guarded(toolsFor(pv, card, cwd, own))), ...((local || place?.cwd) && cwd !== caller.cwd ? { cwd } : {}),
      ...(place?.childTools && { childTools: place.childTools }), meta: { taskId: args.name, importance, ...place?.meta },
    });
    if (f) {
      // Plan D9, D11: the forced effort, else the plan's effort literally. A member waits for its slot alone (pinned) and never
      // fails over (`failover: []`, A4); a non-member starts at once with no slot. Nothing is used when the spawn is rejected.
      const effort = f.thinkingLevel ?? plan.worker.effort;
      const forced: Forced = { source: f.source, routedModel: plan.worker.model, routedEffort: plan.worker.effort };
      const member = byModel(base.settings.models, f.model);
      // qf MP-6 (M5): the force chose the model, so the kind's preference did not apply: no `preferred`, no MP-5 reason
      delete plan.preferred;
      plan.reasons = plan.reasons.filter((r) => !r.startsWith("member: kind "));
      plan.reasons.push(`force: ${f.model} ${effort} (${f.source})`);
      if (member) {
        const to = await resolveLeg(d, { name: args.name, cands: [member], planned: member, step: plan.worker.step, effort, pinned: true, failover: [],
          entry: { ...entry, forced }, explain: (cause) => forceRejection(f, cause, d.force?.underneath?.()) });
        if (!to.ok) return reject(to.errors);
        plan.reasons.push(to.value.why);
      } else {
        const now = d.now();
        d.children.set(args.name, { ...entry, forced, member: "", route: "forced", model: f.model, effort, at: now, reservedUntil: now,
          failover: [], start: { member: "", model: f.model, effort, waitMs: 0 } });
      }
      d.force!.used(args.name);
      await withCf();
      return result(f.model, effort);
    }
    // An explicit model is a pin (D14) and wins over the placement's member: the placement still gives the child its worktree, brief
    // and arms, and the child waits for that member's slot alone — the promise core/prompt.ts makes, settled by
    // docs/local-mode/issue-spawn-model-is-a-hint.md §5.1 (the placement used to replace it, and only the effort survived).
    if (place?.member !== undefined && !st.pinned) {
      // The placement's start member (TREE-6, PRO-10 b) alone, without failover; a package child at its node's effort (E12, LF12.T1).
      const pm = named(s.models, place.member);
      if (!pm?.model) return reject([`the start member ${place.member} is blank or missing in the router settings`]);
      plan.reasons.push(`placement: ${place.meta.node ? `package ${place.meta.node}` : `kind ${card.kind} is local`} on ${pm.name}`);
      const to = await resolveLeg(d, { name: args.name, cands: [pm], planned: pm, step: plan.worker.step,
        effort: place.effort ?? (place.meta.node ? "xhigh" : args.thinkingLevel), pinned: false, failover: [], entry });
      if (!to.ok) return reject(to.errors);
      plan.reasons.push(to.value.why);
      await withCf();
      return result(to.value.member.model, to.value.effort);
    }
    if (st.pinned && s.contextFit > 0 && need > s.contextFit * M.contextWindow)
      plan.reasons.push(`context: files need ~${Math.round(need)} tokens; explicit ${M.name} holds ${M.contextWindow}`);
    const to = await resolveLeg(d, {
      name: args.name, cands: st.pinned ? [M] : leg, planned: leg[0], step: plan.worker.step,
      // a pinned package child keeps its node's effort (E12): the pin is about the member, not the level
      effort: st.pinned ? (place?.effort ?? st.effort) : args.thinkingLevel, pinned: st.pinned, failover, entry,
    });
    if (!to.ok) {
      // MEAS-11: refused at the selection after the level applied (drawn cloud-only before it, or triggered and drawn as-used)
      if (ch) {
        const cf = await cfP, level = e0Arm ?? (cf.triggered && drawn?.level === "as-used" ? "as-used" : undefined);
        onCf?.(cf);
        if (level && to.none) refuse(cf, level, to.none === "no member up" ? "no-member-up" : "no-member-free");
      }
      return reject(to.errors);
    }
    plan.reasons.push(to.value.why);
    await withCf();
    return result(to.value.member.model, to.value.effort);
  };
}
