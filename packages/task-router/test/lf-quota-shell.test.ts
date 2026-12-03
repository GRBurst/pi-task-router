// Local-first plan LF9.T3 (spec Q-1 b; design §5.6; plan S43, D73, D122): the router reads the rate-limit headers of the main's
// `after_provider_response` and of each child's API 3 `afterResponse` (the child's provider from the model its placement runs, review
// rv-lfb3 M3) into one state per provider and window; a reading crossing `quotaFallback.q5hOpenEnded` upward writes one `quota` line
// `kind: "threshold"`; a reading leaves the view at its `resetAt` (S43: a stale 1.0 never keeps "exhausted").
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PolicyResult } from "../core/api.ts";
import { parseSettings } from "../core/settings.ts";
import { accepted, card, harness, provideSkills } from "./harness.ts";

type Placed = Extract<PolicyResult, { model: string }>;
const XP = { profile: "local-first", localFirst: { experimental: true } } as const;
const H = "anthropic-ratelimit-unified-";
/** The headers of one response: a window's utilization and its reset `resetIn` ms from the harness' clock start. */
const T0 = Date.UTC(2026, 9, 2, 12, 0, 0);
const hdr = (window: "5h" | "7d", u: number, resetIn = 3_600_000): Record<string, string> =>
  ({ [`${H}${window}-utilization`]: String(u), [`${H}${window}-reset`]: String((T0 + resetIn) / 1000) });
const iso = (resetIn = 3_600_000) => new Date(T0 + resetIn).toISOString();

/** A main session (its id `s-x`) on an actor at `policyApi`, `raw` settings. */
function session(raw: Record<string, unknown>, policyApi?: number) {
  const h = harness({ apiExt: true, ...(policyApi !== undefined && { policyApi }),
    extra: { settings: parseSettings({ experiments: { cloudOnlyShare: 0 }, ...raw }, "0.4.0").settings, argv: ["--model"] } as never });
  const ctx = { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, model: { provider: "anthropic", id: "claude-opus-5-5" },
    sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  /** One response of the main session with `headers` (its provider the ctx model's). */
  const main = (headers: Record<string, string>, provider = "anthropic") =>
    h.f.fire("after_provider_response", { status: 200, headers }, { ...ctx, model: { provider, id: "m" } });
  const quota = () => h.lines().filter((l) => l.event === "quota").map(({ ts, v, arms, ...l }) => l);
  return { h, ctx, main, quota };
}

test("Q-1 the main's responses update the state; crossing 0.8 writes one threshold line, re-armed below it", () => {
  const s = session(XP, 3);
  s.main(hdr("5h", 0.5));
  assert.deepEqual(s.quota(), []);
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["5h", 0.5]]);
  s.main({ ...hdr("5h", 0.81), ...hdr("7d", 0.3, 86_400_000) });
  s.main(hdr("5h", 0.85));
  const line = { event: "quota", taskId: "main", provider: "anthropic", window: "5h", source: "headers", kind: "threshold", resetAt: iso(),
    sessionId: "s-x" };
  assert.deepEqual(s.quota(), [{ ...line, utilization: 0.81 }]);
  assert.deepEqual([...s.h.router.quota.view("anthropic").util].sort(), [["5h", 0.85], ["7d", 0.3]]);
  // below the threshold re-arms it; the 7d window crosses on its own
  s.main(hdr("5h", 0.6));
  s.main({ ...hdr("5h", 0.9), ...hdr("7d", 0.8, 86_400_000) });
  assert.deepEqual(s.quota(), [{ ...line, utilization: 0.81 }, { ...line, utilization: 0.9 },
    { ...line, window: "7d", utilization: 0.8, resetAt: iso(86_400_000) }]);
  // another provider's headers are unknown: no reading, no line
  s.main(hdr("5h", 0.95), "openai");
  assert.deepEqual([...s.h.router.quota.view("openai").util], []);
  assert.equal(s.quota().length, 3);
});

test("Q-1 the threshold is quotaFallback.q5hOpenEnded", () => {
  const s = session({ ...XP, localFirst: { ...XP.localFirst, quotaFallback: { q5hOpenEnded: 0.5 } } }, 3);
  s.main(hdr("5h", 0.55));
  assert.deepEqual(s.quota().map((l) => [l.kind, l.utilization]), [["threshold", 0.55]]);
});

test("Q-1 a child's afterResponse updates the state, its provider from the model it runs", async () => {
  const s = session(XP, 3);
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  const review = accepted(await s.h.a.spawn({ name: "k2", task: card({ kind: "review" }) } as never)) as Placed;
  assert.ok(review.model.startsWith("anthropic/"), review.model);
  assert.equal(typeof review.afterResponse, "function", "a cloud child gets afterResponse (it keeps its cache warming: no beforeRequest)");
  assert.equal(review.beforeRequest, undefined);
  await s.h.a.request("k2", review, {}, { status: 200, headers: hdr("7d", 0.82, 86_400_000) });
  assert.deepEqual(s.quota(), [{ event: "quota", taskId: "k2", provider: "anthropic", window: "7d", source: "headers", kind: "threshold",
    utilization: 0.82, resetAt: iso(86_400_000), sessionId: "s-x" }]);
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["7d", 0.82]]);
  // a local child's responses carry no Anthropic headers that count: its provider is not anthropic
  const local = accepted(await s.h.a.spawn({ name: "k1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.ok(!local.model.startsWith("anthropic/"), local.model);
  await s.h.a.request("k1", local, {}, { status: 200, headers: hdr("5h", 0.99) });
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["7d", 0.82]]);
  // a ticket child (an overseer's review on Opus) too
  const id = s.h.router.tickets.issue({ role: "merge", reviewId: "rv", member: "opus", model: "anthropic/claude-opus-5-5", effort: "high", cwd: "/work", childTools: [] });
  const t = accepted(await s.h.a.spawn({ name: "ovs-merge-1", task: { ticket: id } } as never)) as Placed;
  await s.h.a.request("ovs-merge-1", t, {}, { status: 429, headers: { ...hdr("5h", 1), [`${H}5h-status`]: "rejected" } });
  assert.deepEqual(s.quota().map((l) => [l.taskId, l.window, l.utilization]), [["k2", "7d", 0.82], ["ovs-merge-1", "5h", 1]]);
});

test("Q-1 a 1.0 reading past its resetAt is absent from the view (S43)", () => {
  const s = session(XP, 3);
  s.main({ ...hdr("5h", 1, 60_000), ...hdr("7d", 0.4, 86_400_000) });
  assert.deepEqual([...s.h.router.quota.view("anthropic").util].sort(), [["5h", 1], ["7d", 0.4]]);
  s.h.clock.t = T0 + 59_999;
  assert.equal(s.h.router.quota.view("anthropic").util.get("5h"), 1);
  s.h.clock.t = T0 + 60_000;
  assert.deepEqual([...s.h.router.quota.view("anthropic").util], [["7d", 0.4]]);
  // the next window crosses again: a reading after the reset re-arms the threshold
  s.main(hdr("5h", 0.9, 4 * 3_600_000));
  assert.deepEqual(s.quota().map((l) => [l.window, l.utilization]), [["5h", 1], ["5h", 0.9]]);
});

test("Q-1 below API 3 only the main's headers are read; a cloud-first session writes no quota line", async () => {
  const p = session(XP); // the degraded preview (API 2): no hooks for a child
  const r = accepted(await p.h.a.spawn({ name: "k1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.equal(r.afterResponse, undefined);
  p.main(hdr("5h", 0.9));
  assert.deepEqual(p.quota().map((l) => l.taskId), ["main"]);
  const c = session({}, 3);
  const cr = accepted(await c.h.a.spawn({ name: "k1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.equal(cr.afterResponse, undefined, "cloud-first: no hooks");
  c.main(hdr("5h", 0.9));
  assert.deepEqual(c.quota(), []);
});
