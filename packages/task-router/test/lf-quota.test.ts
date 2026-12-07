// Local-first plan LF9.T1 (spec Q-1 a; design §5.6; plan S43, D73): the quota header reader, pure. Anthropic's unified 5h and
// 7d utilization and reset headers become readings `{window, utilization, resetAt}`; another provider, missing or malformed
// headers give none. LF9.T6 (spec Q-4 a; plan S43): the fallback rule without quota-wait, pure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuota as parseAt } from "../core/quota.ts";
import { createQuotaRule } from "../core/strategy/quota-rule.ts";
import type { ContactAsk, ContactKind, QuotaDecision, QuotaView, QuotaWindow, RiskClass, Strategy } from "../core/strategy/types.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { defaults } from "../core/settings.ts";
import { seeded } from "./rand.ts";

/** `now` is a required argument of the parser (r081 N1); the tests that do not date a `retry-after` read at one fixed instant. */
const parseQuota = (provider: string, headers: Record<string, string>, now = Date.parse("2026-11-26T22:00:00.000Z")) => parseAt(provider, headers, now);

/** A rejecting 429 as pi's `after_provider_response` hands it over (lowercase keys; quota-wait design §3 F2): resets in Unix
 *  seconds, utilization a fraction, with the headers the reader ignores. */
const LIVE: Record<string, string> = {
  "anthropic-ratelimit-unified-status": "rejected",
  "anthropic-ratelimit-unified-5h-status": "rejected",
  "anthropic-ratelimit-unified-5h-utilization": "1.0",
  "anthropic-ratelimit-unified-5h-reset": "1795734000",
  "anthropic-ratelimit-unified-7d-status": "allowed",
  "anthropic-ratelimit-unified-7d-utilization": "0.47",
  "anthropic-ratelimit-unified-7d-reset": "1796068800",
  "anthropic-ratelimit-unified-representative-claim": "five_hour",
  "anthropic-ratelimit-unified-reset": "1795734000",
  "anthropic-ratelimit-unified-fallback-percentage": "0.5",
  "content-type": "application/json",
  "retry-after": "120",
};

test("Q-1 fixture headers → one reading per window", () => {
  assert.deepEqual(parseQuota("anthropic", LIVE), [
    { window: "5h", utilization: 1, resetAt: "2026-11-26T23:00:00.000Z" },
    { window: "7d", utilization: 0.47, resetAt: "2026-11-30T20:00:00.000Z" },
  ]);
  // a 200 with only the 7d pair
  assert.deepEqual(parseQuota("anthropic", { "anthropic-ratelimit-unified-7d-utilization": "0.12", "anthropic-ratelimit-unified-7d-reset": "1796068800" }),
    [{ window: "7d", utilization: 0.12, resetAt: "2026-11-30T20:00:00.000Z" }]);
  // header names are case-insensitive (HTTP)
  assert.deepEqual(parseQuota("anthropic", { "Anthropic-RateLimit-Unified-5h-Utilization": "0.3", "ANTHROPIC-RATELIMIT-UNIFIED-5H-RESET": "1795734000" }),
    [{ window: "5h", utilization: 0.3, resetAt: "2026-11-26T23:00:00.000Z" }]);
});

test("Q-1 a window's status `rejected` reads as exhausted (utilization ≥ 1; quota-wait design §5.4)", () => {
  const h = (w: string, u: string | undefined, status: string) => ({
    ...(u === undefined ? {} : { [`anthropic-ratelimit-unified-${w}-utilization`]: u }),
    [`anthropic-ratelimit-unified-${w}-reset`]: "1795734000", [`anthropic-ratelimit-unified-${w}-status`]: status,
  });
  // rounded below 1, yet rejected
  assert.deepEqual(parseQuota("anthropic", h("5h", "0.99", "rejected")), [{ window: "5h", utilization: 1, resetAt: "2026-11-26T23:00:00.000Z" }]);
  assert.deepEqual(parseQuota("anthropic", h("7d", "0.2", "Rejected")), [{ window: "7d", utilization: 1, resetAt: "2026-11-26T23:00:00.000Z" }]);
  // above 1 stays as read; no utilization header: the status alone gives 1
  assert.deepEqual(parseQuota("anthropic", h("5h", "1.2", "rejected")), [{ window: "5h", utilization: 1.2, resetAt: "2026-11-26T23:00:00.000Z" }]);
  assert.deepEqual(parseQuota("anthropic", h("5h", undefined, "rejected")), [{ window: "5h", utilization: 1, resetAt: "2026-11-26T23:00:00.000Z" }]);
  // another status changes nothing; a rejected window still needs its reset
  assert.deepEqual(parseQuota("anthropic", h("5h", "0.99", "allowed_warning")), [{ window: "5h", utilization: 0.99, resetAt: "2026-11-26T23:00:00.000Z" }]);
  assert.deepEqual(parseQuota("anthropic", { "anthropic-ratelimit-unified-5h-status": "rejected", "anthropic-ratelimit-unified-5h-utilization": "1" }), []);
});

// D127: a header can show a model's own weekly window only through a rejection's representative claim (quota-wait's adapter reads it the
// same way): the reading is the scoped 7d window at utilization 1, its reset the unified one; a window already read exhausted comes first.
test("Q-1 D127 a rejection claiming a model's weekly window is one scoped 7d reading", () => {
  const P = "anthropic-ratelimit-unified-";
  const reject = (claim: string, over: Record<string, string | undefined> = {}) => Object.fromEntries(Object.entries({
    [`${P}status`]: "rejected", [`${P}representative-claim`]: claim, [`${P}reset`]: "1795734000", ...over }).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const AT = "2026-11-26T23:00:00.000Z", scoped = (scope: string) => ({ window: "7d", scope, utilization: 1, resetAt: AT });
  assert.deepEqual(parseQuota("anthropic", reject("seven_day_opus")), [scoped("opus")]);
  assert.deepEqual(parseQuota("anthropic", reject("seven_day_Sonnet")), [scoped("sonnet")]);
  // the unscoped windows stay as read, ahead of it
  assert.deepEqual(parseQuota("anthropic", reject("seven_day_opus", { [`${P}7d-utilization`]: "0.47", [`${P}7d-reset`]: "1796068800" })),
    [{ window: "7d", utilization: 0.47, resetAt: "2026-11-30T20:00:00.000Z" }, scoped("opus")]);
  // the unified claims derive the unified window (r081, below), not a scoped one
  assert.deepEqual(parseQuota("anthropic", reject("five_hour")), [{ window: "5h", utilization: 1, resetAt: AT }]);
  assert.deepEqual(parseQuota("anthropic", reject("seven_day")), [{ window: "7d", utilization: 1, resetAt: AT }]);
  // no model's window: an empty family, another claim, no reset, a response that is not a rejection
  for (const h of [reject("seven_day_"), reject("overage"), reject("seven_day_opus", { [`${P}reset`]: undefined }),
    reject("seven_day_opus", { [`${P}reset`]: "soon" }), reject("seven_day_opus", { [`${P}status`]: "allowed" }), reject("seven_day_opus", { [`${P}status`]: undefined })]) {
    assert.deepEqual(parseQuota("anthropic", h), [], JSON.stringify(h));
  }
  assert.deepEqual(parseQuota("openai", reject("seven_day_opus")), []);
  // a window that shows the exhaustion makes the claim redundant (the unified window decides, D127)
  assert.deepEqual(parseQuota("anthropic", reject("seven_day_opus", { [`${P}5h-utilization`]: "1", [`${P}5h-reset`]: "1795734000" })), [{ window: "5h", utilization: 1, resetAt: AT }]);
});

test("Q-1 unknown provider or missing headers → []", () => {
  assert.deepEqual(parseQuota("openai", LIVE), []);
  assert.deepEqual(parseQuota("local", LIVE), []);
  assert.deepEqual(parseQuota("anthropic", {}), []);
  assert.deepEqual(parseQuota("anthropic", { "content-type": "application/json", "retry-after": "5" }), []);
  // a window needs both its utilization and its reset
  assert.deepEqual(parseQuota("anthropic", { "anthropic-ratelimit-unified-5h-utilization": "0.4" }), []);
  assert.deepEqual(parseQuota("anthropic", { "anthropic-ratelimit-unified-5h-reset": "1795734000" }), []);
  // the unified reset alone (no window's pair) is no reading
  assert.deepEqual(parseQuota("anthropic", { "anthropic-ratelimit-unified-reset": "1795734000", "anthropic-ratelimit-unified-status": "rejected" }), []);
});

test("Q-1 malformed numbers → []", () => {
  const with5h = (u: string, r: string) => parseQuota("anthropic", { "anthropic-ratelimit-unified-5h-utilization": u, "anthropic-ratelimit-unified-5h-reset": r });
  for (const [u, r] of [["abc", "1795734000"], ["0.4", "abc"], ["", "1795734000"], ["0.4", ""], ["NaN", "1795734000"], ["Infinity", "1795734000"],
    ["-0.1", "1795734000"], ["0.4", "-5"], ["0.4", "1e300"], ["0x10", "1795734000"], ["0.4", "17957 34000"], [" ", " "]]) {
    assert.deepEqual(with5h(u!, r!), [], JSON.stringify([u, r]));
  }
  // a malformed window drops only itself (its rejection's claim, when it names it, derives it again from the unified reset: r081)
  assert.deepEqual(parseQuota("anthropic", { ...LIVE, "anthropic-ratelimit-unified-5h-reset": "soon", "anthropic-ratelimit-unified-representative-claim": "overage" }),
    [{ window: "7d", utilization: 0.47, resetAt: "2026-11-30T20:00:00.000Z" }]);
  assert.deepEqual(parseQuota("anthropic", { ...LIVE, "anthropic-ratelimit-unified-5h-reset": "soon" }),
    [{ window: "7d", utilization: 0.47, resetAt: "2026-11-30T20:00:00.000Z" }, { window: "5h", utilization: 1, resetAt: "2026-11-26T23:00:00.000Z" }]);
});

test("Q-1 property: every reading of random header values is well-formed", () => {
  const rnd = seeded(9101), junk = ["", "x", "-1", "0", "0.5", "1", "1.7", "1795734000", "1e400", "NaN", " 3 ", "2,5", "[]", "0.47", "-0"];
  for (let i = 0; i < 500; i++) {
    const h: Record<string, string> = {};
    for (const w of ["5h", "7d"]) for (const k of ["utilization", "reset"]) if (rnd(4) > 0) h[`anthropic-ratelimit-unified-${w}-${k}`] = junk[rnd(junk.length)]!;
    for (const r of parseQuota("anthropic", h)) {
      assert.ok(r.window === "5h" || r.window === "7d", JSON.stringify(h));
      assert.ok(Number.isFinite(r.utilization) && r.utilization >= 0, JSON.stringify(h));
      assert.equal(new Date(r.resetAt).toISOString(), r.resetAt, JSON.stringify(h));
    }
  }
});

// LF9.T6: the fallback rule (S43), only while quota-wait is absent.

/** One view for every provider: a same-provider chain (D127), the tests before D128 and those of its rule. */
const sameProvider = (f: ReturnType<typeof createQuotaRule>) => (q: QuotaView, a: ContactAsk, peers: (p: string) => QuotaView = () => q): QuotaDecision => f(q, a, peers);
const sameQuota = (st: Strategy) => (q: QuotaView, a: ContactAsk): QuotaDecision => st.quota(q, a, () => q);
const rule = sameProvider(createQuotaRule({ maxCloud: 2, q5hOpenEnded: 0.8 }));
const view = (over: { inFlight?: number; q5h?: number; q7d?: number; quotaWait?: boolean; scoped?: Record<string, number> } = {}): QuotaView => ({
  active: [], cloudInFlight: over.inFlight ?? 0, quotaWait: over.quotaWait ?? false, scoped: new Map(Object.entries(over.scoped ?? {})),
  util: new Map<QuotaWindow, number>([...(over.q5h === undefined ? [] : [["5h", over.q5h] as const]), ...(over.q7d === undefined ? [] : [["7d", over.q7d] as const])]),
});
const ask = (kind: ContactKind, cls: RiskClass = "standard", over: Partial<ContactAsk> = {}): ContactAsk =>
  ({ kind, open: kind === "handoff", cls, t2: false, ...over });

test("Q-4 S43's table", () => {
  // no readings, nothing in flight: go
  assert.equal(rule(view(), ask("review")), "go");
  assert.equal(rule(view(), ask("handoff")), "go");
  // in-flight at maxCloud → queue, whatever the ask
  assert.equal(rule(view({ inFlight: 1 }), ask("review")), "go");
  assert.equal(rule(view({ inFlight: 2 }), ask("review")), "queue");
  assert.equal(rule(view({ inFlight: 3 }), ask("review", "elevated")), "queue");
  assert.equal(rule(view({ inFlight: 2 }), ask("handoff", "standard", { t2: true })), "queue");
  // q5h at or above q5hOpenEnded: no open-ended contact, except an elevated review and a t2 card
  assert.equal(rule(view({ q5h: 0.85 }), ask("handoff")), "deny");
  assert.equal(rule(view({ q5h: 0.8 }), ask("handoff")), "deny");
  assert.equal(rule(view({ q5h: 0.79 }), ask("handoff")), "go");
  assert.equal(rule(view({ q5h: 0.85 }), ask("handoff", "elevated")), "deny");
  assert.equal(rule(view({ q5h: 0.85 }), ask("handoff", "standard", { t2: true })), "go");
  assert.equal(rule(view({ q5h: 0.85 }), ask("review", "elevated", { open: true })), "go");
  assert.equal(rule(view({ q5h: 0.85 }), ask("review", "standard", { open: true })), "deny");
  // the 7d window does not gate open-ended contacts; bounded contacts go
  assert.equal(rule(view({ q7d: 0.95 }), ask("handoff")), "go");
  assert.equal(rule(view({ q5h: 0.95 }), ask("review")), "go");
  assert.equal(rule(view({ q5h: 0.95 }), ask("corrective")), "go");
  // exhausted (a unified window at 1; D127 amends S43): every review waits, the elevated one and the standard one alike: a lower tier
  // would land on the same exhausted window
  for (const w of [{ q5h: 1 }, { q7d: 1 }, { q5h: 1.2, q7d: 0.3 }]) {
    for (const kind of ["review", "integration", "plan-review", "spot"] as const) {
      assert.equal(rule(view(w), ask(kind, "elevated")), "wait", JSON.stringify([w, kind]));
      assert.equal(rule(view(w), ask(kind)), "wait", JSON.stringify([w, kind]));
    }
  }
  assert.equal(rule(view({ q5h: 0.99 }), ask("review", "elevated")), "go");
  assert.equal(rule(view({ q5h: 0.99 }), ask("review")), "go");
});

// D127 (the main's refinement): a scoped reading binds the reviewers of its own family alone (the ask carries `models`: the reviewer's
// model, then the tiers below it); a standard review drops to the first tier that is not exhausted itself, or waits when none is.
const OPUS = "anthropic/claude-opus-5-5", SONNET = "anthropic/claude-sonnet-5-5", HAIKU = "anthropic/claude-haiku-5-5";
const FULL = [OPUS, SONNET, HAIKU];
const asked = (models: string[], cls: RiskClass = "standard", kind: ContactKind = "review"): ContactAsk => ask(kind, cls, { models } as Partial<ContactAsk>);
const scopedView = (scoped: Record<string, number>, over: Parameters<typeof view>[0] = {}): QuotaView => view({ ...over, scoped });

test("Q-4 D127 a model-scoped exhaustion binds that family's reviewers: a standard one drops a tier, an elevated one waits", () => {
  for (const kind of ["review", "integration", "plan-review", "spot"] as const) {
    assert.equal(rule(scopedView({ opus: 1 }), asked(FULL, "standard", kind)), "downgrade", kind);
    assert.equal(rule(scopedView({ opus: 1 }), asked(FULL, "elevated", kind)), "wait", kind);
  }
  // above 1 as read; more than one family
  assert.equal(rule(scopedView({ opus: 1.3, sonnet: 0.2 }), asked(FULL)), "downgrade");
  // another family's reading, or a reviewer of unknown model: go (no line)
  for (const cls of ["standard", "elevated"] as const) {
    assert.equal(rule(scopedView({ opus: 1 }), asked([SONNET, HAIKU], cls)), "go", `sonnet ${cls}`);
    assert.equal(rule(scopedView({ opus: 1 }), asked([HAIKU], cls)), "go", `haiku ${cls}`);
    assert.equal(rule(scopedView({ sonnet: 1 }), asked(FULL, cls)), "go", `opus reviewer, sonnet reading, ${cls}`);
    assert.equal(rule(scopedView({ opus: 1 }), ask("review", cls)), "go", `no models, ${cls}`);
    assert.equal(rule(scopedView({ opus: 1 }), asked([], cls)), "go", `empty models, ${cls}`);
  }
  // the family is the model id's (after the provider, any case), not the provider's name
  assert.equal(rule(scopedView({ opus: 1 }), asked(["anthropic/Claude-OPUS-5-5"])), "wait", "no tier below: it waits");
  assert.equal(rule(scopedView({ opus: 1 }), asked(["opus-proxy/claude-sonnet-5-5", HAIKU])), "go", "the provider's name is no family");
  assert.equal(rule(scopedView({ opus: 1 }), asked(["llama/qwen3.8"])), "go");
  // below 1: go
  assert.equal(rule(scopedView({ opus: 0.99 }), asked(FULL)), "go");
  assert.equal(rule(scopedView({ opus: 0.99 }), asked(FULL, "elevated")), "go");
  // a downgraded tier that is itself exhausted: the next tier down, or a wait when none is left
  assert.equal(rule(scopedView({ opus: 1, sonnet: 1 }), asked(FULL)), "downgrade", "haiku is free");
  assert.equal(rule(scopedView({ opus: 1, sonnet: 1, haiku: 1 }), asked(FULL)), "wait", "every tier exhausted");
  assert.equal(rule(scopedView({ opus: 1, sonnet: 1 }), asked([OPUS, SONNET])), "wait", "the only tier below is exhausted");
  assert.equal(rule(scopedView({ opus: 1 }), asked([OPUS])), "wait", "no tier below");
  assert.equal(rule(scopedView({ sonnet: 1 }), asked([SONNET, HAIKU])), "downgrade", "a sonnet reviewer drops to haiku");
  assert.equal(rule(scopedView({ sonnet: 1, haiku: 1 }), asked([SONNET, HAIKU])), "wait");
  assert.equal(rule(scopedView({ opus: 1, sonnet: 1 }), asked(FULL, "elevated")), "wait", "an elevated review never drops");
  // a unified window exhausted too: the lower tier lands on it, so wait (the unified reading decides)
  for (const u of [{ q5h: 1 }, { q7d: 1 }]) assert.equal(rule(scopedView({ opus: 1 }, u), asked(FULL)), "wait", JSON.stringify(u));
  assert.equal(rule(scopedView({ opus: 1 }, { q5h: 1 }), asked([SONNET, HAIKU])), "wait", "a unified window binds every reviewer");
  // not a review: go (D113); the 5h rule for open-ended contacts is the unified window's
  for (const k of ["corrective", "fit", "handoff"] as const) assert.equal(rule(scopedView({ opus: 1 }), asked(FULL, "standard", k)), "go", k);
  assert.equal(rule(scopedView({ opus: 1 }, { q5h: 0.9 }), asked(FULL, "standard", "handoff")), "deny");
  // quota-wait present, or the queue full: as before
  assert.equal(rule({ ...scopedView({ opus: 1 }), quotaWait: true }, asked(FULL)), "go");
  assert.equal(rule(scopedView({ opus: 1 }, { inFlight: 2 }), asked(FULL)), "queue");
});

test("Q-4 exhausted, non-review ask → go (S43 literal)", () => {
  // D113: the rule is only the fallback without quota-wait (the main path); S43 gates reviews alone at exhaustion
  for (const w of [{ q5h: 1 }, { q7d: 1 }, { q5h: 1.2, q7d: 1.1 }]) {
    for (const a of [ask("corrective"), ask("corrective", "elevated"), ask("fit"), ask("fit", "elevated")]) {
      assert.equal(rule(view(w), a), "go", JSON.stringify({ w, a }));
    }
  }
  // an open-ended hand-off is still denied by the 5h rule, never by exhaustion itself
  assert.equal(rule(view({ q7d: 1 }), ask("handoff")), "go");
  assert.equal(rule(view({ q5h: 1 }), ask("handoff")), "deny");
});

test("Q-4 quota-wait present → always go", () => {
  for (const v of [view({ inFlight: 5 }), view({ q5h: 0.9 }), view({ q5h: 1, q7d: 1, inFlight: 9 })]) {
    const w = { ...v, quotaWait: true };
    for (const a of [ask("review"), ask("review", "elevated"), ask("handoff"), ask("plan-review"), ask("corrective", "elevated")]) {
      assert.equal(rule(w, a), "go", JSON.stringify([[...w.util], w.cloudInFlight, a]));
    }
  }
});

test("Q-4 the limits are the composition's (localFirst.quotaFallback)", () => {
  const strict = sameProvider(createQuotaRule({ maxCloud: 1, q5hOpenEnded: 0.5 }));
  assert.equal(strict(view({ inFlight: 1 }), ask("review")), "queue");
  assert.equal(strict(view({ q5h: 0.6 }), ask("handoff")), "deny");
  assert.equal(rule(view({ q5h: 0.6 }), ask("handoff")), "go");
});

test("Q-4 the composition's quota reads localFirst.quotaFallback (localFirst, D92)", () => {
  const s = defaults();
  assert.deepEqual(s.localFirst.quotaFallback, { maxCloud: 2, q5hOpenEnded: 0.8 });
  assert.equal(sameQuota(localFirst(s))(view({ q5h: 0.6 }), ask("handoff")), "go");
  assert.equal(sameQuota(localFirst(s))(view({ q5h: 1 }), ask("review", "elevated")), "wait");
  s.localFirst.quotaFallback = { maxCloud: 1, q5hOpenEnded: 0.5 };
  assert.equal(sameQuota(localFirst(s))(view({ inFlight: 1 }), ask("review")), "queue");
  assert.equal(sameQuota(localFirst(s))(view({ q5h: 0.6 }), ask("handoff")), "deny");
});

// D128 (amends D127): a reviewer tier is bound by ITS OWN provider's view (the `peers` lookup); a standard review drops to the first tier
// below that is not bound, on any provider; an elevated one waits. Without the lookup every tier reads the contact's view (D127).
const OAI = "openai/gpt-5-mini";
const views = (m: Record<string, Parameters<typeof view>[0]>) => (p: string): QuotaView => view(m[p] ?? {});
test("Q-4 D128 a mixed-provider chain: a tier is bound by its own provider's view", () => {
  const mixed = [OPUS, OAI, HAIKU];
  // the first provider's unified window exhausted, the tier below on another provider free: a standard review drops to it, an elevated one waits
  const anthropic5h = views({ anthropic: { q5h: 1 } });
  assert.equal(rule(view({ q5h: 1 }), asked(mixed), anthropic5h), "downgrade", "standard");
  assert.equal(rule(view({ q5h: 1 }), asked(mixed, "elevated"), anthropic5h), "wait", "elevated");
  for (const kind of ["integration", "plan-review", "spot"] as const) assert.equal(rule(view({ q5h: 1 }), asked(mixed, "standard", kind), anthropic5h), "downgrade", kind);
  // the first tier free: another provider's exhaustion does not bind it → go; the tier below's own family binds that tier alone
  assert.equal(rule(view(), asked(mixed), views({ openai: { q7d: 1 } })), "go");
  assert.equal(rule(view(), asked(mixed), views({ openai: { scoped: { gpt: 1 } } })), "go", "a tier below's reading never binds the first tier");
  // the first tier bound by its scoped reading (anthropic's opus), the tier below on openai bound by its own scoped reading: haiku is free
  const opusScoped = views({ anthropic: { scoped: { opus: 1 } }, openai: { scoped: { gpt: 1 } } });
  assert.equal(rule(view({ scoped: { opus: 1 } }), asked(mixed), opusScoped), "downgrade", "haiku on anthropic is free");
  assert.equal(rule(view({ scoped: { opus: 1 } }), asked([OPUS, OAI]), opusScoped), "wait", "the only tier below is bound");
  // every tier's provider exhausted: wait, standard or elevated
  const all = views({ anthropic: { q5h: 1 }, openai: { q7d: 1 } });
  assert.equal(rule(view({ q5h: 1 }), asked(mixed), all), "wait", "standard");
  assert.equal(rule(view({ q5h: 1 }), asked(mixed, "elevated"), all), "wait", "elevated");
});

// r081 item 3 (rv-r3 L1): a rejection that names its window by the representative claim but lacks that window's utilization or reset
// still binds the fallback rule: the claimed window is read at 1, its reset the window's own, else the unified one, else `retry-after`
// (seconds or an HTTP date, from the clock the caller gives). A `retry-after` without a claim (a per-minute limit, an overload) is
// transient and derives no reading.
test("Q-1 r081 a rejection claiming a window without its reading derives it at 1; retry-after alone derives none", () => {
  const P = "anthropic-ratelimit-unified-", NOW = Date.parse("2026-11-26T22:00:00.000Z"), AT = "2026-11-26T23:00:00.000Z";
  const rej = (claim: string | undefined, over: Record<string, string | undefined> = {}) => Object.fromEntries(Object.entries({
    [`${P}status`]: "rejected", ...(claim === undefined ? {} : { [`${P}representative-claim`]: claim }), ...over }).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const at = (h: Record<string, string>) => parseQuota("anthropic", h, NOW);
  // the unified reset
  assert.deepEqual(at(rej("five_hour", { [`${P}reset`]: "1795734000" })), [{ window: "5h", utilization: 1, resetAt: AT }]);
  assert.deepEqual(at(rej("seven_day", { [`${P}reset`]: "1795734000" })), [{ window: "7d", utilization: 1, resetAt: AT }]);
  // else retry-after: delta seconds, or an HTTP date
  assert.deepEqual(at(rej("five_hour", { "retry-after": "3600" })), [{ window: "5h", utilization: 1, resetAt: AT }]);
  assert.deepEqual(at(rej("seven_day_opus", { "retry-after": "3600" })), [{ window: "7d", scope: "opus", utilization: 1, resetAt: AT }]);
  assert.deepEqual(at(rej("seven_day", { "retry-after": "Thu, 26 Nov 2026 23:00:00 GMT" })), [{ window: "7d", utilization: 1, resetAt: AT }]);
  // the unified reset wins over retry-after
  assert.deepEqual(at(rej("five_hour", { [`${P}reset`]: "1795734000", "retry-after": "5" })), [{ window: "5h", utilization: 1, resetAt: AT }]);
  // a window's own reset (its utilization missing or below 1) is the one kept
  assert.deepEqual(at(rej("five_hour", { [`${P}5h-reset`]: "1795734000", [`${P}reset`]: "1796068800" })), [{ window: "5h", utilization: 1, resetAt: AT }]);
  assert.deepEqual(at(rej("five_hour", { [`${P}5h-reset`]: "1795734000", [`${P}5h-utilization`]: "0.6" })), [{ window: "5h", utilization: 1, resetAt: AT }]);
  // another window's reading stays, in its place
  assert.deepEqual(at(rej("five_hour", { [`${P}7d-utilization`]: "0.3", [`${P}7d-reset`]: "1796068800", "retry-after": "3600" })),
    [{ window: "7d", utilization: 0.3, resetAt: "2026-11-30T20:00:00.000Z" }, { window: "5h", utilization: 1, resetAt: AT }]);
  // unlike quota-wait's adapter, a claimed window is derived although another window is exhausted (r081 L3 a)
  assert.deepEqual(at(rej("five_hour", { [`${P}7d-utilization`]: "1", [`${P}7d-reset`]: "1796068800", [`${P}reset`]: "1795734000" })),
    [{ window: "7d", utilization: 1, resetAt: "2026-11-30T20:00:00.000Z" }, { window: "5h", utilization: 1, resetAt: AT }]);
  // no claim, an unknown claim, no reset and no usable retry-after, a response that is no rejection, another provider: none
  for (const h of [rej(undefined, { "retry-after": "3600" }), rej(undefined), rej("overage", { "retry-after": "3600" }), rej("five_hour"), rej("five_hour", { "retry-after": "soon" }),
    rej("five_hour", { "retry-after": "-5" }), rej("five_hour", { "retry-after": "0" }), rej("seven_day_opus", { "retry-after": "0" }),
    rej("five_hour", { "retry-after": "Thu, 26 Nov 2026 22:00:00 GMT" }), rej("five_hour", { "retry-after": "3600", [`${P}status`]: "allowed" }), { "retry-after": "30" }]) {
    assert.deepEqual(at(h), [], JSON.stringify(h));
  }
  assert.deepEqual(parseQuota("openai", rej("five_hour", { "retry-after": "3600" }), NOW), []);
});

// r081 item 4 (rv-r3 L2; spec Q-4, D127/D128): a scoped reading binds the reviewers whose model id names its family and nothing else:
// a scope that names no model family (one no reviewer's id contains, nor the provider's name) binds nothing, as intended.
test("Q-4 r081 a scoped reading whose scope is no model family of the ask binds nothing", () => {
  for (const scope of ["zzz", "anthropic", "weekly"]) {
    for (const cls of ["standard", "elevated"] as const) assert.equal(rule(scopedView({ [scope]: 1 }), asked(FULL, cls)), "go", `${scope} ${cls}`);
  }
  // a family of a lower tier binds that tier alone: the reviewer itself goes
  assert.equal(rule(scopedView({ haiku: 1 }), asked(FULL)), "go");
});
