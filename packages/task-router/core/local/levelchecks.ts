// Checks per level (local-first spec TREE-8; design §11.24; plan D76, S45): a node's merge up runs its own check and the check
// of each child of its split that merged into it (its direct children only, never every descendant), each command once, on the
// rebased tree in the merge queue's checks step. Pure: no I/O.
import type { Node } from "./tree.ts";

/** `own` (the node's checks, in order), then the checks of its merged children in split order, each command once. */
export function checksFor(n: Pick<Node, "split" | "merged">, own: readonly string[]): string[] {
  const merged = new Set(n.merged);
  const kids = (n.split?.children ?? []).filter((c) => merged.has(c.slug)).map((c) => c.check);
  return [...new Set([...own, ...kids])];
}
