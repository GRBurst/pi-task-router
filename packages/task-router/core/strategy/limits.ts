// A package child's thinking and the context values (local-first spec LOC-2, LOC-3, LOC-5; design §5.7; plan LF12): pure parts of
// the strategy, composed in `local-first.ts` (NR-6). `child`: E12's effort and, within `medium`, E13's budget; `context`: the
// hint, fold and breaker values (E14c, E14m, E14f, E14b). No I/O.
import type { Strategy } from "./types.ts";

/** `64k` → 65536: a factor level's `<n>k` is n × 1024 tokens (E13's `16k` is the payload's 16384); anything else → none. */
export const kTokens = (level: string | undefined): number | undefined => {
  const m = /^(\d+)k$/.exec(level ?? "");
  return m ? Number(m[1]) * 1024 : undefined;
};

/** LOC-2: `medium` iff E12 says so, else `xhigh` (E12 off or `xhigh`); LOC-3: E13's budget, only within `medium` (`unbounded` or no
 *  E13 → none). The brief stays `full` (lean children: LF13). */
export const child: Strategy["child"] = (a) => {
  const effort = a.E12 === "medium" ? "medium" : "xhigh";
  const budget = effort === "medium" ? kTokens(a.E13) : undefined;
  return { effort, ...(budget !== undefined && { budget }), brief: "full" };
};
