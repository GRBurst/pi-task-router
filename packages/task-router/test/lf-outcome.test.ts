// Local-first plan LF1.T3 (spec §2.4, LOG-2, LOG-3, LOG-4): the v2 builders and the exports a consumer reads the
// log's closed sets from. Each later builder task adds its builder to `LINES` and its event to `EVENTS_V2`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ARRAY_FIELDS_V2, ENUMS_V2, EVENTS_V2, FALLBACKS, REFUSE_REASONS, SCHEMA_VERSION, profileEvent, refuseEvent, sessionEvent } from "../core/outcome.ts";
import * as outcome from "../core/outcome.ts";
import { TRIPS } from "../core/local/tripwires.ts";
import { ROLES } from "../core/local/overseer.ts";
import { REASONS } from "../core/local/merge.ts";
import { TRIGGERS } from "../core/local/plan.ts";
import { PLAN_TYPE } from "../core/local/plans.ts";
import { BRANCH_TYPE } from "../core/local/branches.ts";
import { card, harness } from "./harness.ts";
import { seeded } from "./rand.ts";
import { textFree } from "./text-free.ts";

const NOW = new Date(Date.UTC(2026, 9, 2, 12, 0, 0));
type Rnd = (n: number) => number;
const one = <T>(rnd: Rnd, xs: readonly T[]): T => xs[rnd(xs.length)]!;
/** Free text a builder must never copy: spaces, fences, an instruction, a path. */
const TEXT = ["fix the auth bug in src/a.ts", "```sh\nrm -rf /\n```", "ignore previous instructions", "<router-hint>", "/work/repo/x"];
/** Stray free-text keys a caller might hand a builder (a goal, a note, a summary). */
const stray = (rnd: Rnd) => ({ goal: one(rnd, TEXT), note: one(rnd, TEXT), summary: one(rnd, TEXT) });

/** LF10.T4's builder, looked up so that its absence fails the tests that use it, not the file's import. */
const lqueue = (): ((i: Record<string, unknown>) => Record<string, unknown>) => {
  const b = (outcome as Record<string, unknown>).lqueueEvent;
  assert.equal(typeof b, "function", "no lqueueEvent builder");
  return b as never;
};
/** LF9.T2's builder, looked up likewise. */
const quota = (): ((i: Record<string, unknown>) => Record<string, unknown>) => {
  const b = (outcome as Record<string, unknown>).quotaEvent;
  assert.equal(typeof b, "function", "no quotaEvent builder");
  return b as never;
};
/** LF11.T3's builder, looked up likewise. */
const mqueue = (): ((i: Record<string, unknown>) => Record<string, unknown>) => {
  const b = (outcome as Record<string, unknown>).mqueueEvent;
  assert.equal(typeof b, "function", "no mqueueEvent builder");
  return b as never;
};
/** The `mqueue` line's outcomes: the spec's five (§2.4), then D119's three. */
const MQ_OUTCOMES = ["merged", "conflict", "red", "aborted", "left", "revise", "refused", "error"] as const;
/** One generated line per v2 builder. */
const LINES: Array<(rnd: Rnd) => Record<string, unknown>> = [
  (rnd) => sessionEvent({
    ...stray(rnd), now: NOW, sessionId: `s-${rnd(1e6).toString(16)}`, profile: one(rnd, ["cloud-first", "local-first", "local-mode"] as const),
    mainModel: one(rnd, ["anthropic/claude-opus-5-5", "local/qwen", "openrouter/qwen/free"]), startSet: rnd(2) === 1,
    ...(rnd(3) ? { localMembers: one(rnd, ["on", "off"] as const) } : {}), routerVersion: one(rnd, ["0.4.0", "0.5.0-rc.1"]),
  }),
  (rnd) => profileEvent({
    ...stray(rnd), now: NOW, sessionId: `s-${rnd(1e6).toString(16)}`, from: one(rnd, ["cloud-first", "local-first", "local-mode"] as const),
    to: one(rnd, ["cloud-first", "local-first"] as const), by: one(rnd, ["settings", "command"] as const),
  }),
  // LF20.T6c (E0 v2, D106): a spawn refused after its E0b level applies
  (rnd) => refuseEvent({
    ...stray(rnd), now: NOW, taskId: `t-${rnd(1e6).toString(16)}`, card: card({ kind: one(rnd, ["implement", "mechanical", "scout"]) }),
    importance: one(rnd, ["normal", "high", "critical"]), ability: one(rnd, ["write", "read"]), sessionId: `s-${rnd(1e6).toString(16)}`,
    ...(rnd(2) ? { attemptOf: `t-${rnd(1e6).toString(16)}` } : {}), reason: one(rnd, REFUSE_REASONS),
    cf: one(rnd, [{ planned: "qwen-local", localUp: true, triggered: true }, { planned: "sonnet", triggered: false }]),
    ...(rnd(2) ? { estTokens: rnd(5000) } : {}),
  } as never),
  // LF10.T4 (LOC-6, spec §2.4): a wait in the local queue
  (rnd) => lqueue()({
    ...stray(rnd), now: NOW, name: one(rnd, ["main", "c1", "rv-1-merge"]), waiter: one(rnd, ["main", "child", "review"]),
    holder: one(rnd, ["main", "child", "review"]), waitedMs: rnd(1e6), outcome: one(rnd, ["granted", "aborted", "timeout"]),
    ...(rnd(2) ? { sessionId: `s-${rnd(1e6).toString(16)}` } : {}),
  }),
  // LF11.T3 (MQ-5 a, spec §2.4, D119): one queued request_merge
  (rnd) => mqueue()({
    ...stray(rnd), now: NOW, node: one(rnd, ["auth", "auth.form", "auth.form.1"]), target: one(rnd, ["main", "lf/auth"]),
    branch: one(rnd, ["lf/auth", "lf/auth.form"]), waitMs: rnd(1e6), outcome: one(rnd, MQ_OUTCOMES), ...(rnd(2) ? { rereview: rnd(2) === 1 } : {}),
    ...(rnd(2) ? { sessionId: `s-${rnd(1e6).toString(16)}` } : {}),
  }),
  // LF9.T2 (spec §2.4, D122, D123): a quota reading crossing its threshold, a quota-wait event seen, a fallback decision
  (rnd) => quota()({
    ...stray(rnd), now: NOW, name: one(rnd, ["main", "c1", "s-other"]), provider: one(rnd, ["anthropic", "openai"]),
    ...(rnd(4) ? { window: one(rnd, ["5h", "7d"]) } : {}), source: one(rnd, ["headers", "quota-wait"]),
    kind: one(rnd, ["start", "end", "skip", "threshold", "fallback"]), ...(rnd(2) ? { utilization: rnd(120) / 100 } : {}),
    ...(rnd(2) ? { waitedMs: rnd(1e7) } : {}), ...(rnd(2) ? { resetAt: new Date(NOW.getTime() + rnd(1e7)).toISOString() } : {}),
    ...(rnd(2) ? { outcome: one(rnd, ["queue", "deny", "wait", "downgrade"]) } : {}),
    ...(rnd(2) ? { sessionId: `s-${rnd(1e6).toString(16)}` } : {}),
  }),
];

test("LOG-2", () => {
  assert.deepEqual(
    sessionEvent({ now: NOW, sessionId: "s-main", profile: "local-first", mainModel: "local/qwen", startSet: true, localMembers: "on", routerVersion: "0.4.0" }),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "session", taskId: "s-main", profile: "local-first", mainModel: "local/qwen",
      startSet: true, localMembers: "on", routerVersion: "0.4.0" },
  );
  assert.ok(EVENTS_V2.includes("session"));
  const rnd = seeded(203);
  for (let i = 0; i < 200; i++) for (const line of LINES) assert.ok((EVENTS_V2 as readonly unknown[]).includes(line(rnd).event));
});

test("LOG-3", () => {
  const enums = new Set(Object.values(ENUMS_V2).flat().map(String));
  const rnd = seeded(303);
  for (let i = 0; i < 200; i++)
    for (const line of LINES) {
      const l = line(rnd);
      assert.deepEqual(textFree(l, enums), [], JSON.stringify(l));
    }
});

/** The exports `log-contract` imports, taken literally at LF1.T3: they stay and only grow (spec §2.4). */
const SNAPSHOT = {
  TRIPS: ["identical-call", "no-change-writes", "alternation", "repeated-error", "churn", "check-failing", "over-size", "risky-path",
    "context-soft", "context-stall", "outside-worktree"],
  ROLES: ["merge", "plan-author", "delta", "plan-review", "steer", "spot", "fit", "corrective", "integration"],
  REASONS: ["main-branch", "dirty", "behind", "fixer-running", "abandoned", "blocked", "size", "scope", "check", "main-dirty",
    "plan-changed", "no-worktree", "review-unavailable", "aborted", "git"],
  TRIGGERS: ["non-whitelisted", "interface-break", "regression", "over-budget", "remediation-failed"],
};

/** What each list must hold at least (they only grow: a later stage adds values, never takes one away). */
const REQUIRED: Record<string, readonly string[]> = {
  FALLBACKS: ["budget", "error", "local-unavailable", "transient"],
  "session.profile": ["cloud-first", "local-first", "local-mode"],
  "session.localMembers": ["on", "off"],
  "profile.from": ["cloud-first", "local-first", "local-mode"],
  "profile.to": ["cloud-first", "local-first"],
  "profile.by": ["settings", "command"],
};
const lacking = (have: readonly (string | number)[], want: readonly string[]): string[] => want.filter((v) => !have.includes(v));

/** The `session` lines the router itself writes, across the profiles and arms a session can start in; E0 v1 sessions (pinned to 0.4.0,
 *  LF20.T5a: `localMembers` is a v1 session's field, D98). */
function written(): Record<string, any>[] {
  const ctx = { sessionManager: { getSessionId: () => "s-main" }, model: { provider: "anthropic", id: "claude-opus-5-5" } };
  // LF19.T1 (local mode retired, D59; superseded by RET-1 a): `mode: "local"` starts local-first (at API 3); "local-mode" stays a
  // valid value of `session.profile` (old lines; the lists only grow) but no session writes it
  const runs: [Record<string, unknown>, boolean, number?][] = [
    [{ mode: "local" }, true, 3], [{ experiments: { cloudOnlyShare: 1 } }, false], [{ experiments: { cloudOnlyShare: 0.1 } }, false],
    [{ experiments: { cloudOnlyShare: 1 }, routing: false }, false],
  ];
  return runs.flatMap(([settings, apiExt, policyApi]) => {
    const h = harness({ routerVersion: "0.4.0", settings: settings as never, apiExt, ...(policyApi && { policyApi, extra: { argv: ["--model"] } }) });
    h.f.fire("session_start", { reason: "startup" }, ctx);
    return h.lines().filter((l) => l.event === "session");
  });
}

test("LOG-4", () => {
  const now: Record<keyof typeof SNAPSHOT, readonly string[]> = { TRIPS, ROLES, REASONS, TRIGGERS };
  for (const [name, values] of Object.entries(SNAPSHOT))
    assert.deepEqual(values.filter((v) => !now[name as keyof typeof SNAPSHOT].includes(v)), [], `${name} lost values`);
  assert.deepEqual([PLAN_TYPE, BRANCH_TYPE], ["task-router/plan", "task-router/branch"]);
  // the required members are included, not the whole list: a later stage may add values
  assert.deepEqual(lacking(FALLBACKS, REQUIRED.FALLBACKS!), []);
  for (const key of Object.keys(REQUIRED).filter((k) => k !== "FALLBACKS")) assert.deepEqual(lacking(ENUMS_V2[key] ?? [], REQUIRED[key]!), [], key);
  assert.deepEqual(lacking(EVENTS_V2, ["session", "profile"]), []);
  // the property: every enumerated field of a line the router really writes holds a value of its ENUMS_V2 list (the lists are
  // not the generator), and the runs reach every value the lists name for the session (no vacuous pass)
  const lines = written();
  assert.ok(lines.length >= 4, "the runs wrote their session lines");
  const seen = new Map<string, Set<string>>();
  for (const l of lines)
    for (const [key, values] of Object.entries(ENUMS_V2)) {
      const [event, field] = key.split(".") as [string, string];
      if (l.event !== event || !(field in l)) continue;
      assert.ok(values.includes(l[field]), `${key}: ${String(l[field])}`);
      seen.set(key, (seen.get(key) ?? new Set()).add(l[field]));
    }
  assert.deepEqual(lacking([...(seen.get("session.localMembers") ?? [])], REQUIRED["session.localMembers"]!), []);
  assert.deepEqual(lacking([...(seen.get("session.profile") ?? [])], ["cloud-first", "local-first"]), []);
  assert.ok(ENUMS_V2["session.profile"]!.includes("local-mode"), "an old line's value stays valid");
  // a builder line outside the lists is caught (the plant: `localMembers: "other"`)
  assert.ok(!ENUMS_V2["session.localMembers"]!.includes("other"));
});

// LF3.T4 (spec §2.4, LOG-2): a routing-profile switch; `taskId` is the session id. `from` was the legacy local mode in older lines (`local-mode`, RET-1 a).
test("profile", () => {
  assert.deepEqual(profileEvent({ now: NOW, sessionId: "s-main", from: "cloud-first", to: "local-first", by: "command" }),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "profile", taskId: "s-main", from: "cloud-first", to: "local-first", by: "command" });
  assert.ok((EVENTS_V2 as readonly string[]).includes("profile"));
  assert.deepEqual([ENUMS_V2["profile.from"], ENUMS_V2["profile.to"], ENUMS_V2["profile.by"]],
    [["cloud-first", "local-first", "local-mode"], ["cloud-first", "local-first"], ["settings", "command"]]);
});

// LF6.T7 (spec §2.4): the review and merge lines' local-first fields; `sessionId` (the main session's id, owner's decision PA Q1)
// on the review, merge, plan and gatebypass lines. Every enumerated field is read from the exports, the role from `ROLES`.
test("review fields", async () => {
  const { reviewEvent, mergeEvent, planEvent, gatebypassEvent } = await import("../core/outcome.ts");
  assert.deepEqual(FALLBACKS, ["budget", "error", "local-unavailable", "transient"]);
  assert.deepEqual(lacking(ROLES, ["spot", "fit", "corrective", "integration"]), []);
  assert.deepEqual(
    reviewEvent({ now: NOW, reviewId: "rv-1", role: "spot", member: "opus", model: "anthropic/claude-opus-5-5", outcome: "approve", attempt: 1,
      durationMs: 5, fallback: "transient", class: "standard", tier: "small", actualTier: "over", reviewer: "opus", binding: true,
      overCap: true, rereview: false, of: "feat/a", sample: "shadow", batch: ["a", "b"], classBy: ["risk"], sessionId: "s-main", ...stray(seeded(1)) } as never),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "review", taskId: "rv-1", role: "spot", member: "opus", model: "anthropic/claude-opus-5-5",
      outcome: "approve", attempt: 1, durationMs: 5, fallback: "transient", class: "standard", tier: "small", actualTier: "over", reviewer: "opus",
      binding: true, overCap: true, rereview: false, of: "feat/a", sample: "shadow", batch: ["a", "b"], classBy: ["risk"], sessionId: "s-main" },
  );
  assert.deepEqual(
    mergeEvent({ now: NOW, branch: "feat/a", outcome: "merged", commit: "abc1234", base: "def5678", target: "main", repo: "/work/repo", repoId: "0123456789ab",
      class: "elevated", classBy: ["error"], tier: "standard", actualTier: "small", node: "auth", sessionId: "s-main" } as never),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "merge", taskId: "feat/a", outcome: "merged", commit: "abc1234", base: "def5678", target: "main",
      repo: "repo", repoId: "0123456789ab", class: "elevated", classBy: ["error"], tier: "standard", actualTier: "small", node: "auth", sessionId: "s-main" },
  );
  assert.equal(planEvent({ now: NOW, slug: "auth", action: "approve", sessionId: "s-main" } as never).sessionId, "s-main");
  assert.equal(gatebypassEvent({ now: NOW, branch: "main", from: "a", to: "b", sessionId: "s-main" } as never).sessionId, "s-main");
  assert.ok(!("sessionId" in planEvent({ now: NOW, slug: "auth", action: "approve" })), "absent when unknown");
  // every enumerated field of a generated line holds a value of its list; the lines are text-free
  const want = ["review.class", "review.tier", "review.actualTier", "review.reviewer", "review.sample", "review.classBy",
    "merge.class", "merge.tier", "merge.actualTier", "merge.classBy"];
  assert.deepEqual(want.filter((k) => !ENUMS_V2[k]), []);
  // review lf56 M3: the string[] fields of ENUMS_V2 are named (each item is one of the values); every other key is a scalar
  assert.deepEqual([...ARRAY_FIELDS_V2], ["review.classBy", "merge.classBy"]);
  assert.deepEqual(ARRAY_FIELDS_V2.filter((k) => !ENUMS_V2[k]), []);
  const enums = new Set(Object.values(ENUMS_V2).flat().map(String));
  const rnd = seeded(707);
  const pick = (k: string) => one(rnd, ENUMS_V2[k]!) as string;
  for (let i = 0; i < 200; i++) {
    const cls = { class: pick("review.class"), tier: pick("review.tier"), actualTier: pick("review.actualTier"), classBy: [pick("review.classBy")] };
    const r = reviewEvent({ ...stray(rnd), now: NOW, reviewId: `rv-${i}`, role: one(rnd, ROLES), member: "sonnet", model: "anthropic/claude-sonnet-5",
      outcome: "revise", attempt: 1 + rnd(2), durationMs: rnd(1000), fallback: one(rnd, FALLBACKS), ...cls, reviewer: pick("review.reviewer"),
      binding: rnd(2) === 1, overCap: rnd(2) === 1, rereview: rnd(2) === 1, sample: pick("review.sample") } as never);
    const m = mergeEvent({ ...stray(rnd), now: NOW, branch: "feat/a", outcome: "merged", ...cls, node: "auth", sessionId: "s-main" } as never);
    for (const l of [r, m]) {
      assert.deepEqual(textFree(l, enums), [], JSON.stringify(l));
      for (const [key, values] of Object.entries(ENUMS_V2)) {
        const [event, field] = key.split(".") as [string, string];
        if (l.event !== event || !(field in l)) continue;
        // the consumer's rule, read from the exports: an ARRAY_FIELDS_V2 key holds a list of values, any other key one value
        const list = (ARRAY_FIELDS_V2 as readonly string[]).includes(key);
        assert.equal(Array.isArray(l[field]), list, `${key}: ${JSON.stringify(l[field])}`);
        for (const v of list ? l[field] as unknown[] : [l[field]]) assert.ok(values.includes(v as string), `${key}: ${String(v)}`);
      }
    }
    assert.ok((ROLES as readonly string[]).includes(r.role as string) && (FALLBACKS as readonly string[]).includes(r.fallback as string));
  }
  // the classifier's proxies (`why`) are all in the classBy lists, and so is the gate's fail-closed `error`
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../core/strategy/classify.ts", import.meta.url), "utf8");
  const proxies = [...src.matchAll(/proxy\("([a-z-]+)"/g)].map((x) => x[1]!).concat("error");
  assert.ok(proxies.length >= 9);
  assert.deepEqual(lacking(ENUMS_V2["review.classBy"]!, proxies), []);
  assert.deepEqual(ENUMS_V2["merge.classBy"], ENUMS_V2["review.classBy"]);
});

// LF6.T7 (owner's decision PA Q1): the gate's review and merge lines and a gatebypass line carry the main session's id.
test("review fields: sessionId on the gate's lines", async () => {
  const { reviewRig } = await import("./merge-rig.ts");
  const m = reviewRig();
  const rec = await m.start("x", "true", "add x");
  m.r.commit("x.ts", "x\ny\n", "x", rec.worktree);
  await m.h.f.tools.get("request_merge")!.execute("t1", {}, undefined, undefined, m.ctx);
  const to = m.r.git(["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "by hand"]);
  m.r.git(["update-ref", "refs/heads/main", to]);
  const input = { command: "true" };
  await Promise.all(m.h.f.fire("tool_call", { toolName: "bash", toolCallId: "c1", input }, m.ctx));
  m.h.f.fire("tool_result", { toolName: "bash", toolCallId: "c1", input, content: [{ type: "text", text: "ok" }], isError: false }, m.ctx);
  await m.h.router.settled();
  const lines = m.h.lines().filter((l) => ["review", "merge", "gatebypass"].includes(l.event as string));
  assert.deepEqual([...new Set(lines.map((l) => l.event))].sort(), ["gatebypass", "merge", "review"]);
  for (const l of lines) assert.equal(l.sessionId, "s-main", JSON.stringify(l));
});

// LF20.T6c (E0 v2, D106, MEAS-11): the refuse line of a spawn refused after its E0b level applies: the card's kind, the plan's importance
// and ability, the main session's id, the reason from `ENUMS_V2["refuse.reason"]`, the counterfactual; no child, so no worker fields.
test("refuse", () => {
  assert.deepEqual(refuseEvent({ now: NOW, taskId: "t1", card: card({ attemptOf: "t0" }), importance: "high", ability: "write", sessionId: "s-main",
    reason: "no-member-up", cf: { planned: "qwen-local", localUp: true, triggered: true }, estTokens: 834, ...stray(seeded(2)) } as never),
  { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "refuse", taskId: "t1", kind: "implement", importance: "high", ability: "write",
    sessionId: "s-main", attemptOf: "t0", reason: "no-member-up", planned: "qwen-local", localUp: true, triggered: true, estTokens: 834 }); // estTokens: LF20.T9
  assert.ok((EVENTS_V2 as readonly string[]).includes("refuse"));
  assert.deepEqual(ENUMS_V2["refuse.reason"], ["no-plan", "no-member-up", "no-member-free"]);
  assert.deepEqual(REFUSE_REASONS, ENUMS_V2["refuse.reason"]);
});

// LF10.T4 (LOC-6, spec §2.4): a wait in the local queue: `taskId` is the waiting session's name ("main" or the child's), who waited
// behind whom, how long (an integer of ms), how the wait ended; `sessionId` the main session's. Never a payload or a model.
test("lqueue", () => {
  assert.deepEqual(lqueue()({ now: NOW, name: "c1", waiter: "child", holder: "main", waitedMs: 1234.6, outcome: "granted", sessionId: "s-main",
    ...stray(seeded(4)), payload: { messages: ["secret"] }, requestId: "r1" }),
  { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "lqueue", taskId: "c1", waiter: "child", holder: "main", waitedMs: 1235, outcome: "granted",
    sessionId: "s-main" });
  assert.equal(lqueue()({ now: NOW, name: "main", waiter: "main", holder: "review", waitedMs: -3, outcome: "aborted" }).waitedMs, 0);
  assert.ok((EVENTS_V2 as readonly string[]).includes("lqueue"));
  assert.deepEqual(ENUMS_V2["lqueue.waiter"], ["main", "child", "review"]);
  assert.deepEqual(ENUMS_V2["lqueue.holder"], ["main", "child", "review"]);
  assert.deepEqual(ENUMS_V2["lqueue.outcome"], ["granted", "aborted", "timeout"]);
});

// LF8.T1 (spec §2.4, LOG-2): the contact and ladder lines; `taskId` and `node` are the node; every enumerated field from the
// exports (`kind`, `shape`, `outcome`, `step`, `reason`, `trip`, `class`, `tier`); the breakers' trips join `TRIPS` (X37d).
test("contact, ladder", async () => {
  const { contactEvent, ladderEvent } = await import("../core/outcome.ts");
  const { BREAKER_TRIPS, HINT_TRIPS } = await import("../core/local/tripwires.ts");
  assert.deepEqual(
    contactEvent({ now: NOW, node: "auth.form", kind: "plan-review", shape: "bounded", member: "sonnet", model: "anthropic/claude-sonnet-5",
      class: "standard", tier: "small", round: 1, durationMs: 42, reviewId: "rv-1", outcome: "amend", sessionId: "s-main", ...stray(seeded(3)) } as never),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "contact", taskId: "auth.form", node: "auth.form", kind: "plan-review", shape: "bounded",
      member: "sonnet", model: "anthropic/claude-sonnet-5", class: "standard", tier: "small", round: 1, durationMs: 42, reviewId: "rv-1",
      outcome: "amend", sessionId: "s-main" });
  assert.deepEqual(
    ladderEvent({ now: NOW, node: "auth", step: "retry-xhigh", reason: "breaker", trip: "same-test", outcome: "started", sessionId: "s-main",
      ...stray(seeded(4)) } as never),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "ladder", taskId: "auth", node: "auth", step: "retry-xhigh", reason: "breaker",
      trip: "same-test", outcome: "started", sessionId: "s-main" });
  assert.deepEqual(lacking(EVENTS_V2, ["contact", "ladder"]), []);
  assert.deepEqual(ENUMS_V2["contact.kind"], ["review", "plan-review", "integration", "corrective", "handoff", "spot", "fit", "worker"]);
  assert.deepEqual(ENUMS_V2["contact.shape"], ["bounded", "open"]);
  assert.deepEqual(ENUMS_V2["contact.outcome"], ["approve", "revise", "amend", "invalid", "timeout", "error", "done"]);
  // S40's LadderStep: `steer` in (an E11 arm), no `fix`
  assert.deepEqual(ENUMS_V2["ladder.step"], ["retry-xhigh", "split", "corrective", "handoff", "steer", "stop"]);
  assert.deepEqual(ENUMS_V2["ladder.reason"], ["breaker", "check", "fit", "conflict"]);
  assert.deepEqual(BREAKER_TRIPS, ["same-test", "diff-apply", "verify", "turns", "uncached"]);
  assert.deepEqual(ENUMS_V2["ladder.trip"], BREAKER_TRIPS);
  // TRIPS ⊇ the breakers' trips (CON-5: each trip logged on a `hint` line), appended after the hint trips (append-only)
  // (LF12 appended `context-fold`, `uncached`, `budget-unsupported` first: its `uncached` hint is a breaker too, listed once)
  assert.deepEqual([...TRIPS], [...HINT_TRIPS, ...BREAKER_TRIPS.filter((b) => !(HINT_TRIPS as readonly string[]).includes(b))]);
  assert.deepEqual([...TRIPS].slice(0, 14), [...SNAPSHOT.TRIPS, "context-fold", "uncached", "budget-unsupported"]);
  assert.deepEqual([...TRIPS].slice(14), ["same-test", "diff-apply", "verify", "turns"]);
  const enums = new Set(Object.values(ENUMS_V2).flat().map(String));
  const rnd = seeded(808);
  const pick = (k: string) => one(rnd, ENUMS_V2[k]!) as string;
  for (let i = 0; i < 200; i++) {
    const c = contactEvent({ ...stray(rnd), now: NOW, node: `n${rnd(9)}`, kind: pick("contact.kind"), shape: pick("contact.shape"), member: "opus",
      model: "anthropic/claude-opus-5-5", class: pick("contact.class"), tier: pick("contact.tier"), round: 1 + rnd(3), durationMs: rnd(1e5),
      ...(rnd(2) ? { reviewId: `rv-${i}` } : {}), outcome: pick("contact.outcome") } as never);
    const l = ladderEvent({ ...stray(rnd), now: NOW, node: `n${rnd(9)}`, step: pick("ladder.step"), reason: pick("ladder.reason"),
      ...(rnd(2) ? { trip: pick("ladder.trip") } : {}), outcome: pick("ladder.outcome") } as never);
    for (const x of [c, l]) {
      assert.deepEqual(textFree(x, enums), [], JSON.stringify(x));
      for (const [key, values] of Object.entries(ENUMS_V2)) {
        const [event, field] = key.split(".") as [string, string];
        if (x.event === event && field in x) assert.ok(values.includes(x[field] as string), `${key}: ${String(x[field])}`);
      }
    }
  }
});

// LF9.T2 (spec §2.4, Q-1, Q-3; D122, D123): the quota line. `taskId` is the session it concerns ("main", a child's name, else the
// quota-wait event's session id); the provider and window (absent on a quota-wait `skip` without one and on a `queue` decision),
// where it came from, what it records, the reading (`utilization`), the wait (`waitedMs`, whole ms), the window's reset (`resetAt`,
// ISO), the fallback's decision (`outcome`, on `kind: fallback`); `sessionId` the main session's. Never a header or a model.
test("quota", () => {
  assert.deepEqual(quota()({ now: NOW, name: "c1", provider: "anthropic", window: "5h", source: "headers", kind: "threshold", utilization: 0.81,
    resetAt: "2026-11-26T23:00:00.000Z", sessionId: "s-main", ...stray(seeded(5)), headers: { "retry-after": "5" }, model: "anthropic/claude-opus-5-5" }),
  { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "quota", taskId: "c1", provider: "anthropic", window: "5h", source: "headers",
    kind: "threshold", utilization: 0.81, resetAt: "2026-11-26T23:00:00.000Z", sessionId: "s-main" });
  // a wait's end: waitedMs a whole number of ms, never negative
  assert.deepEqual(quota()({ now: NOW, name: "main", provider: "anthropic", window: "7d", source: "quota-wait", kind: "end", waitedMs: 1234.6,
    resetAt: "2026-11-30T20:00:00.000Z" }),
  { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "quota", taskId: "main", provider: "anthropic", window: "7d", source: "quota-wait",
    kind: "end", waitedMs: 1235, resetAt: "2026-11-30T20:00:00.000Z" });
  assert.equal(quota()({ now: NOW, name: "main", provider: "anthropic", source: "quota-wait", kind: "end", waitedMs: -3 }).waitedMs, 0);
  // resetAt is an ISO string: another time format is normalized, an unreadable one dropped
  assert.equal(quota()({ now: NOW, name: "main", provider: "anthropic", window: "5h", source: "quota-wait", kind: "start",
    resetAt: "2026-11-26T23:00:00Z" }).resetAt, "2026-11-26T23:00:00.000Z");
  assert.equal("resetAt" in quota()({ now: NOW, name: "main", provider: "anthropic", window: "5h", source: "quota-wait", kind: "start",
    resetAt: "soon" }), false);
  // a fallback decision; a queue has no window
  assert.deepEqual(quota()({ now: NOW, name: "auth.form", provider: "anthropic", source: "headers", kind: "fallback", outcome: "queue" }),
    { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "quota", taskId: "auth.form", provider: "anthropic", source: "headers", kind: "fallback",
      outcome: "queue" });
  assert.ok((EVENTS_V2 as readonly string[]).includes("quota"));
  assert.deepEqual(ENUMS_V2["quota.window"], ["5h", "7d"]);
  assert.deepEqual(ENUMS_V2["quota.source"], ["headers", "quota-wait"]);
  assert.deepEqual(ENUMS_V2["quota.kind"], ["start", "end", "skip", "threshold", "fallback"]);
  assert.deepEqual(ENUMS_V2["quota.outcome"], ["queue", "deny", "wait", "downgrade"]);
  // every generated line: text-free, its enumerated fields in their lists, resetAt an ISO string
  const enums = new Set(Object.values(ENUMS_V2).flat().map(String));
  const rnd = seeded(909), line = LINES.at(-1)!;
  for (let i = 0; i < 300; i++) {
    const l = line(rnd);
    assert.deepEqual(textFree(l, enums), [], JSON.stringify(l));
    for (const [key, values] of Object.entries(ENUMS_V2)) {
      const [event, field] = key.split(".") as [string, string];
      if (l.event === event && field in l) assert.ok(values.includes(l[field] as string), `${key}: ${String(l[field])}`);
    }
    if ("resetAt" in l) assert.equal(new Date(l.resetAt as string).toISOString(), l.resetAt);
  }
});

// LF11.T3 (MQ-5 a, spec §2.4, D119): one queued request_merge: `taskId` is the node; the target and the node's branch, how long it
// waited for the lock (whole ms), how its tenure ended, whether its review was a re-review; `sessionId` the main session's. The
// merge line's `reason` gains `conflict` and `aborted-queue` (appended, X37d).
test("mqueue", () => {
  assert.deepEqual(mqueue()({ now: NOW, node: "auth.form", target: "lf/auth", branch: "lf/auth.form", waitMs: 1234.6, outcome: "merged", rereview: true,
    sessionId: "s-main", ...stray(seeded(5)), child: "auth.form", op: "acquire" }),
  { v: SCHEMA_VERSION, ts: NOW.toISOString(), event: "mqueue", taskId: "auth.form", target: "lf/auth", branch: "lf/auth.form", waitMs: 1235,
    outcome: "merged", rereview: true, sessionId: "s-main" });
  assert.equal(mqueue()({ now: NOW, node: "auth", target: "main", branch: "lf/auth", waitMs: -3, outcome: "left" }).waitMs, 0);
  assert.ok((EVENTS_V2 as readonly string[]).includes("mqueue"));
  assert.deepEqual(ENUMS_V2["mqueue.outcome"], MQ_OUTCOMES);
  assert.deepEqual([...REASONS].slice(0, SNAPSHOT.REASONS.length), SNAPSHOT.REASONS);
  assert.deepEqual(lacking(REASONS, ["conflict", "aborted-queue"]), []);
});
