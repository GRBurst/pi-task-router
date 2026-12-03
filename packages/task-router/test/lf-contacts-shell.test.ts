// Local-first plan LF8.T2 (spec CON-2, §2.4): every contact the router has with the cloud on a node's behalf is counted on the
// node, through one tree op `contact` (so the count is a `task-router/tree` entry and survives a resume, S36), and written as one
// `contact` line with the main session's id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./harness.ts";
import { TREE_TYPE } from "../core/local/treestore.ts";
import type { Node } from "../core/local/tree.ts";
import type { ContactKind } from "../core/strategy/types.ts";

const node = (id: string): Node => ({ id, depth: 0, kind: "plan", branch: `lm/${id}`, worktree: `/r/.worktrees/${id}`, base: "0".repeat(40),
  profile: "local-first", estimate: { lines: 0, kind: "plan" }, state: "active", started: [], merged: [], contacts: {}, ladder: [], effort: "xhigh" });

const KINDS: ContactKind[] = ["review", "plan-review", "integration", "corrective", "handoff", "spot", "fit"];
const LF = { profile: "local-first", localFirst: { experimental: true } } as never;
const ctx = (branch: unknown[]) => ({ sessionManager: { getSessionId: () => "s-con", getBranch: () => branch } });

test("CON-2", () => {
  const live = harness({ settings: LF });
  live.f.fire("session_start", { reason: "startup" }, ctx([]));
  assert.equal(live.router.tree.apply({ op: "add", node: node("req") }), undefined);
  const contact = (kind: ContactKind, round = 1) => ({ node: "req", kind, shape: kind === "handoff" ? "open" as const : "bounded" as const,
    member: "sonnet", model: "anthropic/claude-sonnet-5", class: "standard" as const, tier: "small" as const, round, durationMs: 1200,
    reviewId: `rv-${kind}`, outcome: "approve" as const });
  for (const kind of KINDS) assert.equal(live.router.contacts.record(contact(kind)), undefined, kind);
  assert.equal(live.router.contacts.record(contact("review", 2)), undefined);
  const counts = live.router.tree.tree().nodes.req!.contacts;
  assert.deepEqual(counts, { review: 2, "plan-review": 1, integration: 1, corrective: 1, handoff: 1, spot: 1, fit: 1 });
  for (const kind of KINDS) assert.equal(live.router.contacts.count("req", kind), kind === "review" ? 2 : 1);
  const lines = live.lines().filter((l) => l.event === "contact");
  assert.equal(lines.length, KINDS.length + 1, "one contact line per contact");
  for (const [i, kind] of [...KINDS, "review"].entries()) {
    const l = lines[i]!;
    assert.equal(l.kind, kind);
    assert.equal(l.node, "req"); assert.equal(l.taskId, "req"); assert.equal(l.sessionId, "s-con");
    assert.equal(l.round, i === KINDS.length ? 2 : 1); assert.equal(l.reviewId, `rv-${kind}`);
  }
  // a contact on a node the tree does not hold: counted nowhere, no line
  assert.match(live.router.contacts.record({ ...contact("review"), node: "ghost" }) ?? "", /unknown node ghost/);
  assert.equal(live.lines().filter((l) => l.event === "contact").length, KINDS.length + 1);
  assert.equal(live.f.entries.filter((e) => e.type === TREE_TYPE && (e.data as { op?: string }).op === "contact").length, KINDS.length + 1);

  // a resume (a fold keeps the entries): the counts persist
  const branch = live.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }));
  const resumed = harness({ settings: LF });
  resumed.f.fire("session_start", { reason: "resume" }, ctx(branch));
  assert.deepEqual(resumed.router.tree.tree().nodes.req!.contacts, counts);
  assert.equal(resumed.router.contacts.count("req", "review"), 2);
});
