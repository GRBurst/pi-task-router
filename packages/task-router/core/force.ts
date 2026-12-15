// Force override (design §3.6, LD4, LD11): the user's `/force` and the settings `force`. Pure: the command's grammar, model
// references, the session entry (design §3.0.2) with its `next:N` countdown, and the precedence of the two sources.
import { EFFORTS, enabled } from "./members.ts";
import type { Member, ThinkingLevel } from "./types.ts";

/** The customType of the session entries (`pi.appendEntry`), rebuilt from the branch at session_start. */
export const FORCE_TYPE = "task-router/force";
export type ForceCmd = { op: "show" } | { op: "off"; target?: "reviewer" } | { op: "usage" }
  | { op: "set"; ref: string; effort?: ThinkingLevel; scope: "session" | "next"; n?: number; target?: "reviewer" };
export type ForceEntry = { model: string; thinkingLevel?: ThinkingLevel; scope: "session" | "next"; remaining?: number; source: "command" }
  | { cleared: true };
export type ActiveForce = { model: string; thinkingLevel?: ThinkingLevel; source: "command" | "settings"; remaining?: number };

const NEXT = /^next:([1-9][0-9]*)$/;
const isEffort = (t: string | undefined): t is ThinkingLevel => EFFORTS.includes(t as ThinkingLevel);

/** `/force <model> [effort] [next[:N] | session]`, `/force off`, `/force` (design §3.6.1): the effort and the scope in that
 *  order, each at most once; `next` = `next:1`; the scope defaults to `session`. Anything else is a usage error.
 *  `/force reviewer …` (Q3): `reviewer` is a keyword before the member's reference, so a member named `reviewer` is forced for
 *  spawns by its provider/id; `set` and `off` carry `target: "reviewer"`, a bare keyword is a usage error. */
export function parseForce(args: string): ForceCmd {
  const ts = args.trim().split(/\s+/).filter(Boolean);
  if (ts.length === 0) return { op: "show" };
  if (ts.length === 1 && ts[0] === "off") return { op: "off" };
  if (ts[0] === "reviewer") {
    const rest = ts.slice(1);
    if (rest.length === 0 || rest[0] === "reviewer") return { op: "usage" };
    if (rest.length === 1 && rest[0] === "off") return { op: "off", target: "reviewer" };
    const c = parseForce(rest.join(" "));
    return c.op === "set" ? { ...c, target: "reviewer" } : { op: "usage" };
  }
  const [ref, ...rest] = ts;
  const effort = isEffort(rest[0]) ? rest.shift() as ThinkingLevel : undefined;
  const scope = rest.shift();
  if (rest.length) return { op: "usage" };
  const n = scope === "next" ? 1 : scope !== undefined ? Number(NEXT.exec(scope)?.[1] ?? NaN) : NaN;
  if (scope !== undefined && scope !== "session" && !Number.isInteger(n)) return { op: "usage" };
  return { op: "set", ref, ...(effort ? { effort } : {}), ...(Number.isInteger(n) ? { scope: "next" as const, n } : { scope: "session" as const }) };
}

/** A member name maps to its model (a blank member is unknown); otherwise `provider/id`, split at the first "/", is what the
 *  registry `find`s (design §3.6.2). undefined = unknown. */
export function resolveRef(ref: string, models: Record<string, Member>, find: (p: string, id: string) => unknown): string | undefined {
  if (Object.hasOwn(models, ref)) return enabled(models).find((m) => m.name === ref)?.model;
  const at = ref.indexOf("/");
  if (at <= 0 || at === ref.length - 1) return undefined;
  return find(ref.slice(0, at), ref.slice(at + 1)) ? ref : undefined;
}

/** Which member a review override names (Q2): an `enabled()` member's name only. A ticket needs a member (its slots, its
 *  dailyCap, its quota provider, the local queue), and member names track roles, not models
 *  (`issue-spawn-model-is-a-hint.md` §4a); so a blank member, an unknown name and any provider/id — even a member's own model —
 *  are unknown, and the previous override is kept. undefined = unknown. */
export function resolveMember(ref: string, models: Record<string, Member>): string | undefined {
  return enabled(models).find((m) => m.name === ref)?.name;
}

/** The reviewer override (Q3): its own entry type and its own lifecycle, so `/force off` does not end an outage override and an
 *  outage override does not end a `/force off`. FORCE_TYPE's documented shape and `rebuild` stay, and an older router resuming
 *  the branch ignores the unknown type instead of reading a malformed last force entry as "no force". */
export const REVIEWER_TYPE = "task-router/force-reviewer";
export type ReviewerEntry = { member: string; thinkingLevel?: ThinkingLevel; scope: "session" | "next"; remaining?: number; source: "command" }
  | { cleared: true };
export type ActiveReviewer = { member: string; thinkingLevel?: ThinkingLevel; source: "command"; remaining?: number };

const isEntry = (d: any): d is ForceEntry =>
  d?.cleared === true || (typeof d?.model === "string" && d.model !== "" && (d.scope === "session" || d.scope === "next") && d.source === "command"
    && (d.thinkingLevel === undefined || isEffort(d.thinkingLevel)) && (d.remaining === undefined || Number.isInteger(d.remaining)));
const isReviewerEntry = (d: any): d is ReviewerEntry =>
  d?.cleared === true || (typeof d?.member === "string" && d.member !== "" && (d.scope === "session" || d.scope === "next") && d.source === "command"
    && (d.thinkingLevel === undefined || isEffort(d.thinkingLevel)) && (d.remaining === undefined || Number.isInteger(d.remaining)));

/** The last entry of one customType on the branch, else undefined; other custom types and non-custom entries are ignored, and a
 *  malformed last entry is no override (not the one before it). */
function lastEntry<T>(branch: readonly unknown[], customType: string, isEntry: (d: any) => d is T): T | undefined {
  const last = branch.filter((e: any) => e?.type === "custom" && e.customType === customType).at(-1) as { data?: unknown } | undefined;
  if (!isEntry(last?.data)) return undefined;
  return (last!.data as { cleared?: true }).cleared ? ({ cleared: true } as T) : (last!.data as T);
}

/** The last entry of type FORCE_TYPE on the branch, else undefined; a malformed last entry is no force. */
export function rebuild(branch: readonly unknown[]): ForceEntry | undefined {
  return lastEntry(branch, FORCE_TYPE, isEntry);
}

/** The last REVIEWER_TYPE entry on the branch, else undefined; a malformed last entry is no reviewer override (Q3). */
export function rebuildReviewer(branch: readonly unknown[]): ReviewerEntry | undefined {
  return lastEntry(branch, REVIEWER_TYPE, isReviewerEntry);
}

/** What a countdown counts: the force's spawns and the reviewer override's runs (Q5). */
type Counted = { scope: "session" | "next"; remaining?: number };
/** Live: a session scope always, a `next` scope while it has uses left. */
const live = <E extends Counted>(e: E | undefined): e is E => e !== undefined && (e.scope === "session" || (e.remaining ?? 0) > 0);

/** The command force while it lasts (scope session, or next with remaining > 0), else the settings force (design §3.6.1). */
export function effective(cmd: ForceEntry | undefined, fromSettings: ActiveForce | undefined): ActiveForce | undefined {
  if (cmd === undefined || "cleared" in cmd || !live(cmd)) return fromSettings;
  return { model: cmd.model, ...(cmd.thinkingLevel ? { thinkingLevel: cmd.thinkingLevel } : {}), source: "command",
    ...(cmd.scope === "next" ? { remaining: cmd.remaining } : {}) };
}

/** The override while it lasts: the reviewer record's member and effort (Q3; no settings source, so nothing else to fall back
 *  to), else undefined. */
export function effectiveReviewer(cmd: ReviewerEntry | undefined): ActiveReviewer | undefined {
  if (cmd === undefined || "cleared" in cmd || !live(cmd)) return undefined;
  return { member: cmd.member, ...(cmd.thinkingLevel ? { thinkingLevel: cmd.thinkingLevel } : {}), source: "command",
    ...(cmd.scope === "next" ? { remaining: cmd.remaining } : {}) };
}

/** One use of a countdown entry (the command force's spawns, design §3.6; the reviewer override's runs, Q5): next →
 *  remaining − 1; at 0 the entry becomes {cleared: true} and expired = true. */
export function consume<E extends Counted>(e: E | { cleared: true } | undefined): { next: E | { cleared: true } | undefined; expired: boolean } {
  if (e === undefined || "cleared" in e || !live(e) || e.scope !== "next") return { next: e, expired: false };
  const remaining = (e.remaining ?? 0) - 1;
  return remaining > 0 ? { next: { ...e, remaining }, expired: false } : { next: { cleared: true }, expired: true };
}

export const describeForce = (f: ActiveForce): string =>
  `force ${f.model}${f.thinkingLevel ? ` ${f.thinkingLevel}` : ""}${f.remaining !== undefined ? ` (${f.remaining} left)` : ""}`;

/** `force reviewer <member> [effort] [(N left)]`, as `describeForce` for the override (Q4). */
export const describeReviewer = (r: ActiveReviewer): string =>
  `force reviewer ${r.member}${r.thinkingLevel ? ` ${r.thinkingLevel}` : ""}${r.remaining !== undefined ? ` (${r.remaining} left)` : ""}`;

/** A forced spawn its member cannot take (`cause`: "down", "no free slot after N s"), with how to end the force (L8: the explicit
 *  model's "leave `model` unset" does not apply). `/force off` does not end a settings force: the router falls back to it
 *  (`under`: the settings force below a command force, which the answer then names, spot-check F9). */
export const forceRejection = (f: ActiveForce, cause: string, under?: ActiveForce): string => f.source === "command"
  ? `force ${f.model} (/force): ${cause}; \`/force off\` clears it${under ? `, and the settings force ${under.model} (settings \`force.model\`) then applies` : ""}`
  : `force ${f.model} (settings \`force.model\`): ${cause}; an empty \`force.model\` in the task-router settings clears it, \`/force <model>\` overrides it for this session`;
