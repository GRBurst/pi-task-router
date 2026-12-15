// The main's `split` tool (local-first spec §2.3, TREE-4, TREE-12 a): a node's split plan, validated (S37), committed as the
// canonical file on the node's branch by a path-limited commit in the node's worktree (D66; never on the main branch), then
// the tree op `split` and the node's state `split`, one `split` line and one `node` line (TREE-11). `node` absent = the root of
// the active branch's node: E16 = `local`, the main's split of the root is the top-level plan. `submit_split` (TREE-13) is the
// same for a package child's own node, a child tool that ends the child and tells the main.
import type { ChildTool } from "../api.ts";
import type { Result, RouterSettings } from "../types.ts";
import type { BranchStore } from "./branches.ts";
import { errorReply, type NodeDeps, type RouterTool } from "./branchtool.ts";
import type { Git, Stat } from "./git.ts";
import { commitSplit, inheritForbidden, isSplitFile, normalizeSplit, renderSplit, validateSplit, type SplitBudget } from "./split.ts";
import { armsToLines } from "../strategy/arms.ts";
import type { SubmitSpec } from "./overseer.ts";
import { ground, TOP_PLAN_PROMPT, topPlanInput, type PlanInput, type PlanResult } from "./planflow.ts";
import type { Schema } from "./schema.ts";
import { globMatch } from "../glob.ts";
import type { RiskClass, Strategy } from "../strategy/types.ts";
import { createContacts } from "./contacts.ts";
import type { OverseerPort } from "./merge.ts";
import { settingsPolicy } from "./policyfile.ts";
import { interruptedReview, reviewSplit, type PlanReviewResult } from "./planreview.ts";
import { amendedPlan, contractOf, nodeLine, nodeOf, rootOf, type Caps, type Node, type SplitPlan, type Tree } from "./tree.ts";

/** `crossing`: SIZE-10, an accepted split whose rendering has more than `planLines` lines (its `crossing` line, kind `plan`).
 *  `review`: the plan-review contact's ports (CON-12); absent: no plan review. */
export type SplitDeps = { git: Pick<Git, "commitPath"> & Partial<Pick<Git, "show" | "sha" | "grepWord" | "lsFiles">>; branches: Pick<BranchStore, "active" | "all">; settings: RouterSettings; nodes: NodeDeps;
  crossing?(n: Node, lines: number, budget: number): void; review?: SplitReviewPorts;
  /** The main session's id (rv-lf8 M1: a late amendment resolves the live instance's deps by it, `liveSplit`). */
  session?(): string | undefined };
/** The overseer (a plan review runs only while it is ready), the clock and the main checkout (the reviewer's cwd). */
export type SplitReviewPorts = { overseer: Pick<OverseerPort, "run" | "ready">; now(): number; base(): string };
const CHILD = { type: "object", required: ["slug", "goal", "files", "estimate", "check"], properties: {
  slug: { type: "string", pattern: "^[a-z0-9-]{1,40}$" }, goal: { type: "string", maxLength: 400 },
  files: { type: "array", minItems: 1, maxItems: 30, items: { type: "string" }, description: "paths or globs, relative to the repository root" },
  estimate: { type: "object", required: ["lines", "kind"], properties: { lines: { type: "integer", minimum: 0 }, kind: { type: "string", enum: ["code", "plan", "inert"] } } },
  check: { type: "string" },
  forbidden: { type: "array", items: { type: "string" }, description: "globs the package must not touch" },
} };
const PLAN = { summary: { type: "string", maxLength: 400 }, children: { type: "array", minItems: 1, items: CHILD } };
/** Spec §2.3: `{node?, summary, children}`. */
export const SPLIT_SCHEMA = { type: "object", required: ["summary", "children"], properties: {
  node: { type: "string", description: "the node to split; absent: the root (the top-level plan)" }, ...PLAN,
} };
/** Spec §2.3: `submit_split` takes `split`'s input without `node`. */
export const SUBMIT_SPLIT_SCHEMA = { type: "object", required: ["summary", "children"], properties: PLAN };

/** The node a split without `node` splits: the root of the active branch's node. */
function activeRoot(t: Tree, branches: SplitDeps["branches"]): Node | undefined {
  const rec = branches.active();
  const n = rec && Object.values(t.nodes).find((x) => x.branch === rec.branch && x.worktree === rec.worktree);
  return n && rootOf(t, n.id);
}
/** The rendered plan's line count (S37's `planLines` budget reads it). */
export const planLinesOf = (node: string, plan: SplitPlan): number => renderSplit(node, plan).trimEnd().split("\n").length;

/** The custom message a `submit_split` sends the main (TREE-13). */
export const SPLIT_MESSAGE_TYPE = "task-router/split";
type Split = { node: string; commit: string; file: string; children: string[] };
/** A split and, at a plan-review point, the review it waits for (run after the split's serial section). */
type Splitting = Split & { pending?: () => Promise<{ review: PlanReviewResult; amended?: Omit<Split, "file"> }> };
/** Review m4: the splits of one tree run one at a time (the main's `split` and a child's `submit_split` share the store), so a
 *  second split of a node validates against the first's result and never commits. */
const queues = new WeakMap<object, Promise<unknown>>();
function serial<T>(key: object, f: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(f, f);
  queues.set(key, next.catch(() => undefined));
  return next;
}
/** One split of node `id` (S37): validated, committed in its worktree, the tree op, the `split` and `node` lines. */
async function splitNode(d: SplitDeps, id: string | undefined, p: Record<string, unknown>): Promise<Result<Split & { review?: PlanReviewResult }>> {
  const r = await serial(d.nodes.tree, () => splitNow(d, id === undefined ? undefined : nodeOf(d.nodes.tree.tree(), id), p));
  if (!r.ok || !r.value.pending) return r;
  const { pending, ...v } = r.value, { review, amended } = await pending();
  return { ok: true, value: { ...v, ...amended, review } };
}
/** S49: the class of a split for its review point and reviewer: its packages' files by the settings' policy (no diff exists yet;
 *  never inert: no configured check is read here, as for the size hints). */
function splitClass(d: SplitDeps, plan: SplitPlan): Exclude<RiskClass, "inert"> {
  const c = policyClass(d.settings, d.nodes.strategy, [...new Set(plan.children.flatMap((c) => c.files))].map((path) => ({ path, added: 0, deleted: 0 })));
  return c === "inert" ? "standard" : c;
}
/** The class of `files` by the settings' policy (no policy file is read, no configured check: never inert-checked); S49, CON-6. */
export function policyClass(s: RouterSettings, strategy: Pick<Strategy, "classify">, files: Stat): RiskClass {
  const plansDir = s.plans.dir;
  return strategy.classify(files, settingsPolicy(s), { glob: globMatch, plansDir, isSplit: (x) => isSplitFile(plansDir, x),
    policyFile: s.localFirst.policyFile, inertChecked: false }).cls;
}
/** `authored` (E16 = opus, TREE-12 b): the plan came from the root's author ticket: no plan review is due (S49 runs on the main's `split` path only). */
async function splitNow(d: SplitDeps, n: Node | undefined, p: Record<string, unknown>, authored = false): Promise<Result<Splitting>> {
  const plan = { summary: p.summary, children: p.children };
  // SIZE-4 (review lf56 M2): a code child above the session tier's package budget is refused here, not at its start
  const tier = d.nodes.strategy.sessionTier(d.nodes.arms()), budget = { lines: d.nodes.strategy.tierBudget(tier, "standard"), tier };
  // R3A.T2 (owner B10): a package node's children stay inside its contract and inherit its `forbidden`
  const caps = n ? d.nodes.caps(n.id) : d.nodes.caps(), contract = n && contractOf(d.nodes.tree.tree(), n), why = validateSplit(plan, n, caps, budget, contract);
  if (why.length > 0) return { ok: false, errors: [why.join("; ")] };
  const norm = inheritForbidden(normalizeSplit(plan as SplitPlan), contract?.forbidden);
  const c = await commitSplit(d.git, n!.worktree, d.settings.plans.dir, n!.id, norm);
  if (!c.ok) return c;
  // CON-12 (LF8.T4b): at a plan-review point (CON-3) the split waits for its review: the op marks the node, no child starts meanwhile
  const cls = splitClass(d, norm), due = !authored && d.review !== undefined && n!.profile === "local-first" && d.review.overseer.ready() &&
    d.nodes.strategy.points({ depth: n!.depth, kind: n!.kind, children: norm.children.length, cls, lines: 0 }, d.nodes.arms(n!.id)).planReview;
  const problem = d.nodes.tree.apply({ op: "split", node: n!.id, plan: norm, ...(due && { review: true as const }) });
  if (problem !== undefined) return { ok: false, errors: [`the split of ${n!.id} was committed at ${c.value.commit.slice(0, 7)} but not recorded: ${problem}`] };
  const lines = planLinesOf(n!.id, norm);
  d.nodes.log.split({ node: n!.id, reason: "choice", children: norm.children.length, depth: n!.depth, planLines: lines });
  if (lines > caps.planLines) d.crossing?.(n!, lines, caps.planLines); // SIZE-10: accepted, logged
  d.nodes.log.node(nodeLine(nodeOf(d.nodes.tree.tree(), n!.id)!, tier));
  const value: Split = { node: n!.id, commit: c.value.commit, file: c.value.file, children: norm.children.map((x) => x.slug) };
  if (!due) return { ok: true, value };
  const rv = d.review!, at = nodeOf(d.nodes.tree.tree(), n!.id)!;
  const goal = contract?.goal ?? d.branches.all().find((b) => b.branch === at.branch && b.worktree === at.worktree)?.goal;
  let amended: Omit<Split, "file"> | undefined;
  const amend = async (plan: SplitPlan) => {
    // rv-lf8 M1: after a reload the live instance's tree decides (it closed a review it restored pending): never this closure's
    let session: string | undefined;
    try { session = d.session?.(); } catch { session = undefined; }
    const live = liveSplit(session) ?? d;
    const a = await serial(live.nodes.tree, () => amendSplit(live, at.id, inheritForbidden(plan, contract?.forbidden), caps));
    if (!a.ok) return a.errors.join("; ");
    amended = a.value;
    return undefined;
  };
  return { ok: true, value: { ...value, pending: async () => ({ review: await reviewSplit(at, norm, cls, goal, { caps, budget, ...(contract && { contract }) },
    { overseer: rv.overseer, contacts: createContacts(d.nodes.tree, d.nodes.log), settings: d.settings, tier, cwd: rv.base(), now: rv.now, amend }),
  ...(amended && { amended }) }) } };
}
/** CON-12 c (LF8.T4c): a plan review's amendment replaces the node's unstarted children (`amendedPlan`): the split file recommitted
 *  path-limited in its worktree (D66), the tree op `split` (`amend`), one `split` line `reason: review` (SIZE-10's crossing as a
 *  split's). No `node` line: the node's state stays `split`. */
async function amendSplit(d: SplitDeps, id: string, plan: SplitPlan, caps: Caps): Promise<Result<Omit<Split, "file">>> {
  const n = nodeOf(d.nodes.tree.tree(), id);
  if (!n?.split) return { ok: false, errors: [`node ${id} has no split to amend`] };
  if (!n.pendingPlanReview) return { ok: false, errors: [`the plan review of ${id} was closed meanwhile (a restart): its plan stands`] };
  const next = amendedPlan(n, plan), c = await commitSplit(d.git, n.worktree, d.settings.plans.dir, id, next);
  if (!c.ok) return c;
  const problem = d.nodes.tree.apply({ op: "split", node: id, plan: next, amend: true });
  if (problem !== undefined) return { ok: false, errors: [`the amended split of ${id} was committed at ${c.value.commit.slice(0, 7)} but not recorded: ${problem}`] };
  const lines = planLinesOf(id, next);
  d.nodes.log.split({ node: id, reason: "review", children: next.children.length, depth: n.depth, planLines: lines });
  if (lines > caps.planLines) d.crossing?.(n, lines, caps.planLines);
  return { ok: true, value: { node: id, commit: c.value.commit, children: next.children.map((x) => x.slug) } };
}
/** What the verdict was, in the split's reply (issue docs/local-mode/issue-split-tree-entry-friction.md §3): `invalid` reads as a
 *  failure and means the opposite — the review ended and the plan stands. Review F2: `error` covers both a review that failed
 *  and a valid `amend` whose amendment could not be applied (`planreview.ts` rewrites the outcome and appends why to the
 *  reasons), so the reasons say which. */
const MEANING: Record<string, string> = {
  approve: "the reviewer approved the plan",
  amend: "the reviewer replaced the plan: the reply's children are the amended ones",
  invalid: "the verdict was invalid after the one re-ask: the reviewed plan stands",
  timeout: "the reviewer did not answer in time: the reviewed plan stands",
  error: "the review failed or its amendment could not be applied: the reviewed plan stands",
};
/** The verdict as the split's reply names it (absent: no plan review). The gate is read from the tree after the review, never
 *  derived from the verdict: the plan-review contact clears `pendingPlanReview` (CON-12). Review F1: one way leaves it set — a
 *  node the ladder stopped, whose contact op `tree.ts` refuses (CON-7) — so that node keeps `state: "pending"`,
 *  `childrenMayStart` is false and `start_branch({parent, child})` is refused (TREE-5; the `slug` form is not gated, a recorded
 *  follow-up), and the reply says why beside the verdict, so an `approve` next to `pending` is not a contradiction (F3). A
 *  contact the store refuses on a stale instance is not one: `treestore.ts` moves the tree before it appends, so that tree is
 *  already cleared and the live instance closed the review at its start. */
const verdictOf = (r: PlanReviewResult | undefined, t: Tree, node: string) => {
  if (!r) return undefined;
  const n = nodeOf(t, node), pending = n?.pendingPlanReview === true;
  const held = !pending ? "" : n?.ladder.includes("stop") === true
    ? ", but the gate stands: the node's ladder stopped it, so the review's contact was refused"
    : ", but the gate stands: the review's contact was not recorded";
  return { verdict: r.outcome, reasons: r.reasons, meaning: (MEANING[r.outcome] ?? `the review ended (${r.outcome})`) + held,
    state: pending ? ("pending" as const) : ("cleared" as const), childrenMayStart: !pending };
};
const record = (p: unknown): Record<string, unknown> => (typeof p === "object" && p !== null ? p : {}) as Record<string, unknown>;

/** Review LF4 m9 (LF8.T8): after a /reload pi 1.7 makes the old instance's session-bound calls throw ("This extension ctx is
 *  stale ..."), while a child's `submit_split` keeps the closure of the instance that spawned it. So the tool resolves the live
 *  instance's deps at call time, by the main session's id (globalThis: one process's instances share it; the last start wins). */
const LIVE = "__taskRouterLiveSplit_v1";
type LiveSplit = SplitDeps & { tell(text: string, wake?: boolean): void };
const lives = (): Map<string, () => LiveSplit> => ((globalThis as Record<string, unknown>)[LIVE] ??= new Map()) as Map<string, () => LiveSplit>;
/** The live instance of session `session` (its start): its split deps. */
export const setLiveSplit = (session: string, deps: () => LiveSplit): void => { lives().set(session, deps); };
/** The live instance's split deps of session `session` (none: unknown). */
export const liveSplit = (session: string | undefined): LiveSplit | undefined => (session === undefined ? undefined : lives().get(session)?.());

/** Review rv-lf8 M1: at session_start, a plan review the restored tree still waits for (a quit, a crash, a reload interrupted it)
 *  is closed: one `plan-review` contact `error` (its op clears `pendingPlanReview`; the plan stands, CON-12) and one notice to the
 *  main naming the nodes. Total. */
export function closeInterrupted(d: LiveSplit): void {
  const open = Object.values(d.nodes.tree.tree().nodes).filter((n) => n.pendingPlanReview && n.split);
  if (open.length === 0) return;
  const contacts = createContacts(d.nodes.tree, d.nodes.log), tier = d.nodes.strategy.sessionTier(d.nodes.arms()), closed: string[] = [];
  for (const n of open) {
    try { if (contacts.record(interruptedReview(n, splitClass(d, n.split!), d.settings, tier)) === undefined) closed.push(n.id); } catch { /* best effort */ }
  }
  for (const id of closed) {
    try {
      d.tell(`task-router: the plan review of ${id} was interrupted (a restart); its plan stands: start its children with `
        + `start_branch({parent: "${id}", child: <slug>}).`, false);
    } catch { /* best effort */ }
  }
}

/** TREE-13: a package child's `submit_split` for its node `node`; a valid split ends the child and sends `tell` one message
 *  naming the node (the main starts the children). An invalid one is an error the child may answer with another. `session`: the
 *  main session's id, whose live instance (`setLiveSplit`) applies the split; absent or unknown: `d`. */
export function submitSplitTool(base: LiveSplit, node: string, session?: string): ChildTool {
  return {
    name: "submit_split",
    description: "Split your package into smaller packages instead of doing it: a summary and 1 to maxChildren children, each with a "
      + "slug, goal, files, estimate and check. Commits the plan on your node's branch and ends your session; the main starts them.",
    parameters: SUBMIT_SPLIT_SCHEMA,
    async execute(input) {
      const d = (session === undefined ? undefined : lives().get(session)?.()) ?? base;
      const r = await splitNode(d, node, record(input));
      if (!r.ok) return { text: r.errors.join("; "), isError: true };
      const { review, ...split } = r.value, v = { ...split, ...(review && { review: verdictOf(review, d.nodes.tree.tree(), split.node) }) };
      // F4: the gate may stand, and the one way it does (F1) never clears — a node the ladder stopped has its review's contact
      // refused (CON-7) — so the message says the gate stands and why, and promises no clearing.
      const held = v.review?.state === "pending";
      d.tell(`Package ${v.node} split itself into ${v.children.length} packages (${v.children.join(", ")}), plan ${v.file} at ${v.commit.slice(0, 7)}: `
        + (held
          ? `its plan review is pending${nodeOf(d.nodes.tree.tree(), v.node)?.ladder.includes("stop") === true
            ? ", the node's ladder stopped it and so refused the review's contact" : ""}, so the gate stands: `
            + `start_branch({parent: "${v.node}", child: <slug>}) is refused while the review is pending`
          : `start each with start_branch({parent: "${v.node}", child: <slug>}) and spawn its package card.`));
      return { text: JSON.stringify(v), terminate: true };
    },
  };
}

// ── E16 = opus: the root's plan comes from an author ticket (LF18.T4, spec TREE-12 b) ──

/** rv-lf18 m2 (D133): the roots whose Opus author was unavailable, by tree (this process): the main's `split` of such a root stands, the
 *  unit keeps its drawn arm (intention to treat). A restart forgets it: `plan_request` then asks the author again. */
const authorLost = new WeakMap<object, Set<string>>();
const lost = (d: SplitDeps, root: string): boolean => authorLost.get(d.nodes.tree)?.has(root) === true;
/** The author could not give the plan: the root's split is the main's from now on; the reply says so. */
const unavailable = (d: SplitDeps, root: string, why: string): PlanResult => {
  authorLost.set(d.nodes.tree, (authorLost.get(d.nodes.tree) ?? new Set()).add(root));
  return { status: "error", reason: "author-unavailable", detail: `the plan author is unavailable (${why}): the root's plan is yours to write this time: call split` };
};
/** The refusal of the main's `split` of the root while the request's E16 is `opus`. */
export const ROOT_PLAN_BY_AUTHOR = "the root's plan comes from plan_request in this session, not from split: call plan_request with the request's "
  + "slug, request, acceptance and files; split applies to the packages below the root";
/** The author's `submit_split`: S37's rules for the root's split (the caps and the tier's package budget), a finding comes back as a resubmit. */
const topPlanSubmit = (n: Node, caps: Caps, budget: SplitBudget): SubmitSpec<SplitPlan> => ({
  name: "submit_split",
  description: "Submit the top-level plan: a summary and 1 to maxChildren children, each with a slug, goal, files, estimate and check. "
    + "The router validates it and stores it as the root's split. This ends the contact.",
  parameters: SUBMIT_SPLIT_SCHEMA as unknown as Schema,
  async check(raw) {
    const x = record(raw), plan = { summary: x.summary, children: x.children }, why = validateSplit(plan, n, caps, budget, undefined);
    return why.length > 0 ? { ok: false, reasons: why } : { ok: true, value: plan as SplitPlan };
  },
});
const REPO_MAP = 400;
/** `plan_request` while the request's E16 is `opus`: grounding on the root's worktree, then one Opus plan-author ticket whose
 *  `submit_split` is checked as the main's `split` is; the plan is stored as the root's split (the op, the `split` line `reason:
 *  choice`, the file on the root's branch) with no plan review. `undefined`: not applicable (not local-first, no active root, E16
 *  not `opus`): the legacy `plan_request` runs. The author's `review` lines carry the request's arms (E16). Total. */
export function topPlanFlow(d: SplitDeps): (input: PlanInput, signal?: AbortSignal) => Promise<PlanResult | undefined> {
  return async (input, signal) => {
    if (!d.nodes.localFirst()) return undefined;
    const root = activeRoot(d.nodes.tree.tree(), d.branches);
    if (!root || d.nodes.requestArms(root.id).E16 !== "opus") return undefined;
    try {
      if (root.state !== "active") return { status: "refused", reason: "invalid", detail: `node ${root.id} is ${root.state}: only an active node splits` };
      const grounded = await ground(d.git.grepWord ? { grepWord: d.git.grepWord } : undefined, root.worktree, input);
      if (!grounded.ok) return { status: "refused", reason: "grounding", detail: `grounding failed: ${grounded.misses.join("; ")}` };
      const rv = d.review;
      if (!rv || !rv.overseer.ready()) return unavailable(d, root.id, "the spawn API or the router's policy is not ready");
      const caps = d.nodes.caps(root.id), tier = d.nodes.strategy.sessionTier(d.nodes.arms()), budget = { lines: d.nodes.strategy.tierBudget(tier, "standard"), tier };
      const map = d.git.lsFiles ? await d.git.lsFiles(root.worktree, REPO_MAP) : [];
      const out = await rv.overseer.run({ role: "plan-author", input: topPlanInput(input, grounded.files, map, { worktree: root.worktree, ...caps, lines: budget.lines, tier }),
        cwd: rv.base(), worktree: root.worktree, branch: root.branch, prompt: TOP_PLAN_PROMPT, submit: topPlanSubmit(root, caps, budget), ...(signal && { signal }),
        arms: armsToLines(d.nodes.requestArms(root.id)) });
      if (signal?.aborted || (!out.ok && out.outcome === "aborted")) return { status: "error", reason: "aborted", detail: "aborted" };
      if (!out.ok) return unavailable(d, root.id, `${out.outcome}${out.why ? `: ${out.why}` : ""}`);
      const r = await serial(d.nodes.tree, () => splitNow(d, nodeOf(d.nodes.tree.tree(), root.id), { summary: out.value.summary, children: out.value.children }, true));
      if (!r.ok) return { status: "error", reason: "git", detail: r.errors.join("; "), reviewId: out.reviewId };
      const v = r.value;
      return { status: "approved", path: v.file, commit: v.commit, reviewId: out.reviewId,
        detail: `plan stored as the split of ${v.node} (${v.children.length} packages: ${v.children.join(", ")}) at ${v.commit.slice(0, 7)}: start each with `
          + `start_branch({parent: "${v.node}", child: <slug>}) and spawn its package card` };
    } catch (err) { return { status: "error", reason: "git", detail: `git failed: ${(err as Error)?.message ?? String(err)}` }; }
  };
}

export function splitTool(d: SplitDeps, ready: () => Promise<void> = async () => undefined): RouterTool {
  return {
    name: "split",
    label: "Split",
    description: "Split a node into packages: a summary and 1 to maxChildren children, each with a slug, goal, files, estimate and check. "
      + "Commits the plan on the node's branch; start each package with start_branch({parent: node, child: slug}). No node: the root.",
    parameters: SPLIT_SCHEMA,
    async execute(_id, params) {
      await ready();
      if (!d.nodes.localFirst()) return errorReply("split needs a local-first session");
      const p = record(params);
      const t = d.nodes.tree.tree();
      if (p.node !== undefined && typeof p.node !== "string") return errorReply("node must be a node id");
      const node = p.node === undefined ? activeRoot(t, d.branches) : nodeOf(t, p.node as string);
      if (p.node === undefined && !node) return errorReply("no active node: start the request node with start_branch, or give node");
      if (node && node.parent === undefined && d.nodes.requestArms(node.id).E16 === "opus" && !lost(d, node.id)) return errorReply(ROOT_PLAN_BY_AUTHOR);
      const r = await splitNode(d, node?.id ?? (p.node as string | undefined), p);
      if (!r.ok) return errorReply(r.errors.join("; "));
      const { review, ...split } = r.value, v = { ...split, ...(review && { review: verdictOf(review, d.nodes.tree.tree(), split.node) }) };
      return { content: [{ type: "text", text: JSON.stringify(v) }], details: v };
    },
  };
}
