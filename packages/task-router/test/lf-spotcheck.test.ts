// Local-first plan LF8.T15–T16 (spec CON-8, design §5.5, §6; plan D79, D90): spot-checks. A share (`localFirst.spotCheckShare`)
// of inert merges, ungated local output and gate reviews gets a bounded Opus shadow review after the fact; it never gates.
// Which units are sampled is a deterministic draw per unit (D79): the instrument, not a factor (no `arms` entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_KINDS, spotDue } from "../core/local/spot.ts";
import { ENUMS_V2 } from "../core/outcome.ts";

test("sample", () => {
  assert.deepEqual([...SAMPLE_KINDS], [...ENUMS_V2["review.sample"]!], "one draw per sample kind of spec §2.4");
  // deterministic: the same unit, the same answer; the kinds draw independently
  for (const k of SAMPLE_KINDS) for (let i = 0; i < 50; i++) assert.equal(spotDue(k, `u${i}`, 0.3), spotDue(k, `u${i}`, 0.3));
  const units = Array.from({ length: 20000 }, (_, i) => `s-${i}:lm/feat-${i}`);
  const by = (k: (typeof SAMPLE_KINDS)[number], share: number) => units.filter((u) => spotDue(k, u, share));
  assert.notDeepEqual(by("inert", 0.1).slice(0, 20), by("ungated", 0.1).slice(0, 20), "the kinds' draws are independent");
  for (const share of [0.1, 0.5]) for (const k of SAMPLE_KINDS) {
    const f = by(k, share).length / units.length;
    assert.ok(Math.abs(f - share) <= 0.02, `${k} at ${share}: ${f}`);
  }
  // the edges: 0 never, 1 always; a larger share keeps every unit a smaller one sampled (one draw per unit, compared)
  assert.equal(by("shadow", 0).length, 0);
  assert.equal(by("shadow", 1).length, units.length);
  const small = new Set(by("inert", 0.1));
  assert.ok(by("inert", 0.2).filter((u) => small.has(u)).length === small.size);
});
