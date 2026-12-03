// E0 v2 (factor E0b; local-first spec MEAS-5…MEAS-13, plan LF20): a per-task-chain cloud-only reference, drawn only at a triggered
// spawn of a cloud-first spawn in an E0 v2 session (snapshot taken by router ≥ 0.5.0). "v2" fixtures pass `routerVersion: "0.5.0"`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { triggerOf } from "../core/e0.ts";

// ---- MEAS-5: the trigger is R3A's predicate (MEAS-4), one pure function ----
test("MEAS-5 predicate: triggered only for an unchosen spawn planned on a local member that is up, with a cloud plan", () => {
  const KEYS = ["forced", "explicit", "plannedLocal", "localUp", "cloudPlanOk"] as const;
  let rows = 0;
  for (let bits = 0; bits < 32; bits++) {
    const t = Object.fromEntries(KEYS.map((k, i) => [k, ((bits >> (4 - i)) & 1) === 1])) as Record<(typeof KEYS)[number], boolean>;
    // the one row: not forced, not explicit, planned local, up, a cloud plan (0b00111)
    assert.equal(triggerOf(t), bits === 0b00111, JSON.stringify(t));
    rows++;
  }
  assert.equal(rows, 32);
});
