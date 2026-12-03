// Local-first plan LF8.T6 (spec CON-5 a; design §5.5; plan S42, D72): a package child's breakers, pure. The counters follow the
// child's tool results and usage (`count`); `breaker` trips at the limit, the first in S42's order. The API 3 events feeding them
// are LF8.T7.
import { test } from "node:test";
import assert from "node:assert/strict";
import { breaker, type BreakerEvent, count, countAll, EMPTY_COUNTS } from "../core/strategy/breakers.ts";
import type { BreakerLimits, Counters } from "../core/strategy/types.ts";
import { localFirst, count as lfCount, countAll as lfCountAll, EMPTY_COUNTS as LF_EMPTY, type BreakerEvent as LfEvent, type BreakerCounts as LfCounts } from "../core/strategy/local-first.ts";
import { defaults } from "../core/settings.ts";
import { seeded } from "./rand.ts";

/** The settings' defaults (spec §2.1): 3, 2, 2, the turn budget, the uncached breaker. */
const L: BreakerLimits = { sameTest: 3, diffApply: 2, verify: 2, turns: 12, uncached: 65536 };
const ZERO: Counters = { sameTest: 0, diffApply: 0, verify: 0, turns: 0, uncached: 0 };
const tripOf = (es: readonly BreakerEvent[]) => breaker(countAll(es).counters, L);
const failTest = (command = "npm test"): BreakerEvent => ({ type: "check", command, ok: false });
const failApply = (path = "src/a.ts"): BreakerEvent => ({ type: "apply", path, ok: false });
const times = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);

test("CON-5 breaker: none below every limit, the first trip in S42's order", () => {
  assert.equal(breaker(ZERO, L), undefined);
  assert.equal(breaker({ sameTest: 2, diffApply: 1, verify: 1, turns: 11, uncached: 65535 }, L), undefined);
  assert.equal(breaker({ ...ZERO, sameTest: 3 }, L), "same-test");
  assert.equal(breaker({ ...ZERO, diffApply: 2 }, L), "diff-apply");
  assert.equal(breaker({ ...ZERO, verify: 2 }, L), "verify");
  assert.equal(breaker({ ...ZERO, turns: 12 }, L), "turns");
  assert.equal(breaker({ ...ZERO, uncached: 65536 }, L), "uncached");
  assert.equal(breaker({ sameTest: 3, diffApply: 2, verify: 2, turns: 12, uncached: 65536 }, L), "same-test");
  assert.equal(breaker({ ...ZERO, diffApply: 2, verify: 9, uncached: 1e9 }, L), "diff-apply");
  assert.equal(breaker({ ...ZERO, turns: 30, uncached: 1e9 }, L), "turns");
});

test("CON-5 same-test: the same normalised check command failing 3× in a row", () => {
  assert.equal(tripOf(times(2, failTest())), undefined);
  assert.equal(tripOf(times(3, failTest())), "same-test");
  // whitespace collapsed: one key
  assert.equal(tripOf([failTest("npm test"), failTest("  npm   test "), failTest("npm\ttest")]), "same-test");
  // a passing run resets; a different command restarts the count at 1
  assert.equal(tripOf([failTest(), failTest(), { type: "check", command: "npm test", ok: true }, failTest(), failTest()]), undefined);
  assert.equal(tripOf([failTest(), failTest(), failTest("npm run lint"), failTest()]), undefined);
  assert.equal(countAll([failTest(), failTest(), failTest("npm run lint")]).counters.sameTest, 1);
  // other events between the runs do not break the row
  assert.equal(tripOf([failTest(), { type: "turn" }, failApply("x"), failTest(), { type: "verify", ok: true }, failTest()]), "same-test");
});

test("CON-5 diff-apply: 2 consecutive failing edits or writes of one path", () => {
  assert.equal(tripOf([failApply()]), undefined);
  assert.equal(tripOf(times(2, failApply())), "diff-apply");
  // a success on the path resets it: non-consecutive failures never trip
  assert.equal(tripOf([failApply(), { type: "apply", path: "src/a.ts", ok: true }, failApply()]), undefined);
  // the count is per path; another path's results do not touch it
  assert.equal(tripOf([failApply("src/a.ts"), failApply("src/b.ts")]), undefined);
  assert.equal(tripOf([failApply("src/a.ts"), failApply("src/b.ts"), { type: "apply", path: "src/b.ts", ok: true }, failApply("src/a.ts")]), "diff-apply");
});

test("CON-5 verify: 2 red gate check runs of the node, never reset", () => {
  const red: BreakerEvent = { type: "verify", ok: false }, green: BreakerEvent = { type: "verify", ok: true };
  assert.equal(tripOf([red]), undefined);
  assert.equal(tripOf([red, red]), "verify");
  assert.equal(tripOf([red, green, green, red]), "verify");
});

test("CON-5 turns: the child's turns reach the turn budget", () => {
  assert.equal(tripOf(times(11, { type: "turn" } as BreakerEvent)), undefined);
  assert.equal(tripOf(times(12, { type: "turn" } as BreakerEvent)), "turns");
});

test("CON-5 uncached: one request's input + cacheWrite reaches the breaker value", () => {
  assert.equal(tripOf([{ type: "usage", input: 60000, cacheWrite: 5535 }]), undefined);
  assert.equal(tripOf([{ type: "usage", input: 60000, cacheWrite: 5536 }]), "uncached");
  // per request: a later, smaller request is the value; requests do not add up
  assert.equal(tripOf([{ type: "usage", input: 40000, cacheWrite: 0 }, { type: "usage", input: 40000, cacheWrite: 0 }]), undefined);
  assert.equal(countAll([{ type: "usage", input: 70000, cacheWrite: 0 }, { type: "usage", input: 100, cacheWrite: 1 }]).counters.uncached, 101);
});

test("CON-5 count is pure: the state given is never changed", () => {
  const s = countAll([failTest(), failApply()]), copy = structuredClone(s);
  count(s, failTest());
  count(s, failApply());
  count(s, { type: "usage", input: 1, cacheWrite: 1 });
  assert.deepEqual(s, copy);
  assert.deepEqual(EMPTY_COUNTS.counters, ZERO);
});

test("CON-5 property: diff-apply = the most failures of one path since its last success", () => {
  const rnd = seeded(8601), paths = ["a", "b", "c"];
  for (let run = 0; run < 500; run++) {
    const es: BreakerEvent[] = Array.from({ length: rnd(12) }, () => ({ type: "apply", path: paths[rnd(3)]!, ok: rnd(3) === 0 }));
    const tail = (p: string) => { let n = 0; for (const e of es) if (e.type === "apply" && e.path === p) n = e.ok ? 0 : n + 1; return n; };
    assert.equal(countAll(es).counters.diffApply, Math.max(...paths.map(tail)), JSON.stringify(es));
  }
});

test("CON-5 the composition's breaker (localFirst, D92)", () => {
  const s = localFirst(defaults());
  for (const c of [ZERO, { ...ZERO, verify: 2 }, { ...ZERO, sameTest: 3, uncached: 70000 }]) assert.equal(s.breaker(c, L), breaker(c, L));
});

test("CON-5 the counting is re-exported by the composition: LF8.T7's mechanism reaches it there (NR-6)", () => {
  assert.equal(lfCount, count);
  assert.equal(lfCountAll, countAll);
  assert.equal(LF_EMPTY, EMPTY_COUNTS);
  const e: LfEvent = failApply(), c: LfCounts = lfCount(LF_EMPTY, e);
  assert.equal(c.counters.diffApply, 1);
});
