// Force override, the pi side (design §3.6, plan S6): the `/force` command, its session entries (design §3.0.2), the settings
// force resolved at session_start, and the port the spawn policy reads. The policy has no ctx, so this owns the state (plan D7).
import { createArgumentCompleter } from "./completions.ts";
import type { AutocompleteItem, GrammarNode } from "./completions.ts";
import { FORCE_TYPE, REVIEWER_TYPE, consume, describeForce, describeReviewer, effective, effectiveReviewer, parseForce, rebuild,
  rebuildReviewer, resolveMember, resolveRef } from "./force.ts";
import type { ActiveForce, ActiveReviewer, ForceCmd, ForceEntry, ReviewerEntry } from "./force.ts";
import type { createOutcomeLog } from "./log.ts";
import { EFFORTS, enabled } from "./members.ts";
import type { RouterSettings } from "./types.ts";

/** What this file needs of pi's ExtensionAPI; both optional, so a host without them still loads the router. */
export type ForcePi = {
  registerCommand?(name: string, c: { description?: string; handler(args: string, ctx: any): unknown;
    getArgumentCompletions?(argumentPrefix: string): AutocompleteItem[] | null }): void;
  appendEntry?(customType: string, data: unknown): void;
};
/** `active`: the force a routed spawn runs under now; `used`: a spawn ran under it (a `next:N` command force counts down);
 *  `underneath`: the settings force, which applies again once a command force over it ends (spot-check F9). The reviewer
 *  override is a separate record (Q3): `reviewer`: the override a review runs under, undefined when there is none; `reviewerUsed`:
 *  one review ran under it, so a `next:N` override counts runs and not attempts (Q5). Both optional, so a fake port still works. */
export type ForcePort = { active(): ActiveForce | undefined; used(taskId: string): void; underneath?(): ActiveForce | undefined;
  reviewer?(): ActiveReviewer | undefined; /** `pinned`: the override the run read before its ladder (N7). */
  reviewerUsed?(pinned: ActiveReviewer): void };

/** The usage of both records (N5): a force for spawns and the reviewer override, so the subcommand is discoverable from
 *  `/force` alone. */
const USAGE = "usage: /force <model> [effort] [next[:N] | session] | /force off | /force"
  + " | /force reviewer <member> [effort] [next[:N] | session] | /force reviewer off";
/** A force for spawns says what it does not reach: an overseer review runs under `overseer.*` or under `/force reviewer`
 *  (Q3), which is a second record and not this one. */
const NOT_FORCED = "overseer reviews are not forced (they use overseer.*, or /force reviewer)";
const AVAILABLE = 10;

const notify = (ctx: any, text: string, level: "info" | "warning" | "error"): void => { ctx?.ui?.notify?.(text, level); };
/** The registry's `find`, total: no registry or a throw is "unknown". */
const finder = (ctx: any) => (p: string, id: string): unknown => {
  try { return ctx?.modelRegistry?.find?.(p, id); } catch { return undefined; }
};
/** A registry entry as `provider/id`; a string entry stands for itself. An entry missing either half is no model, so it is
 *  dropped instead of being listed (or offered by the picker) as "undefined/undefined". */
function ref(m: unknown): string | undefined {
  if (typeof m === "string") return m === "" ? undefined : m;
  const e = m as { provider?: unknown; id?: unknown } | null | undefined;
  const p = e?.provider, i = e?.id;
  return typeof p === "string" && p !== "" && typeof i === "string" && i !== "" ? `${p}/${i}` : undefined;
}

/** The registry's models as `provider/id` (plan X11: `getAvailable` is optional; anything else lists none), at most
 *  `limit` of them. Malformed entries are dropped *before* the cap, so one dropped entry cannot shorten the list. The
 *  picker passes `Infinity`: an error message names the first few, the picker must offer every well-formed entry. */
function available(ctx: any, limit: number = AVAILABLE): string[] {
  let xs: unknown;
  try { xs = ctx?.modelRegistry?.getAvailable?.(); } catch { xs = undefined; }
  if (!Array.isArray(xs)) return [];
  return xs.map(ref).filter((m): m is string => m !== undefined).slice(0, limit);
}

/** The `/force` grammar (spec §6) over the models of §5: `off`, or a model — the slot takes the ref it is given, since a
 *  settings alias is no registry entry, but not the literal `off`, which is the other branch and takes no effort — then an
 *  optional effort and an optional `next[:N]`/`session` tail. */
const forceGrammar = (models: () => readonly string[]): GrammarNode => ({
  kind: "oneOf",
  branches: [
    { kind: "literal", value: "off", description: "clear the force" },
    { kind: "sequence", steps: [
      { node: { kind: "enum", values: models, matchMode: "contains", accepts: (t: string) => t.toLowerCase() !== "off" } },
      { node: { kind: "enum", values: EFFORTS }, optional: true },
      { node: { kind: "oneOf", branches: [
        { kind: "literal", value: "next", accepts: (t: string) => /^next(:\d+)?$/i.test(t) },
        { kind: "literal", value: "session" },
      ] }, optional: true },
    ] },
  ],
});

/** `onChange(ctx)`: the force changed; the shell re-renders the status line (with this ctx's UI when given). */
export function installForce(pi: ForcePi, d: {
  settings: RouterSettings; log: Pick<ReturnType<typeof createOutcomeLog>, "force">; onChange(ctx?: any): void;
}) {
  let cmd: ForceEntry | undefined;
  let fromSettings: ActiveForce | undefined;
  let resolved = false;
  /** The reviewer override (Q3): the entry as stored, and what is live now — undefined once the member is unknown or the
   *  countdown is over, which is what the gate reads. */
  let rev: ReviewerEntry | undefined;
  let reviewer: ActiveReviewer | undefined;
  /** §5: the picker's models, every well-formed registry entry of the last `start`, uncapped — `[]` until then, so before
   *  the first `start` only the `off` literal completes. */
  let models: readonly string[] = [];
  const active = (): ActiveForce | undefined => effective(cmd, fromSettings);
  /** The member's model, for the force line (`model`: the member's model, Q4); undefined for an unknown member. */
  const modelOf = (name: string): string | undefined => d.settings.models[name]?.model || undefined;
  /** Q4: `/force` names the override after the force, so neither record hides the other; "" when there is none. */
  const reviewerNote = (): string => (reviewer === undefined ? "" : `; ${describeReviewer(reviewer)} stays (\`/force reviewer off\` clears it)`);
  const store = (e: ForceEntry): void => {
    cmd = e;
    pi.appendEntry?.(FORCE_TYPE, e);
  };
  /** Q6 (plan D12): with routing off nothing is forced; the user is told. */
  const routingNote = (): string => (d.settings.routing ? "" : "; routing is off, so no spawn is forced");

  /** `/force reviewer <member> [effort] [next[:N] | session]` (Q2, Q3): a member name only, unknown or blank refused and the
   *  previous override kept; the entry is its own type, so a force for spawns and this one live and die apart. */
  const setReviewer = (c: Extract<ForceCmd, { op: "set" }>, ctx: any): void => {
    const name = resolveMember(c.ref, d.settings.models);
    if (name === undefined) {
      d.log.force({ action: "rejected", source: "command", target: "reviewer", member: c.ref, reason: "unknown-model" });
      return notify(ctx, `task-router: /force reviewer: unknown member ${c.ref}; members: ${enabled(d.settings.models).map((m) => m.name).join(", ")}`, "error");
    }
    const said: ActiveReviewer = { member: name, ...(c.effort ? { thinkingLevel: c.effort } : {}), source: "command" };
    rev = { ...said, scope: c.scope, ...(c.scope === "next" ? { remaining: c.n } : {}) };
    reviewer = effectiveReviewer(rev);
    pi.appendEntry?.(REVIEWER_TYPE, rev);
    d.log.force({ action: "set", source: "command", target: "reviewer", model: d.settings.models[name].model, member: name, effort: c.effort });
    d.onChange(ctx);
    const scope = c.scope === "session" ? "the session" : c.n === 1 ? "the next review" : `the next ${c.n} reviews`;
    notify(ctx, `task-router: ${describeReviewer(said)} for ${scope}`, "info"); // what was set, not the countdown
  };
  /** `/force reviewer off`: only the override ends; a force for spawns is untouched, and the other way round. */
  const clearReviewer = (ctx: any): void => {
    rev = { cleared: true };
    reviewer = undefined;
    pi.appendEntry?.(REVIEWER_TYPE, rev);
    d.log.force({ action: "clear", source: "command", target: "reviewer" });
    d.onChange(ctx);
    notify(ctx, "task-router: force reviewer cleared", "info");
  };

  const handler = (args: string, ctx: any): void => {
    const c = parseForce(String(args ?? ""));
    if (c.op === "show") {
      const f = active();
      return notify(ctx, `${f ? `task-router: ${describeForce(f)} (${f.source})${routingNote()}` : "task-router: no force; routing decides"}${reviewerNote()}`, "info");
    }
    if (c.op === "usage") {
      d.log.force({ action: "rejected", source: "command", reason: "usage" });
      return notify(ctx, USAGE, "warning");
    }
    if (c.op === "off") {
      if (c.target === "reviewer") return clearReviewer(ctx);
      store({ cleared: true });
      d.log.force({ action: "clear", source: "command" });
      d.onChange(ctx);
      return notify(ctx, `task-router: force cleared${fromSettings ? `; the settings ${describeForce(fromSettings)} applies` : ""}${reviewerNote()}`, "info");
    }
    if (c.target === "reviewer") return setReviewer(c, ctx);
    const model = resolveRef(c.ref, d.settings.models, finder(ctx));
    if (model === undefined) {
      d.log.force({ action: "rejected", source: "command", model: c.ref, reason: "unknown-model" });
      const list = available(ctx);
      return notify(ctx, `task-router: /force: unknown model ${c.ref}; available: ${list.length ? list.join(", ") : "(none listed)"}`, "error");
    }
    store({ model, ...(c.effort ? { thinkingLevel: c.effort } : {}), scope: c.scope, ...(c.scope === "next" ? { remaining: c.n } : {}), source: "command" });
    d.log.force({ action: "set", source: "command", model, effort: c.effort });
    d.onChange(ctx);
    const what = describeForce({ model, thinkingLevel: c.effort, source: "command" });
    const scope = c.scope === "session" ? "the session" : c.n === 1 ? "the next spawn" : `the next ${c.n} spawns`;
    notify(ctx, `task-router: ${what} for ${scope}; ${NOT_FORCED}${routingNote()}`, "info");
  };
  // Plan D6: registered at install, inside the guarded body, with or without the actor's API.
  pi.registerCommand?.("force", { description: "Force the model (and effort) of routed spawns: /force <model> [effort] [next[:N] | session], /force off, /force"
    + "; the reviewer override: /force reviewer <member> [effort] [next[:N] | session], /force reviewer off", handler,
    getArgumentCompletions: createArgumentCompleter(forceGrammar(() => models)) });

  const used = (): void => {
    const f = active();
    if (!f) return;
    d.log.force({ action: "used", source: f.source, model: f.model, effort: f.thinkingLevel });
    if (f.source !== "command") return;
    const r = consume(cmd);
    if (r.next === cmd || r.next === undefined) return;
    store(r.next);
    if (r.expired) d.log.force({ action: "expired", source: "command", model: f.model, effort: f.thinkingLevel });
    d.onChange();
  };

  /** Q5: one review used the override; a `next:N` one counts runs, so a second attempt of the same run never straddles the
   *  override and the default. Called once per run, at its first started attempt, with the override the run pinned before its
   *  ladder: a review that changed the override meanwhile still ran under the pinned one (its `used` line names that member),
   *  and the record live by then — another override, or none — keeps its own countdown. */
  const reviewerUsed = (pinned: ActiveReviewer): void => {
    d.log.force({ action: "used", source: "command", target: "reviewer", model: modelOf(pinned.member), member: pinned.member, effort: pinned.thinkingLevel });
    const r = reviewer;
    if (r === undefined || r.member !== pinned.member || r.thinkingLevel !== pinned.thinkingLevel) return;
    const x = consume(rev);
    if (x.next === rev || x.next === undefined) return;
    rev = x.next;
    pi.appendEntry?.(REVIEWER_TYPE, x.next); // as `used` stores the force's next entry: the countdown survives a restart
    reviewer = effectiveReviewer(x.next);
    if (x.expired) d.log.force({ action: "expired", source: "command", target: "reviewer", model: modelOf(r.member), member: r.member, effort: r.thinkingLevel });
    d.onChange();
  };

  return {
    port: { active, used, underneath: () => fromSettings, reviewer: () => reviewer, reviewerUsed } as ForcePort,
    /** In the shell's session_start handler, before the problems notification (plan D8): rebuild the command force from the
     *  branch; once per process resolve the settings force (unresolvable → a problem and a rejected line, inactive). */
    start(ctx: any, problems: string[]): void {
      models = available(ctx, Number.POSITIVE_INFINITY);
      let branch: unknown[] = [];
      try { branch = ctx?.sessionManager?.getBranch?.() ?? []; } catch { branch = []; }
      cmd = rebuild(Array.isArray(branch) ? branch : []);
      rev = rebuildReviewer(Array.isArray(branch) ? branch : []);
      const restored = effectiveReviewer(rev);
      // A restored override whose member is no longer enabled (blanked in the settings) cannot carry a ticket: a problem, and the
      // override stays inactive until the user sets it again.
      reviewer = restored !== undefined && modelOf(restored.member) !== undefined ? restored : undefined;
      if (restored !== undefined && reviewer === undefined) problems.push(`force reviewer: unknown member ${restored.member}; the reviewer override is inactive`);
      if (resolved) return;
      resolved = true;
      const ref = d.settings.force.model;
      if (ref === "") return;
      const model = resolveRef(ref, d.settings.models, finder(ctx));
      if (model === undefined) {
        problems.push(`force.model: unknown model ${ref}; the settings force is inactive`);
        d.log.force({ action: "rejected", source: "settings", model: ref, reason: "unknown-model" });
        return;
      }
      const effort = d.settings.force.thinkingLevel;
      fromSettings = { model, ...(effort ? { thinkingLevel: effort } : {}), source: "settings" };
    },
  };
}
