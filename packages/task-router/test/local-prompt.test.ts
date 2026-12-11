// Local mode L1.T5 (design §2.3, LD3, AC-R3, AC-N3): a local main gets its own section; default mode keeps today's.
// LF19.T3 (spec RET-1 c; local mode retired, D59; superseded by REQ-PRO-8, S41): the local section with its branch, gate and
// plans lines (AC-R3, L5–L7) is gone; a local main gets the coordinator section (pinned by lf-prompt "PRO-8"), whatever its
// components, with the session's budgets (SIZE-9); a child keeps the card section without the rule (plan D5).
// rv-lf19 m3 (AC-R3's "no line about a tool that is not there"): with `worktrees` off the section has no work-tree sentences
// (start_branch, the split, its caps: no node exists), with `mergeGate` off no request_merge sentence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ORCHESTRATOR_RULE, cardSection, coordinatorSection } from "../core/prompt.ts";
import { budgetLine, localFirst } from "../core/strategy/local-first.ts";
import { defaults } from "../core/settings.ts";
import { harness } from "./harness.ts";

const MAIN = { sessionManager: { getSessionId: () => "s-main" } };
const fire = (h: ReturnType<typeof harness>, ctx: unknown = MAIN) => {
  const options = { sections: {} as Record<string, string>, skills: [] };
  h.f.fire("session_start", {}, ctx);
  h.f.fire("before_agent_start", { systemPromptOptions: options }, ctx);
  return options.sections.task_cards;
};

/** The coordinator section with the default budgets: tier standard (E2 disabled, SIZE-3), the default tree caps, the budgets line. */
const B = { tier: "standard", budget: 150, maxChildren: 5, maxDepth: 3, planLines: 150 };
const LINE = budgetLine("standard", localFirst(defaults()), {});
const S41 = coordinatorSection(defaults(), B, LINE);
const OFF = { enabled: "off" };
/** Every component set the legacy section followed (AC-R3: none, worktrees, worktrees + mergeGate, all, mergeGate only). */
const COMPONENTS: Record<string, unknown>[] = [
  { worktrees: OFF, mergeGate: OFF, plans: OFF }, { mergeGate: OFF, plans: OFF }, { plans: OFF }, {}, { worktrees: OFF },
];

/** S41's sentences without the tree's (start_branch and the split; the child's split) and without the merge's. */
const TREE = [
  "Start every package with start_branch and an estimate; above the budget, split it: at most 5 children per node, depth at most 3 below the request, plans at most 150 lines. ",
  "One fresh child per package; it either does its package or submits a split and ends — you start the children of a split. ",
];
const MERGE = "Merge with request_merge; the router chooses the reviewer and queues merges.";
/** qf LT-2: the package child's card, a work-tree sentence too */
const PACKAGE = "\n\nA package child's card adds `package: <node id>` (a started child of a split). For a package without a split, set `cwd` to the worktree start_branch returned.";
const without = (tree: boolean, merge: boolean): string => {
  let s = S41;
  if (tree) for (const x of [...TREE, PACKAGE]) s = s.replace(x, "");
  if (merge) s = s.replace(MERGE, "");
  return s.replace(" \n", "\n");
};

test("RET-1 c: a local main gets the coordinator section with the sentences of its active components", () => {
  for (const c of COMPONENTS) {
    const text = fire(harness({ policyApi: 3, settings: { mode: "local", ...c } as never }));
    const wt = "worktrees" in c, mg = "mergeGate" in c;
    assert.equal(text, without(wt, mg), JSON.stringify(c));
    assert.equal(text.includes("start_branch"), !wt, JSON.stringify(c));
    assert.equal(text.includes("request_merge"), !mg, JSON.stringify(c));
    assert.ok(!text.includes(ORCHESTRATOR_RULE) && !text.includes("## Local mode") && !text.includes("plan_request"), JSON.stringify(c));
  }
  assert.equal(coordinatorSection(defaults(), B, LINE, { worktrees: true, mergeGate: true }), S41, "both on: S41 as pinned");
  assert.ok(S41.includes(PACKAGE), "the package sentence is one of S41's");
  assert.equal(fire(harness({ policyApi: 3, settings: { mode: "local" } as never })), fire(harness({ policyApi: 3, settings: { mode: "local" } as never })), "stable across sessions (cache)");
});

// The rule is set through settings (local-first LF1.T1b: no experiments read, NR-3); a local main never gets it.
test("RET-1 c: delegationRule on, local → the coordinator section", () => {
  assert.equal(fire(harness({ policyApi: 3, settings: { mode: "local", delegation: { rule: "on" } } as never })), S41);
});

test("default-mode settings with worktrees on → the card section", () => {
  assert.equal(fire(harness({ policyApi: 3, settings: { worktrees: { enabled: "on" } } as never })), cardSection(defaults(), false));
});

test("default mode section", () => {
  const s = defaults();
  assert.equal(fire(harness()), cardSection(s, false));
  assert.equal(fire(harness({ policyApi: 3, settings: { delegation: { ...s.delegation, rule: "on" } } })), cardSection(s, true));
});

test("child in local mode: cardSection without the rule (plan D5)", () => {
  const h = harness({ policyApi: 3, settings: { mode: "local" } });
  h.a.agents.push({ name: "c1", parent: "main", sessionId: "s-c1", model: "llama/qwen3.8", thinkingLevel: "xhigh", state: "running" });
  assert.equal(fire(h, { sessionManager: { getSessionId: () => "s-c1" } }), cardSection(defaults(), false));
});
