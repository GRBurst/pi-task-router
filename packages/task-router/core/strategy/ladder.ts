// The escalation ladder (local-first spec CON-4, TREE-10, Q-3; design §5.5; plan S40): after a breaker or a failed check, a
// node's next step. A medium child first retries at xhigh; a node that may still split (active, no merged child, below the
// depth cap) splits; then the E11 variant's contacts (one bounded corrective, one open-ended hand-off one tier up, or an Opus
// steer, an arm only: CON-10); then stop. Each step at most once per node (`taken`); stop is final. While a quota wait is
// active the node is waiting, not stuck (Q-3). Pure: no I/O, no settings.
import type { Arms, LadderState, LadderStep } from "./types.ts";

/** E11's levels (spec §2.8; the registry's order, the default first) and the contacts each variant takes. */
const VARIANTS = {
  "corrective-handoff": ["corrective", "handoff"],
  corrective: ["corrective"],
  steer: ["steer"],
} as const satisfies Record<string, readonly LadderStep[]>;
type Variant = keyof typeof VARIANTS;
/** The E11 level of the ladder entry's arms; absent (E11 disabled) or unknown → the default `corrective-handoff`. */
const variant = (a: Arms): Variant => (Object.hasOwn(VARIANTS, a.E11 ?? "") ? (a.E11 as Variant) : "corrective-handoff");

export function ladder(s: LadderState, a: Arms): LadderStep | "wait" {
  if (s.quotaWait) return "wait";
  const seq: LadderStep[] = [
    ...(s.effort === "medium" ? ["retry-xhigh" as const] : []),
    // TREE-10: a node with a merged child, or no longer active, never splits; nor one whose children would pass the depth cap
    ...(s.mergedChildren === 0 && s.state === "active" && s.depth < s.maxDepth ? ["split" as const] : []),
    ...VARIANTS[variant(a)],
    "stop",
  ];
  if (s.taken.includes("stop")) return "stop";
  return seq.find((x) => !s.taken.includes(x)) ?? "stop";
}
