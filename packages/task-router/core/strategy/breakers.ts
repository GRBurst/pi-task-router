// A package child's breakers (local-first spec CON-5 a; design §5.5; plan S42, D72): counters per child node from its tool
// results and usage, and the trip at a limit. same-test: the same check command (whitespace collapsed) failing in a row, reset
// by a passing run or another command's failure (which starts its own row); diff-apply: failing `edit`/`write` of one path in a
// row, reset by a success on that path (counted per path, the most of any path counts); verify: red gate check runs of the
// node, never reset; turns: the child's turns; uncached: `input + cacheWrite` of the last request. The limits are
// `localFirst.breakers` and `context.uncachedBreakerTokens`, given by the composition (D60). Pure: no I/O.
import type { BreakerLimits, Counters, Trip } from "./types.ts";

/** What the counters read (LF8.T7 maps the actor's API 3 `tool_result` and `usage` events onto these). */
export type BreakerEvent =
  | { type: "check"; command: string; ok: boolean }
  | { type: "apply"; path: string; ok: boolean }
  | { type: "verify"; ok: boolean }
  | { type: "turn" }
  | { type: "usage"; input: number; cacheWrite: number };
/** The counters and what their resets need: the key of the current same-test row, the failing row of each path. */
export interface BreakerCounts { readonly counters: Counters; readonly testKey?: string; readonly paths: Readonly<Record<string, number>> }
export const EMPTY_COUNTS: BreakerCounts = { counters: { sameTest: 0, diffApply: 0, verify: 0, turns: 0, uncached: 0 }, paths: {} };

const normalise = (command: string): string => command.trim().replace(/\s+/g, " ");
const most = (paths: Readonly<Record<string, number>>): number => Math.max(0, ...Object.values(paths));

/** The counts after one event; `s` is not changed. */
export function count(s: BreakerCounts, e: BreakerEvent): BreakerCounts {
  const c = s.counters;
  switch (e.type) {
    case "check": {
      if (e.ok) return { counters: { ...c, sameTest: 0 }, paths: s.paths };
      const key = normalise(e.command), n = key === s.testKey ? c.sameTest + 1 : 1;
      return { counters: { ...c, sameTest: n }, testKey: key, paths: s.paths };
    }
    case "apply": {
      const paths = { ...s.paths };
      if (e.ok) delete paths[e.path];
      else paths[e.path] = (Object.hasOwn(s.paths, e.path) ? s.paths[e.path]! : 0) + 1;
      return { ...s, counters: { ...c, diffApply: most(paths) }, paths };
    }
    case "verify": return { ...s, counters: { ...c, verify: c.verify + (e.ok ? 0 : 1) } };
    case "turn": return { ...s, counters: { ...c, turns: c.turns + 1 } };
    case "usage": return { ...s, counters: { ...c, uncached: e.input + e.cacheWrite } };
    default: { const _: never = e; return _; }
  }
}
export const countAll = (es: readonly BreakerEvent[], from: BreakerCounts = EMPTY_COUNTS): BreakerCounts => es.reduce(count, from);

/** S42's order: the first counter at or above its limit. */
const ORDER: readonly [keyof Counters, Trip][] = [["sameTest", "same-test"], ["diffApply", "diff-apply"], ["verify", "verify"], ["turns", "turns"], ["uncached", "uncached"]];
export const breaker = (c: Counters, l: BreakerLimits): Trip | undefined => ORDER.find(([k]) => c[k] >= l[k])?.[1];
