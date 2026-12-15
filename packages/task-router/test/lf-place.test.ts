// docs/local-mode/issue-spawn-model-is-a-hint.md §5.1: the local-first placement (PRO-10 b) names the session's start member for
// every card whose kind places local. It ran after the plan had pinned an explicit model (D14) and replaced it, so the card's model
// was dropped while its thinking level survived. The pin wins; the placement still gives the child its worktree, brief and arms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accepted, card, harness } from "./harness.ts";

const CLOUD = "openrouter/qwen/qwen3.8-27b:free"; // qwen-cloud, the start member of these cases
const SONNET = "anthropic/claude-sonnet-5-5";

/** A local-first session whose start member is a cloud one, so a placed child and a pinned one cannot match by accident. */
const place = async (model?: string): Promise<{ model: string }> => {
  const h = harness({ base: "today", settings: { profile: "local-first", localFirst: { experimental: true, startMember: "qwen-cloud" } } as any });
  return accepted(await h.a.spawn({ name: "p1", ...(model === undefined ? {} : { model }), task: card() } as never)) as { model: string };
};

test("PRO-10 b: a local-placed card with no explicit model goes to the session's start member", async () => {
  assert.equal((await place()).model, CLOUD);
});

test("D14: an explicit model is a pin in a local-first session; the placement does not replace it", async () => {
  assert.equal((await place(SONNET)).model, SONNET);
});