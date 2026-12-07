// A package child's thinking and the context values (local-first spec LOC-2, LOC-3, LOC-5; design §5.7; plan LF12): pure parts of
// the strategy, composed in `local-first.ts` (NR-6). `child`: E12's effort and, within `medium`, E13's budget; `context`: the
// hint, fold and breaker values (E14c, E14m, E14f, E14b). No I/O.
import type { RouterSettings } from "../types.ts";
import type { Strategy } from "./types.ts";

/** `64k` → 65536: a factor level's `<n>k` is n × 1024 tokens (E13's `16k` is the payload's 16384); anything else → none. */
export const kTokens = (level: string | undefined): number | undefined => {
  const m = /^(\d+)k$/.exec(level ?? "");
  return m ? Number(m[1]) * 1024 : undefined;
};

const childArms = (a: Readonly<Record<string, string | undefined>>, effort: "xhigh" | "medium"): string[] =>
  (["E12", "E13", "E18"] as const).filter((id) => a[id] !== undefined && (id !== "E13" || effort === "medium")).map((id) => `${id}=${a[id]}`).sort();

/** LOC-2: `medium` iff E12 says so, else `xhigh` (E12 off or `xhigh`); LOC-3: E13's budget, only within `medium` (`unbounded` or no
 *  E13 → none). LOC-7 (LF13): E18 `lean` → the lean brief; any other level → `full`. LF15.T1: `arms` = the child's own draws as its
 *  lines carry them (RND-1: E13 has no draw outside an `E12=medium` child, so no arm). */
export const child: Strategy["child"] = (a) => {
  const effort = a.E12 === "medium" ? "medium" : "xhigh";
  const budget = effort === "medium" ? kTokens(a.E13) : undefined;
  return { effort, ...(budget !== undefined && { budget }), brief: a.E18 === "lean" ? "lean" : "full", arms: childArms(a, effort) };
};

/** The settings' context values (`localFirst.context`): the levels' defaults when no E14 factor is drawn. */
export type ContextBase = RouterSettings["localFirst"]["context"];

/** LOC-5: E14c (children's soft hint), E14m (the main's), E14f (the main's fold point), E14b (the uncached breaker) from the session's
 *  arms; a factor that is not drawn, or a level that is no `<n>k`, leaves the settings' value. */
export const context = (base: ContextBase): Strategy["context"] => (a) => ({
  childSoft: kTokens(a.E14c) ?? base.childSoftTokens,
  mainSoft: kTokens(a.E14m) ?? base.mainSoftTokens,
  mainFold: kTokens(a.E14f) ?? base.mainFoldTokens,
  uncached: kTokens(a.E14b) ?? base.uncachedBreakerTokens,
});

/** E15 (spec §2.8): the plan budgets, `<children>x<lines>` (`5x150`, `3x80`); nothing for a level that is not both counts ≥ 1. */
export const planBudget = (level: string | undefined): { maxChildren: number; planLines: number } | undefined => {
  const m = /^([1-9][0-9]*)x([1-9][0-9]*)$/.exec(level ?? "");
  return m ? { maxChildren: Number(m[1]), planLines: Number(m[2]) } : undefined;
};
