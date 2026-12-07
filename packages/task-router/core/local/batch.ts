// Batching (local-first spec CON-9; design §5.5 "Batching", O6; plan LF8.T17, T18; E4, E5 from LF16): consecutive small or
// inert leaves of one parent merge into it with their checks only; their accumulated diff is reviewed once, up to the cap,
// before the parent merges up. An elevated leaf, or one of a larger size, is never batched and closes the open batch; so does
// any other move of the parent between two leaves (a leaf's base is not the open batch's head: not consecutive). Pure: no I/O.
import type { Arms, RiskClass, Tier } from "../strategy/types.ts";

/** Design §5.5: the batch cap's default, the standard tier's 150 changed lines (E5's first level). */
export const BATCH_CAP = 150;
/** E5's second level (spec table): the batch cap when a session draws E5=300. */
export const BATCH_CAP_HIGH = 300;

/** E5 (spec table): the session's batch cap, the drawn level (`150` or `300`); no E5 arm (off): the default. No settings read. */
export const batchCap = (arms: Arms): number => (arms.E5 === "300" ? BATCH_CAP_HIGH : BATCH_CAP);

/** A leaf merged into its parent: its class, its diff's actual size tier and changed lines, the parent's tip before (`base`) and
 *  after (`head`, the leaf's commit: the merge is a fast-forward) its merge. */
export interface BatchLeaf { id: string; cls: RiskClass; actual: Exclude<Tier, "inert"> | "over"; lines: number; base: string; head: string }
/** A batch: its leaves in merge order, their lines, the parent's range `base..head` they span; `closed` once no leaf can join;
 *  `reviewed` once its review approved (or could not block: advisory, an inert batch), `revised` once a binding one asked for
 *  changes (its next review reads `base..` the parent's tip, the fix with it). LF8.T18 (the tree op `batch-review`). */
export interface Batch { leaves: string[]; lines: number; base: string; head: string; closed: boolean; reviewed?: true; revised?: true }

/** CON-9: an inert leaf, or a small one of any class but elevated. */
export const batchable = (l: BatchLeaf): boolean => l.cls !== "elevated" && (l.cls === "inert" || l.actual === "small");

/** Whether `leaf` is batched (its review deferred to its batch's), whatever the parent's batches: batchable and within the cap.
 *  rv-lf8 m4: the gate decides once, before its merge, and the op after it agrees by construction. */
export const joins = (l: BatchLeaf, cap: number): boolean => batchable(l) && l.lines <= cap;

const close = (b: readonly Batch[]): Batch[] => b.map((x) => (x.closed ? x : { ...x, closed: true }));

/** The parent's batches after `leaf` merged into it, and whether the leaf is batched (its review deferred to the batch's). */
export function select(batches: readonly Batch[], leaf: BatchLeaf, cap: number): { batches: Batch[]; batched: boolean } {
  if (!joins(leaf, cap)) return { batches: close(batches), batched: false };
  const open = batches.at(-1);
  if (open && !open.closed && open.head === leaf.base && open.lines + leaf.lines <= cap) {
    return { batches: [...batches.slice(0, -1), { ...open, leaves: [...open.leaves, leaf.id], lines: open.lines + leaf.lines, head: leaf.head }], batched: true };
  }
  return { batches: [...close(batches), { leaves: [leaf.id], lines: leaf.lines, base: leaf.base, head: leaf.head, closed: false }], batched: true };
}
