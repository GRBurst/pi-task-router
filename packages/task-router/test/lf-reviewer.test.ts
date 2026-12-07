// Local-first plan LF6.T5, T6 (spec REV-1, REV-2, SIZE-7, design §5.4, plan S39): the reviewer is the stronger of the class's
// and the actual-size tier's; elevated adds the orthogonal check; a drawn tier never enters (the actual lines do).
import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewer, strength } from "../core/strategy/reviewer.ts";
import { createTiers, sessionTier } from "../core/strategy/tiers.ts";
import type { Arms, ReviewerChoice, RiskClass, Tier } from "../core/strategy/types.ts";
import { defaults } from "../core/settings.ts";
import { seeded } from "./rand.ts";

type Actual = Tier | "over";
const CLASSES: RiskClass[] = ["inert", "standard", "elevated"];
const ACTUALS: Actual[] = ["inert", "small", "standard", "large", "over"];
const pick = (cls: RiskClass, actual: Actual, inertLike = false, review: Arms = {}): ReviewerChoice => reviewer({ cls, actual, inertLike, review });
const brief = (c: ReviewerChoice) => [c.reviewer, c.binding, c.orthogonal];
/** M1: the actual tier the table reads: class inert → inert (no review); a non-inert class never reads "inert" (→ small). */
const effective = (c: RiskClass, a: Actual): Actual => (c === "inert" ? "inert" : a === "inert" ? "small" : a);

test("REV-1 the S39 table", () => {
  // class inert: no review (REV-10, design §5.3)
  assert.deepEqual(brief(pick("inert", "inert", true)), ["none", false, false]);
  // inert-like (class standard), small: Haiku, advisory, in the inert-like stratum
  assert.deepEqual(pick("standard", "small", true), { reviewer: "haiku", binding: false, fresh: true, orthogonal: false, stratum: "inert-like" });
  // small: Sonnet binding, in the small stratum
  assert.deepEqual(pick("standard", "small"), { reviewer: "sonnet", binding: true, fresh: true, orthogonal: false, stratum: "small" });
  // LF6 review M1: the class inert is no review at every size (S39's small/inert cell was wrong: design §5.3, REV-10); it is
  // in no E17 stratum either
  for (const a of ACTUALS) for (const l of [false, true]) assert.deepEqual(pick("inert", a, l), { reviewer: "none", binding: false, fresh: true, orthogonal: false }, JSON.stringify(["inert", a, l]));
  // LF6 review M1: a non-inert class with the actual tier "inert" is never an exemption: it is read as small (a declared
  // estimate cannot buy a review waiver)
  assert.deepEqual(pick("standard", "inert"), pick("standard", "small"));
  assert.deepEqual(pick("standard", "inert", true), pick("standard", "small", true));
  assert.deepEqual(brief(pick("standard", "inert")), ["sonnet", true, false]);
  assert.deepEqual(brief(pick("elevated", "inert")), ["opus", true, true]);
  // standard (E3 absent), large, over: Opus
  for (const a of ["standard", "large", "over"] as const) assert.deepEqual(brief(pick("standard", a)), ["opus", true, false], a);
  // elevated: Opus plus the orthogonal check, whatever the size
  for (const a of ACTUALS) assert.deepEqual(brief(pick("elevated", a)), ["opus", true, true], a);
  // every choice is a fresh session; only the two cheap strata carry a stratum
  for (const c of CLASSES) for (const a of ACTUALS) for (const l of [false, true]) {
    const r = pick(c, a, l);
    assert.equal(r.fresh, true);
    assert.equal(r.stratum !== undefined, r.reviewer === "haiku" || (r.reviewer === "sonnet" && effective(c, a) === "small"), JSON.stringify([c, a, l]));
  }
});

/** The spec's formula, written out: strength none 0 < haiku 1 < sonnet 2 < opus 3. */
const STRENGTH: Record<string, number> = { none: 0, haiku: 1, sonnet: 2, opus: 3 };
const classStrength = (c: RiskClass): number => (c === "elevated" ? 3 : 0);
const tierStrength = (a: Actual, relaxed: boolean): number => (a === "inert" ? 0 : a === "small" ? (relaxed ? 1 : 2) : 3);

test("REV-1 property: strength = max(class's, tier's), orthogonal iff elevated", () => {
  const rnd = seeded(6101);
  for (let i = 0; i < 500; i++) {
    const c = CLASSES[rnd(3)]!, a = ACTUALS[rnd(5)]!, inertLike = rnd(2) === 1;
    const r = pick(c, a, inertLike);
    const want = Math.max(classStrength(c), tierStrength(effective(c, a), inertLike && c !== "inert"));
    assert.equal(STRENGTH[r.reviewer], want, JSON.stringify([c, a, inertLike]));
    assert.equal(r.orthogonal, c === "elevated");
    assert.equal(r.binding, r.reviewer === "sonnet" || r.reviewer === "opus");
  }
});

test("REV-1 strength (S39): none 0 < haiku 1 = qwen advisory < sonnet 2 = qwen binding < opus 3", () => {
  // LF6 review m5: qwen's strength follows its binding (LF18 will return it as a reviewer: E17)
  assert.deepEqual(
    [strength("none", false), strength("haiku", false), strength("qwen", false), strength("sonnet", true), strength("qwen", true), strength("opus", true)],
    [0, 1, 1, 2, 2, 3],
  );
});

test("REV-1 monotone: a larger actual tier never weakens the reviewer", () => {
  for (const c of CLASSES) for (const l of [false, true]) {
    const s = ["small", "standard", "large", "over"].map((a) => STRENGTH[pick(c, a as Actual, l).reviewer]!);
    assert.deepEqual(s, [...s].sort((x, y) => x - y), JSON.stringify([c, l]));
  }
});

test("SIZE-7 the actual lines decide, not the drawn tier: small drawn, 200 lines → Opus", () => {
  const t = createTiers(defaults().localFirst.tiers);
  const drawn = sessionTier({ E2: "small" });
  assert.equal(drawn, "small");
  const actual = t.tierOfLines(200);
  assert.equal(actual, "large");
  assert.deepEqual(brief(pick("standard", actual)), ["opus", true, false]);
  assert.deepEqual(brief(pick("standard", t.tierOfLines(20))), ["sonnet", true, false], "20 lines of the same session stay small");
  assert.deepEqual(brief(pick("standard", t.tierOfLines(10_000))), ["opus", true, false], "over the large tier");
});

test("REV-2 standard tier: the E3 level (sonnet) decides; absent → Opus", () => {
  assert.deepEqual(pick("standard", "standard", false, { E3: "sonnet" }), { reviewer: "sonnet", binding: true, fresh: true, orthogonal: false });
  assert.deepEqual(brief(pick("standard", "standard", false, { E3: "opus" })), ["opus", true, false]);
  assert.deepEqual(brief(pick("standard", "standard", false, {})), ["opus", true, false]);
  assert.deepEqual(brief(pick("standard", "standard", true, { E3: "sonnet" })), ["sonnet", true, false], "inert-like does not relax the standard tier");
});

test("REV-2 E3 reaches no other cell: small, large, over, elevated and inert ignore it", () => {
  for (const c of CLASSES) for (const a of ACTUALS) for (const l of [false, true]) {
    if (c !== "elevated" && a === "standard") continue;
    assert.deepEqual(pick(c, a, l, { E3: "sonnet" }), pick(c, a, l, {}), JSON.stringify([c, a, l]));
  }
  // other factors' arms never change the table
  assert.deepEqual(pick("standard", "standard", false, { E2: "large", E17: "qwen", E3: "sonnet" }), pick("standard", "standard", false, { E3: "sonnet" }));
  assert.deepEqual(pick("standard", "standard", false, { E2: "large", E17: "qwen" }), pick("standard", "standard"));
});

// LF18.T5 (spec REV-5, §2.8 E17; design §5.4): E17 = `qwen` replaces the cloud reviewer in two strata only: the small stratum
// (Sonnet, binding) and the inert-like stratum (Haiku, advisory), at the strength it replaces; never standard or above, never
// elevated, never the inert class, and never decides whether a review happens (that is the class's and the size's). A level
// `cloud` and an absent E17 are the same table.
test("REV-5", () => {
  const rnd = seeded(6105);
  for (let i = 0; i < 600; i++) {
    const c = CLASSES[rnd(3)]!, a = ACTUALS[rnd(5)]!, inertLike = rnd(2) === 1, e3 = rnd(2) === 1 ? "sonnet" : "opus";
    const base = pick(c, a, inertLike, { E3: e3 }), q = pick(c, a, inertLike, { E3: e3, E17: "qwen" });
    const key = JSON.stringify([c, a, inertLike, e3]);
    assert.deepEqual(pick(c, a, inertLike, { E3: e3, E17: "cloud" }), base, `cloud is the table: ${key}`);
    // a review happens, or not, exactly as without E17; the shape (fresh, orthogonal) is the table's
    assert.equal(q.reviewer === "none", base.reviewer === "none", key);
    assert.deepEqual([q.fresh, q.orthogonal], [base.fresh, base.orthogonal], key);
    // the strength is the replaced reviewer's, whoever it is
    assert.equal(strength(q.reviewer, q.binding), strength(base.reviewer, base.binding), key);
    if (q.reviewer === "qwen") {
      // only (small, binding) and (inert-like, advisory)
      assert.ok((q.stratum === "small" && q.binding) || (q.stratum === "inert-like" && !q.binding), key);
      assert.equal(c !== "elevated" && c !== "inert", true, `never elevated, never inert: ${key}`);
      assert.equal(effective(c, a), "small", `never standard or above: ${key}`);
      assert.deepEqual({ ...q, reviewer: base.reviewer }, base, `qwen is the only change: ${key}`);
    } else assert.deepEqual(q, base, `outside the strata nothing changes: ${key}`);
  }
  // the two strata, by hand
  assert.deepEqual(pick("standard", "small", false, { E17: "qwen" }), { reviewer: "qwen", binding: true, fresh: true, orthogonal: false, stratum: "small" });
  assert.deepEqual(pick("standard", "small", true, { E17: "qwen" }), { reviewer: "qwen", binding: false, fresh: true, orthogonal: false, stratum: "inert-like" });
  // everything else keeps its cloud reviewer
  for (const a of ["standard", "large", "over"] as const) assert.equal(pick("standard", a, false, { E17: "qwen" }).reviewer, "opus", a);
  for (const a of ACTUALS) assert.equal(pick("elevated", a, true, { E17: "qwen" }).reviewer, "opus", a);
  for (const a of ACTUALS) assert.equal(pick("inert", a, true, { E17: "qwen" }).reviewer, "none", a);
});
