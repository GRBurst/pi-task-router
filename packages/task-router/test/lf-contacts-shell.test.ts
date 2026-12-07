// Local-first plan LF8.T2 (spec CON-2, §2.4): every contact the router has with the cloud on a node's behalf is counted on the
// node, through one tree op `contact` (so the count is a `task-router/tree` entry and survives a resume, S36), and written as one
// `contact` line with the main session's id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./harness.ts";
import { TREE_TYPE } from "../core/local/treestore.ts";
import type { Node } from "../core/local/tree.ts";
import type { ContactKind } from "../core/strategy/types.ts";
import { LF as TREE_LF, treeRig } from "./tree-rig.ts";
import { APPROVE } from "./merge-rig.ts";
import { FACTORS } from "../core/strategy/arms.ts";
import { parseSettings } from "../core/settings.ts";

const node = (id: string): Node => ({ id, depth: 0, kind: "plan", branch: `lm/${id}`, worktree: `/r/.worktrees/${id}`, base: "0".repeat(40),
  profile: "local-first", estimate: { lines: 0, kind: "plan" }, state: "active", started: [], merged: [], contacts: {}, ladder: [], effort: "xhigh" });

const KINDS: ContactKind[] = ["review", "plan-review", "integration", "corrective", "handoff", "spot", "fit", "worker"];
const LF = { profile: "local-first", localFirst: { experimental: true } } as never;
const ctx = (branch: unknown[]) => ({ sessionManager: { getSessionId: () => "s-con", getBranch: () => branch } });

test("CON-2", () => {
  const live = harness({ settings: LF });
  live.f.fire("session_start", { reason: "startup" }, ctx([]));
  assert.equal(live.router.tree.apply({ op: "add", node: node("req") }), undefined);
  const contact = (kind: ContactKind, round = 1) => ({ node: "req", kind, shape: kind === "handoff" || kind === "worker" ? "open" as const : "bounded" as const,
    member: "sonnet", model: "anthropic/claude-sonnet-5", class: "standard" as const, tier: "small" as const, round, durationMs: 1200,
    reviewId: `rv-${kind}`, outcome: "approve" as const });
  for (const kind of KINDS) assert.equal(live.router.contacts.record(contact(kind)), undefined, kind);
  assert.equal(live.router.contacts.record(contact("review", 2)), undefined);
  const counts = live.router.tree.tree().nodes.req!.contacts;
  assert.deepEqual(counts, { review: 2, "plan-review": 1, integration: 1, corrective: 1, handoff: 1, spot: 1, fit: 1, worker: 1 });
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

// LF8.T14 (spec CON-11, design §5.5): local-first contacts have per-node budgets (CON-1, CON-4) and no session cap:
// `overseer.budget` and `steerBudget` (15 and 3) do not apply. A cloud-first session with a component on keeps the cap (`local-overseer-shell`, `local-steer`).
test("CON-11", async () => {
  const s = treeRig(TREE_LF, undefined, { apiExt: true });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    if (sp.result.ok && submit) void submit.execute(APPROVE);
  };
  const code = (n: number, k: number): string => Array.from({ length: n }, (_, i) => `export const v${k}_${i} = ${i};\n`).join("");
  for (let k = 0; k < 16; k++) {
    const started = await s.start({ slug: `f${k}`, goal: `do f${k}`, check: "true", estimate: { kind: "code", lines: 40 } });
    assert.equal(started.isError, undefined, started.content[0]!.text);
    s.r.commit(`src/f${k}.ts`, code(40, k), `f${k}`, started.details.worktree);
    const m = await s.call("request_merge", { branch: started.details.branch });
    assert.equal(m.details.status, "merged", `${k}: ${m.content[0]!.text}`);
  }
  const reviews = s.h.lines().filter((l) => l.event === "review" && l.role === "merge"); // the gate reviews (spot-checks aside)
  assert.equal(reviews.length, 16, "every review ticket issued");
  assert.deepEqual(reviews.filter((l) => l.fallback !== undefined), [], "no fallback: budget");
  assert.equal(s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-merge")).length, 16);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.fallback !== undefined), []);
  assert.deepEqual(s.h.router.budget, { opusUsed: 0, steerUsed: 0 }, "nothing charged to the session's Opus budget");
});

// CON-11 with CON-10's arm: a local-first session's steers (E11 = `steer`) are not capped by `steerBudget` (3) either.
test("CON-11: steers", async () => {
  const raw = { ...TREE_LF, experiments: { cloudOnlyShare: 0, factors: { E11: { enabled: true, weights: [0, 0, 1] } } } };
  const factors = { ...FACTORS, E11: { ...FACTORS.E11, unit: "session" } }; // E11's `ladder` unit is LF18.T1's draw
  const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, "9.9.9").settings, factors } });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    if (s.h.a.apiSpawns.length <= answered) return;
    const sp = s.h.a.apiSpawns[answered++]!;
    void (sp.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute({ verdict: "APPROVE", summary: "s", findings: [] });
  };
  const ctx = { ...s.ctx, getContextUsage: () => ({ tokens: 1000, percent: 10 }) };
  let n = 0;
  const read = () => {
    const id = `tc${++n}`, input = { path: "a.ts" };
    s.h.f.fire("tool_call", { toolName: "read", toolCallId: id, input }, ctx);
    return s.h.f.fire("tool_result", { toolName: "read", toolCallId: id, input, content: [{ type: "text", text: `r ${id}` }], isError: false }, ctx)
      .find((r) => r !== undefined) as { content: { text: string }[] } | undefined;
  };
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
  for (let i = 0; i < 4; i++) read();
  for (let k = 0; k < 5; k++) { // the steer stage at the 5th identical read, then every third (the hint's cooldown)
    assert.equal(read(), undefined, `steer ${k + 1}: no escalation block`);
    await settle();
    if (k < 4) { read(); read(); }
  }
  assert.equal(s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-steer")).length, 5);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.fallback !== undefined), []);
});
