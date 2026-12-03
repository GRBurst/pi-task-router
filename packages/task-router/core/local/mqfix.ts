// MQ-3 (LF11.T6; design §5.2, §12.14; plan S45, D70): a rebase conflict or a red check in the merge queue releases the lock; then
// one bounded fix by a fresh local child on the node's branch: a package child of the node (the spawn policy places it in the
// node's worktree at the local member, as the ladder's steps), told what failed. No cloud contact. The gate records the fix in
// the tree (op `mqfix`); a later conflict or red check of the node is the fix's failure and enters the ladder.
import { respawn, type PackagePorts, type StepResult } from "./ladderdrive.ts";
import type { Node } from "./tree.ts";

/** What failed: the conflict's text or the red check's command, exit and tail. */
export type MqFixInput = { node: Node; target: string; kind: "conflict" | "red"; failure: string };
/** Spawns the fix child; not ok when it cannot start (no spawn API, a refused spawn). */
export type MqFixPort = (x: MqFixInput) => Promise<StepResult>;

/** The fix child's task (after the package and the failure, `ladderMessage`). */
export const mqfixAsk = (kind: MqFixInput["kind"], target: string): string => (kind === "conflict"
  ? `Rebasing its branch onto ${target} conflicts; the router aborted the rebase. Rebase the branch onto ${target} in its worktree, `
    + "resolve the conflicts within the package, make its check pass, commit, and end."
  : `Its check failed on its branch (onto ${target}). Fix the package in its worktree, make the check pass, commit, and end.`)
  + " One bounded fix: nothing else; the main requests the merge again.";

export const mqFix = (p: PackagePorts): MqFixPort => (x) =>
  respawn(p, x.node, { node: x.node.id, reason: x.kind === "conflict" ? "conflict" : "check", failure: x.failure }, "mqfix", mqfixAsk(x.kind, x.target));
