// Hint engine (design §3.1.2, plan S11, D14): the fixed text per trip, the `<router-hint>` block (the pattern of core/fresh.ts),
// and when a detection is delivered. Pure: the caller numbers the calls and owns delivery, logs and progress.
import type { HintSettings, RouterSettings } from "../types.ts";
import type { Trip } from "./tripwires.ts";
import { BUDGET_UNSUPPORTED } from "./thinking.ts";

/** `98304` → 96, `32000` → 32: a value that is a whole number of KiB (E14's levels) reads in KiB, else in thousands. */
const kLabel = (tokens: number): number => (tokens % 1024 === 0 ? tokens / 1024 : Math.round(tokens / 1000));

/** Fixed texts (plan Q7: pinned as S11 wrote them); they carry no model-generated content. */
export const HINT_TEXT: Record<Trip, (h: HintSettings, p: RouterSettings["plans"]) => string> = {
  "identical-call": (h) => `You ran this exact call ${h.identicalCalls} times; its result will not change. Use the result you have, or change the approach.`,
  "no-change-writes": (h) => `${h.noChangeWrites} writes changed nothing. Re-read the file before editing; oldText must match exactly.`,
  alternation: (h) => `You alternated between the same two calls ${h.alternations} times and no file changed. Change the approach.`,
  "repeated-error": (h) => `The same error came back ${h.repeatedErrors} times in a row. Fix its cause; do not repeat the call unchanged.`,
  churn: (h) => `You wrote the same file ${h.churnEdits} times within ${h.churnTurns} turns. Re-read it, decide the whole change, then write it once.`,
  "check-failing": (h) => `The check failed ${h.checkFailures} times in a row. If the cause is unclear, spawn a debug-design card (files, check, acceptance).`,
  "over-size": (_h, p) => `This branch exceeds ${p.splitLines} changed lines or ${p.splitFiles} files. Commit what passes and split the rest.`,
  "risky-path": () => `This path matches a risk rule. Keep the change minimal and spawn a review card for it (the file and its check).`,
  "context-soft": (h) => `Context is above ${kLabel(h.contextSoftTokens)}k tokens. Fold finished work or hand off with a task card.`,
  // Raised by the write guard (design §3.3.3), which blocks the write with the same sentence plus the worktree's directory.
  "outside-worktree": () => "write in the worktree; use absolute paths under it",
  // LOC-5 d (local-first): the main's uncached hint, from `uncachedText`; this entry has no numbers
  uncached: () => uncachedText(),
  // LOC-5 c (local-first): the main's fold hint, from `foldText`; this entry is the boundary one at the soft value
  "context-fold": (h) => foldText("boundary", h.contextSoftTokens),
  // LF12.T3 (rv-lf12 M4): an outcome line only (a medium child's request went out without its E13 budget); the user's note is this text
  "budget-unsupported": () => BUDGET_UNSUPPORTED,
  "context-stall": (h) => `Context is above ${h.contextPercent} % and nothing changed for ${h.stallTurns} turns. Hand the rest to a fresh agent with a task card, or fold finished work.`,
};
/** The fixed escalation (§3.1.2) while there is no steer overseer (L3; L4 runs the overseer when its budget has room). */
export const ESCALATION = "This persists after the hints. Spawn a debug-design card for it; the router will route it to Sonnet or above.";
export const block = (trip: Trip, n: number, text: string): string => `<router-hint trip="${trip}" n="${n}">${text}</router-hint>`;
/** `n`: the trip's detections since the last progress or escalation; `text`: the bare sentence (the caller wraps it in `block`). */
export type Delivery = { trip: Trip; n: number; stage: "hint" | "steer"; text: string };

/** Plan D14: every detection counts toward persistence; the cooldown suppresses only the hint; the escalation (detection
 *  1 + persistTrips since progress) is never suppressed and starts the count again. */
export function createHintEngine(h: HintSettings, p: RouterSettings["plans"]): {
  /** `size`: the branch's own budget for the `over-size` text (spot-check F6); absent: `splitLines`/`splitFiles`. */
  detected(trips: Trip[], call: number, size?: Pick<RouterSettings["plans"], "splitLines" | "splitFiles">): Delivery[];
  progress(): void;
} {
  const count = new Map<Trip, number>(), lastHint = new Map<Trip, number>();
  return {
    detected(trips, call, size) {
      const out: Delivery[] = [];
      for (const trip of trips) {
        const n = (count.get(trip) ?? 0) + 1;
        count.set(trip, n);
        if (n >= 1 + h.persistTrips) {
          count.set(trip, 0);
          out.push({ trip, n, stage: "steer", text: ESCALATION });
          continue;
        }
        const last = lastHint.get(trip);
        if (last !== undefined && call - last <= h.cooldownCalls) continue;
        lastHint.set(trip, call);
        out.push({ trip, n, stage: "hint", text: HINT_TEXT[trip](h, size ? { ...p, ...size } : p) });
      }
      return out;
    },
    progress() { count.clear(); },
  };
}

/** LOC-5 a (local-first, rv-lf12 N8): a package child's soft hint at E14c's value: the child has no task card to hand off with, and its
 *  fold is not the router's to name. */
export const childSoftText = (tokens: number): string =>
  `Context is above ${kLabel(tokens)}k tokens. Wrap this package up: commit what passes and report what is left to the main.`;

/** LOC-5 b (local-first): the soft hint of a local-first main at E14m's value. It names no fold: the main folds only where the router
 *  says (`context-fold`, LOC-5 c). */
export const mainSoftText = (tokens: number): string =>
  `Context is above ${kLabel(tokens)}k tokens. Finish the package in hand; the router names the point to fold.`;

/** LOC-5 c: the fold hint's texts (the router names the point; `tokens`: the soft value at a boundary, E14f at the limit). */
export function foldText(why: "boundary" | "limit", tokens: number): string {
  return why === "boundary"
    ? `A package just merged and the context is above ${kLabel(tokens)}k tokens: fold finished work now, before the next package starts.`
    : `The context is above ${kLabel(tokens)}k tokens: fold finished work now, even inside a package.`;
}

/** LOC-5 d: the hint after a local request that read a large uncached input (`read` and `limit`: tokens; absent = the generic text). */
export function uncachedText(read?: number, limit?: number): string {
  const what = read === undefined || limit === undefined ? "a large uncached input" : `${kLabel(read)}k uncached input tokens (the limit is ${kLabel(limit)}k)`;
  return `That request read ${what}: the local server prefilled it again, which takes minutes. Keep early context unchanged; fold only where the router names the point.`;
}
