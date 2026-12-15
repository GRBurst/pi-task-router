// Split plans (local-first spec §2.3, TREE-4; plan S37, D66): the router validates a node's split (one reason per violation,
// in S37's order) and renders it as canonical JSON, the file `<plans.dir>/split/<node>.json` it commits on the node's branch.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { globMatch, subtreeGlob } from "../glob.ts";
import type { Result } from "../types.ts";
import type { Git } from "./git.ts";
import { type Caps, type Node, refFormatOk, type SplitChild, type SplitPlan } from "./tree.ts";
/** spec §2.3 (the same pattern as `start_branch`'s slug; kept here so that worktree.ts may import this file). */
const SLUG = /^[a-z0-9-]{1,40}$/;

export type { SplitChild, SplitPlan } from "./tree.ts";
const MAX_TEXT = 400, MAX_FILES = 30;
const KINDS: readonly string[] = ["code", "plan", "inert"];
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const text = (x: unknown): x is string => typeof x === "string" && x.length > 0 && [...x].length <= MAX_TEXT;
/** A relative path without a `..` segment. */
const relativePath = (f: unknown): boolean => typeof f === "string" && f !== "" && !f.startsWith("/") && !/^[A-Za-z]:/.test(f) && !f.split(/[\\/]/).includes("..");

/** R3A.T2: `f`, a child's path or glob, lies inside `globs` (a contract's): two probe paths (its wildcards filled narrow and wide:
 *  `**` one or two segments, `*` one or two characters, `?` one; the filler is U+0001, which no path literal of a contract holds,
 *  so only a wildcard of the contract matches it) each match one of them. Conservative where it matters: a glob that may reach beyond
 *  is outside. A heuristic, not a proof: two probes cannot show containment in a union of globs (a contract of one-segment and
 *  two-segment globs under `src` passes `src/**`, which reaches deeper), and TREE-14 at the merge stays the backstop. A plain
 *  path is its own probe. design-split-dir-globs: both sides are read the way the merge gate matches them, so a `dir/` entry
 *  holds its subtree here too — the contract's entries and the entry probed — and validation agrees with the gate instead of
 *  comparing entry strings or accepting a directory that reaches deeper than the contract." */
export function insideGlobs(f: string, globs: readonly string[]): boolean {
  const z = "\u0001", p0 = subtreeGlob(f), fill = (wide: boolean) => p0.replace(/\*\*\/|\*\*|\*|\?/g, (w) => (w === "**/" ? (wide ? `${z}/${z}/` : "") : w === "**" ? (wide ? `${z}/${z}` : z) : w === "*" ? (wide ? z + z : z) : z));
  const gs = globs.map(subtreeGlob);
  return [false, true].every((wide) => { const p = fill(wide); return gs.some((g) => g === f || globMatch(g, p)); });
}

/** SIZE-4 at the split (review lf56 M2): the session tier's package budget; a `code` child above it is refused here, where the
 *  split can still change, since its start would be refused (`start_branch`) and a split node cannot split again. */
export type SplitBudget = { lines: number; tier: string };
/** S37: every violation's reason, in order; [] = valid. `node`: the node the plan splits (undefined: unknown); `budget`: the
 *  package budget a code child's estimate must not exceed (absent: no size rule); `contract`: the node's own contract (R3A.T2,
 *  owner B10): a child's `files` stay inside its files and outside its `forbidden` (absent: a root, or a node started without `child`). */
export function validateSplit(plan: unknown, node: Node | undefined, caps: Caps, budget?: SplitBudget, contract?: SplitChild): string[] {
  const out: string[] = [];
  const p = isObj(plan) ? plan : {};
  if (!text(p.summary)) out.push(`summary: must be 1 to ${MAX_TEXT} characters`);
  const kids = Array.isArray(p.children) ? p.children : undefined;
  if (!kids || kids.length < 1 || kids.length > caps.maxChildren) {
    out.push(`children: ${kids ? kids.length : "none"}; a split has 1 to maxChildren ${caps.maxChildren}`);
  }
  const seen = new Set<string>();
  (kids ?? []).forEach((c: unknown, i) => {
    const at = `children[${i}]`;
    if (!isObj(c)) { out.push(`${at}: must be {slug, goal, files, estimate, check, forbidden?}`); return; }
    if (typeof c.slug !== "string" || !SLUG.test(c.slug)) out.push(`${at}.slug: must match ${SLUG.source}`);
    else if (seen.has(c.slug)) out.push(`${at}.slug: duplicate ${c.slug}`);
    else {
      seen.add(c.slug);
      // review m2: the child's branch `<node's branch>.<slug>` must be one git accepts (`lock` would end it in `.lock`)
      const b = node && `${node.branch}.${c.slug}`;
      if (b !== undefined && !refFormatOk(b)) out.push(`${at}.slug: ${c.slug} makes the branch ${b}, which git refuses (check-ref-format)`);
    }
    if (!text(c.goal)) out.push(`${at}.goal: must be 1 to ${MAX_TEXT} characters`);
    if (!Array.isArray(c.files) || c.files.length < 1 || c.files.length > MAX_FILES) out.push(`${at}.files: 1 to ${MAX_FILES} paths`);
    else for (const f of c.files) {
      if (!relativePath(f)) out.push(`${at}.files: ${String(f)} must be relative, without ..`);
      else if (contract && node) {
        const forbidden = contract.forbidden ?? [];
        if (!insideGlobs(f as string, contract.files)) out.push(`${at}.files: ${f as string} is outside the contract of ${node.id} (${contract.files.join(", ")})`);
        else if (forbidden.length > 0 && insideGlobs(f as string, forbidden)) out.push(`${at}.files: ${f as string} is in the forbidden of ${node.id} (${forbidden.join(", ")})`);
      }
    }
    if (c.forbidden !== undefined && !(Array.isArray(c.forbidden) && c.forbidden.every(relativePath))) out.push(`${at}.forbidden: relative globs, without ..`);
    const e = isObj(c.estimate) ? c.estimate : {};
    if (!(Number.isInteger(e.lines) && (e.lines as number) >= 0 && KINDS.includes(e.kind as string))) {
      out.push(`${at}.estimate: lines must be an integer >= 0 and kind ${KINDS.join(" | ")}`);
    } else if (budget && e.kind === "code" && (e.lines as number) > budget.lines) {
      out.push(`${at}.estimate: ${typeof c.slug === "string" ? c.slug : "?"}: the estimate of ${e.lines as number} changed lines is above the package `
        + `budget of ${budget.lines} changed lines (tier ${budget.tier}); give it less work (more children) or the kind plan (it splits again)`);
    }
    if (typeof c.check !== "string" || c.check.trim() === "") out.push(`${at}.check: must not be empty`);
  });
  if (!node) out.push("unknown node");
  else {
    if (node.state !== "active") out.push(`node ${node.id} is ${node.state}: only an active node splits`);
    else if (node.split) out.push(`node ${node.id} is split already`);
    if (node.depth + 1 > caps.maxDepth) out.push(`node ${node.id} is at depth ${node.depth}: its children would exceed maxDepth ${caps.maxDepth}`);
  }
  return out;
}

/** The known fields of a valid plan, nothing else (the canonical content); a directory entry is written as the subtree it denotes
 *  (design-split-dir-globs), so the committed record says what the gate matches. */
export const normalizeSplit = (p: SplitPlan): SplitPlan => ({
  summary: p.summary,
  children: p.children.map((c): SplitChild => ({ slug: c.slug, goal: c.goal, files: c.files.map(subtreeGlob),
    estimate: { lines: c.estimate.lines, kind: c.estimate.kind }, check: c.check, ...(c.forbidden !== undefined && { forbidden: c.forbidden.map(subtreeGlob) }) })),
});
/** R3A.T2: the children inherit the node's `forbidden` (its entries first, then the child's own, no duplicate). */
export const inheritForbidden = (p: SplitPlan, forbidden: readonly string[] | undefined): SplitPlan =>
  forbidden === undefined || forbidden.length === 0 ? p
    : { ...p, children: p.children.map((c) => ({ ...c, forbidden: [...new Set([...forbidden, ...(c.forbidden ?? [])])] })) };
const sorted = (x: unknown): unknown => Array.isArray(x) ? x.map(sorted)
  : isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x;
/** Canonical JSON of `{v: 1, node, summary, children}`: sorted keys, two-space indent, a trailing newline (byte-stable). */
export const renderSplit = (node: string, p: SplitPlan): string => `${JSON.stringify(sorted({ v: 1, node, ...normalizeSplit(p) }), null, 2)}\n`;
/** The plan file's repository-relative path (spec §2.3; router-owned, D85). */
export const splitFile = (plansDir: string, node: string): string => `${plansDir.replace(/\/+$/, "")}/split/${node}.json`;
/** D85: `<plans.dir>/split/**`, the router's own files: never a scope violation (TREE-14), never counted by the classifier (its
 *  `ClassifyContext.isSplit` is this function: the one definition). A plain prefix, anchored at the repository root. */
export const isSplitFile = (plansDir: string, path: string): boolean => path.startsWith(`${plansDir.replace(/\/+$/, "")}/split/`);

/** D66: writes the plan's file in the node's worktree and commits it alone on the node's branch (`commitPath`); a failure (a
 *  hook's refusal) gives its output and restores the file as it was. */
export async function commitSplit(git: Pick<Git, "commitPath"> & Partial<Pick<Git, "show" | "sha">>, worktree: string, plansDir: string, node: string,
  plan: SplitPlan): Promise<Result<{ commit: string; file: string }>> {
  const file = splitFile(plansDir, node), abs = join(worktree, file), text = renderSplit(node, plan);
  let old: string | undefined;
  try { old = readFileSync(abs, "utf8"); } catch { old = undefined; }
  // review LF4 m4 (LF8.T8): a crash between the commit and the tree op left the same file committed at HEAD: it is the commit
  if (old === text && git.show && git.sha && (await git.show(worktree, "HEAD", file))?.trimEnd() === text.trimEnd()) {
    const head = await git.sha(worktree, "HEAD");
    if (head !== undefined) return { ok: true, value: { commit: head, file } };
  }
  try {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  } catch (e) { return { ok: false, errors: [`split file: ${(e as Error).message}`] }; }
  const r = await git.commitPath(worktree, file, `task-router: split ${node}`);
  if (r.ok) return { ok: true, value: { commit: r.out, file } };
  try { if (old === undefined) rmSync(abs, { force: true }); else writeFileSync(abs, old); } catch { /* best effort */ }
  return { ok: false, errors: [`split commit refused: ${r.err}`] };
}

/** D85, Q26 (LF11.T5a): the split plans never reach a main branch: in the root's worktree (clean), one commit removes
 *  `<plans.dir>/split/**` (`commitPath`; hooks run). `out` = the new commit; undefined: there is no tracked split file. A failure (a hook's
 *  refusal) gives its output and restores the files as they were. */
export async function dropSplitFiles(git: Pick<Git, "commitPath" | "lsFiles">, worktree: string, plansDir: string, branch: string): Promise<Result<string> | undefined> {
  const rel = `${plansDir.replace(/\/+$/, "")}/split`, abs = join(worktree, rel);
  if ((await git.lsFiles(worktree, 1, rel)).length === 0) return undefined; // rv-lf11 N3: the tracked ones decide (an ignored stray: none)
  let kept: Array<[string, Buffer]>;
  try { kept = readdirSync(abs, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name))]); }
  catch { return undefined; }
  if (kept.length === 0) return undefined;
  try { rmSync(abs, { recursive: true, force: true }); } catch (e) { return { ok: false, errors: [`split files: ${(e as Error).message}`] }; }
  const r = await git.commitPath(worktree, rel, `task-router: the split plans leave ${branch} (D85)`);
  if (r.ok) return { ok: true, value: r.out };
  try { for (const [f, b] of kept) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, b); } } catch { /* best effort */ }
  return { ok: false, errors: [`the split files' removal was refused: ${r.err}`] };
}
