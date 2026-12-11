// qf (router 0.9.0) MP-3, MP-5: a kind's preferred member (`profiles.<kind>.member`) comes first among the worker leg's candidates
// of its cost; levels, t0, drafts, escalation and the queue are as before. The plan names it (`preferred`, a reason) when the
// worker leg's candidates hold it and no explicit model was asked for. The review leg keeps its own order (rv-qf-t9 L4).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AttemptState } from "../core/attempts.ts";
import { planSpawn } from "../core/pipeline.ts";
import { profileFor } from "../core/profile.ts";
import { parseSettings } from "../core/settings.ts";
import type { Card, Importance, Plan, RouterSettings, T0 } from "../core/types.ts";
import { T0_ALL, accepted, card, harness } from "./harness.ts";
import { FAST, OWNER_FAST, REASON } from "./fast.ts";

function plan(s: RouterSettings, kind: string, o: { t0?: Partial<T0>; model?: string; imp?: Importance; attempts?: AttemptState; id?: string; attemptOf?: string } = {}) {
  const prof = profileFor(kind, s);
  assert.ok(prof.ok);
  const t0 = { ...T0_ALL, ...o.t0 };
  const card: Card = { kind, files: [], acceptance: [], t0, t2: [], ...(o.attemptOf !== undefined && { attemptOf: o.attemptOf }) };
  const r = planSpawn({ settings: s, attempts: o.attempts ?? new Map(), rng: () => 0.99 },
    { taskId: o.id ?? "t1", card, verified: { t0, forceT2: false, reasons: [], tokens: 0 }, profile: prof.value, importance: o.imp ?? "normal", model: o.model });
  assert.ok(r.ok, JSON.stringify(r));
  return r.value as { plan: Plan & { preferred?: string }; start: { member: string }; cands: string[] };
}

test("MP-3: mechanical prefers fast (clean and draft); a level fast does not meet, another kind and an explicit model name none", () => {
  const s = parseSettings(OWNER_FAST).settings;
  const clean = plan(s, "mechanical");
  assert.equal(clean.plan.worker.member, "qwen-fast");
  assert.equal(clean.start.member, "qwen-fast");
  assert.deepEqual(clean.cands, ["qwen-fast", "qwen-local", "haiku", "sonnet", "opus"]);
  assert.equal(clean.plan.preferred, "qwen-fast");
  assert.ok(clean.plan.reasons.includes(REASON), JSON.stringify(clean.plan.reasons));
  // one soft t0 miss: a draft on fast, its review leg one level up as without the preference (owner Q3)
  const draft = plan(s, "mechanical", { t0: { small: false } });
  const before = plan(parseSettings({ ...OWNER_FAST, profiles: {} }).settings, "mechanical", { t0: { small: false } });
  assert.equal(draft.plan.draft, true);
  assert.equal(draft.plan.worker.member, "qwen-fast");
  assert.equal(draft.plan.preferred, "qwen-fast");
  assert.deepEqual(draft.plan.review, before.plan.review);
  assert.equal(draft.plan.review?.member, "sonnet");
  // two misses: level 1, fast is no candidate
  const two = plan(s, "mechanical", { t0: { small: false, linear: false } });
  assert.equal(two.plan.worker.member, "sonnet");
  assert.equal(two.plan.preferred, undefined);
  assert.ok(!two.plan.reasons.some((r) => r.startsWith("member: ")));
  // another kind: no preference, deep first as before
  const impl = plan(s, "implement");
  assert.equal(impl.plan.worker.member, "qwen-local");
  assert.equal(impl.plan.preferred, undefined);
  assert.ok(!impl.plan.reasons.some((r) => r.startsWith("member: ")));
  // an explicit model: the caller chose (M5)
  const expl = plan(s, "mechanical", { model: "local/deep" });
  assert.equal(expl.start.member, "qwen-local");
  assert.equal(expl.plan.preferred, undefined);
  assert.ok(!expl.plan.reasons.some((r) => r.startsWith("member: ")));
  // without a preference the plan is 0.8.1's: deep first
  const none = plan(parseSettings({ ...OWNER_FAST, profiles: {} }).settings, "mechanical");
  assert.equal(none.plan.worker.member, "qwen-local");
  assert.equal(none.plan.preferred, undefined);
});

test("MP-3 (L4): the preference orders the worker leg only; a draft's review leg keeps its own first member", () => {
  const sonnetB = { model: "x/sonnet-b", tier: "T1", route: "T1", abilities: { write: 1, read: 2 }, efforts: ["high", "xhigh"], contextWindow: 1000000, cost: 3, order: 1 };
  const s = parseSettings({ ...OWNER_FAST, models: { ...OWNER_FAST.models, "sonnet-b": sonnetB }, profiles: { implement: { member: "sonnet-b" } } }).settings;
  const draft = plan(s, "implement", { t0: { small: false } });
  assert.equal(draft.plan.draft, true);
  assert.equal(draft.plan.worker.member, "qwen-local", "a cheaper member stays first");
  assert.equal(draft.plan.preferred, "sonnet-b", "the worker leg's candidates hold it");
  assert.equal(draft.plan.review?.member, "sonnet", "the review leg is not reordered");
  const up = plan(s, "implement", { t0: { small: false, linear: false } });
  assert.equal(up.plan.worker.member, "sonnet-b", "first of its cost group at the worker's level");
  assert.equal(up.start.member, "sonnet-b");
});

// MP-3 queue (M1): in cloud-first a deep child holds the shared server, so a mechanical card waits for the pool's slot until
// queueMaxSec, then goes to the first free member (haiku); its spawn line still names the preference.
test("MP-3 queue: a deep child (or a deep review ticket) holds the server: mechanical waits queueMaxSec, then haiku, reason kept", async () => {
  for (const holder of ["child", "ticket"] as const) {
    const h = harness({ settings: OWNER_FAST as never, apiExt: true, policyApi: 3 });
    if (holder === "child") {
      accepted(await h.a.spawn({ name: "d1", task: card() })); // implement → deep
      h.a.agents.push({ name: "d1", parent: "main", sessionId: "s-d1", model: "local/deep", thinkingLevel: "xhigh", state: "running" });
    } else {
      const id = h.router.tickets.issue({ role: "merge", reviewId: "rv-1", member: "qwen-local", model: "local/deep", effort: "xhigh", cwd: "/work", childTools: [] });
      accepted(await h.a.spawn({ name: "ovs-1", task: { ticket: id } }));
      h.a.agents.push({ name: "ovs-1", parent: "main", sessionId: "s-ovs", model: "local/deep", thinkingLevel: "xhigh", state: "running" });
    }
    const before = h.sleeps.length;
    const r = accepted(await h.a.spawn({ name: "m1", task: card({ kind: "mechanical" }) })) as { model: string };
    assert.equal(r.model, "anthropic/claude-haiku-5-5", holder);
    assert.ok(h.sleeps.slice(before).reduce((x, y) => x + y, 0) >= 30_000, `${holder}: waited the queue`);
    h.a.emit({ type: "spawn", name: "m1", by: "main", parent: "main", childSessionId: "s-m1", ts: 1 });
    const line = h.lines().find((l) => l.event === "spawn" && l.taskId === "m1")!;
    assert.ok(line.reasons.includes(REASON), JSON.stringify(line.reasons));
    assert.equal(line.workerMember, "haiku");
  }
});

test("MP-5 (rv-qf-final M1): an explicit model plans on the table's own order: its effort, the planned leg and the level check as without the preference", () => {
  const s = parseSettings(OWNER_FAST).settings, none = parseSettings({ ...OWNER_FAST, profiles: {} }).settings;
  for (const model of ["local/fast", "local/deep", "anthropic/claude-haiku-5-5", "anthropic/claude-sonnet-5-5"]) {
    const a = plan(s, "mechanical", { model }), b = plan(none, "mechanical", { model });
    assert.deepEqual(a.start, b.start, model);
    assert.deepEqual(a.plan.worker, b.plan.worker, model);
    assert.deepEqual(a.plan.reasons, b.plan.reasons, model);
    assert.equal(a.plan.preferred, undefined, model);
  }
  // a preferred member of the same cost above the first one's level: an explicit model at the first one's level stays accepted
  const big = { ...OWNER_FAST, models: { ...OWNER_FAST.models, "qwen-big": { ...FAST, model: "local/big", abilities: { write: 2, read: 2 }, order: 2 } },
    profiles: { mechanical: { member: "qwen-big" } } };
  const p = parseSettings(big);
  assert.deepEqual(p.problems.filter((x) => x.includes("member")), []);
  assert.equal(plan(p.settings, "mechanical").plan.worker.member, "qwen-big", "the preference applies to a routed spawn");
  assert.equal(plan(p.settings, "mechanical", { model: "local/deep" }).start.member, "qwen-local");
});
