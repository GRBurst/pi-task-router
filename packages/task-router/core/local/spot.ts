// Spot-checks in local-first (spec CON-8, design §5.5, §6; plan D79, D90): a share of inert merges, ungated local output and
// gate reviews gets a bounded shadow review after the fact; it never gates. Sampling is a deterministic draw per unit with
// `localFirst.spotCheckShare` (D79): the instrument, not a factor, so no `arms` entry and no experiments seed.
import { draw } from "../strategy/local-first.ts";
import type { ContactOutcome, ReviewFields } from "../outcome.ts";
import type { RiskClass, Tier } from "../strategy/types.ts";
import type { Contacts } from "./contacts.ts";
import type { OverseerPort } from "./merge.ts";
import { verdictSubmit } from "./overseer.ts";
import { approve } from "./verdict.ts";

/** What a spot-check samples (spec §2.4 `review.sample`): an inert merge, ungated local output (D90), a gate review (shadow). */
export const SAMPLE_KINDS = ["inert", "ungated", "shadow"] as const;
export type SampleKind = (typeof SAMPLE_KINDS)[number];

/** D79: the draw's fixed seed; the factor id slot holds the kind, so the kinds draw independently. */
const SPOT_SEED = "task-router/spot";
/** Whether unit `unit` (a merge's session and branch, a child's name, a review's id) of `kind` is sampled at `share`: a pure
 *  function of the three (a replay samples the same units); share 0 never, 1 always. */
export const spotDue = (kind: SampleKind, unit: string, share: number): boolean => draw(SPOT_SEED, `spot:${kind}`, unit) < share;
/** The shares a spot-check samples at: `localFirst.spotCheckShare`, and `localFirst.e17ShadowShare` for a gate review in an E17 stratum. */
export type SpotShares = { spotCheckShare: number; e17ShadowShare: number };
/** REV-11 (D87): a gate review in an E17 stratum (its arms hold `E17=…`, whichever arm) is shadowed at `e17ShadowShare`, the same in both
 *  arms; every other unit at `spotCheckShare`. */
export const shadowShare = (u: Pick<SpotUnit, "sample" | "arms">, s: SpotShares): number =>
  u.sample === "shadow" && (u.arms ?? []).some((a) => a.startsWith("E17=")) ? s.e17ShadowShare : s.spotCheckShare;

// ── CON-8 b (LF8.T16): the spot-check ticket ──

/** The spot input's bound in characters (its artifact cut at the end, with a note). */
export const SPOT_CHARS = 60_000;
const cut = (s: string): string => s.length <= SPOT_CHARS ? s : `${s.slice(0, SPOT_CHARS)}\n[cut: ${s.length - SPOT_CHARS} more characters]`;
/** A spot-check's input: a head line naming what is sampled and that the verdict gates nothing, then the artifact. */
export const spotInput = {
  inert: (branch: string, target: string, commit: string, diff: string): string => [
    `Spot-check (an inert merge, after the fact): ${branch} merged into ${target} at ${commit.slice(0, 7)} without a review (every file inert).`,
    "Judge the merged change below as a merge review would. Your verdict is measured; it reverts and blocks nothing.", "The diff:", cut(diff)].join("\n"),
  shadow: (reviewId: string, input: string): string => [
    `Spot-check (a shadow of the gate review ${reviewId}, after the merge): judge the change afresh from the same input the gate review had.`,
    "Your verdict is measured; it reverts and blocks nothing.", "", cut(input)].join("\n"),
  ungated: (child: string, kind: string, brief: string, report: string): string => [
    `Spot-check (ungated local output): the child ${child} (a ${kind} card) ran on a local model without a gate; its brief and its final report to the main session follow.`,
    "Judge whether the report answers the brief correctly; read the files it names (read-only) to check its claims. Your verdict is measured; it changes nothing.",
    "The brief:", cut(brief), "The report:", cut(report)].join("\n"),
};

/** One sampled unit (spec §2.4: `sample`, `of`): its draw's unit, its input (read only when sampled), where the reviewer runs,
 *  the paths a finding may name, and the node a node-bound sample counts its contact on (CON-2). */
export type SpotUnit = {
  sample: SampleKind; unit: string; of: string; input(): Promise<string>; cwd: string; worktree?: string; targets?: ReadonlySet<string>;
  node?: { id: string; class: RiskClass; tier: Tier }; line?: ReviewFields; commit?: string; branch?: string;
  /** A shadowed review's own arms (`id=level`: E3, E17): on the shadow's line, and E17's decide its share (REV-11). */
  arms?: readonly string[];
};
export type SpotPorts = { overseer: Pick<OverseerPort, "run">; contacts?: Pick<Contacts, "record">; shares(): SpotShares; now(): number };
/** CON-8: a sampled unit gets one bounded ticket on the Opus reviewer (fresh, advisory: `binding: false`), role `spot`, its
 *  `review` line with `sample` and `of`; a node-bound one is a counted `spot` contact. Undefined when the unit is not sampled.
 *  It never gates: the caller has merged (or the child has ended) and nothing reads the outcome but the log. */
export async function spotCheck(p: SpotPorts, u: SpotUnit): Promise<ContactOutcome | undefined> {
  if (!spotDue(u.sample, u.unit, shadowShare(u, p.shares()))) return undefined;
  const input = await u.input(), t0 = p.now();
  let tried: { member: string; model: string } | undefined;
  const out = await p.overseer.run({ role: "spot", input, cwd: u.cwd, ...(u.worktree && { worktree: u.worktree }), submit: verdictSubmit(u.targets),
    ...(u.commit && { commit: u.commit }), ...(u.branch && { branch: u.branch }), ...(u.arms?.length && { arms: u.arms }), onAttempt: (a) => { tried = a; },
    choice: { reviewer: "opus", binding: false, fresh: true, orthogonal: false },
    line: { ...u.line, reviewer: "opus", binding: false, sample: u.sample, of: u.of } });
  const outcome: ContactOutcome = out.ok ? (approve(out.value.findings) ? "approve" : "revise")
    : out.outcome === "timeout" || out.outcome === "invalid" ? out.outcome : "error";
  if (u.node && p.contacts && (out.ok || tried)) {
    p.contacts.record({ node: u.node.id, kind: "spot", shape: "bounded", class: u.node.class, tier: u.node.tier, round: 1,
      durationMs: Math.max(0, p.now() - t0), ...(out.ok ? { member: out.member, model: out.model, reviewId: out.reviewId } : tried!), outcome });
  }
  return outcome;
}

/** X44 (verified in the actor's `agent-message.ts`, `index.ts`): a child's message to the main reaches the main's session as a
 *  pi custom message, entry `{type: "custom_message", customType: "agent-message", content: "[message from <child>]: …",
 *  details: {parts: [{from, content}]}}`. */
export const AGENT_MESSAGE_TYPE = "agent-message";
/** D90: an ungated child's final report = its last message part in the main's session branch; undefined without one. */
export function lastReport(branch: unknown, child: string): string | undefined {
  if (!Array.isArray(branch)) return undefined;
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i] as { type?: unknown; customType?: unknown; details?: { parts?: unknown } } | null;
    if (e?.type !== "custom_message" || e.customType !== AGENT_MESSAGE_TYPE || !Array.isArray(e.details?.parts)) continue;
    const parts = e.details.parts as ({ from?: unknown; content?: unknown } | null)[];
    for (let j = parts.length - 1; j >= 0; j--) if (parts[j]?.from === child && typeof parts[j]!.content === "string") return parts[j]!.content as string;
  }
  return undefined;
}
