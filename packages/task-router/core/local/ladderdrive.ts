// The ladder driver (local-first spec CON-4, CON-7; design §5.5; plan S40, LF8.T8): a breaker trip or a failed check enters a
// node's ladder. The strategy names the next step (S40: each step at most once per node, `stop` last, `wait` while a quota wait
// is active); the tree op `ladder` records it, one `ladder` line says what taking it did, and the step's action runs through its
// port. An action that cannot run (a refused spawn, no port) is an `error` step and the next step is taken at once; `stop` is
// final: a closed node or one stopped takes no further step. The entries of one node run one at a time.
import type { SubagentsApiV1 } from "../api.ts";
import type { LadderInput } from "../outcome.ts";
import type { Arms, LadderStep, RiskClass, Strategy, Tier } from "../strategy/types.ts";
import type { FixerPort, LadderEntry } from "./merge.ts";
import type { TreeStore } from "./treestore.ts";
import type { Card, RouterSettings } from "../types.ts";
import type { Guard } from "../toolguard.ts";
import { firstMeeting, lvl, next } from "../members.ts";
import type { Contacts } from "./contacts.ts";
import type { Git, Stat } from "./git.ts";
import { packageBrief } from "./package.ts";
import { contractOf, isOpen, nodeLine, nodeOf, slugOf, type Caps, type Node, type SplitChild } from "./tree.ts";

/** What a step's action did: `ok` false = it could not run (`detail` says why). */
export type StepResult = { ok: boolean; detail: string };
/** The actions of the steps; a step without one cannot run. `failures`: the failures of the node's entries this process saw,
 *  oldest first, the entry's last (at most `KEPT_FAILURES`; CON-6's payload). */
export type LadderActions = Partial<Record<LadderStep, (n: Node, e: LadderEntry, failures?: readonly string[]) => Promise<StepResult>>>;
const KEPT_FAILURES = 8;
export type LadderDriveDeps = {
  tree: Pick<TreeStore, "tree" | "apply">; strategy: Pick<Strategy, "ladder" | "treeCaps">; arms(node?: string): Arms;
  /** Q-3 (LF9.T5): a quota wait is active for node `node` (one of its package children waits). */
  log: { ladder(i: Omit<LadderInput, "now">): void }; quotaWait(node: string): boolean; actions: LadderActions;
};
/** The step taken last (`none`: no step, the node is unknown, closed or stopped; `wait`: a quota wait is active) and its detail. */
export type LadderTaken = { step: LadderStep | "wait" | "none"; detail: string };
export type LadderDrive = { enter(e: LadderEntry): Promise<LadderTaken> };

export function createLadderDrive(d: LadderDriveDeps): LadderDrive {
  const queues = new Map<string, Promise<unknown>>(), seen = new Map<string, string[]>();
  const once = async (e: LadderEntry): Promise<LadderTaken> => {
    const failures = [...(seen.get(e.node) ?? []), e.failure].slice(-KEPT_FAILURES);
    seen.set(e.node, failures);
    for (;;) {
      const n = nodeOf(d.tree.tree(), e.node);
      if (!n) return { step: "none", detail: `unknown node ${e.node}` };
      if (!isOpen(n) || n.ladder.includes("stop")) return { step: "none", detail: `node ${n.id} is ${n.ladder.includes("stop") ? "stopped" : n.state}: no ladder step` };
      const a = d.arms(), step = d.strategy.ladder({ effort: n.effort, taken: n.ladder, mergedChildren: n.merged.length, state: n.state,
        depth: n.depth, maxDepth: d.strategy.treeCaps(d.arms(n.id)).maxDepth, quotaWait: d.quotaWait(n.id) }, a);
      if (step === "wait") return { step, detail: `node ${n.id} waits: a quota wait is active` };
      const problem = d.tree.apply({ op: "ladder", node: n.id, step });
      if (problem !== undefined) return { step: "none", detail: problem };
      const act = d.actions[step];
      let r: StepResult;
      try { r = act ? await act(nodeOf(d.tree.tree(), n.id)!, e, failures) : { ok: false, detail: `no action for ${step}` }; }
      catch (err) { r = { ok: false, detail: (err as Error).message }; }
      // TREE-9 (D126): a fix package's ladder is the fit check's: its lines say reason `fit` (the trip kept)
      d.log.ladder({ node: n.id, step, reason: n.kind === "fix" ? "fit" : e.reason, ...(e.trip !== undefined && { trip: e.trip }), outcome: !r.ok ? "error" : step === "stop" ? "done" : "started" });
      if (r.ok || step === "stop") return { step, detail: r.detail };
    }
  };
  return {
    enter(e) {
      const next = (queues.get(e.node) ?? Promise.resolve()).then(() => once(e));
      queues.set(e.node, next.catch(() => undefined));
      return next;
    },
  };
}

// ── the steps on a package child (LF8.T8–T9) ──

/** The system prompt of a package child the ladder spawns (the placement adds the package brief). */
export const LADDER_CHILD_PROMPT = "You work on one package of a local-first task tree, in its worktree. Read the brief, then act at once: "
  + "no one answers questions and no go-ahead comes.";
/** What the steps on a package need: the actor's spawn API, the node's package children now (the shell's routed children with
 *  `package` = the node, each with its card), the caps and fresh names. */
export type PackagePorts = {
  api(): SubagentsApiV1 | undefined; children(node: string): { name: string; card?: Card }[]; caps(): Caps; hex(n: number): string;
  tree: Pick<TreeStore, "tree">;
};
const FAILURE_CHARS = 2000;
/** The fresh child's message: its package, why the ladder runs, what to do, the last failure (at most 2000 characters). */
export function ladderMessage(n: Node, c: SplitChild | undefined, e: LadderEntry, ask: string): string {
  const why = e.reason === "breaker" ? `Its last child tripped the ${e.trip ?? "breaker"} breaker.` : `Its last attempt failed (${e.reason}).`;
  const f = e.failure.length > FAILURE_CHARS ? `${e.failure.slice(0, FAILURE_CHARS)} …` : e.failure;
  return [`Package ${n.id}: ${c?.goal ?? "(no contract)"}`, `Check: ${c?.check ?? "none"}`, `${why} ${ask}`, "Last failure:", f].join("\n");
}
/** The node's card: its last package child's, else one from its contract (t0 claims none: the placement decides the member);
 *  a `revised` package (CON-6) replaces its files, check and acceptance. */
const cardOf = (n: Node, c: SplitChild | undefined, kids: { card?: Card }[], revised?: SplitChild): Card => {
  const base: Card = kids.filter((k) => k.card).at(-1)?.card ?? {
    kind: "implement", files: c?.files ?? [], check: c?.check, acceptance: c ? [c.goal] : [], package: n.id, t2: [],
    t0: { bounded: false, specified: false, verifiable: false, lowRisk: false, small: false, linear: false },
  };
  return revised ? { ...base, files: [...revised.files], check: revised.check, acceptance: [revised.goal], package: n.id } : base;
};
/** Kills the node's package children the actor lists (best effort: the next one works in the same worktree); their names.
 *  rv-lf8 M4: every listed agent whose policy meta names the node too (one an earlier instance placed, a hand-off). */
async function killKids(p: PackagePorts, a: SubagentsApiV1, n: Node): Promise<string[]> {
  const all = a.list(), listed = new Set(all.map((x) => x.name));
  const mine = all.filter((x) => (x.policyMeta as { node?: unknown } | undefined)?.node === n.id).map((x) => x.name);
  const old = [...new Set([...p.children(n.id).map((k) => k.name), ...mine])].filter((x) => listed.has(x));
  if (old.length > 0) { try { await a.kill?.(old); } catch { /* best effort */ } }
  return old;
}
/** Kills the node's package children and spawns a fresh one on its package (the policy places it: its worktree, brief and
 *  effort), with `ask` in its message; not ok when the API cannot spawn or the spawn is refused. `revised`: the corrective's card
 *  (CON-6), the child's package instead of the contract's. */
export async function respawn(p: PackagePorts, n: Node, e: LadderEntry, step: LadderStep | "mqfix", ask: string, revised?: SplitChild): Promise<StepResult> {
  const a = p.api();
  if (!a?.spawn) return { ok: false, detail: "the actor's spawn API is not available" };
  const kids = p.children(n.id), contract = contractOf(p.tree.tree(), n), c = revised ?? contract, old = await killKids(p, a, n);
  const name = `${slugOf(n)}-${step}-${p.hex(2)}`;
  const r = await a.spawn({ name, systemPrompt: LADDER_CHILD_PROMPT, message: ladderMessage(n, c, e, ask), task: cardOf(n, contract, kids, revised) }, { by: "main" });
  return r.ok ? { ok: true, detail: `${name} works on ${n.id} (${step})${old.length ? `; ${old.join(", ")} killed` : ""}` } : { ok: false, detail: r.reason };
}
/** CON-4's split step: a fresh child on the package that splits it (`submit_split`; TREE-13 offers it below the depth cap). */
export const splitStep = (p: PackagePorts): NonNullable<LadderActions["split"]> => (n, e) =>
  respawn(p, n, e, "split", `Split it: call submit_split with at most ${p.caps().maxChildren} smaller packages that together do it, `
    + "and end; do not do the work yourself.");
/** LOC-4: a medium child's first step: a fresh child on the same package at xhigh (the op set the node's effort; the placement
 *  reads it). */
export const retryStep = (p: PackagePorts): NonNullable<LadderActions["retry-xhigh"]> => (n, e) =>
  respawn(p, n, e, "retry-xhigh", "Do it again at full effort: the last child's commits are in your worktree; keep what is right, fix what is not.");
/** CON-6: the corrective's fresh child runs the revised card, told the root cause. */
export const correctedChild = (p: PackagePorts) => (n: Node, e: LadderEntry, c: { rootCause: string; card: SplitChild }): Promise<StepResult> =>
  respawn(p, n, e, "corrective", `A corrective review revised the package; the root cause of the failures: ${c.rootCause}\n`
    + "Do the revised package from the worktree as it is: keep what is right, and end when its check passes.", c.card);

// ── the hand-off (LF8.T11; D78: today's fixer ticket one tier up) ──

/** The hand-off agent's system prompt (open-ended: every tool in the package's worktree, under its guards). */
export const HANDOFF_PROMPT = "You take over one package of a local-first task tree that a local model could not finish: its children failed, "
  + "and a split and a corrective card did not help. Work only in the worktree you are given and inside the package's contract, make its "
  + "check pass, commit there, then report to main with send_message. Do not merge or push; main requests the merge. "
  + "No one answers questions and no go-ahead comes: start at once.";
/** The member one tier up from the package children's (the start member; the router's escalation: the first member at the next
 *  level of the write scale); without a start member today's fixer member. */
export function handoffMember(s: RouterSettings): string {
  const from = s.localFirst.startMember, M = s.models;
  if (from === undefined || !M[from]) return s.mergeGate.fixerMember;
  return firstMeeting(M, "write", next(M, "write", lvl(M[from], "write")))?.name ?? s.mergeGate.fixerMember;
}
/** What the hand-off needs besides the package ports: the fixer ticket, the contacts, the class of a file set and the session's
 *  tier, the worktree's changed files, the clock and the worktree's guard (the git guard and the package's remote rule). */
export type HandoffPorts = {
  pkg: PackagePorts; fixer: (x: Parameters<FixerPort>[0] & { member: string; name: string; prompt: string; toolGuard?: Guard; node: string;
    ask?: { cls: RiskClass; t2: boolean } }) => ReturnType<FixerPort>;
  contacts: Pick<Contacts, "record">; settings: RouterSettings; classify(files: Stat): RiskClass; tier(): Tier;
  git: Pick<Git, "diffStat">; now(): number; guard?(worktree: string): Guard | undefined;
};
/** CON-4's hand-off: the node's children are killed and one open-ended agent one tier up takes the package over in its worktree;
 *  one counted contact (`shape: open`), written when it is handed off (`done`; a refused spawn `error`, and the step did not run). */
export const handoffStep = (p: HandoffPorts): NonNullable<LadderActions["handoff"]> => async (n, e) => {
  const a = p.pkg.api();
  if (!a?.spawn) return { ok: false, detail: "the actor's spawn API is not available" };
  const c = contractOf(p.pkg.tree.tree(), n), stat = await p.git.diffStat(n.worktree, n.base);
  const files = stat.length > 0 ? stat : (c?.files ?? []).map((path) => ({ path, added: 0, deleted: 0 }));
  const k = p.classify(files), cls = k === "inert" ? "standard" : k;
  const t2 = p.pkg.children(n.id).some((x) => (x.card?.t2?.length ?? 0) > 0); // Q-4 (D124): a t2 card's hand-off passes the 5h rule
  const old = await killKids(p.pkg, a, n), member = handoffMember(p.settings), name = `${slugOf(n)}-handoff-${p.pkg.hex(2)}`, t0 = p.now();
  const ask = `Take it over in its worktree ${n.worktree} (use absolute paths under it): make its check pass within the contract, commit `
    + "there, then report to main with send_message. Do not merge or push.";
  const guard = p.guard?.(n.worktree);
  const r = await p.fixer({ worktree: n.worktree, reviewId: name, member, name, prompt: HANDOFF_PROMPT, node: n.id,
    brief: c ? packageBrief(n, c) : "", message: ladderMessage(n, c, e, ask), ...(guard && { toolGuard: guard }), ask: { cls: k, t2 } });
  p.contacts.record({ node: n.id, kind: "handoff", shape: "open", member, model: p.settings.models[member]?.model ?? "", class: cls,
    tier: p.tier(), round: 1, durationMs: Math.max(0, p.now() - t0), outcome: r.ok ? "done" : "error" });
  return r.ok ? { ok: true, detail: `${r.name} (${member}) takes over ${n.id}${old.length ? `; ${old.join(", ")} killed` : ""}` } : { ok: false, detail: r.reason };
};

// ── stop and report (LF8.T12, CON-7) ──

/** The main's message of a stopped node (its custom type). */
export const LADDER_MESSAGE_TYPE = "task-router/ladder";
/** What the stop needs: the package ports, the tree's ops, the node line and the session's tier, and the message to the main. */
export type StopPorts = { pkg: PackagePorts; tree: Pick<TreeStore, "tree" | "apply">; log: { node(i: ReturnType<typeof nodeLine>): void };
  tier(): string; tell(content: string): void };
/** CON-7: the node is `blocked` (its op and node line), its package children are killed and the main gets one message naming the
 *  node, the steps taken and the last failure; the stopped node takes no further step or contact (the driver, the tree's op). */
export const stopStep = (p: StopPorts): NonNullable<LadderActions["stop"]> => async (n, e) => {
  const problem = p.tree.apply({ op: "state", node: n.id, state: "blocked" });
  if (problem !== undefined) return { ok: false, detail: problem };
  const now = nodeOf(p.tree.tree(), n.id)!;
  p.log.node(nodeLine(now, p.tier()));
  const a = p.pkg.api(), old = a ? await killKids(p.pkg, a, now) : [];
  const f = e.failure.length > FAILURE_CHARS ? `${e.failure.slice(0, FAILURE_CHARS)} …` : e.failure;
  p.tell([
    `task-router: node ${n.id} is blocked: the ladder stopped (CON-7); it takes no further step or contact.`,
    `Steps taken: ${now.ladder.join(", ")}`,
    `Last failure: ${f}`,
    `Decide with the user how to go on (its branch ${n.branch} and worktree ${n.worktree} stay).`,
  ].join("\n"));
  return { ok: true, detail: `node ${n.id} is blocked${old.length ? `; ${old.join(", ")} killed` : ""}` };
};
