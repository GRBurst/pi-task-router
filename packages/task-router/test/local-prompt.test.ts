// Local mode L1.T5 (design §2.3, LD3, AC-R3, AC-N3): a local main gets its own section; default mode keeps today's.
// LF19.T3 (spec RET-1 c; local mode retired, D59; superseded by REQ-PRO-8, S41): the local section with its branch, gate and
// plans lines (AC-R3, L5–L7) is gone; a local main gets the coordinator section (pinned by lf-prompt "PRO-8"), whatever its
// components, with the session's budgets (SIZE-9); a child keeps the card section without the rule (plan D5).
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
const S41 = coordinatorSection({ tier: "standard", budget: 150, maxChildren: 5, maxDepth: 3, planLines: 150 }, budgetLine("standard", localFirst(defaults()), {}));
const OFF = { enabled: "off" };
/** Every component set the legacy section followed (AC-R3: none, worktrees, worktrees + mergeGate, all, mergeGate only). */
const COMPONENTS: Record<string, unknown>[] = [
  { worktrees: OFF, mergeGate: OFF, plans: OFF }, { mergeGate: OFF, plans: OFF }, { plans: OFF }, {}, { worktrees: OFF },
];

test("RET-1 c: a local main gets the coordinator section, whatever its components", () => {
  for (const c of COMPONENTS) {
    const text = fire(harness({ policyApi: 3, settings: { mode: "local", ...c } as never }));
    assert.equal(text, S41, JSON.stringify(c));
    assert.ok(!text.includes(ORCHESTRATOR_RULE) && !text.includes("## Local mode") && !text.includes("plan_request"), JSON.stringify(c));
  }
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
