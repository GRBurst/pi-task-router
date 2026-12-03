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
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiEvent } from "../core/api.ts";
import { createBreakers } from "../core/local/childtrips.ts";
import type { LadderEntry } from "../core/local/merge.ts";
import { card, provideSkills } from "./harness.ts";
import { nodeRig } from "./node-rig.ts";
import { LF, treeRig } from "./tree-rig.ts";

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

// ── LF8.T7 (CON-5 b): the breakers of package children, fed by the actor's API 3 events ──
/** The breakers with recording ports; `level`: the actor's spawn policy API. */
function breakers(level: 1 | 2 | 3 = 3) {
  const hints: unknown[][] = [], entries: LadderEntry[] = [];
  const b = createBreakers({ limits: () => L, strategy: localFirst(defaults()), level: () => level,
    log: { hint: (taskId, trip, stage, n) => { hints.push([taskId, trip, stage, n]); } },
    enter: async (x) => { entries.push(x); return { detail: "the ladder: split" }; } });
  const bash = (command: string, isError: boolean, name = "p1"): ApiEvent => ({ type: "tool_result", name, requestId: "r", toolName: "bash", isError, command });
  const edit = (path: string, isError: boolean, name = "p1"): ApiEvent => ({ type: "tool_result", name, requestId: "r", toolName: "edit", isError, path });
  return { b, hints, entries, bash, edit, feed: async (es: ApiEvent[], node = "auth.form") => { for (const e of es) await b.observe(e, node); } };
}

test("CON-5 child: three failing runs of one check trip same-test, logged and entering the ladder once", async () => {
  const x = breakers();
  await x.feed([x.bash("npm test", true), x.bash("npm  test ", true)]);
  assert.deepEqual([x.hints, x.entries], [[], []]);
  await x.feed([x.bash("npm test", true)]);
  assert.deepEqual(x.hints, [["p1", "same-test", "hint", 3]]);
  assert.equal(x.entries.length, 1);
  assert.deepEqual({ ...x.entries[0]!, failure: undefined }, { node: "auth.form", reason: "breaker", trip: "same-test", failure: undefined });
  assert.ok(x.entries[0]!.failure.startsWith("`npm test` failed 3 times in a row"), x.entries[0]!.failure);
  // the tripped child is done: its further events trip nothing
  await x.feed([x.bash("npm test", true), x.bash("npm test", true), x.bash("npm test", true)]);
  assert.equal(x.entries.length, 1);
  // a fresh child starts from zero
  await x.feed([x.bash("npm test", true, "p2"), x.bash("npm test", true, "p2")]);
  assert.equal(x.entries.length, 1);
});

test("CON-5 child: a passing run of the check resets; another command's success does not", async () => {
  const x = breakers();
  await x.feed([x.bash("npm test", true), x.bash("npm test", true), x.bash("npm test", false), x.bash("npm test", true), x.bash("npm test", true)]);
  assert.equal(x.entries.length, 0);
  await x.feed([x.bash("ls src", false), x.bash("npm test", true)]);
  assert.deepEqual(x.entries.map((e) => e.trip), ["same-test"]);
});

test("CON-5 child: diff-apply, turns and uncached from the child's events; verify from the gate's red runs", async () => {
  const x = breakers();
  await x.feed([x.edit("src/a.ts", true), x.edit("src/b.ts", false), x.edit("src/a.ts", true)]);
  assert.deepEqual(x.hints.at(-1), ["p1", "diff-apply", "hint", 2]);
  const t = breakers();
  await t.feed(Array.from({ length: 12 }, (): ApiEvent => ({ type: "turn", name: "p1", ts: 0 })));
  assert.deepEqual(t.hints, [["p1", "turns", "hint", 12]]);
  const u = breakers();
  await u.feed([{ type: "usage", name: "p1", requestId: "r", input: 60000, cacheRead: 9e5, cacheWrite: 5536, output: 10 }]);
  assert.deepEqual(u.hints, [["p1", "uncached", "hint", 65536]]);
  const v = breakers();
  assert.equal(await v.b.verify("auth.form", "`npm test` exit 1"), undefined);
  assert.equal(await v.b.verify("auth.form", "`npm test` exit 1"), "the ladder: split");
  assert.deepEqual(v.hints, [["auth.form", "verify", "hint", 2]]);
  assert.deepEqual(v.entries.map((e) => [e.node, e.reason, e.trip]), [["auth.form", "breaker", "verify"]]);
});

test("CON-5 child: below API 3 no breaker counts (XR-2: only today's trips)", async () => {
  for (const level of [1, 2] as const) {
    const x = breakers(level);
    await x.feed([...Array.from({ length: 3 }, () => x.bash("npm test", true)), ...Array.from({ length: 12 }, (): ApiEvent => ({ type: "turn", name: "p1", ts: 0 }))]);
    assert.equal(await x.b.verify("auth.form", "red"), undefined);
    assert.equal(await x.b.verify("auth.form", "red"), undefined);
    assert.deepEqual([x.hints, x.entries], [[], []]);
  }
});

/** A local-first session (API `policyApi`) with node auth split into form, form started, its package child `p1` spawned. */
async function pkgRig(policyApi?: number) {
  const s = treeRig(LF, undefined, { apiExt: true, ...(policyApi !== undefined && { policyApi }) });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } });
  assert.equal((await s.call("split", { summary: "one package", children: [
    { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" }] } as never)).isError, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  const p1 = await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "do the form",
    task: card({ kind: "implement", files: ["lib/form/a.ts"], package: "auth.form" } as never) });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  return s;
}

test("CON-5 child", async () => {
  for (const api of [3, undefined]) {
    const s = await pkgRig(api);
    for (let i = 0; i < 3; i++) s.h.a.toolResult("p1", `r${i}`, { toolName: "bash", isError: true, command: "npm test" });
    await s.h.router.settled();
    await new Promise((r) => setImmediate(r));
    const trips = s.h.lines().filter((l) => l.event === "hint" && l.trip === "same-test").map((l) => [l.taskId, l.stage, l.count]);
    const ladder = s.h.lines().filter((l) => l.event === "ladder").map((l) => [l.node, l.reason, l.trip]);
    if (api === 3) {
      assert.deepEqual(trips, [["p1", "hint", 3]]);
      assert.deepEqual(ladder[0], ["auth.form", "breaker", "same-test"]);
    } else {
      assert.deepEqual([trips, ladder], [[], []], "API 2: only today's trips");
    }
  }
});

test("CON-5 child: the gate's red check of a local-first node counts toward verify", async () => {
  const x = nodeRig();
  const calls: string[][] = [];
  x.ports.verify = async (node, failure) => { calls.push([node, failure]); return calls.length >= 2 ? "the ladder: split" : undefined; };
  const n = await x.node({ slug: "feat", check: "exit 1", estimate: { kind: "code", lines: 100 } });
  writeFileSync(join(n.worktree, "a.ts"), "export const a = 1;\n");
  x.r.git(["add", "-A"], n.worktree);
  x.r.git(["commit", "-q", "-m", "work"], n.worktree);
  const r1 = await x.merge({ branch: n.branch });
  assert.equal(r1.status, "refused");
  const r2 = await x.merge({ branch: n.branch });
  assert.equal(r2.status, "refused");
  assert.deepEqual(calls.map(([node]) => node), ["feat", "feat"]);
  assert.ok(calls[0]![1]!.startsWith("`exit 1` exit 1"), calls[0]![1]);
  assert.ok(r2.detail.endsWith("; the ladder: split"), r2.detail);
});
