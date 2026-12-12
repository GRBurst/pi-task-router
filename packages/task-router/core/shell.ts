// All extension logic, free of pi imports so it runs under node's test runner with test/fake-pi.ts.
// Outcome log, `task_verdict`, the spawn policy and the guards that watch the swarm.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ApiEvent, SpawnPolicy, SubagentsApiV1 } from "./api.ts";
import { createArmStore } from "./armstore.ts";
import { createChainStore, e0Unit, rootOf } from "./chainstore.ts";
import { e0Mode } from "./e0.ts";
import type { E0Mode, E0bLevel } from "./e0.ts";
import type { Registry } from "./strategy/arms.ts";
import { createProbes } from "./health.ts";
import type { FetchLike } from "./health.ts";
import { createMemberCounter } from "./counter.ts";
import { installEffortGuard } from "./effort.ts";
import { createFailover } from "./failover.ts";
import { withFlags } from "./flags.ts";
import { installFreshOnCold } from "./fresh.ts";
import { describeForce } from "./force.ts";
import { installForce } from "./forceinstall.ts";
import type { ForcePi } from "./forceinstall.ts";
import { installNudge } from "./nudge.ts";
import type { NudgePi } from "./nudge.ts";
import { createGate, runCheck } from "./gate.ts";
import type { Runner } from "./gate.ts";
import { createGuards } from "./guards.ts";
import { createOutcomeLog } from "./log.ts";
import { cardSection, coordinatorSection } from "./prompt.ts";
import { activeSet, componentOn, statusText } from "./local/mode.ts";
import { installLocal } from "./local/install.ts";
import { createTreeStore } from "./local/treestore.ts";
import { unitArmLines } from "./local/tree.ts";
import { createMergeQueue } from "./local/mqueue.ts";
import { createContacts } from "./local/contacts.ts";
import { createContactGate } from "./local/contacts.ts";
import { policyClass } from "./local/splittool.ts";
import { createChildTrips } from "./local/childtrips.ts";
import { createTickets, hasSpawnApi, NO_SPAWN_API } from "./local/overseer.ts";
import { api3Of, requestHooks, requireApi3 } from "./local/api3.ts";
import { createHolds, mainHold } from "./local/holds.ts";
import type { LocalDeps } from "./local/install.ts";
import type { Trip } from "./local/tripwires.ts";
import { byModel, enabled } from "./members.ts";
import { createPolicy } from "./policy.ts";
import { armsToMap, assign } from "./strategy/arms.ts";
import { budgetLine, localFirst } from "./strategy/local-first.ts";
import { createServing } from "./local/serving.ts";
import type { Serving, ServingFetch } from "./local/serving.ts";
import { afterHold, createThinking } from "./local/thinking.ts";
import { createChildContext } from "./local/childcontext.ts";
import { spotCheckDue, spotCheckText } from "./spotcheck.ts";
import type { Child, PolicyDeps } from "./policy.ts";
import { createRoutingProfile, profileCommand, startModel, userChoseModel } from "./profile.ts";
import type { SessionProfile, SkillPort, StartModel } from "./profile.ts";
import type { ThinkingLevel } from "./types.ts";
import type { FsPort } from "./verify.ts";
import { ROUTING_PROFILES, outcomeFile, profileEvent, serializeEvent, sessionEvent } from "./outcome.ts";
import { createArgumentCompleter } from "./completions.ts";
import { createQuota, quotaProvider, quotaWaitNotice } from "./quota.ts";
import type { OutcomeEvent } from "./outcome.ts";
import { UNROUTED_CARD, unroutedPlan } from "./unrouted.ts";
import { actorMissing, hasSubagentsApiV1, warnOnce } from "./runtime-guard.ts";
import { ROUTER_VERSION, defaults } from "./settings.ts";
import type { Settings } from "./settings.ts";

export type ToolResult = { content: { type: "text"; text: string }[]; details: unknown; isError?: boolean };
export type PiLike = NudgePi & ForcePi & {
  on(name: string, handler: (e: any, ctx: any) => unknown): void;
  registerTool(tool: {
    name: string; label: string; description: string; parameters: unknown;
    execute(id: string, params: any, signal: unknown, onUpdate: unknown, ctx: any): Promise<ToolResult>;
  }): void;
  events?: { on(name: string, handler: (d: any) => void): void };
  getThinkingLevel?(): ThinkingLevel;
  setThinkingLevel?(level: ThinkingLevel): void;
  /** pi's `setModel`: false without credentials (PRO-4). */
  setModel?(model: unknown): Promise<boolean>;
  /** pi's active tool set (PRO-7, S34a). */
  getActiveTools?(): string[];
  setActiveTools?(names: string[]): void;
};
export type Deps = {
  agentDir: string; now?: () => Date; settings?: Settings;
  /** What the settings loader found wrong (spec §5.4); reported once by the shell (T1.8). */
  problems?: string[];
  /** The actor-subagents API; default `globalThis.__subagentsApi_v1`. */
  api?: () => SubagentsApiV1 | undefined;
  fetch?: FetchLike; fs?: FsPort; sleep?: (ms: number) => Promise<void>; run?: Runner;
  /** Random source for randomize / spot checks (default Math.random); home dir for `~` in a card cwd (default os.homedir()). */
  rng?: () => number; home?: string;
  /** The hint engine's file hash and call detectors (test seams, plan S12). */
  hash?: LocalDeps["hash"]; detect?: LocalDeps["detect"];
  /** The git port of the worktree code (test seam; default: the real git). */
  git?: LocalDeps["git"];
  /** The factors' code defaults (test seam: another release's registry; default `FACTORS`). */
  factors?: Registry;
  /** Whether this session's lines carry `arms` (RND-6): a local-first session. Default: the profile store (LF3.T3). */
  armed?: () => boolean;
  /** The router's version (E0 v2, D108): the snapshot's and the session line's `routerVersion`; default `ROUTER_VERSION`. Not the
   *  settings': a factor's `from` gate stays at the package's version. */
  routerVersion?: string;
  /** pi's command line, read for a model flag (PRO-4, X43); default `process.argv`. */
  argv?: readonly string[];
  /** The fetch llama-server's `/props` are read through (LOC-3 a, LOC-8, NR-5); absent = nothing is read and a medium child's thinking budget is
   *  unsupported. `index.ts` injects the global one. */
  servingFetch?: ServingFetch;
};

const VERDICTS = ["accepted", "partial", "rejected"] as const;
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], details: {}, ...(isError ? { isError } : {}) });

export function install(pi: PiLike, deps: Deps) {
  const own = deps.settings ?? defaults();
  const routerVersion = deps.routerVersion ?? ROUTER_VERSION;
  // routing / verifyGate / autoEscalate / freshOnCold / the delegation rule are the router's own settings (local-first NR-3:
  // no experiments package is read; the router randomizes its own levers).
  let sessionId: string | undefined;
  const settings = withFlags(own, (_name, value) => value);
  const track = (ctx: any): void => { sessionId = ctx?.sessionManager?.getSessionId?.() ?? sessionId; };
  const now = deps.now ?? (() => new Date());
  const made = new Set<string>();
  const append = (e: OutcomeEvent): void => {
    try {
      const file = outcomeFile(deps.agentDir, now());
      if (!made.has(dirname(file))) { mkdirSync(dirname(file), { recursive: true }); made.add(dirname(file)); }
      appendFileSync(file, serializeEvent(e));
    } catch (err) {
      console.warn(`task-router: outcome log write failed: ${(err as Error).message}`);
    }
  };
  // The session's experiments snapshot (RND-5): every draw of the session reads it.
  // D133: E16 (an Opus author writes the root's plan) runs through `plan_request`, live only while the plans component is: without it the
  // factor is inert for every request (no draw, no arm) and the main's `split` of the root is the top-level plan
  const arms = createArmStore((type, data) => pi.appendEntry?.(type, data), deps.factors, (id) => id === "E16" && !activeSet(settings, true).plans);
  // The session's routing profile (PRO-3): restored at every session_start from its `task-router/profile` entries.
  const profile = createRoutingProfile(settings, (type, data) => pi.appendEntry?.(type, data), now);
  /** RET-1 f (D59): a local session is one whose profile is not cloud-first; the profile decides, never the settings' `mode`. */
  const localSession = (): boolean => profile.current() !== "cloud-first";
  // The work tree (TREE-3, S36): restored at every session_start from its `task-router/tree` entries.
  const tree = createTreeStore((type, data) => pi.appendEntry?.(type, data));
  // The local-first strategy (D60, NR-6): the one composition the mechanism reads its parts from.
  const strategy = localFirst(settings);
  // E0 (local-first spec §6, MEAS-2, D61, D93): drawn from the snapshot at the start of an eligible cloud-first session; else as used.
  type E0Level = "as-used" | "cloud-only";
  let e0: E0Level = "as-used", e0drawn = false;
  // E0 v2 (D99, D108): the session's design by its snapshot's router version, fixed at session_start; the main session's id
  // (`sid`, M8: E0b's unit) and its task chains (D109), restored from the branch like the profile and the tree.
  let e0mode: E0Mode = "off", mainSid: string | undefined;
  const chains = createChainStore((type, data) => pi.appendEntry?.(type, data));
  // RND-6 (S33): an armed (local-first) session's lines carry its session's arms; the session line carries them always (E0's
  // arm while it is drawn).
  const armed = deps.armed ?? (() => profile.current() === "local-first");
  const sessionArms = (): string[] => [...(e0drawn ? [`E0=${e0}`] : []), ...(armed() ? arms.armsFor("session", sessionId ?? "") : [])].sort();
  // LF17.T2 (D131): a node's unit arms, keyed `<session>:<id>`: E6, E7, E9 of its request (keyed by the root), E8 of the node, E10 of its package
  const unitLines = (node: string): string[] => unitArmLines(tree.tree(), sessionId ?? "", node, (k, u) => arms.armsFor(k, u));
  const log = createOutcomeLog({ append, now, armed, arms: sessionArms, unitLines });
  /** The session's arms as a map (S33): what the strategy parts read. */
  const armMap = (): Record<string, string> => armsToMap(arms.armsFor("session", sessionId ?? ""));
  /** LF17.T2: the session's arms, with a node's unit arms when a node is given (the caps, the points, the ladder read them). */
  const nodeArms = (node?: string): Record<string, string> => (node === undefined ? armMap() : { ...armMap(), ...armsToMap(unitLines(node)) });
  /** LF12.T1 (LOC-2): a package child's arms (E12, E13, ...): the draws of its unit `<session>:<node>` from the snapshot. */
  const childArms = (node: string): Record<string, string> => armsToMap(arms.armsFor("child", `${sessionId ?? ""}:${node}`));

  const nowMs = () => now().getTime();
  // MQ-4 (LF11.T2): the merge queue, restored at every session_start from its `task-router/mqueue` entries (D118).
  const mqueue = createMergeQueue({ append: (type, data) => pi.appendEntry?.(type, data), now: nowMs });
  const api = deps.api ?? (() => (globalThis as { __subagentsApi_v1?: SubagentsApiV1 }).__subagentsApi_v1);
  // A routed child's tripwires (design §3.1.3): the policy composes their guard in a local session with hints on.
  const childTrips = createChildTrips({ settings, api, log });
  // LOC-5 a (LF12.T5): a package child's soft context hint at E14c, from its `contextTokens` at each of its turns
  const childContext = createChildContext({ hints: settings.hints, api, log, limit: () => strategy.context(armMap()).childSoft,
    on: () => profile.current() === "local-first" && componentOn(settings, "hints", true) });
  const children = new Map<string, Child>();
  const hex = (bytes: number): string => randomBytes(bytes).toString("hex");
  const tickets = createTickets(hex);
  let skills: Array<{ name: string; filePath: string; baseDir: string }> = [];
  const skillPort: SkillPort = { find: (n) => skills.find((x) => x.name === n), read: (path) => readFileSync(path, "utf8") };
  const counter = createMemberCounter(join(deps.agentDir, "task-router", "member-count.json"), now);
  // The force override (design §3.6): `/force` and the settings force; the policy reads its port (plan D7).
  const force = installForce(pi, { settings, log, onChange: (ctx) => { ui = ctx?.ui ?? ui; render(); } });
  const pd: PolicyDeps = {
    cloudOnly: () => e0 === "cloud-only", settings, api, children, attempts: new Map(), shadow: new Map(), now: nowMs, skills: () => skillPort,
    // E0 v2 (D94, D109): the session's design, a spawn's chain (its unit on the main session's id, its root, the level its chain drew)
    // and the level the session's snapshot draws for the unit (D61's draw, its weights from the share)
    e0: { mode: () => e0mode, cloudFirst: () => profile.current() === "cloud-first", record: (e) => chains.put(e),
      refuse: (r, level) => log.refuse({ ...r, sessionId: mainSid ?? "" }, [`E0b=${level}`]),
      chain: (taskId, attemptOf) => {
        const u = e0Unit(mainSid ?? "", taskId, attemptOf, chains), prior = attemptOf !== undefined ? chains.get(attemptOf)?.e0b : undefined;
        const x = arms.snapshot(); // an E0 v2 session always has one (D108)
        return { u, root: rootOf(taskId, attemptOf, chains), level: (x ? assign(x, "E0b", u) : "as-used") as E0bLevel,
          ...(prior ? { prior } : {}) };
      } },
    rng: deps.rng ?? Math.random, home: deps.home ?? homedir(),
    fs: deps.fs ?? { exists: existsSync, size: (p) => statSync(p).size, isDir: (p) => existsSync(p) && statSync(p).isDirectory() },
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    probe: createProbes({ fetch: deps.fetch ?? (globalThis.fetch as unknown as FetchLike), now: nowMs }), counter, blocks: new Map(),
    force: force.port, childGuard: (child, parent) => childTrips.guard(child, parent), tickets,
    local: { activeWorktree: () => (componentOn(settings, "worktrees", localSession()) ? lm.branches.active()?.worktree : undefined), guard: (cwd) => lm.childGuard(cwd),
      on: localSession },
    // TREE-6, PRO-10 b: the placement view of a local-first session (LF4.T12); its arms are the session's (S33).
    localFirst: () => (profile.current() !== "local-first" ? undefined : {
      tree: tree.tree(), strategy, startMember: settings.localFirst.startMember, submitSplit: (node: string) => lm.submitSplit(node),
      arms: armMap(), nodeArms, childArms, api3: api3Of(api()).level === 3,
    }),
  };
  // L8: the names this instance's policy accepted (and, after a reload, the agents listed then); a listed agent outside them was
  // restored by the actor (installLocal, `placed`).
  const placed = new Set<string>(), routed = createPolicy(pd);
  // XR-2 (spec §2.6): at API 3 a local-first session's local placements get the request hooks; below it (the degraded preview)
  // none. D114 (PS-1 Q8): the actor stops cache warming for a hooked child and a local model is never warmed, so the hooks go to
  // a local placement, whatever the role (the router's own children too: D69's qwen reviews), and never to a cloud one. The route
  // is the first enabled member with the result's model (review N2: sound while no two members share a model across routes).
  // Decided at spawn: a failover retune or an actor restore does not change it (D114's limit; LF10's hook reads `info.model`).
  const hooked = (model: string): boolean => profile.current() === "local-first" && api3Of(api()).level === 3
    && byModel(settings.models, model)?.route === "local";
  // LOC-6 b, c (LF10.T5, T6): the local queue's holds: the main on a local model, the hooked children and qwen reviews (a ticket
  // child other than a fixer); its lines name the main session.
  const lqs = settings.localFirst.localQueue;
  const localQueued = (model: string): boolean => lqs.enabled && byModel(settings.models, model)?.route === "local";
  const holds = createHolds({ now: nowMs, sleep: pd.sleep, affinityMs: () => lqs.affinitySec * 1000, queued: localQueued,
    roleOf: (sid) => (sid === "main" ? "main" : (tickets.owner(sid)?.role ?? "fixer") === "fixer" ? "child" : "review"),
    log: (i) => log.lqueue({ ...i, sessionId }) });
  // LOC-3 (LF12.T3, T4): a package child at medium has E13's budget set in the payload of each request it sends to a local model, after its
  // wait for the stream. The field is llama.cpp's own (D117, X36); the server's facts, per member URL, are read through the
  // injected fetch once per session (LOC-8).
  const servings = new Map<string, Serving>();
  const servingOf = (model: string): Serving | undefined => {
    const url = byModel(settings.models, model)?.health;
    if (url === undefined || deps.servingFetch === undefined) return undefined;
    if (!servings.has(url)) servings.set(url, createServing({ fetch: deps.servingFetch, url }));
    return servings.get(url);
  };
  const thinking = createThinking({ local: (model) => byModel(settings.models, model)?.route === "local",
    facts: async (model) => (await servingOf(model)?.facts()) ?? "unknown",
    note: (text) => { try { ui?.notify?.(text, "warning"); } catch { /* a note is advisory */ } } });
  // Q-1 b (LF9.T3, D122): the quota state from the main's and the children's response headers; a local-first session's lines
  const quota = createQuota({ now: nowMs, threshold: () => settings.localFirst.quotaFallback.q5hOpenEnded,
    on: () => profile.current() === "local-first", log: { quota: (i) => log.quota({ ...i, sessionId }) },
    nameOf: (sid) => (sid === sessionId ? "main" : listedSafe().find((a) => a.sessionId === sid)?.name), main: () => !isChild(undefined) });
  // Q-4 b (LF9.T7, D123, D124): the quota fallback at the overseer's cloud contacts in a local-first session (S43 decides; with
  // quota-wait every contact goes); a contact it does not let go: one `quota` line `kind: fallback`, `taskId` the contact's id
  const contactGate = createContactGate({ on: () => profile.current() === "local-first", view: (p) => quota.view(p), rule: (q, a, peers) => strategy.quota(q, a, peers),
    sleep: (ms) => pd.sleep(ms), log: (i) => log.quota({ ...i, source: "headers", kind: "fallback", sessionId }) });
  /** Q-3 (LF9.T5): a local-first session's child `name` has an active quota wait (quota-wait's registry, by its session). */
  const waiting = (name: string): boolean => {
    const sid = profile.current() === "local-first" ? listedSafe().find((a) => a.name === name)?.sessionId : undefined;
    return sid !== undefined && quota.waiting(sid);
  };
  /** API 3 (rv-lfb3 M3): a local-first child's `afterResponse` reads its headers, its provider the one of the model it runs (a
   *  cloud child keeps its cache warming: no `beforeRequest`). */
  const quotaHook = (model: string) => (profile.current() === "local-first" && api3Of(api()).level === 3 ? {
    afterResponse: (i: { name: string; headers: Record<string, string> }) => { try { quota.read(i.name, quotaProvider(model), i.headers ?? {}); } catch { /* an instrument */ } },
  } : {});
  const policy: SpawnPolicy = async (args, caller) => {
    const r = await routed(args, caller);
    if ("reject" in r) return r;
    placed.add(args.name);
    const meta = (r as { meta?: Record<string, unknown> }).meta;
    if (meta?.contact === "open" && typeof meta.node === "string") workerContact(args.name, meta.node, r.model);
    const node = (r.meta as { node?: unknown } | undefined)?.node;
    const budget = r.thinkingLevel === "medium" && typeof node === "string" ? strategy.child(childArms(node)).budget : undefined;
    // rv-lf12 M4: a medium child whose E13 budget did not go out (an unverified or unsupported server, no room, no request hook at API 2)
    // has one `hint` line, `budget-unsupported`, on its first such request: its spawn line's E13 arm was not applied.
    let reported = false;
    const unapplied = (): void => { if (!reported) { reported = true; log.hint(args.name, "budget-unsupported", "hint", 1); } };
    if (!hooked(r.model)) {
      if (budget !== undefined && byModel(settings.models, r.model)?.route === "local") unapplied();
      return { ...r, ...quotaHook(r.model) };
    }
    return { ...r, ...requestHooks(settings, afterHold(holds.beforeRequest, (p, info) => thinking.rewrite(p, info.model, budget, unapplied))), ...quotaHook(r.model) };
  };
  const failover = createFailover({ ...pd, log });
  const guards = createGuards(pd);
  const gate = createGate({ ...pd, log, run: deps.run ?? runCheck });
  const onEvent = (e: ApiEvent): void => {
    const c = children.get((e as { name?: string }).name ?? "");
    // D26: the router's own child (an overseer, a fixer) is no entry of `children`; its line has no verdict slot.
    const t = e.type === "spawn" ? tickets.owner(e.name) : undefined;
    if (e.type === "spawn" && t) {
      log.ticketSpawn({ taskId: e.name, role: t.role, member: t.member, tier: settings.models[t.member]?.tier ?? "?", model: t.model, effort: t.effort,
        sessionId: e.childSessionId, parentSessionId: t.parentSession, forced: t.forced });
    }
    if (e.type === "spawn" && c) {
      log.spawn({ taskId: e.name, card: c.card, plan: c.plan, start: c.start, sessionId: e.childSessionId, parentSessionId: c.parentSession, unresolved: c.unresolved, forced: c.forced, cf: c.cf, estTokens: c.estTokens }, c.arms);
      if (c.esc) { // from the attempt state (D9): the failed attempt's entry may be gone (killed), its ranMember is not
        // An unknown attempt (RG6): its stand-in member is the new plan's, not where it ran, so the line names no `from` side.
        const ran = c.esc.known ? settings.models[c.esc.ranMember] : undefined, to = settings.models[c.start.member];
        log.escalate(e.name, ran?.route ?? "?", to?.route ?? "?", c.card.attemptOf, {
          fromModel: ran?.model, toModel: c.start.model, ability: c.plan.ability, ...(c.esc.known ? { fromLevel: c.esc.fromLevel } : {}),
          toLevel: c.esc.toLevel,
        });
      }
    }
    if (e.type === "spawn" && !c && !t && !settings.routing && e.name !== "main") { // nothing routed it, but the outcome log still knows the child
      const agents = api()?.list() ?? [];
      const kid = agents.find((a) => a.name === e.name);
      const parentSession = agents.find((a) => a.name === e.parent)?.sessionId;
      if (kid) log.spawn({ taskId: e.name, card: UNROUTED_CARD, plan: unroutedPlan(kid, settings), sessionId: e.childSessionId, parentSessionId: parentSession });
    }
    if (e.type === "turn" && c && settings.models[c.member]?.dailyCap !== undefined) counter.bump(c.member); // one request per turn, 429 retries included
    // L4 note, decided in L6: a ticket child's turns count toward its member's cap too; a forced one runs on another model.
    const tt = e.type === "turn" && !c ? tickets.owner(e.name) : undefined;
    if (tt && !tt.forced && settings.models[tt.member]?.dailyCap !== undefined) counter.bump(tt.member);
    holds.onEvent(e); // before the kill forgets a ticket
    failover(e);
    gate(e);
    guards(e);
    lm.onEvent(e);
    if (e.type === "turn" && c?.card.package !== undefined) childContext.turn(e.name); // LOC-5 a (LF12.T5)
    if (e.type === "turn" && c?.card.package !== undefined) lm.packageTurn(e.name, c.card.package); // SIZE-5 child (D68)
    const pkgNode = c ? c.card.package : restoredPackage((e as { name?: string }).name ?? "");
    if (pkgNode !== undefined) lm.packageEvent(e, pkgNode); // CON-5 child (LF8.T7); rv-lf8 M4: a restored one too
    // CON-8 (ii); rv-lf8 M3: the spot unit is the child's own session (its spawn event's), not its name
    if (e.type === "spawn" && c?.ungated && e.childSessionId) c.ungated.session = e.childSessionId;
    if (e.type === "kill" && c?.ungated) lm.ungatedEnded(e.name, { kind: c.card.kind, cwd: c.cwd, brief: c.ungated.brief, ...(c.ungated.session && { session: c.ungated.session }) });
    if (e.type === "kill") { log.killed(e.name); children.delete(e.name); childTrips.forget(e.name); childContext.forget(e.name); }
  };
  // The API may appear after this extension loads (load order), so connect at install and again at session_start.
  // Nothing is printed here: install runs at session_start, with the TUI up, so a console write would land in it.
  // The failure waits for the session_start handler, which tells it through the UI (or the console without one).
  let off: (() => void)[] = [];
  let connectError: string | undefined;
  const connect = (): void => {
    const a = api();
    if (off.length || !hasSubagentsApiV1(a)) return;
    try { off = [a.registerSpawnPolicy(policy), a.subscribe(onEvent)]; connectError = undefined; } catch (err) { connectError = (err as Error).message; }
  };
  connect();
  const problems = deps.problems ?? [];
  // Registered once, at the first session_start with the API (pi supports tools registered after load).
  const verdictTool: Parameters<PiLike["registerTool"]>[0] = {
    name: "task_verdict",
    label: "Task verdict",
    description: "Record your judgement of a subagent's result before you kill it: accepted, partial or rejected. A child killed without a verdict is logged as unjudged.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Name of the subagent." },
        verdict: { type: "string", enum: [...VERDICTS] },
        note: { type: "string", description: "Optional one-line reason." },
      },
      required: ["name", "verdict"],
    },
    async execute(_id, p) {
      if (!VERDICTS.includes(p?.verdict)) return text(`verdict must be one of ${VERDICTS.join(", ")}`, true);
      const name = String(p.name);
      const card = children.get(name)?.card;
      if (!log.verdict(name, p.verdict, typeof p.note === "string" ? p.note : undefined, card?.reviewOf)) return text(`unknown task "${p.name}": no spawn logged for it`, true);
      const done = `verdict ${p.verdict} recorded for ${p.name}`;
      // T5.22: the caller of task_verdict is the parent that accepted, so the instruction goes into this result (no extra turn).
      if (!spotCheckDue(card, p.verdict, settings.spotCheck, pd.rng)) return text(done);
      log.spotcheck(name);
      return text(`${done}\n${spotCheckText(name)}`);
    },
  };
  let verdictRegistered = false;
  const registerVerdict = (): void => {
    if (verdictRegistered) return;
    verdictRegistered = true;
    pi.registerTool(verdictTool);
  };
  // Routing needs the actor's spawn-policy API (spec D5). Every factory runs before the first session_start, so the
  // check there is load-order independent; until then (and without the API) the router is off.
  let active = false;
  let told = false;
  // The status line (design §2.5, OQ12): local-first (PRO-2), and an active force (plan Q4); cloud-first without a force or a hint
  // never touches it. A force can change outside an event with a ctx (a forced spawn counts down), so the last UI is kept; `main`
  // is the main model at the session's start (or the start model the router set), for the `session` line only (rv-lf19 n1).
  let ui: any, main: string | undefined, shown = false, hint: Trip | undefined;
  const render = (): void => {
    const f = force.port.active(), p = profile.current();
    // CON-11 (RET-1 d): a local session has no Opus budget to show; a cloud-first one never showed it
    const s = statusText({ force: f && describeForce(f), hint });
    const t = p === "local-first" ? ["local-first", ...(s === undefined ? [] : [s])].join(" · ") : s; // PRO-2
    if (t !== undefined) { ui?.setStatus?.("task-router", t); shown = true; }
    else if (shown) { ui?.setStatus?.("task-router", undefined); shown = false; }
  };
  const showStatus = (ctx: any, model: any): void => {
    ui = ctx?.ui ?? ui;
    main = typeof model?.provider === "string" && typeof model?.id === "string" ? `${model.provider}/${model.id}` : undefined;
    render();
  };
  let spawnWarned = false;
  // PRO-4, LOC-2 (spec §2.2): the start model is set once, with xhigh; false (no credentials) leaves pi's default and tells why.
  const setStart = (s: Extract<StartModel, { model: unknown }>, ctx: any): Promise<boolean> => {
    let r: Promise<boolean>;
    try { r = Promise.resolve(pi.setModel?.(s.model) ?? false); } catch { r = Promise.resolve(false); }
    return r.catch(() => false).then((ok) => {
      if (!ok) { ctx?.ui?.notify?.(`task-router: start model ${s.ref} could not be set; the default model stays`, "warning"); return false; }
      pi.setThinkingLevel?.("xhigh");
      main = s.ref;
      render();
      return true;
    });
  };
  // XR-2 (D88): local-first below API 3 is refused at each start or switch; the degraded preview's notice comes once per process.
  let previewTold = false;
  const api3 = (ctx: any) => (p: SessionProfile): SessionProfile => {
    const x = requireApi3(p, settings, api3Of(api()).level);
    if (x.notice !== undefined && (x.profile !== p || !previewTold)) ctx?.ui?.notify?.(x.notice, "warning");
    if (x.notice !== undefined && x.profile === p) previewTold = true;
    return x.profile;
  };
  let pending: Promise<unknown> | undefined;
  const begin = (e: any, ctx: any): void => {
    track(ctx);
    if (!isChild(ctx)) { servings.clear(); thinking.reset(); } // LOC-3: a session's own facts and note
    const sid = sessionId && !isChild(ctx) ? sessionId : undefined;
    let branch: unknown[] = [];
    try { branch = ctx?.sessionManager?.getBranch?.() ?? []; } catch { branch = []; }
    if (!Array.isArray(branch)) branch = [];
    // PRO-3 (spec §2.2): the last profile entry, else the settings; the first local-first start records the settings' choice.
    if (!profile.restore(branch, api3(ctx)) && sid && profile.current() === "local-first") profile.set("local-first", "settings");
    tree.restore(branch);
    // MQ-4 (D118): a lock held at shutdown is released, one `mqueue` line `aborted` each; the waiters of nodes still live stay dormant
    const open = (id: string): boolean => { const n = tree.tree().nodes[id]; return n !== undefined && n.state !== "merged" && n.state !== "abandoned"; };
    for (const x of mqueue.restore(branch, open)) {
      log.mqueue({ node: x.node, target: x.target, branch: tree.tree().nodes[x.node]?.branch ?? "", waitMs: x.waitMs, outcome: "aborted", sessionId });
    }
    ensureLocalTools();
    force.start(ctx, problems); // plan D8: its problem joins the one notification below
    lm.start(ctx); // the Opus budget (D30) and the branches, before the status line
    showStatus(ctx, ctx?.model);
    const a = api();
    active = hasSubagentsApiV1(a);
    // MEAS-1 (local-first spec §2.4): a session line in local-first, and in cloud-first while E0 runs (G7: none at share 0).
    // Only a main session with an id has one: a child inherits the root's arm and writes none, and an empty id would draw one
    // arm for every such session. E0 (MEAS-2) is drawn only where routing can place a spawn and a cloud member can take it;
    // outside it the line has no `localMembers` (a local-first session is outside it).
    // E0 is drawn here only: a `/profile` switch keeps the session's arm (MEAS-2).
    e0 = "as-used";
    e0drawn = false;
    const p = profile.current();
    // PRO-4 (X43): a local-first main session's start, unless the user chose; a reload keeps the model its session started with.
    const start = p === "local-first" && sid && e?.reason !== "reload" && !userChoseModel(deps.argv ?? process.argv, branch) ? startModel(ctx, settings) : undefined;
    if (start && "notice" in start) ctx?.ui?.notify?.(start.notice, "warning");
    // The experiments snapshot (RND-5), read by every draw of the session: a main session with an id only.
    arms.start(sid, branch, settings.experiments, routerVersion, settings.localFirst.e17ShadowShare);
    const x = arms.snapshot() ?? { ...settings.experiments, cloudOnlyShare: 0 }; // no snapshot: no E0
    const eligible = settings.routing && active && enabled(settings.models).some((m) => m.route !== "local");
    // E0 v2 (D99, D108): a snapshot taken before 0.5.0 keeps E0 v1 (drawn here, per session); from 0.5.0 E0b draws per triggered task
    // chain at its spawns (the policy); without a snapshot or with an unparsable version, no E0 at all.
    e0mode = e0Mode(eligible, x.cloudOnlyShare, arms.version());
    mainSid = sid;
    chains.restore(branch);
    // E0 is a cloud-first arm (design §6): a local-first session draws none and keeps its members.
    if (sid && (p !== "cloud-first" || x.cloudOnlyShare > 0)) {
      if (p === "cloud-first" && e0mode === "v1") { e0 = assign(x, "E0", sid) as E0Level; e0drawn = true; }
      const line = (startSet: boolean): void => append({ ...sessionEvent({ now: now(), sessionId: sid, profile: p, mainModel: main ?? "", startSet,
        ...(p === "cloud-first" && e0mode === "v1" ? { localMembers: e0 === "cloud-only" ? "off" as const : "on" as const } : {}),
        // I4: every E0 v2 session's line carries its share, whatever its start profile (a switch to cloud-first draws E0b)
        ...(e0drawn || e0mode === "v2" ? { cloudOnlyShare: x.cloudOnlyShare } : {}), routerVersion }),
        ...(armed() || sessionArms().length ? { arms: sessionArms() } : {}) });
      // The line waits for the start model: its main model and `startSet` are the session's start.
      if (start && "model" in start) pending = setStart(start, ctx).then(line);
      else line(false);
    }
    if (active) { connect(); registerVerdict(); }
    else warnOnce(ctx, "actor:task-router", actorMissing("task-router", "task-router routing is off (no task_verdict, no task_cards, no nudge); the effort guard and fresh-on-cold stay on"));
    // spot-check F5: at a reload the children listed (a pending record too) were placed by an earlier instance of this process; the
    // spawn event of one still in flight reaches this instance, which must not take it for restored
    if (e?.reason === "reload") for (const x of api()?.list() ?? []) placed.add(x.name);
    lm.restored(e?.reason); // L8: after the policy's registration
    if (connectError !== undefined) warnOnce(ctx, "spawn-policy:task-router", `task-router: no spawn policy: ${connectError}`);
    // Design §3.0.4: without the spawn API the overseer cannot run; the merge gate fails closed (L6).
    if (localSession() && !spawnWarned && !(active && hasSpawnApi(a!))) {
      spawnWarned = true;
      if (ctx?.hasUI && ctx.ui?.notify) ctx.ui.notify(NO_SPAWN_API, "warning");
      else console.warn(NO_SPAWN_API);
    }
    if (told || !problems.length) return;
    told = true;
    if (ctx?.hasUI && ctx.ui?.notify) ctx.ui.notify(`task-router settings: ${problems.join("; ")}`, "warning");
    else for (const p of problems) console.warn(`task-router: ${p}`);
  };
  pi.on("session_start", (e, ctx) => { pending = undefined; begin(e, ctx); return pending; });
  // `/profile` (PRO-2, S34): one entry (the store), one `profile` line, the status line.
  pi.registerCommand?.("profile", { description: "Show or switch the routing profile: /profile [cloud-first | local-first]",
    getArgumentCompletions: createArgumentCompleter({ kind: "enum", values: ROUTING_PROFILES }),
    handler: profileCommand(profile, { gate: () => {
      const x = requireApi3("local-first", settings, api3Of(api()).level);
      return x.profile === "local-first" ? undefined : x.notice;
    }, switched: (from, to, ctx) => {
      track(ctx);
      if (to === "local-first") api3(ctx)(to);
      append({ ...profileEvent({ now: now(), sessionId: sessionId ?? "", from, to, by: "command" }), ...(armed() ? { arms: sessionArms() } : {}) });
      ensureLocalTools();
      ui = ctx?.ui ?? ui;
      render();
    } }) });
  pi.on("session_shutdown", () => { off.forEach((f) => f()); off = []; });
  // Q-1 b (LF9.T3): the main's responses (its provider the session model's; pi fires it for errors and retries too), registered at
  // the first local-first start or switch, as the main's hold (AC-N3: the default mode's hooks stay)
  let quotaOn = false;
  const attachQuota = (): void => {
    quota.open(); // rv-lf9 m2: a start (or a switch) ends a shutdown's close
    quota.detect(); // Q-2 (LF9.T4, D121): quota-wait v1 now, else again at before_agent_start and at each view
    if (quotaOn) return;
    quotaOn = true;
    pi.on("before_agent_start", (_e, ctx) => {
      if (profile.current() !== "local-first" || isChild(ctx) || quota.detect()) return;
      warnOnce(ctx, "quota-wait:task-router", quotaWaitNotice(quota.found(), settings.localFirst.quotaFallback)); // one per process
    });
    pi.on("session_shutdown", () => quota.close());
    pi.on("after_provider_response", (e, ctx) => {
      const provider = ctx?.model?.provider;
      if (typeof provider === "string" && e?.headers && typeof e.headers === "object" && !isChild(ctx)) quota.read("main", provider, e.headers);
    });
  };
  installEffortGuard(pi, settings.maxBurstTurns);
  installFreshOnCold(pi, { settings, api, now: nowMs });
  // The router is a main-session extension; the child check keeps the nudge out of a child that loads it anyway.
  const isChild = (ctx: any): boolean => {
    const sid = ctx?.sessionManager?.getSessionId?.() ?? sessionId;
    return !!sid && (api()?.list() ?? []).some((a) => a.sessionId === sid && a.name !== "main");
  };
  // review lf56 m5: the node and split lines carry the main session's id, as the gate's lines do (owner's decision PA Q1)
  const nodeLog = {
    node: (i: Parameters<typeof log.node>[0]) => log.node({ ...i, sessionId: i.sessionId ?? sessionId }),
    split: (i: Parameters<typeof log.split>[0]) => log.split({ ...i, sessionId: i.sessionId ?? sessionId }),
    contact: (i: Parameters<typeof log.contact>[0], unit?: readonly string[]) => log.contact({ ...i, sessionId: i.sessionId ?? sessionId }, unit),
    ladder: (i: Parameters<typeof log.ladder>[0], unit?: readonly string[]) => log.ladder({ ...i, sessionId: i.sessionId ?? sessionId }, unit),
    mqueue: (i: Parameters<typeof log.mqueue>[0]) => log.mqueue({ ...i, sessionId: i.sessionId ?? sessionId }),
  };
  // CON-2 (LF8.T2): the node's contact counters, a view over the tree and the node log
  const contacts = createContacts(tree, nodeLog);
  // rv-lf8 M4: a package child an earlier instance of this process placed (the actor restored it at a reload, listing its policy
  // meta): its node, else undefined; the router's own tickets (a hand-off carries `node` too) are none.
  const listedSafe = () => { try { return api()?.list() ?? []; } catch { return []; } };
  function restoredPackage(name: string): string | undefined {
    if (pd.children.has(name) || tickets.owner(name)) return undefined;
    const m = listedSafe().find((x) => x.name === name)?.policyMeta as { node?: unknown; role?: unknown } | undefined;
    return typeof m?.node === "string" && m.role === undefined ? m.node : undefined;
  }
  // D116 (review rv-lf8 M2; TREE-6): a t2 package card goes to the cloud as one open-ended contact, `worker`, counted when the
  // policy accepts its spawn: the routed member, the class of its card's files by the settings' policy (never inert), `done`.
  function workerContact(name: string, node: string, model: string): void {
    const c = pd.children.get(name);
    if (!c) return;
    try {
      const cls = policyClass(settings, strategy, c.card.files.map((path) => ({ path, added: 0, deleted: 0 })));
      contacts.record({ node, kind: "worker", shape: "open", member: c.member, model, class: cls === "inert" ? "standard" : cls,
        tier: strategy.sessionTier(armMap()), round: 1, durationMs: 0, outcome: "done" });
    } catch { /* the counter is an instrument: it never fails a spawn */ }
  }
  // LD3 (design §2.4): a local session replaces the nudge with hints; its steer messages would interrupt a local main mid-task, and a
  // local-first main coordinates (S41) rather than writing task cards (RET-1 f).
  installNudge(pi, { settings, isChild, enabled: () => active && !localSession() });
  // Hints (design §3.1, plan S12): in a local session, or anywhere with hints "on"; the status line names the last hint (plan Q5).
  // The overseer (design §3.2) lives here too: its spawn line comes from `onEvent` (D26), its events from its own subscription.
  const lm = installLocal(pi, { settings, log, isChild, sessionId: () => sessionId, hash: deps.hash, detect: deps.detect, git: deps.git, onTrip: (t) => { hint = t; render(); },
    api, tickets, hex, now: nowMs, sleep: pd.sleep, onBudget: render, force: force.port, run: deps.run, policyOn: () => off.length > 0,
    placed: (n) => placed.has(n), local: () => profile.current() !== "cloud-first", childCalls: (n) => childTrips.calls(n),
    packageChildren: (node) => [...[...pd.children].filter(([, c]) => c.card.package === node).map(([name, c]) => ({ name, card: c.card })),
      ...listedSafe().filter((x) => restoredPackage(x.name) === node).map((x) => ({ name: x.name }))], waiting, queued: holds.queued, slotTimedOut: holds.timedOut, contactGate, episodes: quota,
    // LF12.T10 (PRO-9 b, D81): the work tree needs no `localFirst.experimental`; every session has one (RET-1 a: no legacy local mode)
    nodes: { tree, localFirst: () => profile.current() === "local-first", caps: (node) => strategy.treeCaps(nodeArms(node)),
      strategy, arms: nodeArms, units: (node) => armsToMap(unitLines(node)), log: nodeLog, mqueue,
      // LF14.T1: E3's unit is the review: the session's id, the node and the reviewed commit (the same node's same commit keeps its draw)
      reviewArms: (unit) => armsToMap(arms.armsFor("review", `${sessionId ?? ""}:${unit}`)),
      // LF18.T1: E11's unit is the ladder entry: the session's id, the node and the steps it had taken when the entry came
      ladderArms: (unit) => armsToMap(arms.armsFor("ladder", `${sessionId ?? ""}:${unit}`)),
      // LF18.T4: E16's unit is the request: the session's id and the request's root node
      requestArms: (root) => armsToMap(arms.armsFor("request", `${sessionId ?? ""}:${root}`)),
      // rv-lf18 m5: E17's shadow share is frozen with E17 in the snapshot
      shadowShare: arms.e17ShadowShare,
      // LF12.T1 (LOC-2): E12, E13 are drawn per package child, from the session's snapshot, at its node's start
      childArms } });
  // PRO-7 (S34a): a local session registers the local tools and hooks it lacks (a cloud-first default: at its first switch to
  // local-first); the tools whose component the profile turns off leave the active set (pi cannot unregister a tool) and come
  // back with it. Nothing changes while the set stays.
  let idle: string[] = [];
  const attachMainHold = mainHold(pi, holds, { on: (ctx) => profile.current() === "local-first" && !isChild(ctx),
    queued: localQueued, boundMs: () => lqs.mainHoldSec * 1000 });
  const ensureLocalTools = (): void => {
    lm.retool(); // r081: start_branch's schema is the profile's
    if (localSession()) lm.attach();
    if (profile.current() === "local-first") { attachMainHold(); attachQuota(); } // LOC-6 b (LF10.T5); Q-1 b (LF9.T3)
    const ts = lm.tools(), out = ts.filter((t) => !t.on).map((t) => t.name);
    if (out.join() === idle.join()) return;
    idle = out;
    try {
      const keep = (pi.getActiveTools?.() ?? []).filter((n) => !out.includes(n));
      pi.setActiveTools?.([...new Set([...keep, ...ts.filter((t) => t.on).map((t) => t.name)])]);
    } catch { /* the active set is best effort */ }
  };
  pi.on("before_agent_start", (e, ctx) => {
    track(ctx);
    skills = e.systemPromptOptions?.skills ?? skills;
    const sections = e.systemPromptOptions?.sections;
    if (!sections) return;
    if (!active) { delete sections.task_cards; return; }
    // The rule is the main session's: a child shares its settings, so `delegation.rule` reads "on" there too.
    // A local main never gets the rule, whatever the settings say; a child that loads the router anyway keeps today's section
    // without the rule (plan D5). PRO-7: the section follows the session's profile (cloud-first: the card section). PRO-8 (S41):
    // a local main coordinates (RET-1 c); its session tier is `standard` while E2 is disabled (SIZE-3);
    // SIZE-9: then the budgets line.
    const p = profile.current(), cloud = p === "cloud-first", child = isChild(ctx);
    const coordinate = (): string => {
      const a = armMap(), tier = strategy.sessionTier(a);
      // rv-lf19 m3: the sentences of the components a local session has on (AC-R3)
      return coordinatorSection(settings, { tier, budget: strategy.tierBudget(tier, "standard"), ...strategy.treeCaps(a) }, budgetLine(tier, strategy, a),
        { worktrees: componentOn(settings, "worktrees", true), mergeGate: componentOn(settings, "mergeGate", true) });
    };
    if (settings.routing) sections.task_cards = cloud || child ? cardSection(settings, cloud && settings.delegation.rule === "on" && !child) : coordinate();
    else delete sections.task_cards;
  });

  // `routing`: the policy's children and attempt state, test-only (E0 v2, MEAS-7, MEAS-13): nothing outside the tests reads it
  return { log, settings, arms, profile, tree, tickets, routing: { children: pd.children, attempts: pd.attempts, shadow: pd.shadow! }, overseer: lm.overseer, budget: lm.budget, branches: lm.branches, approvals: lm.approvals, fixer: lm.fixer, ready: lm.ready, settled: lm.settled, contacts, ladder: lm.ladder, quota, mqueue };
}
