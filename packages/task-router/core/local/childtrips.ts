// A child's tripwires (design §3.1.3; plan S13, D18, D19). The router is not loaded in children, so it sees a child's calls
// only through the spawn policy's `toolGuard`: calls without results. The guard records each call, runs `childTrips`, sends
// the child the hint as a message and, when the trip persists, notifies its parent once per trip. It is an observer: it
// never returns a string (a hint never blocks a call) and never throws (it runs on the actor's hot path, plan R4).
import type { ApiEvent, SubagentsApiV1 } from "../api.ts";
import { count, EMPTY_COUNTS, type BreakerCounts, type BreakerEvent } from "../strategy/local-first.ts";
import type { BreakerLimits, Counters, Strategy } from "../strategy/types.ts";
import type { ApiLevel } from "./api3.ts";
import type { LadderEntry } from "./merge.ts";
import type { createOutcomeLog } from "../log.ts";
import type { SyncGuard } from "../toolguard.ts";
import type { RouterSettings } from "../types.ts";
import { block, createHintEngine } from "./hints.ts";
import { callKey, childTrips, push } from "./tripwires.ts";
import type { BreakerTrip, CallRecord, LoggedTrip, Trip } from "./tripwires.ts";

const WRITERS = new Set(["edit", "write"]);
type State = { ring: CallRecord[]; call: number; engine: ReturnType<typeof createHintEngine>; told: Set<Trip> };

export function createChildTrips(d: { settings: RouterSettings; api: () => SubagentsApiV1 | undefined; log: Pick<ReturnType<typeof createOutcomeLog>, "hint"> }): {
  guard(child: string, parent: string): SyncGuard;
  forget(child: string): void;
  /** The calls of `child` its guard saw (0 without a guard): the `call` of its size crossings (SIZE-6). */
  calls(child: string): number;
} {
  const h = d.settings.hints, states = new Map<string, State>();
  const send = (to: string, text: string): void => {
    try { void d.api()?.send(to, text, "router")?.catch?.(() => undefined); } catch { /* a hint is advisory */ }
  };
  return {
    /** A new spawn of `child` starts with a fresh state; the guard of a forgotten (killed) child does nothing. */
    guard(child, parent) {
      const st: State = { ring: [], call: 0, engine: createHintEngine(h, d.settings.plans), told: new Set() };
      states.set(child, st);
      return (tool, input) => {
        try {
          if (states.get(child) !== st) return undefined;
          st.call += 1;
          st.ring = push(st.ring, { tool, key: callKey(tool, input), isWrite: WRITERS.has(tool), turn: 0 }, h);
          for (const x of st.engine.detected(childTrips(st.ring, h), st.call)) {
            if (x.stage === "hint") {
              send(child, block(x.trip, x.n, x.text));
              d.log.hint(child, x.trip, "hint", x.n);
            } else if (!st.told.has(x.trip)) { // the persistence stage: the parent decides, once per trip (D18)
              st.told.add(x.trip);
              send(parent, `[router] ${child} looks stuck (${x.trip} ×${x.n}); consider killing it and respawning with attemptOf`);
              d.log.hint(child, x.trip, "parent", x.n);
            }
          }
        } catch { /* observer only: never block, never throw */ }
        return undefined;
      };
    },
    forget(child) { states.delete(child); },
    calls(child) { return states.get(child)?.call ?? 0; },
  };
}

// ── a package child's breakers (local-first spec CON-5 b; plan S42, D72; LF8.T7) ──

/** What the breakers need: the limits (`localFirst.breakers` and the uncached breaker), the strategy's `breaker`, the actor's API
 *  level (below 3 no event feeds them: XR-2), the `hint` line and the ladder. */
export type BreakerDeps = {
  limits(): BreakerLimits; strategy: Pick<Strategy, "breaker">; level(): ApiLevel;
  log: { hint(taskId: string, trip: LoggedTrip, stage: "hint", count: number): void };
  enter(x: LadderEntry): Promise<{ detail: string }> | undefined;
  /** Q-3 (LF9.T5): `child` has an active quota wait: its events count nothing and trip nothing (its held turns are the quota's). */
  waiting?(child: string): boolean;
};
export type Breakers = {
  /** A package child's API event (its node `node`): `tool_result` (bash: a check run; edit/write: an apply), `usage`, `turn`. */
  observe(e: ApiEvent, node: string): Promise<void>;
  /** A red gate check run of node `node` (`failure`: the run): the ladder's detail when it trips `verify`. */
  verify(node: string, failure: string): Promise<string | undefined>;
  forget(child: string): void;
};
/** The failure a trip enters the ladder with (the ladder's fresh child reads it). */
const tripText = (t: BreakerTrip, s: BreakerCounts, c: Counters, last: string): string => {
  switch (t) {
    case "same-test": return `\`${s.testKey ?? last}\` failed ${c.sameTest} times in a row`;
    case "diff-apply": return `edits of ${last} failed ${c.diffApply} times in a row`;
    case "verify": return `the gate's checks failed ${c.verify} times: ${last}`;
    case "turns": return `${c.turns} turns without finishing (the turn budget)`;
    case "uncached": return `${c.uncached} uncached input tokens in one request`;
  }
};

/** S42: counters per package child (a fresh child starts from zero; a tripped one counts no more), `verify` per node (never
 *  reset). A failing bash run is a check run keyed by its command; a passing one counts only as the current row's check (a
 *  read in between resets nothing). Each trip: one `hint` line (the child's name, the node's for `verify`) and the ladder. */
export function createBreakers(d: BreakerDeps): Breakers {
  const kids = new Map<string, { s: BreakerCounts; tripped: boolean }>(), nodes = new Map<string, BreakerCounts>();
  const trip = async (taskId: string, node: string, s: BreakerCounts, last: string): Promise<string | undefined> => {
    const t = d.strategy.breaker(s.counters, d.limits());
    if (t === undefined) return undefined;
    const key = ({ "same-test": "sameTest", "diff-apply": "diffApply", verify: "verify", turns: "turns", uncached: "uncached" } as const)[t];
    d.log.hint(taskId, t, "hint", s.counters[key]);
    return (await d.enter({ node, reason: "breaker", trip: t, failure: tripText(t, s, s.counters, last) }))?.detail;
  };
  return {
    async observe(e, node) {
      if (d.level() < 3 || !("name" in e) || d.waiting?.(e.name)) return;
      const k = kids.get(e.name) ?? { s: EMPTY_COUNTS, tripped: false };
      if (k.tripped) return;
      let ev: BreakerEvent | undefined, last = "";
      if (e.type === "tool_result" && e.toolName === "bash" && typeof e.command === "string") {
        const key = e.command.trim().replace(/\s+/g, " ");
        ev = e.isError || key === k.s.testKey ? { type: "check", command: e.command, ok: !e.isError } : undefined;
        last = key;
      } else if (e.type === "tool_result" && WRITERS.has(e.toolName) && typeof e.path === "string") {
        ev = { type: "apply", path: e.path, ok: !e.isError };
        last = e.path;
      } else if (e.type === "turn") ev = { type: "turn" };
      else if (e.type === "usage") ev = { type: "usage", input: e.input, cacheWrite: e.cacheWrite };
      if (!ev) return;
      const s = count(k.s, ev), next = { s, tripped: d.strategy.breaker(s.counters, d.limits()) !== undefined };
      kids.set(e.name, next);
      if (next.tripped) await trip(e.name, node, s, last);
    },
    async verify(node, failure) {
      if (d.level() < 3) return undefined;
      const s = count(nodes.get(node) ?? EMPTY_COUNTS, { type: "verify", ok: false });
      nodes.set(node, s);
      return s.counters.verify >= d.limits().verify ? trip(node, node, s, failure) : undefined;
    },
    forget(child) { kids.delete(child); },
  };
}
