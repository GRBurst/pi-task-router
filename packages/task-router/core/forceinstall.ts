// Force override, the pi side (design §3.6, plan S6): the `/force` command, its session entries (design §3.0.2), the settings
// force resolved at session_start, and the port the spawn policy reads. The policy has no ctx, so this owns the state (plan D7).
import { createArgumentCompleter } from "./completions.ts";
import type { AutocompleteItem, GrammarNode } from "./completions.ts";
import { FORCE_TYPE, consume, describeForce, effective, parseForce, rebuild, resolveRef } from "./force.ts";
import type { ActiveForce, ForceEntry } from "./force.ts";
import type { createOutcomeLog } from "./log.ts";
import { EFFORTS } from "./members.ts";
import type { RouterSettings } from "./types.ts";

/** What this file needs of pi's ExtensionAPI; both optional, so a host without them still loads the router. */
export type ForcePi = {
  registerCommand?(name: string, c: { description?: string; handler(args: string, ctx: any): unknown;
    getArgumentCompletions?(argumentPrefix: string): AutocompleteItem[] | null }): void;
  appendEntry?(customType: string, data: unknown): void;
};
/** `active`: the force a routed spawn runs under now; `used`: a spawn ran under it (a `next:N` command force counts down);
 *  `underneath`: the settings force, which applies again once a command force over it ends (spot-check F9). */
export type ForcePort = { active(): ActiveForce | undefined; used(taskId: string): void; underneath?(): ActiveForce | undefined };

const USAGE = "usage: /force <model> [effort] [next[:N] | session] | /force off | /force";
const NOT_FORCED = "overseer reviews are not forced (they use overseer.*)";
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
  /** §5: the picker's models, every well-formed registry entry of the last `start`, uncapped — `[]` until then, so before
   *  the first `start` only the `off` literal completes. */
  let models: readonly string[] = [];
  const active = (): ActiveForce | undefined => effective(cmd, fromSettings);
  const store = (e: ForceEntry): void => {
    cmd = e;
    pi.appendEntry?.(FORCE_TYPE, e);
  };
  /** Q6 (plan D12): with routing off nothing is forced; the user is told. */
  const routingNote = (): string => (d.settings.routing ? "" : "; routing is off, so no spawn is forced");

  const handler = (args: string, ctx: any): void => {
    const c = parseForce(String(args ?? ""));
    if (c.op === "show") {
      const f = active();
      return notify(ctx, f ? `task-router: ${describeForce(f)} (${f.source})${routingNote()}` : "task-router: no force; routing decides", "info");
    }
    if (c.op === "usage") {
      d.log.force({ action: "rejected", source: "command", reason: "usage" });
      return notify(ctx, USAGE, "warning");
    }
    if (c.op === "off") {
      store({ cleared: true });
      d.log.force({ action: "clear", source: "command" });
      d.onChange(ctx);
      return notify(ctx, `task-router: force cleared${fromSettings ? `; the settings ${describeForce(fromSettings)} applies` : ""}`, "info");
    }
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
  pi.registerCommand?.("force", { description: "Force the model (and effort) of routed spawns: /force <model> [effort] [next[:N] | session], /force off, /force", handler,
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

  return {
    port: { active, used, underneath: () => fromSettings } as ForcePort,
    /** In the shell's session_start handler, before the problems notification (plan D8): rebuild the command force from the
     *  branch; once per process resolve the settings force (unresolvable → a problem and a rejected line, inactive). */
    start(ctx: any, problems: string[]): void {
      models = available(ctx, Number.POSITIVE_INFINITY);
      let branch: unknown[] = [];
      try { branch = ctx?.sessionManager?.getBranch?.() ?? []; } catch { branch = []; }
      cmd = rebuild(Array.isArray(branch) ? branch : []);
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
