// The corrective contact (local-first spec CON-6, CON-4; design §5.5; D78; plan LF8.T10): the ladder's bounded step after the
// split. One overseer ticket (role `corrective`; Sonnet for a standard package, Opus for an elevated one, outside the Opus
// budget: CON-11) reads the package's goal and check, its last failures (at most 4 kB) and its focal diff (at most 8 kB),
// never a transcript, and submits the root cause and a revised card (`submit_correction`); a fresh local child runs that card.
// A correction that cannot be had (a failed, timed-out or invalid ticket) leaves the step not run: the ladder climbs on.
import type { ContactOutcome } from "../outcome.ts";
import type { RiskClass, Tier } from "../strategy/types.ts";
import type { RouterSettings } from "../types.ts";
import type { Contacts } from "./contacts.ts";
import type { Git, Stat } from "./git.ts";
import type { LadderActions, StepResult } from "./ladderdrive.ts";
import type { LadderEntry, OverseerPort } from "./merge.ts";
import { reviewerMember, type SubmitSpec } from "./overseer.ts";
import { check, type Schema } from "./schema.ts";
import { type SplitBudget, validateSplit } from "./split.ts";
import type { TreeStore } from "./treestore.ts";
import { contractOf, slugOf, type Node, type SplitChild } from "./tree.ts";

/** spec §2.3: `{rootCause, card}`; the card is one package (S37's rules), checked after the shape. */
export const CORRECTION_SCHEMA: Schema = {
  type: "object", additionalProperties: false,
  required: ["rootCause", "card"],
  properties: {
    rootCause: { type: "string", maxLength: 1000 },
    card: { type: "object", additionalProperties: false, required: ["slug", "goal", "files", "estimate", "check"],
      properties: { slug: { type: "string" }, goal: { type: "string" }, files: { type: "array" }, estimate: { type: "object" },
        check: { type: "string" }, forbidden: { type: "array" } } },
  },
};
export type Correction = { rootCause: string; card: SplitChild };

/** A valid correction: the card keeps the package's slug and its contract's check (the gate runs that one) and its files stay
 *  inside the contract (the scope check, TREE-14); otherwise S37's rules for one package (the node's own state and depth are
 *  not in question: the card replaces its work, it does not split it). */
export function correctionCheck(raw: unknown, n: Node, contract: SplitChild | undefined, budget?: SplitBudget):
  { ok: true; value: Correction } | { ok: false; reasons: string[] } {
  const shape = check(CORRECTION_SCHEMA, raw);
  if (shape.length > 0) return { ok: false, reasons: shape };
  const x = raw as Correction, out: string[] = [];
  if (x.rootCause.trim() === "") out.push("rootCause: must not be empty");
  const one: Node = { ...n, state: "active", split: undefined, depth: 0 };
  out.push(...validateSplit({ summary: "correction", children: [x.card] }, one, { maxDepth: 1, maxChildren: 1, planLines: Infinity }, budget, contract)
    .map((r) => r.replace(/^children\[0\]/, "card")));
  if (x.card.slug !== slugOf(n)) out.push(`card.slug: the package's slug is ${slugOf(n)}`);
  if (contract && x.card.check !== contract.check) out.push(`card.check: the gate runs the contract's check \`${contract.check}\`; keep it`);
  return out.length > 0 ? { ok: false, reasons: out } : { ok: true, value: { rootCause: x.rootCause, card: { ...x.card } } };
}
/** `submit_correction`: checked as `correctionCheck`; one resubmit (the re-ask), then the contact is `invalid`. */
export const correctionSubmit = (n: Node, contract: SplitChild | undefined, budget?: SplitBudget): SubmitSpec<Correction> => ({
  name: "submit_correction",
  description: "Submit the root cause of the failures and a revised card for a fresh local child (the package's slug, files inside its "
    + "contract, the contract's check). This ends the contact.",
  parameters: CORRECTION_SCHEMA, resubmits: 1,
  check: async (raw) => correctionCheck(raw, n, contract, budget),
  outcome: () => "revise",
});

/** The payload's bounds (CON-6), in characters: the failures keep their newest end, the diff its start. */
export const CORRECTION_BYTES = { failures: 4096, diff: 8192 } as const;
/** The diff's lines asked of git before the character cut. */
const DIFF_LINES = 400;
const tail = (t: string, max: number): string => (t.length <= max ? t : `… ${t.slice(t.length - max + 2)}`);
const head = (t: string, max: number): string => (t.length <= max ? t : `${t.slice(0, max - 2)} …`);
/** The payload: the package, its goal, check and contract, the last failures (oldest first) and the focal diff. */
export function correctiveInput(n: Node, contract: SplitChild | undefined, failures: readonly string[], diff: string): string {
  return [
    `Corrective contact for package ${n.id} (depth ${n.depth}): its children failed; the ladder took ${n.ladder.filter((s) => s !== "corrective").join(", ") || "no step"} before this.`,
    `Goal: ${contract?.goal ?? "none"}`,
    `Check: ${contract?.check ?? "none"}`,
    `Contract: ${contract ? JSON.stringify(contract) : "none (the root)"}`,
    `The last failures (oldest first, at most ${CORRECTION_BYTES.failures} characters):`,
    tail(failures.join("\n---\n"), CORRECTION_BYTES.failures),
    `The focal diff (the package's worktree against its base ${n.base.slice(0, 12)}, at most ${CORRECTION_BYTES.diff} characters):`,
    head(diff.trimEnd(), CORRECTION_BYTES.diff) || "(no changes)",
  ].join("\n");
}

/** What the step needs: the overseer, the contacts, the tree, the worktree's diff, the class of a file set (the settings'
 *  policy), the session's tier and package budget, the overseer's cwd, the clock, and the fresh child's spawn. */
export type CorrectivePorts = {
  overseer: Pick<OverseerPort, "run">; contacts: Pick<Contacts, "record">; tree: Pick<TreeStore, "tree">; settings: RouterSettings;
  git: Pick<Git, "diff" | "diffStat">; classify(files: Stat): RiskClass; tier(): Tier; budget?(): SplitBudget; cwd(): string; now(): number;
  spawn(n: Node, e: LadderEntry, c: Correction): Promise<StepResult>;
};

/** CON-6's step: the ticket on the package's class's member, one counted contact, then the fresh child with the revised card. */
export const correctiveStep = (p: CorrectivePorts): NonNullable<LadderActions["corrective"]> => async (n, e, failures, arms) => {
  const contract = contractOf(p.tree.tree(), n), stat = await p.git.diffStat(n.worktree, n.base);
  const files = stat.length > 0 ? stat : (contract?.files ?? []).map((path) => ({ path, added: 0, deleted: 0 }));
  const c = p.classify(files), cls = c === "inert" ? "standard" : c, reviewer = cls === "elevated" ? "opus" as const : "sonnet" as const;
  const tier = p.tier(), budget = p.budget?.(), t0 = p.now();
  let tried = { member: reviewerMember(p.settings, reviewer), model: "" };
  tried.model = p.settings.models[tried.member]?.model ?? "";
  const diff = await p.git.diff(n.worktree, n.base, undefined, DIFF_LINES);
  const out = await p.overseer.run({ role: "corrective", input: correctiveInput(n, contract, failures ?? [e.failure], diff), cwd: p.cwd(),
    worktree: n.worktree, submit: correctionSubmit(n, contract, budget), invalidEnds: true, onAttempt: (a) => { tried = a; },
    choice: { reviewer, binding: true, fresh: true, orthogonal: false }, line: { class: cls, tier, reviewer, binding: true }, ...(arms?.length && { arms }) });
  const outcome: ContactOutcome = out.ok ? "revise" : out.outcome === "timeout" || out.outcome === "invalid" ? out.outcome : "error";
  p.contacts.record({ node: n.id, kind: "corrective", shape: "bounded", member: out.ok ? out.member : tried.member,
    model: out.ok ? out.model : tried.model, class: cls, tier, round: 1, durationMs: Math.max(0, p.now() - t0),
    ...(out.ok && { reviewId: out.reviewId }), outcome }, arms);
  if (!out.ok) return { ok: false, detail: `the corrective contact ended ${outcome}${out.why ? ` (${out.why})` : ""}` };
  return p.spawn(n, e, out.value);
};
