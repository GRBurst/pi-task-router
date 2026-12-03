// Local-first plan LF9.T1 (spec Q-1 a; design §5.6; plan S43, D73): the quota header reader, pure. Anthropic's unified 5h and
// 7d utilization and reset headers become readings `{window, utilization, resetAt}`; another provider, missing or malformed
// headers give none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuota } from "../core/quota.ts";
import { seeded } from "./rand.ts";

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
  // a malformed window drops only itself
  assert.deepEqual(parseQuota("anthropic", { ...LIVE, "anthropic-ratelimit-unified-5h-reset": "soon" }),
    [{ window: "7d", utilization: 0.47, resetAt: "2026-11-30T20:00:00.000Z" }]);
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
