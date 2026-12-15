// Local-mode settings rules (design §3.0.1; plan D1–D3). `defaults()` owns the keys (so `merge()` accepts them); this file
// owns their rules. An invalid value gets its default back, reported as "<path>: <why>; default kept".
import { EFFORTS } from "../members.ts";
import type { RouterSettings, ThinkingLevel } from "../types.ts";
import { LOCAL_COMPONENTS, componentOn } from "./mode.ts";

type Obj = Record<string, unknown>;
const get = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x as Obj | undefined)?.[k], o);
const set = (o: unknown, path: string, v: unknown): void => {
  const ks = path.split("."), last = ks.pop()!;
  (ks.reduce<unknown>((x, k) => (x as Obj)[k], o) as Obj)[last] = v;
};
/** `"a" or "b"`, `"a", "b" or "c"`. */
const listing = (xs: readonly string[]): string => {
  const q = xs.map((x) => JSON.stringify(x));
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} or ${q.at(-1)}`;
};
const EFFORT_WHY = `must be an effort (${EFFORTS.join(", ")})`;
/** path, allowed values, the reason when another message than "must be <listing>" reads better. */
const ENUMS: [string, readonly string[], string?][] = [
  ["mode", ["default", "local"]],
  ...LOCAL_COMPONENTS.map((c): [string, readonly string[]] => [`${c}.enabled`, ["auto", "on", "off"]]),
  ["hints.steer", ["on", "off"]],
  ["plans.regression", ["milestone", "plan", "off"]],
  ["force.thinkingLevel", ["", ...EFFORTS], `must be "" or an effort (${EFFORTS.join(", ")})`],
  ["overseer.effort", EFFORTS, EFFORT_WHY],
  ["overseer.fallbackEffort", EFFORTS, EFFORT_WHY],
  ["mergeGate.fixerEffort", EFFORTS, EFFORT_WHY],
];

/** Number leaves of the local sections that are ranges, not counts: path, upper bound (the lower bound 0 is exclusive). */
const RANGES: [string, number][] = [["hints.errorSimilarity", 1], ["hints.contextPercent", 100]];
/** Counts that may be 0: Opus never used, no steering, no resubmits, no fixer (review F11). */
/** Node's largest timer delay (ms): the actor caps `hookTimeoutMs` there (pi-setup's request-hooks patch, `hookTimeout`). */
export const MAX_TIMER_MS = 2_147_483_647;
const ZERO_OK = ["overseer.budget", "overseer.steerBudget", "overseer.resubmits", "mergeGate.fixerRounds"];
const SECTIONS = ["hints", "overseer", "mergeGate", "plans"] as const;
const isStr = (x: unknown): x is string => typeof x === "string";
/** path, the list rule, its reason. */
const LISTS: [string, (xs: unknown[]) => boolean, string][] = [
  ["mergeGate.mainBranches", (xs) => xs.length > 0 && xs.every((x) => isStr(x) && x !== ""), "must be a non-empty list of non-empty strings"],
  ["overseer.tools", (xs) => xs.length > 0 && xs.every(isStr), "must be a non-empty list of strings"],
  ["mergeGate.extraChecks", (xs) => xs.every(isStr), "must be a list of strings"],
  ["mergeGate.inertGlobs", (xs) => xs.every(isStr), "must be a list of strings"],
  ["plans.publicApiGlobs", (xs) => xs.every(isStr), "must be a list of strings"],
];
/** LF6.T7 obligation 2: paths the classifier compares with a diff's paths (`policy-edit`, the split filter) are repository-relative
 *  as git prints them: no leading `/` or `./`, no trailing `/`, no empty, `.` or `..` segment. */
const REL_PATHS = ["plans.dir", "localFirst.policyFile"];
/** Review lf56 m8 (legacy accepted `./x`, `x/`, `x//y`): normalised to that form (empty and `.` segments dropped); undefined
 *  for an absolute path, a `..` segment or nothing left. */
const relPath = (x: unknown): string | undefined => {
  if (!isStr(x) || x.startsWith("/")) return undefined;
  const segs = x.split("/").filter((seg) => seg !== "" && seg !== ".");
  return segs.length > 0 && !segs.includes("..") ? segs.join("/") : undefined;
};
/** pi's built-in tools that change files (`overseer.tools` may hold none of them). */
const WRITERS = ["bash", "edit", "write"];
/** A member reference and the effort paired with it. */
const MEMBERS: [string, string][] = [
  ["overseer.member", "overseer.effort"], ["overseer.fallbackMember", "overseer.fallbackEffort"], ["mergeGate.fixerMember", "mergeGate.fixerEffort"],
];

/** Called at the end of `validate()` (core/settings.ts); `s` is the merged settings, `base` the defaults. A wrong-typed value
 *  never gets here: `merge()` keeps the default for it. `local`: the settings start a local session (RET-1 f: their profile, read
 *  by `validate()`), so the components' "auto" is on. */
export function validateLocal(s: RouterSettings, base: RouterSettings, problems: string[], local: boolean): void {
  const reset = (path: string, why: string): void => {
    set(s, path, structuredClone(get(base, path)));
    problems.push(`${path}: ${why}; default kept`);
  };
  for (const [path, values, why] of ENUMS) if (!values.includes(get(s, path) as string)) reset(path, why ?? `must be ${listing(values)}`);
  const ranges = new Map(RANGES);
  for (const sec of SECTIONS) for (const [k, d] of Object.entries(base[sec])) {
    const path = `${sec}.${k}`, v = get(s, path) as number, top = ranges.get(path);
    if (typeof d !== "number") continue;
    const floor = ZERO_OK.includes(path) ? 0 : 1;
    if (top === undefined && !(Number.isInteger(v) && v >= floor)) reset(path, floor === 0 ? "must be a non-negative integer" : "must be a positive integer");
    if (top !== undefined && !(v > 0 && v <= top)) reset(path, `must be a number in (0, ${top}]`);
  }
  for (const [path, ok, why] of LISTS) if (!ok(get(s, path) as unknown[])) reset(path, why);
  for (const path of REL_PATHS) {
    const rel = relPath(get(s, path));
    if (rel === undefined) reset(path, "must be a repository-relative path (not absolute, no .. segment, not empty)");
    else set(s, path, rel);
  }
  // LF6.T7 obligation 6: `tierOfLines` assumes positive integers in order
  const t = s.localFirst.tiers, pos = (n: number): boolean => Number.isInteger(n) && n > 0;
  if (!(pos(t.small) && pos(t.standard) && pos(t.large) && t.small <= t.standard && t.standard <= t.large)) {
    reset("localFirst.tiers", "must be positive integers with small ≤ standard ≤ large");
  }
  // LF7 review M1 (spec §2.6): the actor waits hookTimeoutSec × 1000 ms; it reads ≤ 0 as its default and caps at node's largest timer
  const hook = s.localFirst.localQueue.hookTimeoutSec;
  if (!(hook > 0 && hook * 1000 <= MAX_TIMER_MS)) reset("localFirst.localQueue.hookTimeoutSec", `must be a number in (0, ${MAX_TIMER_MS / 1000}]`);
  // rv-lf10 m1: the main's bound (D115) and the affinity are the router's own node timers; a main bound ≤ 0 would let it pass at once
  const { mainHoldSec: hold, affinitySec: aff } = s.localFirst.localQueue;
  if (!(hold > 0 && hold * 1000 <= MAX_TIMER_MS)) reset("localFirst.localQueue.mainHoldSec", `must be a number in (0, ${MAX_TIMER_MS / 1000}]`);
  if (!(aff >= 0 && aff * 1000 <= MAX_TIMER_MS)) reset("localFirst.localQueue.affinitySec", `must be a number in [0, ${MAX_TIMER_MS / 1000}]`);
  // rv-lf9 m1 (Q-4): `maxCloud` 0 or a fraction queues every cloud contact for good; `q5hOpenEnded` is a utilization fraction
  const { maxCloud, q5hOpenEnded } = s.localFirst.quotaFallback;
  if (!(Number.isInteger(maxCloud) && maxCloud >= 1)) reset("localFirst.quotaFallback.maxCloud", "must be a positive integer");
  if (!(q5hOpenEnded > 0 && q5hOpenEnded <= 1)) reset("localFirst.quotaFallback.q5hOpenEnded", "must be a number in (0, 1]");
  // docs/local-mode/issue-spawn-model-is-a-hint.md §4a: `startMember` names an entry of `models`, not a provider model id, and nothing
  // checked it: a file writing "llama/qwen4-fast" loaded with no problem and every local child was refused at the placement
  // (core/policy.ts). Reported and kept as written rather than reset: the default member belongs to the built-in table this file may
  // not define, and a placement that fell back silently is what the issue is about. Whatever the profile, as E17 below: a session that
  // turns local-first later reads the same settings. A member that exists but is blank is no problem here (MP2: the selection skips
  // it, and the placement refuses it with a reason of its own). `reviewers.*` is the same class of key, checked only for E17's `local`.
  if (s.models[s.localFirst.startMember] === undefined) {
    problems.push(`localFirst.startMember: ${JSON.stringify(s.localFirst.startMember)} is not a member; kept as written`);
  }
  // REV-11 (LF18.T8, D87): E17 without a shadow share in (0, 1] would run unmeasured (no shadow reviews, or a share no draw can miss); rv-lf18
  // m4: without a live local reviewer member its qwen arm would be cloud against cloud (every qwen review falls back, REV-6). It stays off,
  // at its default level, with one problem per cause. Whatever the profile: a session that turns local-first later reads the same settings.
  const e17 = s.experiments.factors.E17, share = s.localFirst.e17ShadowShare, qwen = s.models[s.localFirst.reviewers.local];
  if (e17?.enabled) {
    const needs = [...(share > 0 && share <= 1 ? [] : ["localFirst.e17ShadowShare in (0, 1]"]),
      ...(qwen !== undefined && qwen.model !== "" && qwen.route === "local" ? [] : ["localFirst.reviewers.local to name an enabled local member"])];
    if (needs.length > 0) e17.enabled = false;
    for (const n of needs) problems.push(`experiments.factors.E17 needs ${n}`);
  }
  // An overseer audits and must not write (design §3.2, P13 Q11): its tools are read-only.
  const writer = s.overseer.tools.find((t) => WRITERS.includes(t));
  if (writer !== undefined) reset("overseer.tools", `${writer} can write`);
  // Plan D40: plans switched on need worktrees and mergeGate active; else they are switched off (auto is silently inactive).
  if (s.plans.enabled === "on" && !(componentOn(s, "worktrees", local) && componentOn(s, "mergeGate", local))) {
    s.plans.enabled = "off";
    problems.push("plans: needs worktrees and mergeGate; off");
  }
  // Plan D2: member references only matter when a component that uses them can run; in a cloud-first start with every component
  // "auto" a blank Opus or Sonnet must not add a problem (G6, AC-N2).
  if (!local && !LOCAL_COMPONENTS.some((c) => s[c].enabled === "on")) return;
  const live = (n: string): boolean => s.models[n] !== undefined && s.models[n].model !== "";
  for (const [mp, ep] of MEMBERS) {
    // A default that is itself invalid (a blank Opus) is reported and kept; its effort cannot be checked then.
    if (!live(get(s, mp) as string)) reset(mp, `${JSON.stringify(get(s, mp))} is not an enabled member`);
    const member = get(s, mp) as string;
    if (!live(member)) continue;
    const ladder = s.models[member].efforts, e = get(s, ep) as ThinkingLevel;
    if (!ladder.includes(e)) reset(ep, `${e} is not an effort of ${member} (${ladder.join(", ")})`);
  }
}
