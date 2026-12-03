// Tripwires (design §3.1.1, plan S10): pure, total detectors over a ring of call records. The main session's records
// carry results and file hashes; a child's (§3.1.3) only its calls. No text is kept: a call is its tool and key.
import { createHash } from "node:crypto";
import { globMatch } from "../glob.ts";
import type { HintSettings, RouterSettings } from "../types.ts";
import type { Stat } from "./git.ts";
import { planBudget } from "./plan.ts";

/** The trips with a hint text (`HINT_TEXT`): the main session's and a routed child's detectors (LF12 appended the last three). */
export const HINT_TRIPS = ["identical-call", "no-change-writes", "alternation", "repeated-error", "churn", "check-failing",
  "over-size", "risky-path", "context-soft", "context-stall", "outside-worktree", "context-fold", "uncached", "budget-unsupported"] as const;
export type Trip = (typeof HINT_TRIPS)[number];
/** A package child's breakers (local-first CON-5, S42; the strategy's `Trip`): logged on `hint` lines, they enter the ladder and
 *  have no hint text (LF8.T1); `uncached` is a hint trip too (LF12: the main's), listed once in `TRIPS`. */
export const BREAKER_TRIPS = ["same-test", "diff-apply", "verify", "turns", "uncached"] as const;
export type BreakerTrip = (typeof BREAKER_TRIPS)[number];
/** Every `hint.trip` value; token-meter's contract keeps a copy (log-contract). Append-only: the hint trips in their order, then the
 *  breakers not among them. */
export const TRIPS = [...HINT_TRIPS, "same-test", "diff-apply", "verify", "turns"] as const;
export type LoggedTrip = (typeof TRIPS)[number];
const _breakersLogged: readonly LoggedTrip[] = BREAKER_TRIPS; // every breaker is a logged trip
void _breakersLogged;
/** One tool call (§3.1.1): `hashBefore`/`hashAfter` are the target file's hashes around a write (undefined = the hash failed,
 *  or a missing file before a write); `turn` is the main session's turn number; `cmd` a bash command's first 200 characters,
 *  for the steer input only (plan D32). */
export type CallRecord = { tool: string; key: string; isWrite: boolean; path?: string; hashBefore?: string; hashAfter?: string;
  isError?: boolean; errSig?: string; turn: number; cmd?: string; norm?: string };

/** The ring's length (§3.1.1). */
export const windowSize = (h: HintSettings): number => 4 * h.identicalCalls + 8;
/** JSON with object keys sorted at every level (undefined members dropped, as JSON does). */
export const stableJson = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : stableJson(x))).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
};
/** A call's key (plan D16): the tool and a hash of its stable JSON input, so a ring of `write` calls stays small. */
export const callKey = (tool: string, input: unknown): string => `${tool}:${createHash("sha1").update(stableJson(input)).digest("hex")}`;
/** An error's signature (§3.1.1): lowercased, digits → #, whitespace collapsed, the first 500 characters. */
export const errSig = (text: string): string => text.toLowerCase().replace(/[0-9]/g, "#").replace(/\s+/g, " ").trim().slice(0, 500);
const trigrams = (s: string): Set<string> => {
  const t = new Set<string>();
  for (let i = 0; i + 3 <= s.length; i++) t.add(s.slice(i, i + 3));
  return t;
};
/** Character-trigram Jaccard similarity; two strings too short for a trigram are similar only when equal. */
export const trigramJaccard = (a: string, b: string): number => {
  const A = trigrams(a), B = trigrams(b);
  let both = 0;
  for (const t of A) if (B.has(t)) both++;
  const union = A.size + B.size - both;
  return union === 0 ? (a === b ? 1 : 0) : both / union;
};
/** A tree change (plan D15): a write whose file hash changed; a new file counts, a failed hash after does not. */
export const changed = (r: CallRecord): boolean => r.isWrite && r.hashAfter !== undefined && r.hashAfter !== r.hashBefore;
/** The ring with `r` appended, cut to the last `windowSize(h)` records. */
export const push = (ring: CallRecord[], r: CallRecord, h: HintSettings): CallRecord[] => [...ring, r].slice(-windowSize(h));

type Changed = (r: CallRecord) => boolean;
/** The same key `identicalCalls` times since the last tree change before the last record (the change itself included). */
const identicalCall = (r: CallRecord[], h: HintSettings, ch: Changed): boolean => {
  const n = r.length, last = r[n - 1];
  let b = 0;
  for (let i = n - 2; i >= 0; i--) if (ch(r[i])) { b = i; break; }
  let c = 0;
  for (let i = b; i < n; i++) if (r[i].key === last.key) c++;
  return c >= h.identicalCalls;
};
/** The last `noChangeWrites` hashed writes left their file unchanged; the last record is one of them (a failed hash does not
 *  count, §3.1.4). */
const noChangeWrites = (r: CallRecord[], h: HintSettings): boolean => {
  const hashed = (x: CallRecord) => x.isWrite && x.hashBefore !== undefined && x.hashAfter !== undefined;
  if (!hashed(r[r.length - 1])) return false;
  const w = r.filter(hashed).slice(-h.noChangeWrites);
  return w.length >= h.noChangeWrites && w.every((x) => x.hashBefore === x.hashAfter);
};
/** The last 2·alternations keys are A, B, A, B, … (A ≠ B) with no tree change among them. */
const alternation = (r: CallRecord[], h: HintSettings, ch: Changed): boolean => {
  const m = 2 * h.alternations, n = r.length;
  if (n < m) return false;
  const t = r.slice(n - m), a = t[0].key, b = t[1].key;
  return a !== b && t.every((x, j) => x.key === (j % 2 ? b : a)) && !t.some(ch);
};

/** The last `repeatedErrors` records are failures of the last record's tool with an error text, each similar to the next. */
const repeatedError = (r: CallRecord[], h: HintSettings): boolean => {
  const m = h.repeatedErrors, n = r.length, tool = r[n - 1].tool;
  if (n < m) return false;
  const t = r.slice(n - m);
  return t.every((x) => x.isError === true && x.tool === tool && x.errSig !== undefined)
    && t.every((x, j) => j === 0 || trigramJaccard(t[j - 1].errSig!, x.errSig!) >= h.errorSimilarity);
};
const wrote = (x: CallRecord): boolean => x.isWrite && x.isError !== true && x.path !== undefined;
/** The last record wrote a path that `churnEdits` successful writes (itself included) wrote within the last `churnTurns` turns. */
const churn = (r: CallRecord[], h: HintSettings): boolean => {
  const last = r[r.length - 1];
  return wrote(last) && r.filter((x) => wrote(x) && x.path === last.path && x.turn > last.turn - h.churnTurns).length >= h.churnEdits;
};
/** The risk rules a write is checked against (§3.1.1): `riskGlobs` and the globs of the `critical` path rules. */
export const riskGlobsOf = (s: Pick<RouterSettings, "riskGlobs" | "pathRules">): string[] =>
  [...s.riskGlobs, ...s.pathRules.filter((p) => p.level === "critical").map((p) => p.glob)];
/** `globs` from `riskGlobsOf`; `seen`: the paths that already fired (the caller adds them); `rel`: a path as the globs see it. */
export type Risk = { globs: string[]; seen: ReadonlySet<string>; rel(p: string): string; checks?: readonly string[] };
const riskyPath = (r: CallRecord[], risk: Risk): boolean => {
  const last = r[r.length - 1];
  return wrote(last) && !risk.seen.has(last.path!) && risk.globs.some((g) => globMatch(g, risk.rel(last.path!)));
};

/** The trips the main session's ring fires after its last record, in `TRIPS` order (`over-size` is the shell's: it needs git). */
export function callTrips(ring: CallRecord[], h: HintSettings, risk: Risk): Trip[] {
  if (!ring.length) return [];
  const out: Trip[] = [];
  if (identicalCall(ring, h, changed)) out.push("identical-call");
  if (noChangeWrites(ring, h)) out.push("no-change-writes");
  if (alternation(ring, h, changed)) out.push("alternation");
  if (repeatedError(ring, h)) out.push("repeated-error");
  if (churn(ring, h)) out.push("churn");
  if (checkFailing(ring, h, risk.checks ?? [])) out.push("check-failing");
  if (riskyPath(ring, risk)) out.push("risky-path");
  return out;
}

/** context-soft (§3.1.1), at every main tool result and turn end: fires when the tokens first exceed `contextSoftTokens`,
 *  and is armed again once they fall below it (a fold). Unknown tokens change nothing. */
export const contextSoft = (armed: boolean, tokens: number | undefined, h: HintSettings): { armed: boolean; fire: boolean } => {
  if (typeof tokens !== "number") return { armed, fire: false };
  if (armed && tokens > h.contextSoftTokens) return { armed: false, fire: true };
  return { armed: armed || tokens < h.contextSoftTokens, fire: false };
};
/** context-stall (§3.1.1), at every turn end: turns at ≥ `contextPercent` without progress; fires at `stallTurns` and counts
 *  again from 0. Progress this turn resets; a turn below the percent (or unknown) leaves the count. */
export const contextStall = (stall: number, progress: boolean, percent: number | undefined, h: HintSettings): { stall: number; fire: boolean } => {
  if (progress) return { stall: 0, fire: false };
  if (typeof percent !== "number" || percent < h.contextPercent) return { stall, fire: false };
  return stall + 1 >= h.stallTurns ? { stall: 0, fire: true } : { stall: stall + 1, fire: false };
};
/** A child's trips (design §3.1.3, plan S10): its calls alone (no results, no hashes, `turn: 0`); a write with another key than
 *  the last call's counts as a change. */
export function childTrips(ring: CallRecord[], h: HintSettings): Trip[] {
  if (!ring.length) return [];
  const last = ring[ring.length - 1], ch: Changed = (x) => x.isWrite && x.key !== last.key;
  const out: Trip[] = [];
  if (identicalCall(ring, h, ch)) out.push("identical-call");
  if (alternation(ring, h, ch)) out.push("alternation");
  return out;
}

// ── check-failing (design §3.1.1, plan D41) ──
/** A bash command as it is compared with a check: whitespace collapsed and trimmed. */
export const normCmd = (cmd: string): string => cmd.trim().replace(/\s+/g, " ");
/** A check is at most 300 characters (`start_branch`), so a longer command can be none and is not kept. */
const MAX_NORM = 300;
/** The record's `norm`: the normalised command of a bash call, when it is short enough to be a check. */
export const normOf = (tool: string, input: unknown): string | undefined => {
  const c = (input as { command?: unknown } | null | undefined)?.command;
  if (tool !== "bash" || typeof c !== "string") return undefined;
  const n = normCmd(c);
  return n.length <= MAX_NORM ? n : undefined;
};
/** The record is a run of one of the `checks` (D41): a bash call whose normalised command equals a normalised check. */
export const isCheckRun = (r: CallRecord, checks: readonly string[]): boolean =>
  r.tool === "bash" && r.norm !== undefined && checks.some((c) => normCmd(c) === r.norm);
/** A check run that exited 0 (pi 1.4 reports a non-zero exit as an error result, G1): progress. */
export const checkPassed = (r: CallRecord, checks: readonly string[]): boolean => isCheckRun(r, checks) && r.isError !== true;
/** The last record is a failing check run and the check runs failed `checkFailures` times in a row, other calls between them
 *  not counting and a passing run resetting (counted within the ring: failures that left it are forgotten). */
const checkFailing = (r: CallRecord[], h: HintSettings, checks: readonly string[]): boolean => {
  if (!checks.length || !isCheckRun(r[r.length - 1], checks) || r[r.length - 1].isError !== true) return false;
  let n = 0;
  for (let i = r.length - 1; i >= 0; i--) {
    if (!isCheckRun(r[i], checks)) continue;
    if (r[i].isError !== true) break;
    n++;
  }
  return n >= h.checkFailures;
};

// ── over-size (design §3.1.1, plan D13, D42) ──
/** After a write: the worktree's diff against its base holds more than `splitLines` changed lines (added + deleted) or more
 *  than `splitFiles` files (a binary or empty file counts as a file). The caller reads the diff (it needs git); this is the rule. */
/** Spot-check F6: the size the active branch may grow to, the budget its merge enforces: a plan unit's `planBudget` (a milestone
 *  branch's unit id is the milestone's, `M1`; a task's is `M1.T1`). A branch without a plan keeps a task's budget: the early
 *  split nudge (small increments, design §3.3), below its merge gate. In the keys `overSize` and the hint read. */
export const sizeBudget = (s: RouterSettings, b: { plan?: { id: string } }): Pick<RouterSettings["plans"], "splitLines" | "splitFiles"> => {
  const x = planBudget(s, b.plan !== undefined && /^M\d+$/.test(b.plan.id) ? "milestone" : "task");
  return { splitLines: x.lines, splitFiles: x.files };
};
export const overSize = (stat: Stat, p: Pick<RouterSettings["plans"], "splitLines" | "splitFiles">): boolean =>
  stat.length > p.splitFiles || stat.reduce((n, s) => n + s.added + s.deleted, 0) > p.splitLines;
