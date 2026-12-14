// The "Task cards" section of the main system prompt (spec §5.2.3): how to call spawn_subagent under the router.
// `cardSchema` is the one source of the field list; rejections embed it too, because a child never sees the section.
import { T0_KEYS, T2_VALUES } from "./card.ts";
import { BUILTIN_PROFILES } from "./profile.ts";
import type { RouterSettings } from "./types.ts";

export const CARD_FIELDS = ["kind", "files", "check", "acceptance", "t0", "t2", "importance", "attemptOf", "skills", "cwd", "reviewOf"];

/** Compact card schema: kinds (built-in and settings profiles; `lookup` glossed, spec §4.3, D13, and `spec` glossed too — review F5:
 *  it sits next to `plan` and an orchestrator has to tell a design record from an implementation plan), fields, t0 keys, t2 values.
 *  qf LT-1: each field states its type (the local-first trial: a card without types was rejected, "acceptance: expected string[]"). */
export function cardSchema(s: RouterSettings): string {
  const kinds = [...new Set([...Object.keys(BUILTIN_PROFILES), ...Object.keys(s.profiles)])].join(", ");
  return `- kind: ${kinds}; lookup: the narrow scout, a question with a short, checkable answer; spec: a design record, what to build and why, not an implementation plan
- files: string[], the files the task touches; check: string, a command that proves it; acceptance: string[], what must hold afterwards
- t0: an object of booleans, keys ${T0_KEYS.join(", ")}; each true only if you are sure; code verifies and can only lower them
- t2: string[], triggers that force the top level: ${T2_VALUES.join(", ")}; [] if none
- importance: "high" | "critical" (optional); attemptOf: the name of a failed child (optional, escalates one level above the model it ran on); skills: string[], extra skill names (optional)
- cwd: absolute or ~/ directory that files and check are relative to (optional, default your cwd); reviewOf: the task id a spot-check review card reviews (optional)`;
}

/** Rejection text for a card that is missing or malformed: self-contained, since the caller may be a child without the section. */
export function cardRejection(s: RouterSettings, problem: string): string {
  return `${problem} Pass a task card in \`task\` (spawn_subagent), a JSON object with fields:\n${cardSchema(s)}`;
}

/** The orchestrator rule (T8.9, experiments factor `delegationRule`): the target architecture in two sentences; the main session's section only. */
export const ORCHESTRATOR_RULE =
  "You are the orchestrator: plan, split the work into task cards, delegate implementation and research, then integrate and review. Work inline only for small fixes or when the handoff would cost more than the work.";

/** The card example (a fenced JSON block), shared by the card section and the coordinator's (qf LT-2): one copy. */
const CARD_EXAMPLE = `\`\`\`json
${JSON.stringify({
  kind: "implement", files: ["src/parse.ts"], check: "npm test -- parse", acceptance: ["parse() rejects empty input"],
  t0: Object.fromEntries(T0_KEYS.map((k) => [k, true])), t2: [],
}, null, 2)}
\`\`\``;

/** `withRule`: put the orchestrator rule first; off leaves the section exactly as it was. */
export function cardSection(s: RouterSettings, withRule = false): string {
  return `## Task cards

${withRule ? `${ORCHESTRATOR_RULE}\n\n` : ""}Every spawn_subagent call needs a task card in \`task\`; the router picks model and effort from it (do not set them). Fields:
${cardSchema(s)}

${CARD_EXAMPLE}

A rejected card comes back with the reason. Passing model/thinkingLevel is only accepted at or above the routed level; an explicit model waits for its own slot and is never replaced by another.`;
}

/** S41's values: the session's tier and its budget in changed lines (SIZE-3), the tree caps and the plan budget (spec §2.1). */
export type Budgets = { tier: string; budget: number; maxChildren: number; maxDepth: number; planLines: number };
/** The tools the section may name (rv-lf19 m3, AC-R3: no sentence about a tool that is not there): the session's active set. */
export type CoordinatorTools = { worktrees: boolean; mergeGate: boolean };
/** The local-first main's section (S41, PRO-8; text pinned by test/lf-prompt.test.ts): the coordinator's rules with the session's
 *  budgets; `budgets`: SIZE-9's line (`budgetLine`), on a line of its own, last. Without `worktrees` there is no work tree
 *  (start_branch makes its nodes, the split tool needs it): no tree sentences; without `mergeGate` no merge sentence.
 *  qf LT-2: between the rules and the budgets line, the task card: its sentence, the schema (`s`'s kinds), the example and, with
 *  `worktrees`, a package child's card (the local-first trial's main spawned without cards). */
export const coordinatorSection = (s: RouterSettings, b: Budgets, budgets?: string, tools: CoordinatorTools = { worktrees: true, mergeGate: true }): string =>
  `${coordinator(b, tools)}\n\n${coordinatorCard(s, tools)}${budgets === undefined ? "" : `\n${budgets}`}`;
const coordinatorCard = (s: RouterSettings, tools: CoordinatorTools): string =>
  "Every spawn_subagent call needs a task card in `task`; the router places it (do not set model or thinkingLevel). Fields:\n" +
  `${cardSchema(s)}\n\n${CARD_EXAMPLE}` +
  (tools.worktrees ? "\n\nA package child's card adds `package: <node id>` (a started child of a split). " +
    "For a package without a split, set `cwd` to the worktree start_branch returned." : "");
const coordinator = (b: Budgets, tools: CoordinatorTools): string => [
  "You coordinate; local children do the work.",
  `Tier budget this session: ${b.tier} = ${b.budget} changed lines per package (inert unlimited).`,
  ...(tools.worktrees ? [
    `Start every package with start_branch and an estimate; above the budget, split it: at most ${b.maxChildren} children per node, ` +
    `depth at most ${b.maxDepth} below the request, plans at most ${b.planLines} lines.`,
    "One fresh child per package; it either does its package or submits a split and ends — you start the children of a split.",
  ] : []),
  ...(tools.mergeGate ? ["Merge with request_merge; the router chooses the reviewer and queues merges."] : []),
].join(" ");
