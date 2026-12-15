// Shared rig for the overseer tests (plan S20): createOverseer against the harness with the fake API extension. Driven by a
// scripted poll: each `sleep` runs the next scripted child action.
import type { PolicyResult } from "../core/api.ts";
import { createOverseer, verdictSubmit, type Budget, type OverseerDeps, type RunArgs } from "../core/local/overseer.ts";
import type { Verdict } from "../core/local/verdict.ts";
import type { OverseerSettings, ThinkingLevel } from "../core/types.ts";
import type { ActiveReviewer } from "../core/force.ts";
import type { ForcePort } from "../core/forceinstall.ts";
import { harness } from "./harness.ts";

export type Ok = Exclude<PolicyResult, { reject: string }>;
export type Step = () => unknown;
export const OPUS = "anthropic/claude-opus-5-5";
export const VALID: Verdict = { verdict: "APPROVE", summary: "fine", findings: [] };
export const finding = (id: string) => ({ id, category: "correctness", target: "src/a.ts:1", defect: "d", evidence: "e", fix: "f", blocking: false });

export function rig(o: { overseer?: Partial<OverseerSettings>; budget?: Partial<Budget> } = {}) {
  const h = harness({ policyApi: 3, settings: { profile: "local-first", ...(o.overseer && { overseer: o.overseer }) } as never, apiExt: true });
  const script: Step[] = [];
  /** `each`: the child's action on a poll with no scripted step. */
  const on: { each?: Step } = {};
  const entries: Array<{ type: string; data: any }> = [];
  const warnings: string[] = [];
  let k = 0, polls = 0;
  const d: OverseerDeps = {
    api: () => h.a.api, settings: h.router.settings, tickets: h.router.tickets, log: h.router.log,
    policyOn: () => h.a.hasPolicy(), warn: (m) => void warnings.push(m), base: () => "/repo",
    hex: (n) => (++k).toString(16).padStart(2 * n, "0"),
    now: () => h.clock.t,
    sleep: async (ms) => {
      if (++polls > 10_000) throw new Error("runaway poll loop");
      h.clock.t += ms;
      const step = script.shift();
      await (step ? step() : on.each?.());
    },
    budget: { opusUsed: 0, steerUsed: 0, ...o.budget },
    append: (type, data) => entries.push({ type, data }),
  };
  const ov = createOverseer(d);
  /** The submit tool of the i-th spawn (the last by default). */
  const tool = (i = -1) => (h.a.apiSpawns.at(i)!.policy as Ok).childTools![0]!;
  const run = (x: Partial<RunArgs<Verdict>> = {}) =>
    ov.run({ role: "merge", input: "review this", cwd: "/wt", submit: verdictSubmit(), ...x });
  /** The i-th spawn's (last by default) name, model and effort as the policy answered. */
  const spawned = (i = -1) => { const s = h.a.apiSpawns.at(i)!; const p = s.policy as Ok; return [s.args.name, p.model, p.thinkingLevel]; };
  return { h, d, ov, script, on, entries, warnings, tool, spawned, run };
}

/** A fake `OverseerDeps.force` port (`/force reviewer`, Q1): `rev` is the override the port hands out (undefined: none),
 *  `reads()` counts the times the run asked for it (once, before the ladder — and never for a role it does not govern),
 *  `uses()` counts the `reviewerUsed()` calls (Q5: one per run, at its first started attempt) and `pins()` what they were
 *  given: the override the run pinned, not whatever the port answers by then (N7). */
export function forcePort(rev?: ActiveReviewer) {
  let used = 0, reads = 0;
  const pins: (ActiveReviewer | undefined)[] = [];
  const port: ForcePort = { active: () => undefined, used: () => {}, reviewer: () => { reads += 1; return rev; },
    reviewerUsed: (pinned) => { pins.push(pinned); used += 1; } };
  return { port, uses: () => used, reads: () => reads, pins: () => pins };
}
/** A reviewer override as the port answers it: a member name, the command's effort when it gave one. */
export const reviewer = (member: string, effort?: ThinkingLevel): ActiveReviewer =>
  ({ member, source: "command", ...(effort !== undefined && { thinkingLevel: effort }) });
