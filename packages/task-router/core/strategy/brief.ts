// The budgets a coordinator and a package child read at the start (local-first spec SIZE-9, design §5.3): the session tier's
// budget per package and the plan budgets of a split. One line, rendered here for the main's section and every package brief.
// Pure: no I/O, no settings read (the composition's parts give the values).
import type { Arms, Strategy, Tier } from "./types.ts";

/** `tier`: the session's (`sessionTier`); the budget of a standard-class package of it and the tree caps the arms give. */
export const budgetLine = (tier: Exclude<Tier, "inert">, s: Pick<Strategy, "tierBudget" | "treeCaps">, a: Arms): string => {
  const caps = s.treeCaps(a);
  return `Budgets: package ≤ ${s.tierBudget(tier, "standard")} changed lines; split ≤ ${caps.planLines} lines, ≤ ${caps.maxChildren} children.`;
};

/** LF13 (LOC-7, design §5.7): the tools a lean package child keeps (at most 12): the files and the shell it needs to build, test and
 *  commit, and the context tools. The card's file guard (`toolsFor`) still limits `edit` and `write`. */
export const LEAN_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls", "context_map", "context_peek"] as const;
/** What a lean child's system prompt opens with: pi's default prompt is replaced, so the child is told what it is. */
export const LEAN_PREAMBLE = "You are a package child of a local-first session. Your package contract follows: build and test with its check, "
  + "commit in your worktree, and end when the contract is met.";

/** LF13 (LOC-7): a lean package child's policy parts. The brief (the contract lines, the budgets, the do-or-split rule) is the system
 *  prompt, so it is not sent twice; no repository context files load (`contextFiles: false`). Pure. */
export const lean = (brief: string): { systemPrompt: string; tools: string[]; contextFiles: false } =>
  ({ systemPrompt: `${LEAN_PREAMBLE}\n\n${brief}`, tools: [...LEAN_TOOLS], contextFiles: false });
