// The advisory fit check (local-first spec TREE-9; design §5.2, §12.16; plan D77, D126, LF11.T9): once every child of a node's
// split has merged into it, one fresh local child (an overseer ticket, role `fit`, on the local reviewer, read-only) compares the
// combined result with the node's goal and submits `submit_fit`. It runs in the background and never blocks a merge (the
// deterministic checks stay the only gate). A `miss` adds exactly one fix package to the node's split (op `fit`; started, it is a
// node of kind `fix`) and sends one message to the main; a failed fix package enters the ladder at its first step like any
// package (its ladder lines say reason `fit`). Once per node: the fix package's own merge starts no second check.
import type { ContactOutcome } from "../outcome.ts";
import type { Arms, RiskClass, Strategy } from "../strategy/types.ts";
import type { Contacts } from "./contacts.ts";
import type { Git, Stat } from "./git.ts";
import type { OverseerPort } from "./merge.ts";
import type { SubmitSpec } from "./overseer.ts";
import { check, type Schema } from "./schema.ts";
import { linesOf } from "./size.ts";
import type { TreeStore } from "./treestore.ts";
import { isOpen, nodeOf, type Node, type SplitChild } from "./tree.ts";

/** The message to the main of a miss (one per miss: its fix package and how to start it). */
export const FIT_MESSAGE_TYPE = "task-router/fit";
/** spec §2.3 `submit_fit`. */
export type Fit = { verdict: "fit" | "miss"; reasons: string[] };
export const FIT_SCHEMA: Schema = {
  type: "object", additionalProperties: false, required: ["verdict", "reasons"],
  properties: {
    verdict: { type: "string", enum: ["fit", "miss"] },
    reasons: { type: "array", maxItems: 5, items: { type: "string", maxLength: 200 } },
  },
};
/** A valid fit result: the shape, no blank reason, and a miss says why (D126). */
export function fitCheck(raw: unknown): { ok: true; value: Fit } | { ok: false; reasons: string[] } {
  const shape = check(FIT_SCHEMA, raw);
  if (shape.length > 0) return { ok: false, reasons: shape };
  const x = raw as Fit, out: string[] = [];
  x.reasons.forEach((r, i) => { if (r.trim() === "") out.push(`$.reasons[${i}]: must not be empty`); });
  if (x.verdict === "miss" && x.reasons.length === 0) out.push("$.reasons: a miss names at least one reason");
  return out.length > 0 ? { ok: false, reasons: out } : { ok: true, value: { verdict: x.verdict, reasons: [...x.reasons] } };
}
/** `submit_fit`: a `fit` is the review line's `approve`, a `miss` its `revise`. */
export const fitSubmit: SubmitSpec<Fit> = {
  name: "submit_fit",
  description: "Submit the fit result: verdict fit when the combined result meets the node's goal, else miss with up to 5 reasons "
    + "(each at most 200 characters) naming what is missing. This ends the check.",
  parameters: FIT_SCHEMA,
  check: async (raw) => fitCheck(raw),
  outcome: (v) => (v.verdict === "fit" ? "approve" : "revise"),
};

/** TREE-9: the node's fit check is due: it is open, split, every child of its split merged, and it had no fit check (a contact)
 *  nor a fix package yet. */
export const fitDue = (n: Node): boolean => isOpen(n) && n.split !== undefined && n.split.children.length > 0
  && n.split.children.every((c) => n.merged.includes(c.slug)) && !(n.contacts.fit ?? 0) && n.fitFix === undefined;

/** S37's bounds of a package. */
const GOAL_CHARS = 400, MAX_FILES = 30;
/** The fix package of a miss (D126): slug `fix` (`fix-2`, … when taken), a goal from the reasons, the combined change's files (at
 *  most 30), an estimate of `lines` code lines (the session tier's budget), the node's check. */
export function fixChild(n: Node, reasons: readonly string[], files: readonly string[], lines: number, check: string): SplitChild {
  const taken = new Set(n.split?.children.map((c) => c.slug) ?? []);
  let slug = "fix";
  for (let i = 2; taken.has(slug); i++) slug = `fix-${i}`;
  const goal = `Make ${n.id}'s combined result meet its goal (the fit check missed): ${reasons.join("; ")}`;
  return { slug, goal: goal.length <= GOAL_CHARS ? goal : `${goal.slice(0, GOAL_CHARS - 2)} …`, files: files.slice(0, MAX_FILES),
    estimate: { lines, kind: "code" }, check };
}

/** The fit input's diff bound in characters (as a spot-check's). */
export const FIT_CHARS = 60_000;
const cut = (s: string): string => (s.length <= FIT_CHARS ? s : `${s.slice(0, FIT_CHARS)}\n[cut: ${s.length - FIT_CHARS} more characters]`);
/** The fit brief: what is checked and that it blocks nothing, the node's goal and check, its split, the combined numstat and diff. */
export function fitInput(n: Node, unit: { goal?: string; check?: string }, st: Stat, diff: string): string {
  return [
    `Fit check of node ${n.id} (advisory: it blocks no merge): every package of its split has merged into ${n.branch}.`,
    "Compare the combined result with the node's goal: does it meet the goal as a whole (the packages wired together, nothing the goal needs left out)?",
    `Goal: ${unit.goal ?? "none"}`,
    `Check: ${unit.check ?? "none"}`,
    `Split: ${n.split?.summary ?? "none"}`,
    ...(n.split?.children ?? []).map((c) => `- ${c.slug}: ${c.goal}`),
    `Numstat (${n.base.slice(0, 12)}..${n.branch}):`,
    ...st.map((f) => `${f.added}\t${f.deleted}\t${f.path}`),
    "The combined diff:",
    cut(diff.trimEnd()) || "(no changes)",
    "Answer with submit_fit: fit, or miss with the reasons (each names what is missing).",
  ].join("\n");
}

export type FitPorts = {
  overseer: Pick<OverseerPort, "run">; contacts: Pick<Contacts, "record">; tree: Pick<TreeStore, "tree" | "apply">;
  git: Pick<Git, "sha" | "numstat" | "diff">; strategy: Pick<Strategy, "sessionTier" | "tierBudget" | "tierOfLines">; arms(): Arms;
  /** The class of a numstat (the settings' policy, as the corrective's). */
  classify(files: Stat): RiskClass;
  /** The node's goal and check (its contract in its parent's split, else its branch record). */
  unit(n: Node): { goal?: string; check?: string };
  /** The main checkout (the ticket's cwd, LD14); the clock of the contact; the message to the main. */
  cwd(): string; now(): number; tell(content: string): void;
  /** Paths the fix package never lists (the router's split files, D85). */
  skip?(path: string): boolean;
  /** rv-lf11 M7: the node's own merge up holds or waits for its target's lock (a miss then is its contact only). */
  merging?(node: string): boolean;
};
/** The diff lines asked of git before the character cut. */
const DIFF_LINES = 4000;
/** TREE-9: the fit check of `id` when due (else undefined): one ticket, one counted `fit` contact; a miss on a node still open adds
 *  the fix package and tells the main. Its outcome (the contact's). */
export async function fitCheckRun(p: FitPorts, id: string): Promise<ContactOutcome | undefined> {
  const n = nodeOf(p.tree.tree(), id);
  if (!n || !fitDue(n)) return undefined;
  const tip = await p.git.sha(n.worktree, "HEAD");
  if (tip === undefined) return undefined;
  const st = (await p.git.numstat(n.worktree, n.base, tip)) ?? [], diff = await p.git.diff(n.worktree, n.base, tip, DIFF_LINES);
  const unit = p.unit(n), arms = p.arms(), cls = p.classify(st), tier = p.strategy.sessionTier(arms), t0 = p.now();
  let tried: { member: string; model: string } | undefined;
  const out = await p.overseer.run({ role: "fit", input: fitInput(n, unit, st, diff), cwd: p.cwd(), worktree: n.worktree, submit: fitSubmit,
    commit: tip, branch: n.branch, onAttempt: (a) => { tried = a; }, retryTransient: true,
    choice: { reviewer: "qwen", binding: false, fresh: true, orthogonal: false },
    line: { class: cls, tier, actualTier: p.strategy.tierOfLines(linesOf(st)), reviewer: "qwen", binding: false } });
  const outcome: ContactOutcome = out.ok ? (out.value.verdict === "fit" ? "approve" : "revise")
    : out.outcome === "timeout" || out.outcome === "invalid" ? out.outcome : "error";
  if (out.ok || tried) {
    p.contacts.record({ node: n.id, kind: "fit", shape: "bounded", class: cls, tier, round: 1, durationMs: Math.max(0, p.now() - t0),
      ...(out.ok ? { member: out.member, model: out.model, reviewId: out.reviewId } : tried!), outcome });
  }
  if (!out.ok || out.value.verdict === "fit") return outcome;
  // D126: a miss on a node no longer open (it merged up meanwhile) or merging up now (rv-lf11 M7) is its contact only
  const now = nodeOf(p.tree.tree(), n.id);
  if (!now || !isOpen(now) || now.fitFix !== undefined || p.merging?.(n.id)) return outcome;
  const files = st.map((f) => f.path).filter((f) => !p.skip?.(f));
  const fix = fixChild(now, out.value.reasons, files.length > 0 ? files : now.split!.children.flatMap((c) => c.files), p.strategy.tierBudget(tier, "standard"),
    unit.check ?? now.split!.children[0]!.check);
  if (p.tree.apply({ op: "fit", node: n.id, child: fix }) !== undefined) return outcome;
  p.tell([`task-router: the fit check of ${n.id} missed (advisory; its merges stand): ${out.value.reasons.join("; ")}.`,
    `One fix package was added to its split: start it with start_branch {parent: "${n.id}", child: "${fix.slug}"}; it merges into ${n.branch} through the gate.`].join("\n"));
  return outcome;
}
