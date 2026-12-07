// The main session's hints (design §3.1.1, §3.1.2, §3.1.4; plan S12): the router records the main session's tool calls, runs
// the pure detectors after every result and turn, and appends the fixed hint texts to the tool result of the call that
// tripped (the pattern of core/fresh.ts). Trips found at `turn_end` wait for the next result (plan D17). Every handler is
// total (AC-H5): `tool_call` never returns a value (pi blocks on a throw), and a failure is reported once and passes the
// result through unchanged.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ApiEvent, ChildTool, SubagentsApiV1 } from "../api.ts";
import type { ForcePort } from "../forceinstall.ts";
import type { createOutcomeLog } from "../log.ts";
import type { Card, RouterSettings } from "../types.ts";
import { BRANCH_TYPE, createBranchStore } from "./branches.ts";
import type { BranchRecord } from "./branches.ts";
import { startBranchTool } from "./branchtool.ts";
import { closeInterrupted, policyClass, setLiveSplit, SPLIT_MESSAGE_TYPE, splitTool, submitSplitTool, topPlanFlow } from "./splittool.ts";
import { contractOf, nodeOf, nodeOfBranch, openIn, openParents } from "./tree.ts";
import type { Node } from "./tree.ts";
import type { NodeDeps, RouterTool } from "./branchtool.ts";
import { createGit, gitRunner } from "./git.ts";
import { type PolicyGit, policyGit } from "./policyfile.ts";
import type { Git, Stat } from "./git.ts";
import { block, createHintEngine, foldText, mainSoftText, uncachedText } from "./hints.ts";
import { byModel } from "../members.ts";
import { contextFold, EMPTY_FOLD } from "./foldhint.ts";
import { awayFromLocal, EMPTY_UNCACHED, uncachedHint } from "./uncachedhint.ts";
import { createChildSizes, createSizeHints, sizeBlock } from "./sizehints.ts";
import type { Delivery } from "./hints.ts";
import { activeSet, componentOn } from "./mode.ts";
import type { Active, LocalComponent } from "./mode.ts";
import { gitGuard } from "./childguards.ts";
import { packageGuard } from "./package.ts";
import { composeGuards, type Guard, type SyncGuard } from "../toolguard.ts";
import { createPlanStore, type PlanStore } from "./plans.ts";
import { planGuard, touches, whitelistGuard } from "./planguard.ts";
import type { PlanPorts } from "./planflow.ts";
import { amendPlanTool, planRequestTool } from "./plantools.ts";
import { inside, refreshAbandoned, refreshFacts, writeGuard } from "./worktree.ts";
import { BUDGET_TYPE, budgetOf, createOverseer } from "./overseer.ts";
import { bypassHint, bypassText, checkBypass, createApprovals, createMainRefs, requestMergeTool } from "./merge.ts";
import type { Bypass } from "./merge.ts";
import { runCheck } from "../gate.ts";
import type { Runner } from "../gate.ts";
import { tmpdir } from "node:os";
import type { FixerPort, LadderEntry } from "./merge.ts";
import { correctedChild, createLadderDrive, handoffStep, LADDER_MESSAGE_TYPE, retryStep, splitStep, steerStep, stopStep } from "./ladderdrive.ts";
import { mqFix } from "./mqfix.ts";
import { FIT_MESSAGE_TYPE, fitCheckRun } from "./fit.ts";
import { isSplitFile } from "./split.ts";
import { correctiveStep } from "./corrective.ts";
import { createContacts } from "./contacts.ts";
import type { ContactGate } from "./contacts.ts";
import type { OverseerDeps } from "./overseer.ts";
import { createBreakers } from "./childtrips.ts";
import { lastReport, spotCheck, spotInput, type SpotUnit } from "./spot.ts";
import { api3Of } from "./api3.ts";
import { STEER_RECORDS, STEER_TYPE, cmdOf, createSteer } from "./steer.ts";
import type { Budget, Tickets } from "./overseer.ts";
import { callKey, callTrips, changed, checkPassed, contextSoft, contextStall, errSig, normOf, overSize, push, riskGlobsOf, sizeBudget } from "./tripwires.ts";
import type { CallRecord, Trip } from "./tripwires.ts";

type Pi = {
  on(name: string, handler: (e: any, ctx: any) => unknown): void; appendEntry?(customType: string, data: unknown): void;
  sendMessage?(message: { customType: string; content: string; display: boolean }, options?: { deliverAs?: "steer"; triggerTurn?: boolean }): void;
  registerTool?(tool: RouterTool): void;
};
export type LocalDeps = {
  settings: RouterSettings; log: Pick<ReturnType<typeof createOutcomeLog>, "hint" | "review" | "merge" | "gatebypass" | "plan" | "crossing">; isChild(ctx: any): boolean; sessionId(): string | undefined;
  /** The overseer's ports (plan S20): the actor API, the shell's tickets, random hex, the clock and its poll sleep. */
  api(): SubagentsApiV1 | undefined; tickets: Tickets; hex(bytes: number): string; now(): number; sleep(ms: number): Promise<void>;
  /** The router's spawn policy is registered (review F1). */
  policyOn(): boolean;
  /** This process's spawn policy accepted a spawn of `name` (a routed or forced child, a ticket); absent: none is restored (L8). */
  placed?(name: string): boolean;
  /** The force override: the fixer runs under it (D47). */
  force?: ForcePort;
  /** The merge checks' runner (default: runCheck); a test seam. */
  run?: Runner;
  /** The git port (default: the real one); a test seam. */
  git?: Git;
  /** The policy file's reader (default: over the real git runner); a test seam (LF6.T8). */
  policyGit?: PolicyGit;
  /** After every budget change and rebuild (the status line, design §2.5). */
  onBudget?(): void;
  /** A file's hash; undefined when it cannot be read (§3.1.4). Default: sha256 of its bytes. */
  hash?(abs: string): string | undefined;
  /** The call detectors (a test seam, AC-H5). */
  detect?: typeof callTrips;
  /** The status suffix (plan Q5): the trip of the last hint, undefined at the next progress. */
  onTrip?(trip: Trip | undefined): void;
  /** The session is local (PRO-7): its profile is not cloud-first (RET-1 f: never the settings' `mode`); the components' "auto"
   *  follows it. Default: no. */
  local?(): boolean;
  /** The work tree's ports (local-first, TREE-1): the shell gives them to every session (LF12.T10, RET-1 a). */
  nodes?: NodeDeps;
  /** The calls of a routed child its guard saw (the shell's child tripwires); default 0. */
  childCalls?(child: string): number;
  /** CON-4 (LF8.T8): the routed children working on package node `node` now, with their cards (the ladder's steps replace them). */
  packageChildren?(node: string): { name: string; card?: Card }[];
  /** Q-3 (LF9.T5): the routed child `child` has an active quota wait; default never. */
  waiting?(child: string): boolean;
  /** rv-lf18 M1 (REV-6): the overseer child `child` has a request waiting in the local queue; default never. */
  queued?(child: string): boolean;
  /** rv-lf18m minor 1: a request of the overseer child `child` left the local queue by the hook timeout; default never. */
  slotTimedOut?(child: string): boolean;
  /** Q-4 b (LF9.T7): the quota fallback at the overseer's cloud contacts; absent: none. */
  contactGate?: ContactGate;
  /** REV-9 b (LF9.T8): quota-wait's waits for the overseer's wait-outs; absent: none. */
  episodes?: OverseerDeps["episodes"];
};

const WRITERS = new Set(["edit", "write"]);
export const fileHash = (abs: string): string | undefined => {
  try { return createHash("sha256").update(readFileSync(abs)).digest("hex"); } catch { return undefined; }
};
/** A call a tool made through `ctx.executeTool` (pi docs/extensions.md): its result reaches only the calling tool, so it is
 *  neither recorded nor annotated, and it consumes nothing queued (L3 follow-up). */
const nested = (e: any): boolean => typeof e?.parentToolCallId === "string";
const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n") : "";

/** The overseer and its budget (design §3.2, D30), the branches and `start_branch` (§3.3); `start` rebuilds the budget and the
 *  branches from the session branch (the shell's session_start). The hints are a no-op unless on (`hints.enabled`: "on", or "auto"
 *  in a local session); `start_branch` is registered when worktrees are on. */
export function installLocal(pi: Pi, d: LocalDeps) {
  const local = (): boolean => d.local?.() ?? false;
  /** The components on in the session's profile now (PRO-7). */
  const act = (): Active => activeSet(d.settings, local());
  /** PRO-6 (review m1): the merge gate is on in the profile now, or an open local-first node keeps it (request_merge and the git
   *  guard alike). */
  const gateOn = (): boolean => act().mergeGate || (!!d.nodes && openIn(d.nodes.tree.tree(), "local-first"));
  const budget: Budget = { opusUsed: 0, steerUsed: 0 };
  /** The main session's cwd, the main checkout (LD14; L6 may take L5's repository root instead). */
  let base: string | undefined;
  /** LF6.T7 (owner's decision PA Q1): the review, merge, plan and gatebypass lines carry the main session's id (absent when
   *  unknown); the crossing lines too (review lf56 m5). */
  const sid = <T extends { sessionId?: string }>(i: T): T => ({ ...i, sessionId: i.sessionId ?? d.sessionId() });
  const gateLog = {
    review: (i: Parameters<LocalDeps["log"]["review"]>[0], arms?: readonly string[]) => d.log.review(sid(i), arms),
    merge: (i: Parameters<LocalDeps["log"]["merge"]>[0]) => d.log.merge(sid(i)),
    plan: (i: Parameters<LocalDeps["log"]["plan"]>[0]) => d.log.plan(sid(i)),
    gatebypass: (i: Parameters<LocalDeps["log"]["gatebypass"]>[0]) => d.log.gatebypass(sid(i)),
  };
  const overseer = createOverseer({
    api: d.api, settings: d.settings, tickets: d.tickets, hex: d.hex, now: d.now, sleep: d.sleep, budget, log: gateLog,
    policyOn: d.policyOn, force: d.force, warn: (text) => console.warn(text), base: () => base ?? process.cwd(),
    capped: () => !local(), // CON-11 (RET-1 d): a local session has no session cap; a cloud-first one with a component on keeps it
    append: (type, data) => { pi.appendEntry?.(type, data); if (type === BUDGET_TYPE) d.onBudget?.(); },
    ...(d.contactGate && { gate: d.contactGate }),
    ...(d.episodes && { episodes: d.episodes }),
    ...(d.waiting && { waiting: d.waiting }),
    ...(d.queued && { queued: d.queued }),
    ...(d.slotTimedOut && { slotTimedOut: d.slotTimedOut }),
  });
  // CON-12 (LF8.T4b): the plan-review contact's ports, for the main's split and a child's submit_split
  const planReview = { overseer, now: d.now, base: () => base ?? process.cwd() };
  const runner = gitRunner(), git = d.git ?? createGit(runner);
  // CON-4 (LF8.T8): the ladder driver of the nodes; its steps' actions on the package child (LF8.T9–T12 add theirs)
  const pkg = d.nodes && { api: d.api, children: (node: string) => d.packageChildren?.(node) ?? [], caps: d.nodes.caps, hex: d.hex, tree: d.nodes.tree };
  const nodes = d.nodes;
  // CON-6 (LF8.T10): the corrective contact, then a fresh child with its revised card
  const contacts = nodes && createContacts(nodes.tree, nodes.log);
  const corrective = nodes && pkg && contacts && correctiveStep({ overseer, contacts, tree: nodes.tree, settings: d.settings, git,
    classify: (files) => policyClass(d.settings, nodes.strategy, files), tier: () => nodes.strategy.sessionTier(nodes.arms()),
    budget: () => { const tier = nodes.strategy.sessionTier(nodes.arms()); return { lines: nodes.strategy.tierBudget(tier, "standard"), tier }; },
    cwd: () => base ?? process.cwd(), now: d.now, spawn: correctedChild(pkg) });
  // CON-10 (LF18.T1): E11 = steer: an Opus steer in place of the corrective and the hand-off
  const steerAction = nodes && pkg && contacts && steerStep({ pkg, overseer, contacts, settings: d.settings, git, classify: (files) => policyClass(d.settings, nodes.strategy, files),
    tier: () => nodes.strategy.sessionTier(nodes.arms()), cwd: () => base ?? process.cwd(), now: d.now });
  // CON-4 (LF8.T11): the hand-off, today's fixer ticket one tier up, under the worktree's git guard and the package's remote rule
  const handoff = nodes && pkg && contacts && handoffStep({ pkg, fixer: (x) => overseer.fixer(x), contacts, settings: d.settings, git, now: d.now,
    classify: (files) => policyClass(d.settings, nodes.strategy, files), tier: () => nodes.strategy.sessionTier(nodes.arms()),
    guard: (wt): Guard | undefined => composeGuards(packageGuard, handle.childGuard(wt)) });
  // CON-7 (LF8.T12): stop: the node blocked, one message to the main
  const stop = nodes && pkg && stopStep({ pkg, tree: nodes.tree, log: nodes.log, tier: () => nodes.strategy.sessionTier(nodes.arms()),
    tell: (content) => pi.sendMessage?.({ customType: LADDER_MESSAGE_TYPE, content, display: true }, { triggerTurn: true }) });
  const ladder = nodes && pkg && createLadderDrive({ tree: nodes.tree, strategy: nodes.strategy, arms: nodes.arms, ladderArms: nodes.ladderArms, log: nodes.log,
    quotaWait: (node) => !!d.waiting && (d.packageChildren?.(node) ?? []).some((c) => d.waiting!(c.name)), actions: { "retry-xhigh": retryStep(pkg), split: splitStep(pkg), ...(corrective && { corrective }), ...(handoff && { handoff }), ...(steerAction && { steer: steerAction }),
      ...(stop && { stop }) } });
  // CON-5 (LF8.T7): the package children's breakers (API 3 events, the gate's red runs) enter the ladder
  // LF12.T8's child half: the uncached breaker is E14b's value (the session's arms), as the main's hint
  const breakers = ladder && nodes && createBreakers({ strategy: nodes.strategy, level: () => api3Of(d.api()).level,
    limits: () => ({ ...d.settings.localFirst.breakers, uncached: nodes.strategy.context(nodes.arms()).uncached }),
    log: { hint: (taskId, trip, stage, n) => d.log.hint(taskId, trip, stage, n, d.sessionId()) }, enter: (x) => ladder.enter(x), waiting: d.waiting });
  // CON-8 (LF8.T16): spot-checks run in the background, after a merge or an ungated child's end (`spotting`: those in flight)
  const spotting = new Set<Promise<unknown>>();
  const spotPorts = nodes && contacts && { overseer, contacts, shares: () => ({ ...d.settings.localFirst, e17ShadowShare: nodes.shadowShare?.() ?? d.settings.localFirst.e17ShadowShare }), now: d.now };
  const spot = spotPorts && ((u: SpotUnit): void => {
    const run = spotCheck(spotPorts, u).catch(() => undefined);
    spotting.add(run);
    void run.finally(() => spotting.delete(run));
  });
  /** CLS-2 (LF6.T7 obligation 4): the policy file's reader, over the runner `createGit` is built on. */
  const policy = d.policyGit ?? policyGit(runner);
  const branches = createBranchStore((type, data) => pi.appendEntry?.(type, data));
  // TREE-9 (LF11.T9, D126): the advisory fit check of a node whose split's last child merged, in the background (with the spot-checks)
  const fit = nodes && contacts && ((ports) => (node: string): void => {
    const run = fitCheckRun(ports, node).catch(() => undefined);
    spotting.add(run);
    void run.finally(() => spotting.delete(run));
  })({ overseer, contacts, tree: nodes.tree, git, strategy: nodes.strategy, arms: nodes.arms, now: d.now,
    classify: (files: Stat) => policyClass(d.settings, nodes.strategy, files), cwd: () => base ?? process.cwd(),
    unit: (n: Node) => contractOf(nodes.tree.tree(), n) ?? branches.all().find((r) => r.branch === n.branch) ?? {},
    skip: (path: string) => isSplitFile(d.settings.plans.dir, path),
    merging: (id: string) => Object.values(nodes.mqueue.snapshot()).some((l) => l.holder === id || l.waiters.includes(id)),
    tell: (content: string) => pi.sendMessage?.({ customType: FIT_MESSAGE_TYPE, content, display: true }, { deliverAs: "steer", triggerTurn: true }) });
  /** Merge approvals (design §3.4.3), rebuilt from the session at `start`. */
  const approvals = createApprovals((type, data) => pi.appendEntry?.(type, data));
  /** The last known main tips (design §3.4.6), rebuilt at `start`; a merge's record reaches them through the merge's append. */
  const refs = createMainRefs((type, data) => pi.appendEntry?.(type, data));
  /** The approved plans (design §3.5), rebuilt at `start`. */
  const plans = createPlanStore((type, data) => pi.appendEntry?.(type, data), gateLog.plan);
  /** Every plan file in every checkout of its repository (the main checkout and the worktrees git lists, plan D39). */
  const planFiles = (): string[] => plans.all().flatMap((r) =>
    [...new Set([r.repo, ...(branches.facts.worktrees.get(r.repo) ?? [])])].map((dir) => join(dir, r.file)));
  const readText = (abs: string): string | undefined => { try { return readFileSync(abs, "utf8"); } catch { return undefined; } };
  /** Bypass checks run off the event, one at a time; the line and the warning come when one finds a move, the hint waits for
   *  the next main tool result (plan D17, as over-size). `mainCtx`: the main session's last ctx, for the warning. */
  let bypassing: Promise<void> = Promise.resolve(), found: Bypass[] = [], mainCtx: any;
  const checkRefs = (): Promise<void> => (bypassing = bypassing.then(async () => {
    const repos = new Set<string>();
    const root = base === undefined ? undefined : await git.root(base);
    if (root !== undefined) repos.add(root);
    for (const r of branches.all()) repos.add(r.repo);
    for (const b of await checkBypass({ git, settings: d.settings, refs }, repos)) {
      gateLog.gatebypass({ branch: b.branch, from: b.from, to: b.to, repo: b.repo });
      try { if (mainCtx?.hasUI && mainCtx.ui?.notify) mainCtx.ui.notify(`task-router: ${bypassText(b)}`, "warning"); } catch { /* the warning is best effort */ }
      found.push(b);
    }
  }).catch(() => undefined));
  /** Review F3: the gate's step 9 (ref move, push, record) takes its turn on the same chain, so no check reads main between the
   *  gate's move and its record. */
  const exclusive = <T>(f: () => Promise<T>): Promise<T> => {
    const p = bypassing.then(f);
    bypassing = p.then(() => undefined, () => undefined);
    return p;
  };
  let ready: Promise<void> = Promise.resolve(), sizing: Promise<void> | undefined, resetFold = (): void => undefined;
  const warn = (text: string): void => {
    try { if (mainCtx?.hasUI && mainCtx.ui?.notify) mainCtx.ui.notify(text, "warning"); else console.warn(text); } catch { /* best effort */ }
  };
  /** Review F4/F5. `stale`: fixers an earlier process spawned (named in the session's branch entries); the actor restores a
   *  persisted agent without its ticket's guard, tools and cwd, so one listed here is killed on sight. `ended`: fixers of this
   *  process whose report or death came before their branch record (the spawn race); they hold no branch. */
  const stale = new Set<string>(), ended = new Set<string>();
  const ours = (name: string): boolean => d.tickets.owner(name)?.role === "fixer";
  const listed = (name: string): boolean => (d.api()?.list() ?? []).some((a) => a.name === name);
  const killStale = (names: readonly unknown[]): void => {
    const xs = names.filter((n): n is string => typeof n === "string" && stale.has(n) && !ours(n) && listed(n));
    if (!xs.length) return;
    void d.api()?.kill?.(xs).catch(() => []);
    warn(`task-router: killed the restored fixer ${xs.join(", ")}: a restored agent runs without the router's git guard`);
  };
  /** L8 (open from the L6 fixes): the actor restores a persisted routed child without the policy's tool guard and cwd. In local
   *  mode, with routing and this process's policy on, an agent the policy did not place is killed with a warning: listed at session
   *  start (not at a reload, whose live children kept their guards) or announced by its spawn event (the actor restores after this
   *  session_start). Never in a child session that loads the router: its copy cannot register a policy while main's is (the actor takes
   *  one), so `policyOn()` is false there; `isChild` is the second guard and holds only once the child is listed (spot-check F4). A
   *  restored fixer is review F4's (`stale`). Branches and worktrees stay. */
  const reaping = (): boolean => local() && d.settings.routing && d.placed !== undefined && d.policyOn() && !d.isChild(mainCtx);
  const killRestored = (names: readonly string[]): void => {
    const xs = names.filter((n) => n !== "main" && !d.placed?.(n) && !stale.has(n));
    if (!xs.length) return;
    void d.api()?.kill?.(xs).catch(() => []);
    warn(restoredText(xs));
  };
  /** A branch whose fixer this process did not spawn, or whose fixer is gone, is active again (review F5). */
  const fixerGone = (name: string | undefined): boolean => name === undefined || !ours(name) || ended.has(name) || !listed(name);
  /** TREE-13: a package child's split deps; `tell` wakes the main (a steer). */
  const splitDeps = (nodes: NodeDeps) => ({ git, branches, settings: d.settings, nodes, crossing, review: planReview, session: d.sessionId,
    tell: (content: string, wake = true) => pi.sendMessage?.({ customType: SPLIT_MESSAGE_TYPE, content, display: true }, { deliverAs: "steer", triggerTurn: wake }) });
  const handle = {
    overseer, budget, branches, approvals, plans, ladder,
    start(ctx: any): void {
      if (typeof ctx?.cwd === "string") base = ctx.cwd;
      mainCtx = ctx;
      // review LF4 m9: this instance applies the splits of the package children spawned before a reload
      const sid = d.sessionId(), nodes = d.nodes;
      if (sid !== undefined && nodes) setLiveSplit(sid, () => splitDeps(nodes));
      // rv-lf8 M1: a plan review the restored tree still waits for was interrupted (a quit, a crash, a reload): closed, the plan stands
      if (sid !== undefined && nodes && !d.isChild(ctx)) closeInterrupted(splitDeps(nodes));
      let branch: unknown;
      try { branch = ctx?.sessionManager?.getBranch?.(); } catch { branch = undefined; }
      const entries = Array.isArray(branch) ? branch : [];
      Object.assign(budget, budgetOf(entries));
      branches.rebuild(entries);
      approvals.rebuild(entries);
      refs.rebuild(entries);
      // Review F4/F5: fixers of an earlier process are killed when listed (now, or when the actor announces its restore), and
      // their branches are active again.
      for (const e of entries) {
        const x = e as { customType?: unknown; data?: { fixer?: unknown } } | null;
        if (x?.customType === BRANCH_TYPE && typeof x.data?.fixer === "string" && !ours(x.data.fixer)) stale.add(x.data.fixer);
      }
      for (const r of branches.all()) {
        if (r.state !== "fixer" || !fixerGone(r.fixer)) continue;
        const { fixer: _gone, ...rest } = r;
        branches.update({ ...rest, state: "active" });
        warn(`task-router: the fixer ${r.fixer ?? ""} of ${r.branch} did not survive the restart; the branch is active again`);
      }
      try { killStale((d.api()?.list() ?? []).map((a) => a.name)); } catch { /* best effort */ }
      plans.rebuild(entries);
      resetFold(); // LOC-5 c: the baseline of a package boundary is the tree as restored
      // Off the event: branches whose worktree disappeared are abandoned (§3.3.4), then the guards' cached facts are refreshed for
      // every repository the session knows (plan D39). `start_branch` waits for it.
      const deps = { git, store: branches, settings: d.settings };
      ready = (async () => {
        await refreshAbandoned(deps);
        for (const repo of new Set([...branches.all(), ...plans.all()].map((r) => r.repo))) await refreshFacts(deps, repo);
      })().catch(() => undefined);
      // Review F2: the main tips' baseline is read now (a repository without a record is recorded silently), so a move in the
      // session's first bash call is a bypass.
      if (act().mergeGate) void checkRefs();
    },
    /** After `start` and the policy's registration (the shell's session_start): the routed children the actor restored before
     *  this session_start are killed (L8, `killRestored`); `reason`: the event's, nothing at a reload. Total. */
    restored(reason: unknown): void {
      try { if (reason !== "reload" && reaping()) killRestored((d.api()?.list() ?? []).map((a) => a.name)); } catch { /* best effort */ }
    },
    /** Resolves when the work `start` began has finished (a test seam, and what `start_branch` awaits). */
    ready: (): Promise<void> => ready,
    /** Resolves when no diff read is running or waiting (a test seam). */
    settled: async (): Promise<void> => { while (sizing) await sizing; await childSizes?.settled(); await ready; await bypassing; },
    /** SIZE-5 child (D68): a turn of the package child `child` of `node` measures the node while the hints are on. Total. */
    /** CON-5 (LF8.T7): an API event of a routed package child (its node `node`) feeds its breakers; a kill forgets the child. */
    packageEvent(e: ApiEvent, node: string): void {
      if (e.type === "kill") breakers?.forget(e.name);
      else void breakers?.observe(e, node).catch(() => undefined);
    },
    /** CON-8 (ii), D90 (LF8.T16): an ungated child of a local-first session ended; its last report to the main (as the main's
     *  session holds it, X44) is a spot unit; a child that never reported is not. Total. */
    ungatedEnded(name: string, x: { kind: string; cwd: string; brief: string; session?: string }): void {
      try {
        if (!spot || !nodes?.localFirst()) return;
        const report = lastReport(mainCtx?.sessionManager?.getBranch?.() ?? [], name);
        if (report === undefined) return;
        // rv-lf8 M3: one draw per child (its session; else the main's id and its name), never per name: names recur across sessions
        spot({ sample: "ungated", unit: x.session ?? `${d.sessionId() ?? ""}:${name}`, of: name, cwd: isAbsolute(x.cwd) ? x.cwd : base ?? process.cwd(),
          input: async () => spotInput.ungated(name, x.kind, x.brief, report) });
      } catch { /* the spot-check is an instrument: it never fails the event */ }
    },
    /** The spot-checks in flight (a test seam). */
    spots: async (): Promise<void> => { while (spotting.size) await Promise.all([...spotting]); },
    packageTurn(child: string, node: string): void { if (on("hints")) childSizes?.turn(child, node); },
    /** The git guard for a session in `cwd` (design §3.4.5) while the merge gate is on, else undefined: a routed child's. */
    /** Spawns the fixer (design §3.4.4). */
    fixer: ((x) => overseer.fixer({ ...x, toolGuard: handle.childGuard(x.worktree) })) as FixerPort,
    /** The fixer's report (a route fixer→main) or its death (kill, error) gives the branch back (design §3.4.4); the router kills
     *  a fixer that reported (D46). Total. */
    onEvent(e: ApiEvent): void {
      try {
        if (e.type === "pause" || e.type === "resume") killStale(e.names);
        if (e.type === "spawn" || e.type === "turn") killStale([e.name]);
        if (e.type === "spawn" && reaping()) killRestored([e.name]);
        if (e.type === "kill") childSizes?.forget(e.name);
        if (e.type === "turn" && act().mergeGate) { void checkRefs(); return; }
        const name = e.type === "route" ? (e.to === "main" ? e.from : undefined) : e.type === "kill" || e.type === "error" ? e.name : undefined;
        if (name === undefined) return;
        const fixer = ours(name);
        const rec = branches.all().find((r) => r.state === "fixer" && r.fixer === name);
        if (!rec) {
          // The spawn race (review F5): its report or death came before its branch record. Its ticket stays known, so the spawn
          // still resolving counts it as routed; `ended` keeps it from holding the branch.
          if (fixer) { ended.add(name); if (e.type === "route") void d.api()?.kill?.([name]).catch(() => []); }
          return;
        }
        if (fixer) d.tickets.forget(name); // done with the branch: its later kill event finds no record and no ticket
        const { fixer: _gone, ...rest } = rec;
        branches.update({ ...rest, state: "active" }); // review F8: the report does not make it the active branch
        if (e.type === "route") void d.api()?.kill?.([name]).catch(() => []);
      } catch { /* an event handler never throws */ }
    },
    // TREE-7 f: the open parents' branches are protected as the main branches are, read at each call (a child's guard too)
    gitGuard: (cwd: string): Guard | undefined => (gateOn()
      ? (tool, input) => gitGuard([...d.settings.mergeGate.mainBranches, ...(d.nodes ? openParents(d.nodes.tree.tree()) : [])],
        (dir) => git.branchOf(dir), cwd)(tool, input)
      : undefined),
    /** The plan guard for a session in `cwd` (design §3.5.6) while plans are active, else undefined. */
    planGuard: (cwd: string): SyncGuard | undefined =>
      act().plans ? (tool, input) => planGuard({ tool, input, cwd, files: planFiles(), read: readText }) : undefined,
    /** The whitelist guard for a session in `cwd` (design §3.5.5, AC-P7) while plans are active, else undefined. */
    whitelistGuard: (cwd: string): SyncGuard | undefined => act().plans
      ? (tool, input) => whitelistGuard({ tool, input, cwd, branches: branches.all(), planFile: (slug) => plans.get(slug)?.file,
        open: (slug, task) => plans.open(slug, "non-whitelisted", task) })
      : undefined,
    /** A routed child's (and the fixer's) local guards in order: git, then the plan and whitelist guards. */
    childGuard: (cwd: string): Guard | undefined => composeGuards(handle.gitGuard(cwd), handle.planGuard(cwd), handle.whitelistGuard(cwd)),
    /** PRO-7: registers the tools and hooks of the components on now that are not yet (the shell, in a local-first session). */
    attach: (): void => attach(),
    retool: (): void => retool(),
    /** TREE-13: a package child's `submit_split` for its node; it tells the main (a steer that wakes an idle main). */
    submitSplit: (node: string): ChildTool | undefined => d.nodes && submitSplitTool(splitDeps(d.nodes), node, d.sessionId()),
    /** The tools registered so far, each with whether its component is on in the session's profile now (PRO-7). */
    tools: (): { name: string; on: boolean }[] => owned.map((t) => ({ name: t.name, on: t.live() })),
  };
  const s = d.settings, h = s.hints;
  /** PRO-7: each hook of a component runs only while the component is on in the session's profile. */
  const on = (c: LocalComponent): boolean => componentOn(s, c, local());
  const gated = (live: () => boolean) => (name: string, f: (e: any, ctx: any) => unknown): void => pi.on(name, (e, ctx) => (live() ? f(e, ctx) : undefined));
  const owned: { name: string; live(): boolean }[] = [];
  const register = (tool: RouterTool, live: () => boolean): void => { pi.registerTool?.(tool); owned.push({ name: tool.name, live }); };
  const appendRef = (type: string, data: unknown): void => { pi.appendEntry?.(type, data); refs.observe(type, data); };
  const redTmp = (): string => join(tmpdir(), `task-router-red-${d.hex(6)}`);
  /** r081: `start_branch` with the schema of the profile now; `startLocal` is the profile it was built for (undefined: not registered). */
  let startLocal: boolean | undefined;
  const buildStart = (): RouterTool => {
    startLocal = d.nodes?.localFirst() === true;
    return startBranchTool({ git, store: branches, settings: s, get plans() { return planned().plans; } }, () => ready,
      () => act().mergeGate ? checkRefs() : Promise.resolve(), d.nodes);
  };
  const planned = (): { plans?: PlanStore } => act().plans ? { plans } : {};
  /** r081: a switch of profile builds `start_branch` again when its schema differs (pi refreshes a re-registered tool at once); only
   *  while its component is on (a registration would activate it). */
  const retool = (): void => { if (startLocal !== undefined && act().worktrees && startLocal !== (d.nodes?.localFirst() === true)) pi.registerTool?.(buildStart()); };
  /** The tools of the components `x` (design §3.3–§3.5); each reads the session's active set when called. */
  const registerTools = (x: Active): void => {
    // The plan store goes to start_branch and request_merge only while plans are active (design §3.3.2, §3.4.2); read at each call,
    // since a switch to local-first turns plans (and the gate) on after the tool was registered (PRO-7).
    // Review F2: a repository start_branch registers gets its baseline before the tool returns.
    if (x.worktrees) register(buildStart(), () => act().worktrees);
    // split (local-first spec §2.3, S34a): with the work tree, live while the session is local-first
    const nodes = d.nodes;
    if (x.worktrees && nodes) register(splitTool({ git, branches, settings: s, nodes, crossing, review: planReview, session: d.sessionId }, () => ready), () => act().worktrees && nodes.localFirst());
    // request_merge (design §3.4.1) while the merge gate is active; one set of ports per call, with its AbortSignal (D49).
    // PRO-6: a node merges under the profile it started in, so an open local-first node keeps request_merge and its gate after
    // a switch to cloud-first
    if (x.mergeGate) {
      // review m5: the node of the branch the call merges (given, else the active one), not the active branch's
      const lfNode = (i: { branch?: string }): boolean => !!d.nodes && nodeOfBranch(d.nodes.tree.tree(),
        (typeof i.branch === "string" && i.branch !== "" ? i.branch.replace(/^refs\/heads\//, "") : branches.active()?.branch) ?? "")?.profile === "local-first";
      const gated = (i: { branch?: string }): { plans?: PlanStore } => (lfNode(i) ? activeSet(s, true) : act()).plans ? { plans } : {};
      register(requestMergeTool((signal, input) => ({ git, run: d.run ?? runCheck, overseer, branches, approvals, settings: s,
        append: appendRef, tmp: redTmp, fixer: handle.fixer, log: gateLog.merge, policy, ...gated(input),
        exclusive, fixerGone, now: d.now, local, ...(d.nodes && { nodes: d.nodes }), ...(ladder && { ladder: (x: LadderEntry) => ladder.enter(x) }),
        ...(breakers && { verify: breakers.verify }), ...(spot && { spot }),
        ...(pkg && { mqfix: mqFix(pkg) }), // MQ-3 (LF11.T6)
        ...(fit && { fit }), // TREE-9 (LF11.T9)
        ...(signal && { signal }) }), () => ready), gateOn);
    }
    // plan_request and amend_plan (design §3.5.2, §3.5.4) while plans are active (D40); submit_plan is the plan author's child tool.
    if (x.plans) {
      const planPorts = (signal: AbortSignal | undefined): PlanPorts => ({ git, run: d.run ?? runCheck, overseer, branches, plans, settings: s,
        append: appendRef, tmp: redTmp, log: gateLog.plan, exclusive, ...(signal && { signal }) });
      register(planRequestTool(planPorts, () => ready, nodes && topPlanFlow({ git, branches, settings: s, nodes, crossing, review: planReview, session: d.sessionId })), () => act().plans);
      register(amendPlanTool(planPorts, () => ready), () => act().plans);
    }
  };
  // The main-checkout write guard (design §3.3.3). It blocks on purpose, so it is total itself: pi treats a throwing handler as a
  // block. Registered after the hint recorder's `tool_call` handler, so that call is recorded first.
  const guardWrites = (): void => {
    let blocked = 0;
    gated(() => on("worktrees"))("tool_call", (e, ctx) => {
      try {
        if (d.isChild(ctx)) return undefined;
        const tool = String(e?.toolName), active = branches.active();
        const reason = writeGuard({ tool, input: e?.input, cwd: ctx?.cwd ?? process.cwd(), active,
          mainCheckout: active && branches.facts.mainCheckout.get(active.repo), worktrees: (active && branches.facts.worktrees.get(active.repo)) ?? [],
          fixerDirs: branches.all().filter((r) => r.state === "fixer").map((r) => r.worktree) });
        if (reason === undefined) {
          if (WRITERS.has(tool)) blocked = 0; // the count is of blocks since the last write that passed
          return undefined;
        }
        d.log.hint("main", "outside-worktree", "hint", ++blocked, d.sessionId());
        return { block: true, reason };
      } catch { return undefined; }
    });
  };
  // The main session's git guard (design §3.4.5): `bash` and `powershell` calls that write a main branch are blocked. It fails
  // closed for git only (LD8): a handler that throws on a command with a git token blocks it.
  const guardMain = (): void => {
    const verdict = (why: string | undefined) => (why === undefined ? undefined : { block: true, reason: why });
    gated(gateOn)("tool_call", (e, ctx) => {
      let child = false;
      try { child = d.isChild(ctx); } catch { /* the main session's */ }
      if (child) return undefined;
      const r = handle.gitGuard(ctx?.cwd ?? process.cwd())!(String(e?.toolName), e?.input);
      return r instanceof Promise ? r.then(verdict) : verdict(r);
    });
  };
  // The main session's plan and whitelist guards (design §3.5.6, §3.5.5; AC-P5, AC-P7). Total, as the write guard. The same
  // handler marks a turn that worked in the active plan-bound worktree (D54); its turn_end counts it toward plans.taskTurns, and
  // the count past it opens over-budget (§3.5.5). The counts live for the session. Review L7 F8: once the trigger a count opened
  // is closed (an amendment answered it), that branch counts afresh.
  const guardPlans = (): void => {
    const live = (): boolean => act().plans;
    const turns = new Map<string, { n: number; trigger?: string }>();
    let touched: BranchRecord | undefined;
    gated(live)("tool_call", (e, ctx) => {
      try {
        if (d.isChild(ctx)) return undefined;
        const cwd = ctx?.cwd ?? process.cwd(), tool = String(e?.toolName), a = branches.active();
        if (a?.plan && !nested(e) && touches(e?.input, cwd, a.worktree)) touched = a;
        const why = handle.planGuard(cwd)!(tool, e?.input) ?? handle.whitelistGuard(cwd)!(tool, e?.input);
        return why === undefined ? undefined : { block: true, reason: why };
      } catch { return undefined; }
    });
    gated(live)("turn_end", (_e, ctx) => {
      try {
        if (d.isChild(ctx)) return;
        const t = touched;
        touched = undefined;
        if (!t?.plan) return;
        const key = `${t.repo}\0${t.branch}`, was = turns.get(key);
        const c: { n: number; trigger?: string } = was?.trigger !== undefined && !plans.openTriggers(t.plan.slug).some((x) => x.id === was.trigger) ? { n: 0 } : was ?? { n: 0 };
        c.n += 1;
        turns.set(key, c);
        if (c.n > s.plans.taskTurns && c.trigger === undefined) c.trigger = plans.open(t.plan.slug, "over-budget", t.plan.id);
      } catch { /* a count is best effort */ }
    });
  };
  // Bypass detection (design §3.4.6): every main `bash` result starts a read of the refs (a child's turn too, in onEvent); a
  // main tool result delivers the hints found before it. Total: a failure adds nothing.
  const watchMain = (): void => {
    gated(() => act().mergeGate)("tool_result", (e, ctx) => {
      try {
        if (d.isChild(ctx) || nested(e)) return undefined;
        mainCtx = ctx;
        const out = found;
        found = [];
        if (String(e?.toolName) === "bash") void checkRefs();
        if (!out.length) return undefined;
        return { content: [...(Array.isArray(e.content) ? e.content : []), ...out.map((b) => ({ type: "text", text: bypassHint(b) }))] };
      } catch { return undefined; }
    });
  };
  // The hint engine (design §3.1): its state is built here; `attach` registers its hooks while the component is on.
  // A persistent trip runs a steer overseer instead of the escalation block while one can run (design §3.1.2, AC-H4); in a
  // local session only as the experiment arm E11 = `steer` (CON-10, RET-1 d; the arms the ladder reads).
  const steer = createSteer({ settings: s, overseer, git, allowed: () => !local() || nodes?.arms().E11 === "steer",
    branch: () => { const a = branches.active(); return a && { worktree: a.worktree, base: a.base, goal: a.goal, check: a.check }; },
    send: (content) => pi.sendMessage?.({ customType: STEER_TYPE, content, display: true }, { deliverAs: "steer" }) });
  const hash = d.hash ?? fileHash, detect = d.detect ?? callTrips;
  const engine = createHintEngine(h, s.plans);
  const globs = riskGlobsOf(s), seen = new Set<string>();
  /** The command that proves the active branch (D41; a plan-bound branch carries its task's check the same way). */
  const activeChecks = (): string[] => { const c = branches.active()?.check; return c ? [c] : []; };
  const pending = new Map<string, Omit<CallRecord, "turn">>(); // toolCallId → the call's record so far
  let ring: CallRecord[] = [], queue: Delivery[] = [], sized: string[] = [];
  // SIZE-5 (local-first): the main's active node gets the size stages 80 %/100 % instead of the legacy one-stage monitor
  const stages = d.nodes && createSizeHints({ settings: s, strategy: d.nodes.strategy, arms: d.nodes.arms, now: d.now,
    log: { crossing: (i) => d.log.crossing(sid(i)) } }); // the main session's id (review lf56 m5)
  const tree = d.nodes?.tree;
  /** SIZE-10: a split above `planLines`, at the main's turn and call. */
  const crossing = (n: Node, lines: number, budget: number): void => stages?.plan(n, lines, budget, { turn, call });
  const childSizes = stages && tree && createChildSizes({ hints: stages, git, node: (id) => nodeOf(tree.tree(), id), calls: d.childCalls ?? (() => 0),
    send: (to, text) => { try { void d.api()?.send(to, text, "router")?.catch?.(() => undefined); } catch { /* a hint is advisory */ } } });
  let turn = 0, call = 0, armed = true, stall = 0, progressed = false, shown = false, warned = false;
  const safe = <T>(f: () => T): T | undefined => {
    try { return f(); } catch (err) {
      if (!warned) { warned = true; console.warn(`task-router: hint engine: ${(err as Error)?.message ?? String(err)}`); }
      return undefined;
    }
  };
  /** over-size (§3.1.1): the diff is a git process, so it is read off the event, one at a time (a write that comes meanwhile
   *  makes one more read), and its trip waits for the next result like a turn-end trip (plan D17). A timeout or a failure
   *  gives an empty diff: no trip (§3.1.4). */
  let again = false;
  const checkSize = (): void => {
    if (sizing) { again = true; return; }
    sizing = (async () => {
      do {
        again = false;
        const a = branches.active();
        if (!a) return;
        const n = stages && d.nodes && nodeOfBranch(d.nodes.tree.tree(), a.branch);
        if (stages && n?.profile === "local-first") {
          const st = await git.diffStat(n.worktree, n.base);
          sized.push(...stages.observe(n, st, { turn, call }).map((x) => sizeBlock(x.stage, x.text)));
          continue;
        }
        const size = sizeBudget(s, a); // review spot-check F6: the budget its merge enforces
        if (overSize(await git.diffStat(a.worktree, a.base), size)) queue.push(...engine.detected(["over-size"], call, size));
      } while (again);
    })().catch(() => undefined).finally(() => { sizing = undefined; });
  };
  /** LOC-5 (LF12.T6): the session is local-first now: its main's context values are the strategy's (E14), not `hints.contextSoftTokens`
   *  (a cloud-first session's with the hints on). */
  const lfMain = (): boolean => !!d.nodes && d.nodes.localFirst();
  const context = () => d.nodes!.strategy.context(d.nodes!.arms());
  /** The main's `context-soft` hint in a local-first session names no fold (the router names it, LOC-5 c). */
  const lfSoft = (ds: Delivery[]): Delivery[] =>
    lfMain() ? ds.map((x) => (x.trip === "context-soft" && x.stage === "hint" ? { ...x, text: mainSoftText(context().mainSoft) } : x)) : ds;
  /** LOC-5 c (LF12.T7): the main's fold hint, a delivery of its own (no engine: one per stretch, no steer stage). A package boundary =
   *  a node merged since the last reading (the tree's merged count grew) while no other package is being worked on (rv-lf12 M1: a fold
   *  re-prefills the local prefix and the child's request would queue behind it); the first reading sets the baseline. */
  let foldState = EMPTY_FOLD, foldN = 0, mergedSeen = 0;
  const mergedCount = (): number => (d.nodes ? Object.values(d.nodes.tree.tree().nodes).filter((n) => n.state === "merged").length : 0);
  let uncached = EMPTY_UNCACHED;
  resetFold = () => { foldState = EMPTY_FOLD; mergedSeen = mergedCount(); uncached = EMPTY_UNCACHED; };
  /** A package child is working: listed `running`, its placement's `meta.node` an `active` node. */
  const packageWorking = (): boolean => (d.api()?.list() ?? []).some((a) => {
    const node = (a.policyMeta as { node?: unknown } | undefined)?.node;
    return a.state === "running" && typeof node === "string" && !!tree && nodeOf(tree.tree(), node)?.state === "active";
  });
  const fold = (ctx: any): Delivery[] => {
    if (!lfMain()) return [];
    const m = mergedCount();
    if (m > mergedSeen && !packageWorking()) foldState = { ...foldState, boundary: true };
    mergedSeen = m;
    const c = context(), r = contextFold(foldState, ctx?.getContextUsage?.()?.tokens, c);
    foldState = r.state;
    return r.fire === undefined ? [] : [{ trip: "context-fold", n: ++foldN, stage: "hint", text: foldText(r.fire, r.fire === "boundary" ? c.mainSoft : c.mainFold) }];
  };
  /** LOC-5 d (LF12.T8, D72, X34): a local request of the local-first main whose uncached input (`input + cacheWrite`: for llama.cpp pi's
   *  `input` is already net of the cached prompt) reaches E14b gets a hint on the next tool result; the main has no ladder. */
  let uncachedN = 0;
  const usageHint = (e: any, ctx: any): undefined => {
    safe(() => {
      const m = e?.message, u = m?.usage;
      if (d.isChild(ctx) || !lfMain() || m?.role !== "assistant" || typeof u !== "object" || u === null) return;
      if (byModel(d.settings.models, `${m.provider}/${m.model}`)?.route !== "local") { uncached = awayFromLocal(uncached); return; }
      const num = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? x : 0);
      const read = num(u.input) + num(u.cacheWrite), limit = context().uncached;
      const r = uncachedHint(uncached, { read, prompt: num(u.input) + num(u.cacheRead) + num(u.cacheWrite) }, limit);
      uncached = r.state;
      if (r.fire) queue.push({ trip: "uncached", n: ++uncachedN, stage: "hint", text: uncachedText(read, limit) });
    });
    return undefined;
  };
  const soft = (ctx: any): Trip[] => {
    const r = contextSoft(armed, ctx?.getContextUsage?.()?.tokens, lfMain() ? { ...h, contextSoftTokens: context().mainSoft } : h);
    armed = r.armed;
    return r.fire ? ["context-soft"] : [];
  };
  const recordCall = (e: any, ctx: any): undefined => {
    safe(() => {
      if (d.isChild(ctx) || typeof e?.toolCallId !== "string" || nested(e)) return;
      const tool = String(e.toolName), isWrite = WRITERS.has(tool), p = e.input?.path;
      const path = isWrite && typeof p === "string" ? resolve(ctx?.cwd ?? process.cwd(), p) : undefined;
      pending.set(e.toolCallId, { tool, key: callKey(tool, e.input), isWrite, path, hashBefore: path === undefined ? undefined : hash(path),
        cmd: cmdOf(tool, e.input), norm: normOf(tool, e.input) });
    });
    return undefined;
  };
  const hintResult = (e: any, ctx: any) => safe(() => {
    if (d.isChild(ctx) || nested(e)) return undefined;
    const rec = pending.get(e?.toolCallId);
    pending.delete(e?.toolCallId);
    const out = queue, sizes = sized;
    queue = [];
    sized = [];
    const trips: Trip[] = [];
    if (rec) {
      call += 1;
      const isError = e.isError === true;
      const r: CallRecord = { ...rec, turn, isError, errSig: isError ? errSig(textOf(e.content)) : undefined,
        hashAfter: rec.path === undefined ? undefined : hash(rec.path) };
      ring = push(ring, r, h);
      const active = branches.active();
      if (r.isWrite && !isError && r.path !== undefined && active && inside(r.path, active.worktree)) checkSize();
      const checks = activeChecks();
      if (changed(r) || checkPassed(r, checks)) { // progress (plan D15; a passing check, D41): the persistence counts, the stall and the status suffix reset
        engine.progress();
        stall = 0;
        progressed = true;
        if (shown) { shown = false; d.onTrip?.(undefined); }
      }
      const cwd = ctx?.cwd ?? process.cwd();
      trips.push(...detect(ring, h, { globs, seen, rel: (x) => relative(cwd, x), checks }));
      if (trips.includes("risky-path") && r.path !== undefined) seen.add(r.path); // once per path
    }
    trips.push(...soft(ctx));
    out.push(...lfSoft(engine.detected(trips, call)), ...fold(ctx));
    if (!out.length && !sizes.length) return undefined;
    const cwd = ctx?.cwd ?? process.cwd(), blocks: string[] = [...sizes];
    for (const x of out) {
      d.log.hint("main", x.trip, x.stage, x.n, d.sessionId());
      // A path as the steer input shows it: relative to the active worktree when inside it, else to the session's cwd.
      const wt = branches.active()?.worktree;
      if (x.stage === "steer" && steer.available()) steer.start(x.trip, x.n, ring.slice(-STEER_RECORDS), cwd, (p) => relative(wt !== undefined && inside(p, wt) ? wt : cwd, p));
      else blocks.push(block(x.trip, x.n, x.text));
    }
    if (out.length) {
      shown = true;
      d.onTrip?.(out[out.length - 1].trip);
    }
    if (!blocks.length) return undefined;
    return { content: [...(Array.isArray(e.content) ? e.content : []), ...blocks.map((text) => ({ type: "text", text }))] };
  });
  const hintTurn = (_e: any, ctx: any): undefined => {
    safe(() => {
      if (d.isChild(ctx)) return;
      turn += 1;
      const st = contextStall(stall, progressed, ctx?.getContextUsage?.()?.percent, h);
      stall = st.stall;
      progressed = false;
      const trips = [...soft(ctx), ...(st.fire ? ["context-stall" as const] : [])];
      queue.push(...(trips.length ? lfSoft(engine.detected(trips, call)) : []), ...fold(ctx));
    });
    return undefined;
  };
  /** PRO-7: registers, once each, the tools and hooks of the components on now: at install, and when a session turns local-first
   *  (the shell). The hint recorder's `tool_call` comes before the guards', so a blocked call is recorded first. */
  const attached = new Set<LocalComponent>();
  let usageAttached = false;
  const attach = (): void => {
    const a = act(), take = (c: LocalComponent, live: boolean): boolean => live && !attached.has(c) && attached.add(c).has(c);
    const x: Active = { worktrees: take("worktrees", a.worktrees), mergeGate: take("mergeGate", a.mergeGate), plans: take("plans", a.plans) };
    const hints = take("hints", on("hints")), hk = gated(() => on("hints"));
    registerTools(x);
    if (hints) { hk("tool_call", recordCall); hk("tool_result", hintResult); }
    if (x.worktrees) guardWrites();
    if (x.mergeGate) guardMain();
    if (x.plans) guardPlans();
    if (x.mergeGate) watchMain();
    if (hints) hk("turn_end", hintTurn);
    // LOC-5 d (LF12.T8): local-first only: once,
    // while the hints are on; a switch to local-first attaches again
    if (d.nodes?.localFirst() && !usageAttached && on("hints")) { usageAttached = true; hk("message_end", usageHint); }
  };
  attach();
  return handle;
}

/** The warning when the router kills restored routed children (L8). */
export const restoredText = (names: readonly string[]): string =>
  `task-router: killed the restored subagent${names.length === 1 ? "" : "s"} ${names.join(", ")}: the actor restores a routed child without the router's tool guard and cwd; branches and worktrees stay`;
