// The merge gate's pipeline (design §3.4.2; plan S26): `request_merge` resolves the branch, refuses what must not merge
// (cheap and deterministic first), runs the checks and the red run, reviews through the overseer (Opus last), then
// fast-forwards main. Every git call goes through the port (core/local/git.ts), so a failure is a value, never an exception.
import { basename } from "node:path";
import type { Runner } from "../gate.ts";
import type { Card, RouterSettings } from "../types.ts";
import type { LadderReason, MergeInput, MQueueOutcome, ReviewFields } from "../outcome.ts";
import type { Arms, Classification, ClassifyContext, Policy, ReviewerChoice, ReviewerName } from "../strategy/types.ts";
import { armsToLines } from "../strategy/arms.ts";
import { familyOf, localFirst, reviewLineArms, strength } from "../strategy/local-first.ts";
import { type PolicyGit, readPolicy, settingsPolicy } from "./policyfile.ts";
import type { Finding } from "./verdict.ts";
import { LIVE, type BranchRecord, type BranchStore } from "./branches.ts";
import { type Git, quotePath, type Stat } from "./git.ts";
import type { createOverseer } from "./overseer.ts";
import { cleanupBranch, refreshFacts, vetCheck } from "./worktree.ts";
import { verdictSubmit } from "./overseer.ts";
import { approve, findingLine, TASK_ID, targetPath } from "./verdict.ts";
import { riskGlobsOf, type BreakerTrip } from "./tripwires.ts";
import { globMatch } from "../glob.ts";
import { check } from "./schema.ts";
import type { Schema } from "./schema.ts";
import { errorReply } from "./branchtool.ts";
import { type Milestone, parsePlan, planBudget, type PlanRecord, type Skeleton, skeletonHash, type Task, tickOnly } from "./plan.ts";
import { mergedUnits, type PlanStore } from "./plans.ts";
import type { NodeDeps, RouterTool } from "./branchtool.ts";
import { contractOf, nodeLine, nodeOf, nodeOfBranch, openChildren, parentOf, refFormatOk, type Node, type Tree } from "./tree.ts";
import { dropSplitFiles, isSplitFile } from "./split.ts";
import type { MqFixPort } from "./mqfix.ts";
import { fitDue } from "./fit.ts";
import { checksFor } from "./levelchecks.ts";
import { batchOnly, erasOf, integrationReviewer, withoutFiles } from "./integration.ts";
import { createContacts, type ContactRecord } from "./contacts.ts";
import { linesOf, withoutSplits } from "./size.ts";
import { cutBytes, fileHunks, overCapInput } from "./overcap.ts";
import { spotInput, type SpotUnit } from "./spot.ts";
import { BATCH_CAP, batchCap, joins, type Batch, type BatchLeaf } from "./batch.ts";

export const REASONS = ["main-branch", "dirty", "behind", "fixer-running", "abandoned", "blocked", "size", "scope",
  "check", "main-dirty", "plan-changed", "no-worktree", "review-unavailable", "aborted", "git",
  // the merge queue (LF11, spec §2.4): the rebase onto the target conflicts; the call was aborted while it waited for the lock
  "conflict", "aborted-queue"] as const;
export type MergeReason = (typeof REASONS)[number];
export type MergeStatus = "merged" | "refused" | "revise" | "fixer" | "error";
export type MergeResult = { status: MergeStatus; reason?: MergeReason; detail: string;
  commit?: string; reviewId?: string; findings?: string[]; pushed?: boolean };
export type Facts = { isMain: boolean; state: BranchRecord["state"] | undefined; dirty: boolean; behind: boolean };

/** Step 2, in the fixed order of S26. */
export const refusal = (f: Facts): MergeReason | undefined =>
  f.isMain ? "main-branch" : f.state === "abandoned" ? "abandoned" : f.state === "blocked" ? "blocked"
  : f.state === "fixer" ? "fixer-running" : f.dirty ? "dirty" : f.behind ? "behind" : undefined;

/** Step 3: the lines (added + deleted) and files of a numstat; a plan file whose change is tick-only does not count (L7). */
export const sizeOf = (st: Stat, planFile?: string, tickOnly = false): { lines: number; files: number } => {
  const xs = st.filter((x) => !(tickOnly && x.path === planFile));
  return { lines: xs.reduce((n, x) => n + x.added + x.deleted, 0), files: xs.length };
};
export const oversize = (st: Stat, s: RouterSettings, planFile?: string, tickOnly = false): boolean => {
  const z = sizeOf(st, planFile, tickOnly);
  return z.lines > s.mergeGate.maxDiffLines || z.files > s.mergeGate.maxDiffFiles;
};

/** The model-facing text of a reason (Q18; pinned by test/local-merge-refuse.test.ts). `x` carries the values it names; `x.plan`
 *  set: a plan-bound branch (L7.T13; a blocked one is restructured through amend_plan, design §3.4.4). */
export function reasonText(r: MergeReason, x: Record<string, string>): string {
  switch (r) {
    case "main-branch": return `${x.branch} is a main branch; make a branch with start_branch and request its merge`;
    case "dirty": return `the worktree ${x.worktree} has uncommitted changes; commit them, then request again`;
    case "behind": return `${x.main} is not an ancestor of the branch; rebase onto ${x.main} in the worktree, then request again`;
    case "fixer-running": return `fixes were delegated to ${x.fixer}; wait for its report, then call request_merge`;
    case "abandoned": return `${x.branch} is abandoned; start a new branch`;
    case "blocked": return `${x.branch} is blocked: the fixer's changes were rejected again; ${x.plan === undefined ? "abandon the branch and start a new one with a smaller goal" : "restructure the task with amend_plan"}`;
    case "size": return `the branch changes ${x.lines} lines in ${x.files} files (at most ${x.maxLines} lines and ${x.maxFiles} files); split the branch`;
    case "scope": return "the branch changes files outside its plan task";
    case "check": return `\`${x.cmd}\` exit ${x.exit}${x.tail ? `\n${x.tail}` : ""}`;
    case "main-dirty": return `the main checkout ${x.checkout} has uncommitted changes; the merge needs it clean`;
    case "plan-changed": return "the plan changed since the branch started";
    case "no-worktree": return `${x.branch} has no worktree; start_branch makes one`;
    case "review-unavailable": return "error: review unavailable";
    case "aborted": return "aborted";
    case "git": return `git failed: ${x.err}`;
    case "conflict": return `rebasing ${x.branch} onto ${x.main} conflicts${x.paths ? ` in ${x.paths}` : ""}; the rebase was aborted`;
    case "aborted-queue": return `aborted while waiting in the merge queue of ${x.main}`;
    default: { const none: never = r; return none; }
  }
}

// ── step 7: approvals (design §3.4.3) ──
export const APPROVAL_TYPE = "task-router/approval";
export type ApprovalKey = { repo: string; branch: string; commit: string; tree: string };
/** The local-first reviewer an approval came from (review lf56 m6). `member`, `model` (owner, 2026-12-15): the member and the
 *  model a review ran on under a `/force reviewer` override, recorded when it ran under one and nowhere else; their presence
 *  ranks the approval by the family of that model (`familyOf`, D127) and not by the class's reviewer, and a model whose family
 *  cannot be detected carries no strength at all. */
export type ApprovedBy = { reviewer: ReviewerName; binding: boolean; member?: string; model?: string };
/** The strength an approval carries (owner, 2026-12-15): the family of the model that ran when the entry names one — D127's
 *  rule, and no strength at all when its id names no family, so it is reused only where none is asked — else the class's
 *  reviewer's own strength, as review lf56 m6 had it. */
const rankOf = (by: { reviewer?: ReviewerName; binding?: boolean; model?: string }): number | undefined => {
  if (by.model !== undefined) { const f = familyOf(by.model); return f === undefined ? undefined : strength(f, by.binding ?? false); }
  return by.reviewer !== undefined && by.binding !== undefined ? strength(by.reviewer, by.binding) : undefined;
};
export type Approvals = {
  /** The approval of `k`; with `need` (the current choice's `strength`, local-first) only one by a reviewer at least that strong:
   *  an approval without a reviewer (the legacy gate's) holds only where `need` is absent or 0. An approval of a review that ran
   *  under a `/force reviewer` override is ranked by the family of the model that ran (owner, 2026-12-15). */
  find(k: ApprovalKey, need?: number): string | undefined;
  add(k: ApprovalKey, reviewId: string, by?: ApprovedBy): void;
  rebuild(entries: readonly unknown[]): void;
};
const keyOf = (k: ApprovalKey): string => JSON.stringify([k.repo, k.branch, k.commit, k.tree]);
const REVIEWERS: readonly unknown[] = ["haiku", "sonnet", "opus", "qwen"] satisfies ReviewerName[];
/** The approvals of this session: memory, one `task-router/approval` entry per approval; `rebuild` reads them back (a restart). */
export function createApprovals(append: (customType: string, data: unknown) => void): Approvals {
  const ids = new Map<string, { reviewId: string; strength?: number }>();
  return {
    find(k, need) {
      const a = ids.get(keyOf(k));
      return a && (!need || (a.strength ?? 0) >= need) ? a.reviewId : undefined;
    },
    add(k, reviewId, by) {
      ids.set(keyOf(k), { reviewId, ...(by && { strength: rankOf(by) }) });
      append(APPROVAL_TYPE, { repo: k.repo, branch: k.branch, commit: k.commit, tree: k.tree, reviewId, ...by });
    },
    rebuild(entries) {
      ids.clear();
      for (const e of entries) {
        const x = e as { customType?: unknown; data?: Record<string, unknown> } | null;
        if (x?.customType !== APPROVAL_TYPE || typeof x.data !== "object" || x.data === null) continue;
        const d = x.data;
        if (![d.repo, d.branch, d.commit, d.tree, d.reviewId].every((v) => typeof v === "string" && v !== "")) continue;
        // owner, 2026-12-15: a restart keeps the attribution and the ranking both — the entry of a review that ran under an
        // override ranks by the family of the model it names, the others by the class's reviewer
        const model = typeof d.model === "string" && d.model !== "" ? d.model : undefined;
        const by = rankOf({ ...(REVIEWERS.includes(d.reviewer) && typeof d.binding === "boolean"
          && { reviewer: d.reviewer as ReviewerName, binding: d.binding as boolean }), ...(model !== undefined && { model }) });
        ids.set(keyOf(d as ApprovalKey), { reviewId: d.reviewId as string, ...(by !== undefined && { strength: by }) });
      }
    },
  };
}

// ── step 8: the review input (S27) ──
export type ReviewFacts = { goal?: string; summary?: string; checks: CheckRun[]; red: Red; risky: string[]; invariants?: string;
  stat: Stat; base: string; commit: string; diff: string; maxLines: number;
  /** CON-1: a re-review's round; its `base` is the last reviewed commit and its stat and diff are the changes since. */
  round?: number;
  /** D120 (LF11.T8b): the files in the numstat whose diff a batch review read (left out of the diff). */
  batched?: readonly string[] };
const batchedLines = (x: { batched?: readonly string[] }): string[] =>
  x.batched?.length ? [`Batch-reviewed (CON-9: in the numstat, not in the diff): ${x.batched.map(quotePath).join(", ")}`] : [];
const none = (x: string | undefined): string => (x === undefined || x.trim() === "" ? "none" : x);
/** What the merge overseer reads (S27): the router renders it; no file bodies beyond the diff. */
const checkLines = (checks: readonly CheckRun[]): string[] =>
  checks.length ? checks.flatMap((c) => [`Check: \`${c.cmd}\` exit ${c.exit}`, ...(c.output ? [c.output] : [])]) : ["Check: none"];
export const reviewInput = (x: ReviewFacts): string => [
  `Goal: ${none(x.goal)}`,
  `Summary from the author: ${none(x.summary)}`,
  ...checkLines(x.checks),
  `Red run at base: ${RED_TEXT[x.red]}`,
  `Risky paths: ${x.risky.length ? x.risky.map(quotePath).join(", ") : "none"}`,
  `Invariants: ${none(x.invariants)}`,
  ...(x.round !== undefined ? [`Re-review (round ${x.round}): ${x.base} was reviewed already; the numstat and the diff are the changes since`] : []),
  ...batchedLines(x),
  "Numstat:",
  ...x.stat.map((f) => `${f.added}\t${f.deleted}\t${quotePath(f.path)}`),
  `Diff ${x.base}..${x.commit} (≤ ${x.maxLines} lines):`,
  ...(x.diff ? [x.diff] : []),
].join("\n");
/** SIZE-8: the over-cap input (local-first): the facts without the diff, then the numstat, the checks and the riskiest hunks
 *  (`overCapInput`), within `bytes` in all. */
export const overCapReview = (x: Omit<ReviewFacts, "maxLines">, bytes: number, risk: (path: string) => boolean): string => {
  const head = [`Goal: ${none(x.goal)}`, `Summary from the author: ${none(x.summary)}`, `Red run at base: ${RED_TEXT[x.red]}`,
    `Risky paths: ${x.risky.length ? x.risky.map(quotePath).join(", ") : "none"}`, `Invariants: ${none(x.invariants)}`, ...batchedLines(x)].join("\n");
  const room = bytes - new TextEncoder().encode(head).length - 1;
  return cutBytes(`${head}\n${overCapInput(x.stat, fileHunks(x.diff, x.stat), checkLines(x.checks).join("\n"), Math.max(0, room), risk)}`, bytes);
};
/** The review's diff budget in lines (review F9): never below what the size gate lets through. With git's default 3 context
 *  lines a changed line adds at most a hunk header and 6 context lines, and a file at most 8 header lines (diff --git, two
 *  mode lines, index, ---, +++, two "\ No newline"). A diff past it is not cut: the review fails closed. */
export const diffBudget = (g: { maxDiffLines: number; maxDiffFiles: number }): number => 8 * g.maxDiffLines + 8 * g.maxDiffFiles;
/** `Git.diff` marks a cut text by a last line `… N more lines`; no diff line starts with `…`. */
const cutDiff = (d: string): boolean => /^… \d+ more lines$/.test(d.slice(d.lastIndexOf("\n") + 1));
/** What `revise` tells the author (Q18). */
export const REVISE_TEXT = "the review asks for changes: fix the blocking findings, commit, then call request_merge again";

// ── the fixer (design §3.4.4; plan S28) ──
export type FixerCard = Pick<Card, "kind" | "files" | "check" | "acceptance" | "t0" | "t2">;
/** The fixer's card: the changed files ∪ the findings' target paths (a plan task id is no path), the branch check, the
 *  blocking findings' fix criteria; nothing claimed (t0 all false), no trigger. */
export const fixerCard = (changed: readonly string[], findings: readonly Finding[], check?: string): FixerCard => ({
  kind: "implement",
  files: [...new Set([...changed, ...findings.map((f) => targetPath(f.target)).filter((t) => !TASK_ID.test(t))])],
  ...(check !== undefined && { check }),
  acceptance: findings.filter((f) => f.blocking).map((f) => f.fix),
  t0: { bounded: false, specified: false, verifiable: false, lowRisk: false, small: false, linear: false }, t2: [],
});
/** The card as the fixer's brief (`briefAppend`; Q18). */
export const fixerBrief = (c: FixerCard): string => [
  "Task card (from the merge review; the router spawned you):",
  `kind: ${c.kind}`,
  `files: ${c.files.map(quotePath).join(", ")}`,
  ...(c.check !== undefined ? [`check: \`${c.check}\``] : []),
  "acceptance (the review's blocking findings):",
  ...c.acceptance.map((a) => `- ${a}`),
].join("\n");
/** The fixer's task (Q18): the branch, its worktree, the review's findings (V3 lines). */
export const fixerMessage = (x: { branch: string; worktree: string; reviewId: string; findings: readonly string[] }): string =>
  `The merge review ${x.reviewId} rejected the branch ${x.branch}. Fix it in its worktree ${x.worktree} (use absolute paths under it): ` +
  "make the blocking findings' fix criteria hold, commit there, run the check, then report to main with send_message. " +
  `Do not merge or push; main requests the merge again.\n\nFindings:\n${x.findings.join("\n")}`;
/** Spawns the fixer in `worktree` (the shell's: a ticket through the actor's spawn API, D45–D47); its name, or why not. */
export type FixerPort = (x: { worktree: string; reviewId: string; brief: string; message: string }) =>
  Promise<{ ok: true; name: string } | { ok: false; reason: string }>;

export type OverseerPort = Pick<ReturnType<typeof createOverseer>, "run" | "ready">;
/** CON-8 (LF8.T16): a merged local-first unit offered to the spot-check (it draws, runs in the background, never gates). */
export type SpotPort = (u: SpotUnit) => void;
export type MergePorts = {
  git: Git; run: Runner; overseer: OverseerPort; branches: BranchStore; approvals: Approvals; settings: RouterSettings;
  /** `pi.appendEntry` (design §3.0.2). */
  append(customType: string, data: unknown): void;
  /** A fresh path for the red run's temporary worktree (it must not exist). */
  tmp(): string;
  /** Absent: no fixer, a rejection is always `revise`. */
  fixer?: FixerPort;
  signal?: AbortSignal;
  /** The `merge` line (design §3.0.3), one per call; absent: none. */
  log?(i: MergeInput): void;
  /** Runs step 9's ref move, push and `main-ref` record while no bypass check runs (review F3: the gate's own move is never
   *  a bypass); absent: at once. */
  exclusive?<T>(f: () => Promise<T>): Promise<T>;
  /** The fixer `name` no longer works on its branch (review F5: not listed, not this process's, or it ended before its record);
   *  such a branch is active again. Absent: a fixer is gone only by its event. */
  fixerGone?(name: string | undefined): boolean;
  /** The approved plans while plans are active (L7); absent: a branch is merged as one without a plan. */
  plans?: PlanStore;
  /** RET-1 b (LF19.T2): the session is a local one (its profile is not cloud-first): its gate never refuses on size (SIZE-8), a
   *  branch without a node too. Absent: no (a cloud-first session with the merge gate on keeps the size refusal). */
  local?(): boolean;
  /** The work tree (local-first, TREE-7): a node merges into its parent node's branch; absent: every branch into the main branch. */
  nodes?: Pick<NodeDeps, "tree" | "log" | "strategy" | "arms" | "units" | "reviewArms" | "mqueue">;
  /** The policy file's reader (local-first, CLS-2): `policyGit` over the runner `git` is built on; absent: the class fails closed. */
  policy?: PolicyGit;
  /** CON-1, CON-4 (LF8.T3): a local-first node whose review rounds are used up enters the escalation ladder; its `detail` is the
   *  merge's answer. Absent: today's fixer path. */
  ladder?: LadderPort;
  /** The clock of a review contact's `durationMs` (CON-2); absent: `Date.now`. */
  now?(): number;
  /** CON-5 (LF8.T7): a red check run of a local-first node counts toward its `verify` breaker; the ladder's detail when it trips. */
  verify?(node: string, failure: string): Promise<string | undefined>;
  /** CON-8 (LF8.T16): after a local-first node's merge, an inert one (no review) or its gate review is offered to the spot-check. */
  spot?: SpotPort;
  /** MQ-3 (LF11.T6): a local-first node's one bounded fix after a conflict or a red check (a fresh local child), spawned once the
   *  lock is released; a later one enters the ladder. Absent: neither (today's refusal). */
  mqfix?: MqFixPort;
  /** TREE-9 (LF11.T9): a node whose split's last child merged gets its advisory fit check (in the background, never gating). */
  fit?(node: string): void;
};
/** What the ladder is entered with (CON-4): the node, why (a breaker's `trip`), and the failure the next step works from. */
export type LadderEntry = { node: string; reason: LadderReason; failure: string; reviewId?: string; commit?: string; trip?: BreakerTrip };
export type LadderPort = (x: LadderEntry) => Promise<{ detail: string }>;
/** Where a merge goes (TREE-7 a): the parent node's branch and tip (`parent`), else the main branch. */
export type Target = { name: string; sha: string; parent?: Node };
/** TREE-7 a: the target of a merge of `branch`: its node's parent node (its branch's tip in `repo`); the root, a nodeless
 *  branch, or no tree: the main branch. undefined: the parent's branch is gone. */
export async function targetOf(git: Pick<Git, "sha">, repo: string, tree: Tree | undefined, branch: string,
  main: { name: string; sha: string }): Promise<Target | undefined> {
  const parent = tree && parentOf(tree, branch);
  if (!parent) return main;
  const sha = await git.sha(repo, parent.branch);
  return sha === undefined ? undefined : { name: parent.branch, sha, parent };
}
/** What the pipeline learned before it returned, for the `merge` line. */
type Seen = { branch?: string; nLines?: number; nFiles?: number; base?: string; target?: string; repo?: string; repoId?: string }
  & Pick<MergeInput, "class" | "classBy" | "tier" | "actualTier" | "node"> & { spot?: SpotUnit;
  /** MQ-5: a check of this call ran red; its review was a re-review (the `mqueue` line). */
  red?: boolean; rereview?: boolean;
  /** MQ-3: the conflict or red check a local-first node's fix (or its ladder) follows up, after the lock's release. */
  fix?: { node: string; target: string; kind: "conflict" | "red"; failure: string };
  /** TREE-9: the parent node whose split this merge completed (its fit check is due). */
  fit?: string;
  /** rv-lf11 M2: the ladder entry (a review's revise) and the red run counted by `verify`, both taken after the lock's release. */
  ladder?: LadderEntry; verify?: { node: string; failure: string } };
/** A repository's id on the merge line (LOG-1): its root commit's first 12 hex, asked once per git port and repository. */
const roots = new WeakMap<Git, Map<string, string>>();
async function repoIdOf(git: Git, repo: string): Promise<string | undefined> {
  const known = roots.get(git) ?? new Map<string, string>();
  roots.set(git, known);
  try {
    if (!known.has(repo)) { const root = await git.rootCommit?.(repo); if (root !== undefined) known.set(repo, root.slice(0, 12)); }
  } catch { /* best effort: main has moved already */ }
  return known.get(repo);
}
type Input = { branch?: string; summary?: string };
/** A check the pipeline ran (step 5), for the review input (S27). */
export type CheckRun = { cmd: string; exit: number; output: string };
/** The tail of a check's output: the last 40 lines, at most 4 kB (design §3.2.1). */
const TAIL_LINES = 40, TAIL_BYTES = 4096;
export const tailOf = (out: string): string => out.trimEnd().split("\n").slice(-TAIL_LINES).join("\n").slice(-TAIL_BYTES);

const done = (status: MergeStatus, reason: MergeReason | undefined, detail: string, commit?: string): MergeResult =>
  ({ status, ...(reason && { reason }), detail, ...(commit !== undefined && { commit }) });
const refuse = (reason: MergeReason, x: Record<string, string>, commit?: string): MergeResult => done("refused", reason, reasonText(reason, x), commit);
const gitError = (err: string, commit?: string): MergeResult => done("error", "git", reasonText("git", { err }), commit);
const aborted = (commit: string): MergeResult => done("error", "aborted", reasonText("aborted", {}), commit);

// ── step 6: the red run ──
export type Red = "passed" | "failed" | "skipped";
/** The review input's line (S27, pinned). */
export const RED_TEXT: Record<Red, string> = { passed: "passed — the check may be vacuous", failed: "failed as expected", skipped: "skipped" };
/** Runs `check` at `base` in a detached temporary worktree (`p.tmp()`), removed afterwards whatever happened (a timeout too).
 *  A worktree git cannot make skips the red run: it informs the reviewer and never refuses on its own. */
export async function redRun(p: MergePorts, repo: string, base: string, check: string): Promise<Red> {
  const dir = p.tmp();
  const add = await p.git.worktreeAddDetached(repo, dir, base);
  if (!add.ok) return "skipped";
  try {
    const r = await p.run(check, dir, p.settings.checkTimeoutSec * 1000, p.signal);
    return r.exit === 0 ? "passed" : "failed";
  } finally {
    await p.git.worktreeRemove(repo, dir, true);
  }
}

/** `name` passes `git check-ref-format --branch` (`refFormatOk`): the merge line logs only a branch name, never the model's
 *  free text (review F10, AC-L2). */
export const branchName = refFormatOk;

/** `request_merge` (design §3.4.2). Total: an unexpected exception is a `git` error, and nothing after it runs. */
export async function requestMerge(p: MergePorts, input: Input, cwd: string): Promise<MergeResult> {
  const seen: Seen = {};
  // MQ-1 b (LF11.T5; S45): a local-first node holds its target's lock from before the rebase until its lines are written
  let q: Queued | undefined;
  try { q = await enqueue(p, input, cwd); } catch { q = undefined; } // no lock: the pipeline reports what it cannot resolve
  // MQ-5 b (LF11.T7): a request aborted while it waits leaves the queue: `aborted-queue`, its `mqueue` line `left`
  if (q?.ok === false) Object.assign(seen, { branch: q.branch, node: q.node });
  // rv-lf11 N6: one aborted before it queued never joined the queue: plain `aborted`, no `mqueue` line
  const r = q?.ok === false ? (q.queued ? done("error", "aborted-queue", reasonText("aborted-queue", { main: q.target })) : done("error", "aborted", reasonText("aborted", {})))
    : await attempt(p, input, cwd, seen);
  try {
    const named = seen.branch ?? (typeof input.branch === "string" ? input.branch : "");
    p.log?.({ branch: branchName(named) ? named : "", outcome: r.status === "error" ? "failed" : r.status,
      reason: r.reason, commit: r.commit, nLines: seen.nLines, nFiles: seen.nFiles, reviewId: r.reviewId, pushed: r.pushed,
      base: seen.base, target: seen.target, repo: seen.repo, repoId: seen.repoId,
      class: seen.class, classBy: seen.classBy, tier: seen.tier, actualTier: seen.actualTier, node: seen.node });
  } catch { /* the line is best effort */ }
  if (q && (q.ok || q.queued)) {
    try {
      p.nodes!.log.mqueue({ node: q.node, target: q.target, branch: q.branch, waitMs: q.waitMs, outcome: q.ok ? mqueueOutcome(r, seen) : "left",
        ...(seen.rereview && { rereview: true }) });
    } catch { /* best effort */ }
    if (q.ok) q.release(); // the next waiter holds the lock before this returns
  }
  if (r.status !== "merged") try { return await followUp(p, r, seen); } catch { return r; /* the refusal stands */ }
  // CON-8 (LF8.T16): the spot unit of a merge, offered once its merge line is written
  if (r.status === "merged" && seen.spot) try { p.spot?.(seen.spot); } catch { /* an instrument: never the merge's failure */ }
  // TREE-9 (LF11.T9): after the merge line, never in the merge's way
  if (r.status === "merged" && seen.fit !== undefined && p.fit) {
    try { p.fit(seen.fit); } catch { return r; /* advisory: never the merge's failure */ }
    // rv-lf11 M7: the main learns a fit check is pending before it asks for the node's merge up
    return { ...r, detail: `${r.detail}; a fit check of ${seen.fit} runs in the background (advisory, TREE-9): a miss arrives as a message` };
  }
  return r;
}
/** A queued request (MQ-1 b): its node, the target branch's name (the lock), how long it waited; `ok: false`: it left the queue
 *  (its signal aborted while it waited, MQ-5 b), `queued: false`: aborted before it asked (N6). */
type Queued = { node: string; branch: string; target: string; waitMs: number } & ({ ok: true; release(): void } | { ok: false; queued: boolean });
/** The lock of a local-first node's request (S45): the branch resolved as step 1 does (given, else the active one), its node, the
 *  target's name (the parent node's branch, else the first main branch that exists); acquired before the pipeline reads any tip,
 *  so a waiter reads its target after the holder's merge. undefined: no lock (no queue, no local-first node, no target). */
async function enqueue(p: MergePorts, input: Input, cwd: string): Promise<Queued | undefined> {
  const queue = p.nodes?.mqueue;
  if (!queue) return undefined;
  const active = p.branches.active() ?? p.branches.latest(["fixer", "blocked"]);
  const named = typeof input.branch === "string" && input.branch !== "";
  const branch = named ? input.branch!.replace(/^refs\/heads\//, "") : active?.branch;
  const found = named ? await repoOf(p, branch!, cwd) : { ok: true as const, repo: active?.repo };
  const repo = found.ok ? found.repo : undefined; // §5.2: an ambiguous branch takes no lock on a guess; the pipeline refuses it
  if (branch === undefined || repo === undefined) return undefined;
  const tree = p.nodes!.tree.tree(), node = nodeOfBranch(tree, branch);
  if (node?.profile !== "local-first") return undefined;
  let target = parentOf(tree, branch)?.branch;
  for (const name of p.settings.mergeGate.mainBranches) if (target === undefined && await p.git.sha(repo, name) !== undefined) target = name;
  if (target === undefined) return undefined;
  const clock = p.now ?? Date.now, t0 = clock();
  if (p.signal?.aborted) return { node: node.id, branch, target, waitMs: 0, ok: false, queued: false };
  const got = await queue.acquire(target, node.id, p.signal);
  const at = { node: node.id, branch, target, waitMs: Math.max(0, clock() - t0) };
  return got.ok ? { ...at, ok: true, release: got.release } : { ...at, ok: false, queued: true };
}
/** rv-lf11 M2: what follows a merge that did not merge, after the lock's release (a ladder step may be a cloud contact the
 *  siblings would wait for): a red run's `verify` count (a trip: the ladder's detail, nothing else), MQ-3's fix or its ladder, a
 *  review's ladder entry (its detail after the refusal's). */
async function followUp(p: MergePorts, r: MergeResult, seen: Seen): Promise<MergeResult> {
  if (seen.verify && p.verify) {
    const tripped = await p.verify(seen.verify.node, seen.verify.failure);
    if (tripped !== undefined) return { ...r, detail: `${r.detail}; ${tripped}` };
  }
  if (seen.fix && p.mqfix) return await fixOrLadder(p, r, seen.fix, p.mqfix);
  if (seen.ladder && p.ladder) return { ...r, detail: `${r.detail}: ${(await p.ladder(seen.ladder)).detail}` };
  return r;
}
/** MQ-3 (LF11.T6): after a conflict or a red check, with the lock released: the node's one bounded fix by a fresh local child
 *  (recorded by the tree op `mqfix` before it spawns), else (the fix used, or it could not start) the ladder; the refusal's detail
 *  says which. */
async function fixOrLadder(p: MergePorts, r: MergeResult, f: NonNullable<Seen["fix"]>, spawn: MqFixPort): Promise<MergeResult> {
  const tree = p.nodes!.tree, n = nodeOf(tree.tree(), f.node);
  if (!n) return r;
  let why = "";
  if (!n.mqfix) {
    tree.apply({ op: "mqfix", node: n.id });
    // rv-lf11 M3: a spawn that throws is one that fails (the op spent the fix): the ladder follows
    let x: { ok: boolean; detail: string };
    try { x = await spawn({ node: n, target: f.target, kind: f.kind, failure: f.failure }); } catch (e) { x = { ok: false, detail: String(e) }; }
    if (x.ok) return { ...r, detail: `${r.detail}; ${x.detail}: one bounded fix (MQ-3); request the merge again when it ends` };
    why = `; the fix could not start: ${x.detail}`;
  }
  if (!p.ladder) return { ...r, detail: r.detail + why };
  const l = await p.ladder({ node: n.id, reason: f.kind === "conflict" ? "conflict" : "check", failure: f.failure, ...(r.commit !== undefined && { commit: r.commit }) });
  return { ...r, detail: `${r.detail}${why}; ${l.detail}` };
}
/** How a queued request's turn ended (MQ-5, D119): its `mqueue` line's outcome. */
const mqueueOutcome = (r: MergeResult, seen: Seen): MQueueOutcome =>
  r.status === "merged" ? "merged" : r.reason === "conflict" ? "conflict" : seen.red ? "red" : r.reason === "aborted" ? "aborted"
  : r.status === "revise" || r.status === "fixer" ? "revise" : r.status === "refused" ? "refused" : "error";
async function attempt(p: MergePorts, input: Input, cwd: string, seen: Seen): Promise<MergeResult> {
  try {
    // §3.4.3: a worktree whose HEAD moved after the approval is reviewed again from the start, once; a second move is an error.
    for (let i = 0; i < 2; i++) { const r = await pipeline(p, input, cwd, seen); if (r !== "moved") return r; }
    return gitError("the worktree's HEAD moved during the merge; request again");
  } catch (err) { return gitError((err as Error)?.message ?? String(err)); }
}

export const MAIN_REF_TYPE = "task-router/main-ref";
export type Advanced = { ok: true; push: string; pushed?: boolean } | { ok: false; reason: "main-dirty"; checkout: string } | { ok: false; reason: "git"; err: string };
/** Step 9's move of main (LD7), shared with the plan commits (LD10, D50): the checkout that has main fast-forwards to `commit` (it
 *  must be clean), else the ref moves from `main.sha`; then the push (`push`: its text for the detail) and the main-ref entry, the
 *  three in `exclusive` (review F3). */
export async function advanceMain(p: Pick<MergePorts, "git" | "settings" | "append" | "exclusive">, repo: string,
  main: { name: string; sha: string }, commit: string): Promise<Advanced> {
  const git = p.git, g = p.settings.mergeGate;
  const there = (await git.worktrees(repo)).find((w) => w.branch === main.name && !w.prunable);
  if (there && await git.dirty(there.dir)) return { ok: false, reason: "main-dirty", checkout: there.dir };
  const exclusive = p.exclusive ?? (<T>(f: () => Promise<T>) => f());
  return exclusive(async (): Promise<Advanced> => {
    const moved = there ? await git.ffMerge(there.dir, commit) : await git.updateRef(repo, `refs/heads/${main.name}`, commit, main.sha);
    if (!moved.ok) return { ok: false, reason: "git", err: moved.err };
    let push = "", pushed: boolean | undefined;
    if (g.push) {
      const pu = await git.push(repo, g.remote, main.name);
      pushed = pu.ok;
      push = pu.ok ? `; pushed to ${g.remote}` : `; push to ${g.remote} failed: ${pu.err}`;
    }
    p.append(MAIN_REF_TYPE, { repo, branch: main.name, sha: commit });
    return { ok: true, push, ...(pushed !== undefined && { pushed }) };
  });
}

/** TREE-7 d (D65): a node's merge into its parent node: the parent's worktree (it must be clean) fast-forwards to `commit`, so
 *  it stays in sync; without a worktree the ref moves from the target's tip. Never a push, never a main-ref (TREE-7 e). */
export async function advanceParent(git: Git, repo: string, target: Target, commit: string): Promise<Advanced | { ok: false; reason: "dirty"; worktree: string }> {
  const there = (await git.worktrees(repo)).find((w) => w.branch === target.name && !w.prunable);
  if (there && await git.dirty(there.dir)) return { ok: false, reason: "dirty", worktree: there.dir };
  const moved = there ? await git.ffMerge(there.dir, commit) : await git.updateRef(repo, `refs/heads/${target.name}`, commit, target.sha);
  return moved.ok ? { ok: true, push: "" } : { ok: false, reason: "git", err: moved.err };
}

// ── plan-bound branches (L7; design §3.4.2 steps 3–6, §3.5.5) ──
/** A plan-bound branch's plan at its commit: the record, the skeleton, the unit (its milestone, its tasks), the plan file's
 *  change against the main tip (`tick`: tick-only and its flips; undefined: unchanged). */
type Bound = { rec: PlanRecord; sk: Skeleton; id: string; milestone: Milestone; tasks: Task[]; file: string; changed: boolean; tick?: string[] };
/** undefined: the plan at `commit` is missing or not the approved one (`plan-changed`). */
async function boundOf(p: MergePorts, plans: PlanStore, repo: string, unit: { slug: string; id: string }, base: string, commit: string): Promise<Bound | undefined> {
  const rec = plans.get(unit.slug);
  const after = rec && await p.git.show(repo, commit, rec.file);
  const parsed = after === undefined ? undefined : parsePlan(after);
  if (!rec || after === undefined || !parsed || skeletonHash(parsed.sk) !== rec.skeletonHash) return undefined;
  const milestone = parsed.sk.milestones.find((m) => m.id === unit.id || m.tasks.some((x) => x.id === unit.id));
  if (!milestone) return undefined;
  const task = milestone.tasks.find((x) => x.id === unit.id);
  const before = await p.git.show(repo, base, rec.file);
  const tick = before === undefined ? undefined : tickOnly(before, after);
  return { rec, sk: parsed.sk, id: unit.id, milestone, tasks: task ? [task] : milestone.tasks, file: rec.file, changed: before !== after,
    ...(tick?.ok && { tick: tick.flipped }) };
}
/** A plan-bound branch's size budget (§3.5.5 `over-budget`; `planBudget`, which the author and the validation read too). */
const budgetOf = (s: RouterSettings, b: Bound | undefined): { lines: number; files: number } =>
  b ? planBudget(s, b.milestone.branch) : { lines: s.mergeGate.maxDiffLines, files: s.mergeGate.maxDiffFiles };
/** The merged tasks whose checks guard against a regression (`plans.regression`): of the unit's milestone or of the whole plan,
 *  without the unit's own tasks, in plan order. */
function regressionTasks(s: RouterSettings, b: Bound, branches: readonly BranchRecord[]): Task[] {
  const merged = mergedUnits(b.sk, b.rec.slug, branches), own = new Set(b.tasks.map((x) => x.id));
  const pool = s.plans.regression === "milestone" ? b.milestone.tasks : b.sk.milestones.flatMap((m) => m.tasks);
  return pool.filter((x) => merged.has(x.id) && !own.has(x.id));
}
const opened = (id: string | undefined): string => (id === undefined ? "" : ` (trigger ${id} is open)`);

/** The local-first gate's class (LF6.T7 obligations 2–5; CLS-1, CLS-2): by the policy file at the main branch's tip, for a
 *  node→parent merge too (a policy edit governs only once it is on main), the router's split files dropped, `inertChecked` = a
 *  configured extra check exists (they all passed: a failing one refused). An unreadable policy or a missing reader fails closed
 *  here, in one place: elevated, `classBy: ["error"]` (the classifier does the same for its own errors). */
const FAIL_CLOSED: Classification = { cls: "elevated", inertLike: false, why: ["error"] };
async function classOf(p: MergePorts, repo: string, mainSha: string, st: Stat, inertChecked: boolean): Promise<Classification> {
  const at = await policyAt(p, repo, mainSha, inertChecked);
  return at ? p.nodes!.strategy.classify(st, at.policy, at.ctx) : FAIL_CLOSED;
}
/** The classifier's policy and context at the main branch's tip (`classOf`); undefined: unreadable, or no reader (fail closed). */
async function policyAt(p: MergePorts, repo: string, mainSha: string, inertChecked: boolean): Promise<{ policy: Policy; ctx: ClassifyContext } | undefined> {
  const s = p.settings, policyFile = s.localFirst.policyFile, plansDir = s.plans.dir;
  if (!p.policy || !p.nodes) return undefined;
  const read = await readPolicy(p.policy, repo, mainSha, policyFile, settingsPolicy(s)).catch((e: unknown) => ({ error: String(e) }));
  if ("error" in read) return undefined;
  return { policy: read.policy, ctx: { glob: globMatch, plansDir, isSplit: (x) => isSplitFile(plansDir, x), policyFile, inertChecked } };
}

/** What a branch resolves to: the repository, or the live records that make it ambiguous. */
type Resolved = { ok: true; repo: string | undefined } | { ok: false; held: BranchRecord[] };
/** The repository of a named branch (issue §2.1, §5.1): the record that holds it, which knows `repo` and `worktree`. Only a live
 *  record counts (`LIVE`, `branches.ts`): a merge leaves its record at `merged`, and a settled one would make every other
 *  repository's same-named branch ambiguous for good (the review's finding). `repo`: the caller's working directory answers only
 *  when no live record holds it (a hand-made branch, a session that never called `start_branch`); `held`: every live record, so
 *  the caller refuses the ambiguity instead of picking one (§5.2). The merge queue reads the same lookup, so its lock is the
 *  pipeline's repository. */
async function repoOf(p: Pick<MergePorts, "git" | "branches">, branch: string, cwd: string): Promise<Resolved> {
  const held = p.branches.byBranch(branch).filter((r) => LIVE.includes(r.state));
  if (held.length > 1) return { ok: false, held };
  return { ok: true, repo: held.length === 1 ? held[0]!.repo : await p.git.root(cwd) };
}
/** §5.2: several repositories hold a record for the branch. None is picked; every one is named. `no-worktree` is this step's
 *  reason (the branch's work is not here to be merged): the outcome log's `merge.reason` list (docs/outcome-log.md) has no code
 *  of its own, and its `reason` values only grow with a schema note. */
const ambiguous = (branch: string, repos: readonly string[]): MergeResult =>
  done("refused", "no-worktree", `${branch} is recorded in more than one repository (${repos.join(", ")}); request_merge takes no `
    + "repository, so start the branch there with start_branch and request the merge without a branch");

async function pipeline(p: MergePorts, input: Input, cwd: string, seen: Seen): Promise<MergeResult | "moved"> {
  const s = p.settings, g = s.mergeGate, git = p.git;
  // ── 1 resolve: the repository, the branch (given, else the active one), its worktree, the main branch, the commit ──
  const active = p.branches.active() ?? p.branches.latest(["fixer", "blocked"]);
  const named = typeof input.branch === "string" && input.branch !== "";
  const branch = named ? input.branch!.replace(/^refs\/heads\//, "") : active?.branch;
  if (branch === undefined) return done("refused", "no-worktree", "no branch is given and none is active; start_branch makes one");
  seen.branch = branch;
  const found = named ? await repoOf(p, branch, cwd) : { ok: true as const, repo: active?.repo };
  if (!found.ok) return ambiguous(branch, found.held.map((r) => r.repo));
  const repo = found.repo;
  if (repo === undefined) return gitError(`${cwd} is not in a git repository`);
  await refreshFacts({ git, store: p.branches, settings: s }, repo); // D39
  let main: { name: string; sha: string } | undefined;
  for (const name of g.mainBranches) { const sha = await git.sha(repo, name); if (sha !== undefined) { main = { name, sha }; break; } }
  if (!main) return gitError(`none of the main branches (${g.mainBranches.join(", ")}) exists in ${repo}`);
  // TREE-7 a: a node merges into its parent node's branch; the root and a nodeless branch into main
  const target = await targetOf(git, repo, p.nodes?.tree.tree(), branch, main);
  if (!target) return gitError(`the parent branch of ${branch} does not exist in ${repo}`);
  let rec = p.branches.get(repo, branch);
  if (rec?.state === "fixer" && p.fixerGone?.(rec.fixer)) { // review F5: a vanished fixer gives the branch back
    const { fixer: _gone, ...rest } = rec;
    rec = { ...rest, state: "active" };
    p.branches.update(rec);
  }
  const x = { branch, main: target.name }; // review M2: `behind` names the target (a node's parent branch)
  /** A blocked plan-bound branch (design §3.4.4): its text names amend_plan and the open remediation-failed trigger. */
  const blockedOf = (r: MergeResult): MergeResult => {
    const plan = rec?.plan;
    if (r.reason !== "blocked" || !plan) return r;
    const t = p.plans?.openTriggers(plan.slug).find((y) => y.kind === "remediation-failed" && y.task === plan.id);
    return { ...r, detail: reasonText("blocked", { branch, plan: plan.slug }) + opened(t?.id) };
  };
  const isMain = g.mainBranches.includes(branch);
  const wt = isMain ? undefined : (await git.worktrees(repo)).find((w) => w.branch === branch && !w.prunable);
  if (!wt) { // a branch without a worktree: its state says more than its missing worktree
    const why = refusal({ isMain, state: rec?.state, dirty: false, behind: false });
    return blockedOf(refuse(why ?? "no-worktree", { ...x, fixer: rec?.fixer ?? "" }));
  }
  const tip = await git.sha(wt.dir, "HEAD");
  if (tip === undefined) return gitError(`cannot read HEAD of ${wt.dir}`);
  let commit: string = tip; // MQ-2: the rebased commit after the rebase
  const self = p.nodes && nodeOfBranch(p.nodes.tree.tree(), branch), open = self ? openChildren(self) : [];
  const lf = self?.profile === "local-first"; // the local-first gate (LF5, LF6): no size refusal, the reviewer by class and size
  // SIZE-8 (RET-1 b): a local-first node, and any branch of a local session, is never refused on size; above `large` it is reviewed
  // on the over-cap input, by the tiers of the session's strategy
  const unsized = lf || p.local?.() === true, tiers = p.nodes?.strategy ?? localFirst(s);
  // ── 2 refuse ── (MQ-2: a local-first node behind its target is rebased below, after the cheap refusals, not refused)
  const behind = !(await git.isAncestor(repo, target.sha, commit)), rebase = lf && behind && git.rebase !== undefined;
  const why = refusal({ isMain, state: rec?.state, dirty: await git.dirty(wt.dir), behind: behind && !rebase });
  if (why) return blockedOf(refuse(why, { ...x, worktree: wt.dir, fixer: rec?.fixer ?? "" }, commit));
  // review M1 (D65): a node with a started child not merged yet is blocked by it (no reason of its own: the closed lists, R14)
  // CON-7 (LF8.T12): a node its ladder stopped takes no further contact: its merge is refused before the checks and the review
  const stopped = (n: Node | undefined): MergeResult | undefined => n?.ladder.includes("stop")
    ? { ...refuse("blocked", x, commit), detail: `${branch} is blocked: the ladder stopped node ${n.id} (${n.ladder.join(", ")}); decide with the user how to go on` }
    : undefined;
  const halt = stopped(self);
  if (halt) return halt;
  if (open.length) {
    const names = open.map((id) => nodeOf(p.nodes!.tree.tree(), id)?.branch ?? id).join(", ");
    return { ...refuse("blocked", x, commit), detail: `${branch} has started children that are not merged: ${names}; merge them first (request_merge)` };
  }
  // REV-8 (LF6.T12, D59): local-first refuses a dirty target checkout (main's, a parent node's worktree) with the cheap refusals,
  // before the checks and any contact; the legacy gate finds it at the move (step 9), after the review. Step 9 probes again.
  if (lf) {
    const there = (await git.worktrees(repo)).find((w) => w.branch === target.name && !w.prunable);
    if (there && await git.dirty(there.dir)) {
      return target.parent ? refuse("dirty", { ...x, worktree: there.dir }, commit) : refuse("main-dirty", { checkout: there.dir }, commit);
    }
  }
  // MQ-2 (LF11.T4; S45): the rebase onto the target's tip, in the node's worktree; a new commit and tree are reviewed again (the
  // approval is keyed by both). A conflict is aborted and refused (`conflict`).
  let rebased = false;
  if (rebase) {
    const rb = await git.rebase!.run(wt.dir, target.sha);
    if (!rb.ok) {
      // rv-lf11 M1: an abort that fails leaves the worktree mid-rebase (HEAD detached): said so, no fix spawned on it
      const ab = await git.rebase!.abort(wt.dir);
      if (!ab.ok) {
        return gitError(`rebasing ${branch} onto ${target.name} stopped${rb.conflicts.length ? ` with conflicts in ${rb.conflicts.join(", ")}` : ""} `
          + `and its abort failed (${ab.err}): a rebase is in progress in ${wt.dir}; run \`git rebase --abort\` there, then request the merge again`, commit);
      }
      if (!rb.conflicts.length) return gitError(`cannot rebase ${branch} onto ${target.name}: ${rb.err}`, commit);
      const no = refuse("conflict", { ...x, paths: rb.conflicts.join(", ") }, commit);
      if (self) seen.fix = { node: self.id, target: target.name, kind: "conflict", failure: no.detail }; // MQ-3
      return no;
    }
    const now = await git.sha(wt.dir, "HEAD");
    if (now === undefined) return gitError(`cannot read HEAD of ${wt.dir}`);
    // rv-lf11 M4: the history before the rebase holds the batch ranges reviewed on it (D120 reads it, `rebases`)
    if (self && p.nodes) p.nodes.tree.apply({ op: "rebase", node: self.id, from: tip, to: now, onto: target.sha });
    commit = now;
    rebased = true;
  }
  // D85, Q26 (LF11.T5a): a local-first root merging into a main branch sheds the router's split files first, in one commit on its
  // branch; the checks, the review and the approval are of that commit (a retry finds none left: the same commit)
  if (lf && !target.parent) {
    const dropped = await dropSplitFiles(git, wt.dir, s.plans.dir, branch);
    if (dropped && !dropped.ok) return gitError(dropped.errors.join("; "), commit);
    if (dropped) commit = dropped.value;
  }
  // ── plan-bound (L7): the plan at the commit has the approved skeleton ──
  let bound: Bound | undefined;
  if (rec?.plan && p.plans) {
    bound = await boundOf(p, p.plans, repo, rec.plan, main.sha, commit);
    if (!bound) return refuse("plan-changed", {}, commit);
  }
  /** Opens a trigger for this branch's unit; its id. */
  const trigger = (b: Bound, kind: "non-whitelisted" | "over-budget" | "regression"): string | undefined => p.plans?.open(b.rec.slug, kind, b.id);
  // ── 3 size (a tick-only plan change counts toward none; a plan-bound branch by its plan budget); local-first never refuses
  //    on size (SIZE-8): the reviewer follows the actual size, without the router's split files (SIZE-2, D85) ──
  const st = await git.numstat(repo, target.sha, commit); // TREE-7 b: the size against the target
  if (st === undefined) return gitError(`cannot diff ${target.name}...${commit}`, commit);
  const z = sizeOf(lf ? withoutSplits(st, s.plans.dir) : st, bound?.file, bound?.tick !== undefined), lim = budgetOf(s, bound);
  seen.nLines = z.lines;
  seen.nFiles = z.files;
  if (!unsized && (z.lines > lim.lines || z.files > lim.files)) {
    const r = refuse("size", { lines: String(z.lines), files: String(z.files), maxLines: String(lim.lines), maxFiles: String(lim.files) }, commit);
    return bound ? { ...r, detail: r.detail + opened(trigger(bound, "over-budget")) } : r;
  }
  // ── 4 scope (plan-bound): the unit's files ∪ create, or the plan file ticked for the unit's own tasks; a package node
  //    (TREE-14) by its contract: its split child's files, none of its forbidden, the router's split files exempt (D85) ──
  const nodes = p.nodes?.tree.tree(), pkgNode = nodes && nodeOfBranch(nodes, branch), pkg = nodes && pkgNode && contractOf(nodes, pkgNode);
  if (pkg) {
    const out = st.map((f) => f.path).filter((f) => !isSplitFile(s.plans.dir, f) &&
      (!pkg.files.some((g) => globMatch(g, f)) || (pkg.forbidden ?? []).some((g) => globMatch(g, f))));
    if (out.length) return { ...refuse("scope", {}, commit), detail: `the node changes files outside its package contract (${pkgNode!.id}): ${out.join(", ")}` };
  }
  if (bound) {
    const allowed = new Set(bound.tasks.flatMap((x) => [...x.files, ...(x.create ?? [])]));
    const own = new Set(bound.tasks.map((x) => x.id));
    const out = st.map((f) => f.path).filter((f) => (f === bound!.file ? bound!.changed && !bound!.tick?.every((id) => own.has(id)) : !allowed.has(f)));
    if (out.length) {
      const r = refuse("scope", {}, commit);
      return { ...r, detail: `${r.detail}: ${out.join(", ")}${opened(trigger(bound, "non-whitelisted"))}` };
    }
  } else if (p.plans) {
    // review L7 F11: a branch without a plan never changes an approved plan's file (it would leave the plan plan-changed)
    const files = new Set(p.plans.all().filter((r) => r.repo === repo).map((r) => r.file));
    const hit = st.map((f) => f.path).filter((f) => files.has(f));
    if (hit.length) {
      return { ...refuse("plan-changed", {}, commit),
        detail: `the branch changes the approved plan file ${hit.join(", ")}; a plan changes only through amend_plan (or a plan-bound branch's tick)` };
    }
  }
  // ── 5 checks: the branch check (a plan unit's from the plan), then mergeGate.extraChecks, then the merged tasks' checks per
  //    plans.regression, in the worktree; the first failure refuses ──
  const checks: CheckRun[] = [];
  // TREE-8 (LF11.T8, D76): a local-first node's merge up runs its merged children's checks too, on the rebased tree
  const mine = bound ? bound.tasks.map((x) => x.check) : rec?.check ? [rec.check] : [];
  const own = lf && self ? checksFor(self, mine) : mine;
  const earlier = bound && s.plans.regression !== "off" ? regressionTasks(s, bound, p.branches.all()) : [];
  // review F7: the branch check (a plan unit's checks and its regression checks too) is the model's text; the git classifier
  // reads each before the router runs any
  for (const cmd of [...own, ...earlier.map((x) => x.check)]) {
    const why = await vetCheck({ git, store: p.branches, settings: s }, cmd, wt.dir, branch);
    if (why !== undefined) return done("refused", "check", `the check \`${cmd}\` was not run: ${why}`, commit);
  }
  const runs = [...own.map((cmd) => ({ cmd })), ...g.extraChecks.map((cmd) => ({ cmd })), ...earlier.map((x) => ({ cmd: x.check, of: x.id }))];
  for (const c of runs) {
    if (p.signal?.aborted) return aborted(commit); // review F11: Esc stops the checks, not only the review
    const r = await p.run(c.cmd, wt.dir, s.checkTimeoutSec * 1000, p.signal);
    if (p.signal?.aborted) return aborted(commit);
    checks.push({ cmd: c.cmd, exit: r.exit, output: tailOf(r.output) });
    if (r.exit === 0) continue;
    seen.red = true;
    const no = refuse("check", { cmd: c.cmd, exit: String(r.exit), tail: tailOf(r.output) }, commit);
    if (lf && self) seen.verify = { node: self.id, failure: `\`${c.cmd}\` exit ${r.exit}\n${tailOf(r.output)}` }; // M2: after the release
    if (lf && self) seen.fix = { node: self.id, target: target.name, kind: "red", failure: reasonText("check", { cmd: c.cmd, exit: String(r.exit), tail: tailOf(r.output) }) }; // MQ-3
    return "of" in c && bound ? { ...no, detail: `${no.detail}\n(a regression of ${c.of}; trigger ${trigger(bound, "regression")} is open)` } : no;
  }
  // ── 6 red run (a branch without a plan; its own check only). A plan unit's ran at plan time (§3.5.2): `vacuousCheck` ──
  const red: Red = bound ? (bound.tasks.some((x) => x.vacuousCheck) ? "passed" : "failed")
    : g.redRun && rec?.check ? await redRun(p, repo, target.sha, rec.check) : "skipped"; // TREE-7 c: at the target
  if (p.signal?.aborted) return aborted(commit);
  // ── local-first (LF6.T8): the class, after the checks (CLS-3); the reviewer by the class and the diff's actual tier (REV-1) ──
  let choice: ReviewerChoice | undefined, line: ReviewFields | undefined, drawn: Arms = {};
  let counted: Pick<ContactRecord, "class" | "tier"> | undefined; // a local-first review's contact (CON-2): the class and drawn tier
  let batchLeaf: BatchLeaf | undefined, batchLimit = BATCH_CAP, batched = false; // CON-9: this leaf in its parent's batches (E4 on); its cap (E5)
  // S45 (LF11.T8b, T8c): a node with merged children takes the integration contact at its review point (CON-13), else it merges
  // on its level checks only (CON-14)
  const merging = lf && self!.merged.length > 0;
  let checksOnly = false;
  if (lf) {
    const lfs = p.nodes!.strategy, arms = p.nodes!.arms(), at = await policyAt(p, repo, main.sha, g.extraChecks.length > 0);
    const c = at ? lfs.classify(st, at.policy, at.ctx) : FAIL_CLOSED;
    const actualTier = lfs.tierOfLines(z.lines), tier = lfs.sessionTier(arms);
    // REV-2 (LF14.T1; review lf56 m9, lf14 H1): E3 is a draw of this review (its unit is the node and the commit: a new commit is a
    // new review, the same commit keeps its draw, and a parent's review of the commit its last child merged into it by
    // fast-forward is another review), never of the session: the reviewer reads the review's arms, its lines carry them
    drawn = p.nodes!.reviewArms(`${self?.id ?? branch}:${commit}`);
    // S50 (LF11.T8a): an integration's reviewer from its combined diff (the leaf table's, by construction the same choice)
    choice = merging && at ? integrationReviewer({ files: st }, at.policy, drawn, { strategy: lfs, ctx: at.ctx }).choice
      : lfs.reviewer({ cls: c.cls, actual: actualTier, inertLike: c.inertLike, review: drawn });
    drawn = reviewLineArms(drawn, choice); // REV-5: E17 is an arm of the strata's reviews only
    if (merging) {
      const n = self!;
      checksOnly = !lfs.points({ depth: n.depth, kind: n.kind, children: n.split?.children.length ?? 0, cls: c.cls, lines: z.lines }, p.nodes!.arms(n.id)).integrationReview;
    }
    Object.assign(seen, { class: c.cls, classBy: c.why, tier, actualTier, node: self!.id });
    counted = { class: c.cls, tier };
    line = { class: c.cls, classBy: c.why, tier, actualTier, ...(choice.reviewer !== "none" && { reviewer: choice.reviewer }), binding: choice.binding };
    // REV-3 (LF6.T10; decision lf56-fix, review m1): elevated = Opus plus an orthogonal check, before any ticket: a configured
    // extra check (they all passed: a failing one refused at step 5) or a red run that failed at the target (design §5.4 lists
    // them as alternatives); a red run that passed is no orthogonal check by itself, and its "may be vacuous" note reaches the review
    const orthogonal = g.extraChecks.length > 0 || red === "failed";
    const why = red === "passed" ? `the check passes at ${target.name} too (the red run: it may be vacuous) and no mergeGate.extraChecks entry ran`
      : `no red run failed at ${target.name} and no mergeGate.extraChecks entry ran`;
    if (choice.orthogonal && !orthogonal) return done("refused", "check", `an elevated change (${c.why.join(", ")}) needs an orthogonal check: ${why}`, commit);
    // CON-9 (LF8.T18): E4 on, a leaf merging into its parent node is a batch candidate; batched, it merges with its checks only
    // (no review here: its batch's review runs before the parent merges up)
    if (arms.E4 === "on" && !self!.split && self!.parent !== undefined && target.parent?.id === self!.parent) {
      batchLeaf = { id: self!.id, cls: c.cls, actual: actualTier, lines: z.lines, base: target.sha, head: commit };
      batchLimit = batchCap(arms); // E5 (LF16.T2): one cap for the decision and the op below (rv-lf16 minor 1)
      batched = joins(batchLeaf, batchLimit); // rv-lf8 m4: decided once, the leaf's and the cap's alone (the op after the merge agrees)
    }
    // CON-9: a parent's batches not reviewed yet, one review each, before its own review and its merge up
    for (const b of (self!.batches ?? []).filter((x) => !x.reviewed)) {
      if (p.signal?.aborted) return aborted(commit);
      const r = await reviewBatch(p, { repo, mainSha: main.sha, self: self!, batch: b, commit, worktree: wt.dir, rec, checks, extra: g.extraChecks.length > 0, seen });
      if (r) return r;
    }
  }
  // ── 7 approval reuse: (repo, branch, commit, tree) ──
  const tree = await git.tree(repo, commit);
  if (tree === undefined) return gitError(`cannot read the tree of ${commit}`, commit);
  const key: ApprovalKey = { repo, branch, commit, tree };
  // review lf56 m6: local-first reuses an approval only from a reviewer at least as strong as the current choice
  // CON-14 (LF11.T8c): a merge on checks only has no review id (an approval of an earlier review is not reused)
  let reviewId = checksOnly ? undefined : p.approvals.find(key, choice && strength(choice.reviewer, choice.binding));
  // REV-10 (LF6.T11): an inert change (every file inert, a configured extra check passed) merges without a review
  /** CON-8 (iii): the review this call ran. `arms`: the review's own line arms (E17 and its node's unit arms, m6). `unit`: the draw's key, absent = `reviewId` (rv-lf18 M2: a failed advisory review has no verdict, its key is the commit's). */
  let shadowed: { reviewId: string; input: string; paths: string[]; arms: readonly string[]; unit?: string } | undefined;
  if (!batched && !checksOnly && reviewId === undefined && choice?.reviewer !== "none") {
    // ── 8 review: the merge overseer in the main checkout, the worktree by its absolute path (LD14) ──
    // review lf56 m7: local-first budgets the diff from its own numstat (every file, the split files too), so it is never cut
    // below `over`; the legacy gate from mergeGate.maxDiffLines/maxDiffFiles (what its size gate lets through)
    // CON-1 (LF8.T3): a local-first node's round is its rejections + 1; a re-review reads only the changes since the node's last
    // reviewed commit (`node.reviewed`), while that is an ancestor of this commit (a rebase: the whole diff again)
    const round = (rec?.rejections ?? 0) + 1, last = lf ? self!.reviewed : undefined;
    const since = last !== undefined && last !== commit && await git.isAncestor(repo, last, commit) ? last : undefined;
    const from = since ?? target.sha, dst = since === undefined ? st : await git.numstat(repo, since, commit);
    if (dst === undefined) return gitError(`cannot diff ${since}...${commit}`, commit);
    const globs = riskGlobsOf(s), paths = st.map((f) => f.path);
    const budget = diffBudget(unsized ? { maxDiffLines: linesOf(dst), maxDiffFiles: dst.length } : g);
    // SIZE-8 (local-first): above `large` is an over-cap review of the whole diff's riskiest hunks (a cut diff, which the
    // numstat's budget should never give, too)
    let overCap = unsized && tiers.tierOfLines(since === undefined ? z.lines : sizeOf(withoutSplits(dst, s.plans.dir)).lines) === "over";
    let diff = overCap ? "" : await git.diff(repo, from, commit, budget); // TREE-7 c: the diff against the target
    if (unsized && cutDiff(diff)) overCap = true;
    if (overCap) diff = await git.diff(repo, from, commit, Number.MAX_SAFE_INTEGER);
    if (!overCap && cutDiff(diff)) { // review F9: the review never approves hunks it did not see
      return done("error", "review-unavailable", `${reasonText("review-unavailable", {})}: the diff ${target.name}..${commit.slice(0, 7)} is longer than the review's ${budget} lines`, commit);
    }
    if (diff === "" && dst.length > 0) return gitError(`cannot read the diff ${since ?? target.name}..${commit}`, commit);
    // D120 (LF11.T8b; CON-9): an integration's diff leaves out the files only its batch-reviewed commits touched (on the histories
    // before and between the router's rebases, rv-lf11 M4); they stay in the numstat
    const fresh = merging && since === undefined ? nodeOf(p.nodes!.tree.tree(), self!.id) : undefined;
    const omit = fresh?.batches?.length ? await batchOnly(git, repo, { eras: erasOf(fresh, commit), batches: fresh.batches }) : new Set<string>();
    const batchedFiles = dst.map((f) => f.path).filter((f) => omit.has(f));
    if (batchedFiles.length) diff = withoutFiles(diff, dst, omit);
    const goal = bound ? (bound.tasks.length === 1 && bound.tasks[0]!.id === bound.id ? bound.tasks[0]!.goal : bound.milestone.goal) : rec?.goal;
    const invariants = bound ? [...bound.sk.invariants, ...bound.tasks.flatMap((x) => x.forbidden.map((f) => `${x.id} forbidden: ${f}`))].join("; ") : undefined;
    const risk = (f: string): boolean => globs.some((x) => globMatch(x, f));
    const facts = { goal, summary: input.summary, invariants, checks, red, risky: dst.map((f) => f.path).filter(risk), stat: dst, base: from, commit, diff,
      ...(since !== undefined && { round }), ...(batchedFiles.length > 0 && { batched: batchedFiles }) };
    const text = overCap ? overCapReview(facts, s.localFirst.overCapBytes, risk) : reviewInput({ ...facts, maxLines: budget });
    const clock = p.now ?? Date.now, t0 = clock();
    const rereview = since !== undefined || (rebased && last !== undefined); // CON-1, MQ-2
    if (rereview) seen.rereview = true;
    let tried: { member: string; model: string } | undefined, lastId: string | undefined; // the last attempt that ran (a failed review's contact), its line's id
    // LF17.T2 (D131): the review line carries its node's unit arms (E8 of the node, E10 of its package, E6–E9 of its request) too
    const lineArms = armsToLines({ ...drawn, ...(self && p.nodes!.units(self.id)) });
    const out = await p.overseer.run({ role: merging ? "integration" : "merge", input: text, onAttempt: (a, id) => { tried = a; lastId = id; }, cwd: p.branches.facts.mainCheckout.get(repo) ?? repo, worktree: wt.dir,
      submit: verdictSubmit(new Set(paths)), commit, branch, signal: p.signal, ...(overCap && { overCap }),
      ...(lineArms.length > 0 && { arms: lineArms }), ...(lf && { retryTransient: true }), ...(choice && { choice }),
      ...(line && { line: rereview ? { ...line, rereview: true } : line }) });
    // CON-2 (LF8.T3): a local-first review is a counted contact on its node; a verdict carries the reviewed commit into the tree
    if (counted && (out.ok || tried !== undefined)) {
      createContacts(p.nodes!.tree, p.nodes!.log).record({ node: self!.id, kind: merging ? "integration" : "review", shape: "bounded", ...counted, round,
        durationMs: Math.max(0, clock() - t0),
        ...(out.ok ? { member: out.member, model: out.model, reviewId: out.reviewId, commit, outcome: approve(out.value.findings) ? "approve" : "revise" }
          : { ...tried!, outcome: out.outcome === "timeout" || out.outcome === "invalid" ? out.outcome : "error" }) });
    }
    // REV-4 (LF6.T9; review lf56 m2): an advisory reviewer's verdict is logged (`binding: false`) and never blocks, nor does its
    // failure (timeout, invalid, error: the merge has no review id and records no approval); an Esc still aborts
    const advisory = choice?.binding === false;
    if (!out.ok && (out.outcome === "aborted" || !advisory)) {
      const r: MergeReason = out.outcome === "aborted" ? "aborted" : "review-unavailable";
      return done("error", r, out.why ? `${reasonText(r, {})}: ${out.why}` : reasonText(r, {}), commit); // a cap or a full member (L4 note)
    }
    if (out.ok && !approve(out.value.findings) && !advisory) {
      // Review F8: a branch without a record (D40) gets a hand-made one, which holds its counts and is never active.
      const now = p.branches.get(repo, branch) ?? { repo, branch, worktree: wt.dir, base: target.sha, state: "active" as const, rejections: 0, fixerRuns: 0, handmade: true as const };
      const rej: BranchRecord = { ...now, rejections: now.rejections + 1 }, findings = out.value.findings.map(findingLine);
      const answer = { commit, reviewId: out.reviewId, findings };
      // CON-1 (LF8.T3): local-first has no gate fixer (it is the ladder's hand-off step): revise until the node's E10 rounds are used
      // up, then the escalation ladder
      if (counted && p.ladder) {
        p.branches.update(rej);
        // S50 (LF11.T8b): an integration has no review rounds: its revise enters the ladder at once (no split: TREE-10)
        if (merging) {
          seen.ladder = { node: self!.id, reason: "check", failure: findings.join("\n"), reviewId: out.reviewId, commit }; // M2: after the release
          return { status: "revise", detail: `${REVISE_TEXT}; an integration review has no rounds`, ...answer };
        }
        const n = self!, rounds = p.nodes!.strategy.points({ depth: n.depth, kind: n.kind, children: n.split?.children.length ?? 0,
          cls: counted.class, lines: z.lines }, p.nodes!.arms(n.id)).rounds;
        if (rej.rejections < rounds) return { status: "revise", detail: REVISE_TEXT, ...answer };
        seen.ladder = { node: n.id, reason: "check", failure: findings.join("\n"), reviewId: out.reviewId, commit }; // M2: after the release
        return { status: "revise", detail: `${REVISE_TEXT}; the review rounds are used up (${rounds})`, ...answer };
      }
      // S28: a fixer round rejected again with fixerRounds used up blocks the branch; else the fixer after enough rejections.
      if (rej.fixerRuns >= g.fixerRounds && rej.fixerRuns > 0) {
        p.branches.update({ ...rej, state: "blocked" });
        // a plan-bound branch opens remediation-failed (design §3.4.4, §3.5.5)
        const detail = bound ? reasonText("blocked", { branch, plan: bound.rec.slug }) + opened(p.plans?.open(bound.rec.slug, "remediation-failed", bound.id)) : reasonText("blocked", { branch });
        return { status: "refused", reason: "blocked", detail, ...answer };
      }
      if (p.fixer && g.fixerRounds > 0 && rej.rejections >= g.rejectionsBeforeFixer) { // review F11: fixerRounds 0 = no fixer
        const card = fixerCard(paths, out.value.findings, rec?.check);
        const fx = await p.fixer({ worktree: wt.dir, reviewId: out.reviewId, brief: fixerBrief(card),
          message: fixerMessage({ branch, worktree: wt.dir, reviewId: out.reviewId, findings }) });
        if (fx.ok) {
          p.branches.update({ ...rej, state: "fixer", fixer: fx.name, fixerRuns: rej.fixerRuns + 1 });
          return { status: "fixer", detail: reasonText("fixer-running", { fixer: fx.name }), ...answer };
        }
        p.branches.update(rej);
        return { status: "revise", detail: `${REVISE_TEXT}; the fixer could not start: ${fx.reason}`, ...answer };
      }
      p.branches.update(rej);
      return { status: "revise", detail: REVISE_TEXT, ...answer };
    }
    if (out.ok) {
      reviewId = out.reviewId;
      shadowed = { reviewId, input: text, paths, arms: lineArms };
      // owner, 2026-12-15: a review that ran under a `/force reviewer` override is recorded as the member that ran, beside the
      // class's reviewer, and ranked by the family of the model it ran on; every other approval is what review lf56 m6 left it
      p.approvals.add(key, reviewId, choice && { reviewer: choice.reviewer, binding: choice.binding,
        ...(out.forced && { member: out.member, model: out.model }) }); // never "none" here
    } else if (armsToLines(drawn).some((a) => a.startsWith("E17="))) {
      // rv-lf18 M2 (REV-11): an advisory E17 review that gave no verdict (it let the merge go) is shadowed at the same share, keyed by the
      // commit: the shadowed subset must not exclude the reviews that failed, a failure that differs by arm (qwen fails more often)
      shadowed = { reviewId: lastId ?? `${branch}@${commit}`, input: text, paths, arms: lineArms, unit: `${branch}@${commit}` };
    }
  }
  // ── 9 merge: fast-forward only (LD7), so main's tree is the reviewed and checked one ──
  if ((await git.sha(wt.dir, "HEAD")) !== commit) return "moved";
  // rv-lf8 m3: the ladder may have stopped the node while its checks and review ran (a breaker trip): the node read again
  const late = self && stopped(nodeOf(p.nodes!.tree.tree(), self.id));
  if (late) return { ...late, ...(reviewId !== undefined && { reviewId }) };
  // TREE-7 d: a node's merge into its parent node advances the parent in its worktree and never pushes; into main, as today
  const adv = target.parent ? await advanceParent(git, repo, target, commit) : await advanceMain(p, repo, main, commit);
  if (!adv.ok) {
    const no = adv.reason === "main-dirty" ? refuse("main-dirty", { checkout: adv.checkout }, commit)
      : adv.reason === "dirty" ? refuse("dirty", { ...x, worktree: adv.worktree }, commit) : gitError(adv.err, commit);
    return { ...no, reviewId };
  }
  Object.assign(seen, { base: target.sha, target: target.name, repo, repoId: await repoIdOf(git, repo) }); // LOG-1: what a revert needs
  // Issue §5.2: the repository, or a merge of another repository goes unnoticed
  let detail = `merged ${branch} into ${target.name} at ${commit.slice(0, 7)} in ${repo}${adv.push}`;
  const pushed = adv.pushed;
  // CON-9: the leaf joins its parent's batch, or closes the open one; batched, the parent reviews it before it merges up
  const unbatched = batchLeaf && p.nodes!.tree.apply({ op: "batch", node: target.parent!.id, leaf: batchLeaf, cap: batchLimit });
  if (batched) {
    detail += unbatched === undefined ? `; its review is batched (CON-9): one review of the batch runs before ${target.name} merges up`
      : `; its review was deferred to a batch the tree did not record (${unbatched}): ask for a review of ${commit.slice(0, 7)}`;
  }
  // TREE-11: the node is merged (its parent counts it), one op and one `node` line
  const node = p.nodes && nodeOfBranch(p.nodes.tree.tree(), branch);
  if (p.nodes && node && p.nodes.tree.apply({ op: "state", node: node.id, state: "merged" }) === undefined) {
    const now = nodeOf(p.nodes.tree.tree(), node.id);
    if (now) p.nodes.log.node(nodeLine(now, p.nodes.strategy.sessionTier(p.nodes.arms())));
    const up = target.parent && nodeOf(p.nodes.tree.tree(), target.parent.id);
    if (lf && up && fitDue(up)) seen.fit = up.id;
  }
  // CON-8 (LF8.T16): after the merge, never before it nor in its way: an inert merge (no review) or this call's gate review is a
  // spot unit (its draw decides), offered after the merge line (`requestMerge`); the reviewer reads the main checkout
  if (lf && p.spot && counted) {
    const at = { cwd: p.branches.facts.mainCheckout.get(repo) ?? repo, node: { id: self!.id, ...counted }, ...(line && { line }), commit, branch };
    if (shadowed) {
      const sh = shadowed;
      seen.spot = ({ ...at, sample: "shadow", unit: sh.unit ?? sh.reviewId, of: sh.reviewId, targets: new Set(sh.paths), input: async () => spotInput.shadow(sh.reviewId, sh.input),
        arms: sh.arms }); // REV-11: the shadowed review's arms (E17 decides the share; with its node's unit arms, m6, they ride the shadow's line)
    } else if (reviewId === undefined && choice?.reviewer === "none") {
      const from = target.sha;
      seen.spot = ({ ...at, sample: "inert", unit: `${branch}@${commit}`, of: branch, targets: new Set(st.map((f) => f.path)),
        input: async () => spotInput.inert(branch, target.name, commit, await git.diff(repo, from, commit, Number.MAX_SAFE_INTEGER)) });
    }
  }
  // A branch the router made becomes `merged` and is cleaned up; one made by hand (D40, with or without a hand-made record of its
  // rejections) is left as it is (review F8).
  const now = p.branches.get(repo, branch);
  if (now && !now.handmade) {
    const merged: BranchRecord = { ...now, state: "merged" };
    p.branches.put(merged);
    if (s.worktrees.removeAfterMerge) {
      const why = await cleanupBranch({ git, store: p.branches, settings: s }, merged, target.name);
      // LT-3 (router 0.9.0, qf): say what the cleanup removed, so the coordinator does not clean up again; a failed or partial
      // cleanup (the worktree gone, `branch -d` refused) reports only its failure (L5)
      detail += why ? `; ${why}` : `; removed worktree ${merged.worktree} and branch ${merged.branch} (nothing left to clean up)`;
    }
  }
  return { status: "merged", detail, commit, reviewId, ...(pushed !== undefined && { pushed }) };
}

/** CON-9 (LF8.T18): one review of a batch of `self`'s leaves, before `self` merges up: the parent's range `base..head` (after a
 *  revise `base..` the parent's tip, the fix with it), classed and sized as a leaf's diff (the reviewer by REV-1, the review's
 *  arms without E17: REV-5), `review.batch` = its leaves; a counted contact of the parent that leaves its reviewed commit alone.
 *  Approved, advisory or without a reviewer (an inert batch): the batch is reviewed (undefined); a binding revise refuses the merge
 *  up as the parent's own review would (its rounds, then the ladder); a failed binding review is the merge's error. */
async function reviewBatch(p: MergePorts, x: { repo: string; mainSha: string; self: Node; batch: Batch; commit: string; worktree: string;
  rec: BranchRecord | undefined; checks: CheckRun[]; extra: boolean; seen: Seen }): Promise<MergeResult | undefined> {
  const { repo, self: n, batch: b } = x, s = p.settings, nodes = p.nodes!, lfs = nodes.strategy, to = b.revised ? x.commit : b.head;
  const mark = (outcome: "approve" | "revise"): void => { nodes.tree.apply({ op: "batch-review", node: n.id, head: b.head, outcome }); };
  const st = await p.git.numstat(repo, b.base, to);
  if (st === undefined) return gitError(`cannot diff ${b.base}...${to}`, x.commit);
  const c = await classOf(p, repo, x.mainSha, st, x.extra), lines = linesOf(withoutSplits(st, s.plans.dir));
  const actual = lfs.tierOfLines(lines), tier = lfs.sessionTier(nodes.arms());
  const drawn: Arms = Object.fromEntries(Object.entries(nodes.reviewArms(`${n.id}:batch:${b.base}..${to}`)).filter(([k]) => k !== "E17"));
  const choice = lfs.reviewer({ cls: c.cls, actual, inertLike: c.inertLike, review: drawn });
  const lineArms = armsToLines({ ...drawn, ...nodes.units(n.id) }); // LF17.T2 (D131): the batch's node's unit arms on its review line
  if (choice.reviewer === "none") { mark("approve"); return undefined; }
  const line: ReviewFields = { class: c.cls, classBy: c.why, tier, actualTier: actual, reviewer: choice.reviewer, binding: choice.binding, batch: [...b.leaves] };
  const globs = riskGlobsOf(s), risk = (f: string): boolean => globs.some((g) => globMatch(g, f));
  const budget = diffBudget({ maxDiffLines: linesOf(st), maxDiffFiles: st.length });
  let overCap = actual === "over", diff = overCap ? "" : await p.git.diff(repo, b.base, to, budget);
  if (cutDiff(diff)) overCap = true;
  if (overCap) diff = await p.git.diff(repo, b.base, to, Number.MAX_SAFE_INTEGER);
  if (diff === "" && st.length > 0) return gitError(`cannot read the diff ${b.base}..${to}`, x.commit);
  const what = `the batch review of ${b.leaves.join(", ")} (CON-9)`;
  const facts = { goal: x.rec?.goal, summary: `${what}: leaves merged into ${n.branch} with their checks only, reviewed together`, checks: x.checks,
    red: "skipped" as const, risky: st.map((f) => f.path).filter(risk), stat: st, base: b.base, commit: to, diff };
  const text = overCap ? overCapReview(facts, s.localFirst.overCapBytes, risk) : reviewInput({ ...facts, maxLines: budget });
  const clock = p.now ?? Date.now, t0 = clock(), round = (x.rec?.rejections ?? 0) + 1;
  let tried: { member: string; model: string } | undefined;
  const out = await p.overseer.run({ role: "merge", input: text, onAttempt: (a) => { tried = a; }, cwd: p.branches.facts.mainCheckout.get(repo) ?? repo,
    worktree: x.worktree, submit: verdictSubmit(new Set(st.map((f) => f.path))), commit: to, branch: n.branch, signal: p.signal, ...(overCap && { overCap }),
    ...(lineArms.length > 0 && { arms: lineArms }), retryTransient: true, choice, line });
  if (out.ok || tried !== undefined) {
    createContacts(nodes.tree, nodes.log).record({ node: n.id, kind: "review", shape: "bounded", class: c.cls, tier, round, durationMs: Math.max(0, clock() - t0),
      ...(out.ok ? { member: out.member, model: out.model, reviewId: out.reviewId, outcome: approve(out.value.findings) ? "approve" : "revise" }
        : { ...tried!, outcome: out.outcome === "timeout" || out.outcome === "invalid" ? out.outcome : "error" }) });
  }
  if (!out.ok && (out.outcome === "aborted" || choice.binding)) {
    const r: MergeReason = out.outcome === "aborted" ? "aborted" : "review-unavailable";
    return done("error", r, `${reasonText(r, {})}: ${what}${out.why ? `: ${out.why}` : ""}`, x.commit);
  }
  if (out.ok && !approve(out.value.findings) && choice.binding) {
    mark("revise");
    const findings = out.value.findings.map(findingLine), answer = { commit: x.commit, reviewId: out.reviewId, findings };
    const rec = p.branches.get(repo, n.branch), rejections = (rec?.rejections ?? 0) + 1;
    if (rec) p.branches.update({ ...rec, rejections });
    const rounds = lfs.points({ depth: n.depth, kind: n.kind, children: n.split?.children.length ?? 0, cls: c.cls, lines }, nodes.arms(n.id)).rounds;
    if (p.ladder && rejections >= rounds) {
      x.seen.ladder = { node: n.id, reason: "check", failure: findings.join("\n"), reviewId: out.reviewId, commit: x.commit }; // M2: after the release
      return { status: "revise", detail: `${REVISE_TEXT} (${what}); the review rounds are used up (${rounds})`, ...answer };
    }
    return { status: "revise", detail: `${REVISE_TEXT} (${what})`, ...answer };
  }
  mark("approve");
  return undefined;
}

// ── the request_merge tool (design §3.4.1; plan D48, D49) ──
/** Design §3.4.1, verbatim. */
export const REQUEST_MERGE_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    branch: { type: "string", description: "default: the active worktree's branch" },
    summary: { type: "string", maxLength: 500, description: "what the branch does, for the reviewer" },
  },
} as const satisfies Schema;
/** The tool's text (D48): `status: <s> (<reason>)`, the detail, one line per finding. */
export const mergeText = (r: MergeResult): string =>
  [`status: ${r.status}${r.reason ? ` (${r.reason})` : ""}`, r.detail, ...(r.findings ?? [])].join("\n");

/** `request_merge` (main session only): `ports(signal, input)` gives the pipeline its ports for one call, `ready` the session_start work
 *  it waits for. Invalid input is refused before anything runs; `isError` only for that and `status: "error"` (D48). */
export function requestMergeTool(ports: (signal: AbortSignal | undefined, input: Input) => MergePorts, ready: () => Promise<void> = async () => undefined): RouterTool {
  return {
    name: "request_merge",
    label: "Request merge",
    description: "Merge a branch into the main branch through the router's gate: refusals and the size limit first, then the checks, "
      + "then an independent review; an approved branch is fast-forwarded. Default: the active worktree's branch. Commit first.",
    parameters: REQUEST_MERGE_SCHEMA,
    async execute(_id, params, signal, _update, ctx) {
      const bad = check(REQUEST_MERGE_SCHEMA, params);
      if (bad.length) return errorReply(`invalid input: ${bad.join("; ")}`);
      await ready();
      const sig = signal instanceof AbortSignal ? signal : undefined;
      const r = await requestMerge(ports(sig, params as Input), params as Input, typeof ctx?.cwd === "string" ? ctx.cwd : process.cwd());
      return { content: [{ type: "text", text: mergeText(r) }], details: r, ...(r.status === "error" && { isError: true }) };
    },
  };
}

// ── bypass detection (design §3.4.6): main moved outside the gate ──
export type MainRef = { repo: string; branch: string; sha: string };
/** The last known main tip per repository (`task-router/main-ref`; the merge's step 9 writes it too), rebuilt from the session. */
export type MainRefs = { get(repo: string): MainRef | undefined; put(r: MainRef): void; observe(type: string, data: unknown): void; rebuild(entries: unknown[]): void };
const mainRefOf = (d: unknown): MainRef | undefined => {
  const x = d as Record<string, unknown> | null;
  return x !== null && typeof x === "object" && [x.repo, x.branch, x.sha].every((v) => typeof v === "string" && v !== "")
    ? { repo: x.repo as string, branch: x.branch as string, sha: x.sha as string } : undefined;
};
export function createMainRefs(append: (customType: string, data: unknown) => void): MainRefs {
  const refs = new Map<string, MainRef>();
  const observe = (type: string, data: unknown): void => {
    const r = type === MAIN_REF_TYPE ? mainRefOf(data) : undefined;
    if (r) refs.set(r.repo, r);
  };
  return {
    get: (repo) => refs.get(repo),
    put(r) { refs.set(r.repo, r); append(MAIN_REF_TYPE, { repo: r.repo, branch: r.branch, sha: r.sha }); },
    observe,
    rebuild(entries) {
      refs.clear();
      for (const e of entries) { const x = e as { customType?: unknown; data?: unknown } | null; if (typeof x?.customType === "string") observe(x.customType, x.data); }
    },
  };
}
export type Bypass = { repo: string; branch: string; from: string; to: string };
/** Reads each repository's main tip and compares it with the record: a moved tip is a bypass and updates the record; a
 *  repository seen the first time (or whose main branch changed name) is recorded silently. A repository without a main
 *  branch, or a failing read, is skipped. */
export async function checkBypass(d: { git: Git; settings: RouterSettings; refs: MainRefs }, repos: Iterable<string>): Promise<Bypass[]> {
  const out: Bypass[] = [];
  for (const repo of repos) {
    let main: { name: string; sha: string } | undefined;
    for (const name of d.settings.mergeGate.mainBranches) { const sha = await d.git.sha(repo, name); if (sha !== undefined) { main = { name, sha }; break; } }
    if (!main) continue;
    const rec = d.refs.get(repo);
    if (rec && rec.branch === main.name && rec.sha === main.sha) continue;
    d.refs.put({ repo, branch: main.name, sha: main.sha });
    if (rec && rec.branch === main.name) out.push({ repo, branch: main.name, from: rec.sha, to: main.sha });
  }
  return out;
}
/** Neutral wording: the router cannot tell who moved the ref (§3.4.6). */
export const bypassText = (b: Bypass): string =>
  `main moved outside the gate (${basename(b.repo)} ${b.branch} ${b.from.slice(0, 7)}→${b.to.slice(0, 7)})`;
export const bypassHint = (b: Bypass): string =>
  `<router-hint trip="gatebypass">${bypassText(b)}. The router does not revert it; merge into a main branch only with request_merge.</router-hint>`;
