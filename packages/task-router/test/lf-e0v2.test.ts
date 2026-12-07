// E0 v2 (factor E0b; local-first spec MEAS-5…MEAS-13, plan LF20): a per-task-chain cloud-only reference, drawn only at a triggered
// spawn of a cloud-first spawn in an E0 v2 session (snapshot taken by router ≥ 0.5.0). "v2" fixtures pass `routerVersion: "0.5.0"`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { e0Mode, triggerOf } from "../core/e0.ts";
import type { E0Mode, E0bLevel } from "../core/e0.ts";
import { CHAIN_TYPE, chainEntry, createChainStore, e0Unit } from "../core/chainstore.ts";
import type { ChainStore } from "../core/chainstore.ts";
import { T0_ALL, card, harness, provideSkills } from "./harness.ts";
import { seeded } from "./rand.ts";
import { assign } from "../core/strategy/arms.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { createArmStore } from "../core/armstore.ts";
import type { Card, T2 } from "../core/types.ts";
import { ROUTER_VERSION, atLeast } from "../core/settings.ts";
import { verifyT0 } from "../core/verify.ts";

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

// ---- MEAS-8 (pure), D109: the unit is the task chain, its root persisted as `task-router/chain` entries ----
test("MEAS-8 chain store: the unit is mainSid:root; the level propagates; a restored store gives the same roots and levels", () => {
  const appended: { type: string; data: unknown }[] = [];
  const store = createChainStore((type, data) => appended.push({ type, data }));
  const link = (s: ChainStore, taskId: string, attemptOf?: string, applied?: E0bLevel) => {
    const u = e0Unit("sid", taskId, attemptOf, s);
    s.put(chainEntry(s, taskId, attemptOf, applied));
    return u;
  };
  // a → b → c: one chain, one unit
  assert.deepEqual([link(store, "a", undefined, "cloud-only"), link(store, "b", "a"), link(store, "c", "b")], ["sid:a", "sid:a", "sid:a"]);
  assert.deepEqual(["a", "b", "c"].map((t) => [store.get(t)?.root, store.get(t)?.e0b]), [["a", "cloud-only"], ["a", "cloud-only"], ["a", "cloud-only"]]);
  // an attemptOf the store does not know roots the chain there; no attemptOf: the task is its own root
  assert.equal(e0Unit("sid", "y", "x", store), "sid:x");
  assert.equal(e0Unit("sid", "z", undefined, store), "sid:z");
  // a chain drawn nothing at its root takes the level of its first applied spawn, and keeps it
  link(store, "p");
  assert.equal(store.get("p")?.e0b, undefined);
  link(store, "q", "p", "as-used");
  link(store, "r", "q");
  assert.deepEqual([store.get("q")?.e0b, store.get("r")?.e0b, store.get("r")?.root], ["as-used", "as-used", "p"]);
  // one appended entry per put, each the store's entry
  assert.equal(appended.length, 6);
  assert.ok(appended.every((e) => e.type === CHAIN_TYPE));
  assert.deepEqual(appended[1]!.data, { v: 1, taskId: "b", root: "a", e0b: "cloud-only" });
  // a reload: a new store over the branch's entries (foreign and malformed ones among them) has the same roots and levels
  const branch: unknown[] = [
    { type: "custom", customType: "task-router/arms", data: { v: 1, taskId: "a", root: "zz" } },
    ...appended.map((e) => ({ type: "custom", customType: e.type, data: e.data })),
    { type: "custom", customType: CHAIN_TYPE, data: { v: 2, taskId: "a", root: "zz" } },
    { type: "custom", customType: CHAIN_TYPE, data: { v: 1, taskId: "b", root: "" } },
    { type: "custom", customType: CHAIN_TYPE, data: { v: 1, taskId: "c", root: "zz", e0b: "x" } },
    { type: "custom", customType: CHAIN_TYPE, data: { v: 1, root: "zz" } },
    { type: "custom", customType: CHAIN_TYPE, data: null },
    null, "x",
  ];
  const again = createChainStore(() => assert.fail("restoring appends nothing"));
  again.restore(branch);
  for (const t of ["a", "b", "c", "p", "q", "r"]) assert.deepEqual(again.get(t), store.get(t), t);
  assert.equal(e0Unit("sid", "d", "c", again), "sid:a");
  // a restore replaces what the store held (another session's branch)
  again.restore([]);
  assert.equal(again.get("a"), undefined);
});

// ---- D108: the router's version is a dep of the shell (default ROUTER_VERSION), the harness's `routerVersion` option ----
type Entry = { type: string; data: unknown };
const branchOf = (h: { f: { entries: Entry[] } }) => () => h.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }));
/** A main session `id` of a harness with `o`, started on `entries` (a resume when there are some, or `reason`). */
function begin(id: string, o: Parameters<typeof harness>[0] = {}, entries: Entry[] = [], reason = entries.length ? "resume" : "startup") {
  const h = harness(o);
  h.f.entries.push(...entries);
  const c = { hasUI: true, ui: { notify: () => undefined, setStatus: () => undefined }, model: { provider: "anthropic", id: "claude-opus-5-5" },
    sessionManager: { getSessionId: () => id, getBranch: branchOf(h) } };
  h.f.fire("session_start", { reason }, c);
  return { h, c, sessions: () => h.lines().filter((l) => l.event === "session"), snapshots: () => h.f.entries.filter((e) => e.type === "task-router/arms") };
}
const share = (s: number, more: Record<string, unknown> = {}) => ({ experiments: { cloudOnlyShare: s }, ...more }) as never;

test("D108 router version: the injected version is the snapshot's and the session line's; parseSettings keeps the package's", () => {
  const v = begin("s-9", { settings: share(0.5), routerVersion: "9.9.9" });
  assert.deepEqual(v.sessions().map((l) => l.routerVersion), ["9.9.9"]);
  assert.deepEqual(v.snapshots().map((e) => (e.data as { routerVersion: string }).routerVersion), ["9.9.9"]);
  assert.equal(v.h.router.arms.version(), "9.9.9");
  // without the option: the package's version, as before
  const d = begin("s-d", { settings: share(0.5) });
  assert.deepEqual(d.sessions().map((l) => l.routerVersion), [ROUTER_VERSION]);
  assert.deepEqual(d.snapshots().map((e) => (e.data as { routerVersion: string }).routerVersion), [ROUTER_VERSION]);
  assert.equal(d.h.router.arms.version(), ROUTER_VERSION);
  // a resume restores the snapshot's version, whatever the running router's
  assert.equal(begin("s-9", { settings: share(0.5) }, v.h.f.entries).h.router.arms.version(), "9.9.9");
  // no snapshot (a session without an id): no version
  const none = harness({ settings: share(0.5), routerVersion: "9.9.9" });
  none.f.fire("session_start", { reason: "startup" }, {});
  assert.equal(none.router.arms.version(), undefined);
  // the settings are parsed with the package's version: E12 (from 0.5.0) stays off in a 0.4.0 package whatever the dep says
  if (!atLeast(ROUTER_VERSION, "0.5.0")) {
    const e12 = begin("s-12", { settings: share(0.5, { experiments: { cloudOnlyShare: 0.5, factors: { E12: { enabled: true } } } }), routerVersion: "0.5.0" });
    assert.equal(e12.h.router.settings.experiments.factors.E12?.enabled, false);
  }
});

// ---- T5: the session start selects the design by the snapshot's router version (D99, D108), MEAS-1 v2, MEAS-2 narrowed ----
test("D108 e0Mode: off without a snapshot, an unparsable version, an ineligible session or share 0; else v1 before 0.5.0, v2 from it", () => {
  const BY_VERSION: [string | undefined, E0Mode][] = [
    [undefined, "off"], ["", "off"], ["x", "off"], ["0.4.0", "v1"], ["0.5.0", "v2"], ["0.5.0-rc1", "v2"], ["1.0.0", "v2"],
  ];
  for (const [v, want] of BY_VERSION) for (const eligible of [false, true]) for (const s of [0, 0.5])
    assert.equal(e0Mode(eligible, s, v), eligible && s > 0 ? want : "off", JSON.stringify([v, eligible, s]));
});

const V2 = "0.5.0";
const KEYS_V2 = ["v", "ts", "event", "taskId", "profile", "mainModel", "startSet", "cloudOnlyShare", "routerVersion"];
test("MEAS-1 v2: an E0 v2 session's line carries the share, no localMembers, no arms, no other new key", () => {
  const { sessions } = begin("s-v2", { settings: share(0.1), routerVersion: V2 });
  assert.deepEqual(sessions(), [{ v: 2, ts: "2026-10-02T12:00:00.000Z", event: "session", taskId: "s-v2", profile: "cloud-first",
    mainModel: "anthropic/claude-opus-5-5", startSet: false, cloudOnlyShare: 0.1, routerVersion: V2 }]);
  assert.deepEqual(Object.keys(sessions()[0]!).sort(), [...KEYS_V2].sort());
});

test("MEAS-1 v2 local-first start: the line carries the share too (a later switch to cloud-first draws within a known share)", () => {
  const { sessions } = begin("s-lf", { settings: share(0.1, { profile: "local-first", localFirst: { experimental: true } }), routerVersion: V2 });
  assert.deepEqual(sessions().map((l) => [l.profile, l.cloudOnlyShare, "localMembers" in l, l.arms]), [["local-first", 0.1, false, []]]);
});

test("MEAS-2 v1 and off: a 0.4.0 snapshot is v1 as today; an ineligible session or an unparsable version draws nothing", async () => {
  // v1: localMembers and the E0 arm on the line, the share while drawn
  const v1 = begin("s-main", { settings: share(0.1), routerVersion: "0.4.0" });
  assert.deepEqual(v1.sessions().map((l) => [l.localMembers, l.cloudOnlyShare, l.arms]), [["on", 0.1, ["E0=as-used"]]]);
  // off: no share, no localMembers, no arm; a share of 1 routes the card as used (a v1 cloud-only arm would keep it off the local member)
  for (const [name, o] of [["routing off", { settings: share(1, { routing: false }), routerVersion: V2 }],
    ["no cloud member", { settings: share(1, { models: { haiku: { model: "" }, sonnet: { model: "" }, opus: { model: "" } } }), routerVersion: V2 }],
    ["unparsable version", { settings: share(1), routerVersion: "" }]] as const) {
    const { h, sessions } = begin("s-off", o);
    assert.deepEqual(sessions().map((l) => ["cloudOnlyShare" in l, "localMembers" in l, "arms" in l]), [[false, false, false]], name);
    if (name !== "routing off") assert.equal(((await h.a.spawn({ name: "c1", task: card() })) as { model: string }).model, "llama/qwen3.8", name);
  }
});

test("MEAS-2 resume: a session started under 0.4.0 stays v1 when resumed under 0.5.0 (RND-5)", () => {
  for (let i = 0; i < 20; i++) {
    const id = `s-${i}`, first = begin(id, { settings: share(0.5), routerVersion: "0.4.0" });
    const again = begin(id, { settings: share(0.5), routerVersion: V2 }, first.h.f.entries);
    const strip = (l: Record<string, unknown>) => [l.profile, l.localMembers, l.cloudOnlyShare, l.arms];
    assert.deepEqual(again.sessions().map(strip), first.sessions().map(strip), id);
    assert.ok(first.sessions()[0]!.localMembers !== undefined, id);
    assert.equal(again.h.router.arms.version(), "0.4.0", id);
  }
});

// ---- LF20 review M6 (D104 amended): router main may be deployed before its 0.5.0 release, so the 0.5 default share is E0 v2's only.
// An unset share is filled when the session's snapshot is taken, by the design that snapshot runs: 0.1 for E0 v1 (a router before
// 0.5.0, as at 0.4.0), 0.5 for E0 v2. A share the owner set is kept in both. ----
test("D104 default by design: an unset share snapshots 0.1 under a router before 0.5.0 (E0 v1), 0.5 from 0.5.0 (E0 v2)", () => {
  const unset = parseSettings({}).settings.experiments, set = parseSettings({ experiments: { cloudOnlyShare: 0.3 } }).settings.experiments;
  for (const [v, want] of [["0.4.0", 0.1], ["0.5.0", 0.5]] as const) {
    const st = createArmStore(() => {});
    st.start("s-m6", [], unset, v);
    assert.equal(st.snapshot()?.cloudOnlyShare, want, `unset at ${v}`);
    const kept = createArmStore(() => {});
    kept.start("s-m6", [], set, v);
    assert.equal(kept.snapshot()?.cloudOnlyShare, 0.3, `set at ${v}`);
  }
  // through the shell: the settings leave the share unset (an `experiments` value that is no object keeps the defaults)
  const v1 = begin("s-m6-v1", { settings: { experiments: null } as never, routerVersion: "0.4.0" });
  assert.deepEqual(v1.sessions().map((l) => ["localMembers" in l, l.cloudOnlyShare]), [[true, 0.1]]);
  const v2s = begin("s-m6-v2", { settings: { experiments: null } as never, routerVersion: V2 });
  assert.deepEqual(v2s.sessions().map((l) => ["localMembers" in l, l.cloudOnlyShare]), [[false, 0.5]]);
});

// ---- T6a: a triggered spawn drawn cloud-only runs on the cloud table (MEAS-7); one drawn as-used runs as today (NR-1) ----
const LOCAL = Object.values(defaults().models).filter((m) => m.route === "local").map((m) => m.model);
const LOCAL_NAMES = Object.entries(defaults().models).filter(([, m]) => m.route === "local").map(([n]) => n);
const SKILLS = ["tdd-implementation-planner", "systematic-debugging", "code-reviewer"];
// the defaults place mechanical and implement cards on the local member, the other kinds on cloud members
const KINDS = ["mechanical", "implement", "mechanical", "implement", "scout", "lookup", "debug-design", "review", "plan"];
const T2S: T2[] = ["security", "concurrency", "repo-wide"];
/** `n` random root cards: kinds, T0 flags, triggers, importance and files vary, so the as-used plan lands on local and cloud members. */
const rootCards = (n: number, seed = 707): Card[] => {
  const rnd = seeded(seed);
  return Array.from({ length: n }, (_, i) => {
    const c = card({
      kind: KINDS[rnd(KINDS.length)], t0: Object.fromEntries(Object.keys(T0_ALL).map((k) => [k, rnd(16) > 0])) as Card["t0"],
      t2: rnd(4) ? [] : [T2S[rnd(T2S.length)]!], files: Array.from({ length: 1 + rnd(3) }, (_, j) => `src/f${i}-${j}.ts`),
    });
    if (!rnd(3)) c.importance = (["high", "critical"] as const)[rnd(2)];
    return c;
  });
};
type Begun = ReturnType<typeof begin>;
/** A v2 session at share `s` (more settings merged), its skills provided. */
const v2 = (id: string, s: number, more: Record<string, unknown> = {}, o: Parameters<typeof harness>[0] = {}) => {
  const b = begin(id, { settings: share(s, more), routerVersion: V2, ...o });
  provideSkills(b.h, SKILLS);
  return b;
};
/** Spawn `name` with `task` (and `extra` arguments), then the actor's spawn event: the policy's answer and the spawn line. */
async function place(b: Begun, name: string, task: Card, extra: Record<string, unknown> = {}) {
  const r = (await b.h.a.spawn({ name, task, ...extra })) as Record<string, unknown>;
  if (!("reject" in r)) b.h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
  return { r, line: b.h.lines().find((l) => l.event === "spawn" && l.taskId === name) };
}
const routeOf = (member: unknown) => defaults().models[String(member)]?.route;
/** An answer without its sessions' own skill directories (each harness writes its skills to a fresh one). */
const norm = (r: Record<string, unknown>) => JSON.parse(JSON.stringify(r).replace(/task-router-skills-[A-Za-z0-9]+/g, "skills"));

test("MEAS-7 a triggered spawn drawn cloud-only runs on a cloud member and fails over to cloud members only; planned stays local", async () => {
  const b = v2("s-c7", 1);
  let triggered = 0;
  for (const [i, c] of rootCards(200).entries()) {
    const { r, line } = await place(b, `c${i}`, c);
    b.h.clock.t += 61_000; // the slot's reservation ends; nothing is listed
    if (line?.triggered !== true) continue;
    triggered++;
    assert.ok(!("reject" in r), `c${i}: ${JSON.stringify(r)}`);
    assert.deepEqual([line.planned, line.localUp], ["qwen-local", true], `c${i}: the as-used plan's local member, up`);
    assert.notEqual(routeOf(line.workerMember), "local", `c${i}: ran on ${line.workerMember}`);
    assert.ok(!LOCAL.includes(String(r.model)), `c${i}: model ${r.model}`);
    const child = b.h.router.routing.children.get(`c${i}`)!;
    assert.deepEqual(child.failover.filter((m) => routeOf(m) === "local"), [], `c${i}: failover ${child.failover}`);
    assert.ok(child.failover.length > 0, `c${i}: a cloud leg`);
    assert.ok((line.reasons as string[]).some((x) => x.includes(`selection: ${line.workerMember}`)), `c${i}: ${line.reasons}`);
    assert.ok(!(line.reasons as string[]).some((x) => LOCAL_NAMES.some((n) => x.includes(n))), `c${i}: reasons name no local member: ${line.reasons}`);
  }
  assert.ok(triggered > 30, `the cards trigger (${triggered})`);
});

test("NR-1 as-used: at s = 0.5 a spawn drawn as-used, or not triggered, places and logs as the same card at s = 0 but for its arm", async () => {
  let asUsed = 0, untriggered = 0, cloudOnly = 0;
  for (const [i, c] of rootCards(100, 808).entries()) {
    for (const health of [200, 0]) { // the local server up, then down (planned local, not up: not triggered)
      const o = { health: { health, slots: 200 } }, half = v2("s-n1", 0.5, {}, o), x = half.h.router.arms.snapshot()!;
      // a task id whose chain unit (`s-n1:<id>`, a root) the snapshot draws as-used, and one it draws cloud-only
      const id = (p: string, want: E0bLevel) => { let k = 0; while (assign(x, "E0b", `s-n1:${p}${i}-${k}`) !== want) k++; return `${p}${i}-${k}`; };
      for (const name of [id("t", "as-used"), id("o", "cloud-only")]) {
        const drawn = assign(x, "E0b", `s-n1:${name}`);
        const at = drawn === "as-used" ? half : v2("s-n1", 0.5, {}, o);
        const got = await place(at, name, c), zero = await place(v2("s-n1", 0, {}, o), name, c);
        if (drawn === "cloud-only" && zero.line?.triggered === true) {
          if (routeOf(got.line?.workerMember) !== "local") cloudOnly++;
          continue;
        }
        assert.deepEqual(norm(got.r), norm(zero.r), `${name} (${drawn}, health ${health}): the same answer`);
        // the same line but for `arms` (MEAS-6: at s = 0 there is no arm; at 0.5 a triggered spawn drawn as-used carries its level)
        const { arms, ...rest } = got.line ?? {};
        assert.deepEqual(rest, zero.line ?? {}, `${name} (${drawn}, health ${health}): the same spawn line`);
        assert.deepEqual(arms, got.line?.triggered === true ? ["E0b=as-used"] : undefined, `${name}: its arm`);
        if (drawn === "as-used" && got.line?.triggered === true) asUsed++;
        if (drawn === "cloud-only" && got.line?.planned === "qwen-local") untriggered++;
      }
    }
  }
  assert.ok(asUsed > 15, `triggered spawns drawn as-used (${asUsed})`);
  assert.ok(untriggered > 15, `spawns drawn cloud-only, planned local and not triggered (${untriggered})`);
  assert.ok(cloudOnly > 15, `the share splits: triggered spawns drawn cloud-only ran on the cloud (${cloudOnly})`);
});

// ---- T6b: the arm on the spawn line (MEAS-6) ----
test("MEAS-6 a triggered spawn carries arms [E0b=<its unit's level>]; an untriggered one, or one outside a v2 session, carries none", async () => {
  const b = v2("s-m6", 0.5), x = b.h.router.arms.snapshot()!;
  const seen = { "as-used": 0, "cloud-only": 0 };
  for (let i = 0; i < 200; i++) {
    const { line } = await place(b, `m${i}`, card());
    b.h.clock.t += 61_000;
    assert.equal(line?.triggered, true, `m${i}`);
    const level = assign(x, "E0b", `s-m6:m${i}`) as E0bLevel;
    assert.deepEqual(line?.arms, [`E0b=${level}`], `m${i}`);
    seen[level]++;
  }
  assert.ok(seen["as-used"] > 70 && seen["cloud-only"] > 70, JSON.stringify(seen));
  // not triggered: planned on a cloud member, or the local member down
  const cloudCard = await place(b, "k1", card({ kind: "scout" }));
  assert.deepEqual([cloudCard.line?.triggered, "arms" in cloudCard.line!], [false, false]);
  b.h.health.health = 0;
  b.h.clock.t += 61_000;
  for (let i = 0; i < 20; i++) {
    const { line } = await place(b, `d${i}`, card());
    b.h.clock.t += 61_000;
    assert.deepEqual([line?.planned, line?.localUp, line?.triggered, "arms" in line!], ["qwen-local", false, false, false], `d${i}`);
  }
  // a v1 session (its arm is on its session line) and an off session (share 0): no arm on a spawn line
  for (const [name, o] of [["v1", { settings: share(0.5), routerVersion: "0.4.0" }], ["off", { settings: share(0), routerVersion: V2 }]] as const) {
    const s = begin(`s-${name}`, o);
    provideSkills(s.h, SKILLS);
    const { line } = await place(s, "m0", card());
    assert.deepEqual([line?.triggered, "arms" in line!], [true, false], name);
  }
});

// ---- T6c: a spawn refused after its E0b level applies leaves a `refuse` line in its arm (MEAS-11, D106) ----
const CAPPED = { models: { haiku: { dailyCap: 0 }, sonnet: { dailyCap: 0 }, opus: { dailyCap: 0 } } }; // no cloud member is up
const REFUSE_KEYS = ["v", "ts", "event", "taskId", "kind", "importance", "ability", "sessionId", "reason", "planned", "localUp", "triggered", "estTokens", "arms"];
const refuses = (b: Begun) => b.h.lines().filter((l) => l.event === "refuse");
const spawns = (b: Begun) => b.h.lines().filter((l) => l.event === "spawn");

test("MEAS-11 a triggered spawn refused after its level applies writes one refuse line in its arm, and no spawn line", async () => {
  // cloud-only (s = 1): the cloud plan's members are all capped, so the selection finds none up
  const off = v2("s-r1", 1, CAPPED);
  const r1 = await place(off, "r1", card());
  assert.ok("reject" in r1.r && /no member for this leg: no member up/.test(String(r1.r.reject)), JSON.stringify(r1.r));
  assert.deepEqual(spawns(off), []);
  assert.deepEqual(refuses(off), [{ v: 2, ts: "2026-10-02T12:00:00.000Z", event: "refuse", taskId: "r1", kind: "implement", importance: "normal",
    ability: "write", sessionId: "s-r1", reason: "no-member-up", planned: "qwen-local", localUp: true, triggered: true, estTokens: 278, arms: ["E0b=cloud-only"] }]);
  assert.deepEqual(Object.keys(refuses(off)[0]!).sort(), [...REFUSE_KEYS].sort());
  // as-used (s = 0.5, a unit drawn as-used): the local member is up but busy (its /slots says 503) and every cloud member capped: the
  // as-used selection waits out queueMaxSec and finds no member free
  const busy = { health: { health: 200, slots: 503 } };
  const half = v2("s-r2", 0.5, CAPPED, busy), x = half.h.router.arms.snapshot()!;
  let k = 0;
  while (assign(x, "E0b", `s-r2:u${k}`) !== "as-used") k++;
  const u = await place(half, `u${k}`, card());
  assert.ok("reject" in u.r && /no member free/.test(String(u.r.reject)), JSON.stringify(u.r));
  assert.deepEqual(spawns(half), []);
  assert.deepEqual(refuses(half).map((l) => [l.taskId, l.reason, l.triggered, l.localUp, l.arms]), [[`u${k}`, "no-member-free", true, true, ["E0b=as-used"]]]);
  // no applied level, no line: the same refusals at s = 0 (E0 off), and an untriggered spawn (the local member down) at s = 1
  for (const [name, b] of [["s = 0", v2("s-r3", 0, CAPPED, busy)], ["untriggered", v2("s-r4", 1, CAPPED, { health: { health: 0, slots: 200 } })]] as const) {
    const r = await place(b, "n1", card());
    assert.ok("reject" in r.r, name);
    assert.deepEqual([spawns(b), refuses(b)], [[], []], name);
  }
  // a v1 session (0.4.0) refuses as R3A left it: no line (lf-e0 › "MEAS-4 a triggered spawn refused at the selection writes no spawn line")
  const v1 = begin("s-r5", { settings: share(1, CAPPED), routerVersion: "0.4.0" });
  provideSkills(v1.h, SKILLS);
  assert.ok("reject" in (await place(v1, "n1", card())).r);
  assert.deepEqual([spawns(v1), refuses(v1)], [[], []]);
});

// ---- T6d: re-spawn lineage and stickiness (MEAS-12, D107) ----
const escalates = (b: Begun) => b.h.lines().filter((l) => l.event === "escalate");
const lineOf = (b: Begun, name: string) => b.h.lines().find((l) => l.event === "spawn" && l.taskId === name);
const QWEN = "llama/qwen3.8";

test("MEAS-12 a chain drawn cloud-only stays cloud-only: its retry escalates from the cloud member it ran on, also when not triggered", async () => {
  const b = v2("s-12", 1);
  const r1 = await place(b, "r1", card());
  assert.deepEqual([r1.line?.triggered, r1.line?.arms], [true, ["E0b=cloud-only"]]);
  const C = String(r1.line?.workerMember), n = r1.line?.workerLevel as number;
  assert.notEqual(routeOf(C), "local");
  b.h.clock.t += 61_000;
  // the retry escalates above the local member's level: planned on a cloud member, so it is not triggered; its chain keeps the arm
  const r2 = await place(b, "r2", card({ attemptOf: "r1" }));
  assert.ok(!("reject" in r2.r), JSON.stringify(r2.r));
  assert.equal(r2.line?.triggered, false);
  assert.deepEqual(r2.line?.arms, ["E0b=cloud-only"], "sticky: the chain's arm");
  assert.ok((r2.line?.workerLevel as number) >= n + 1, `level ${r2.line?.workerLevel} after ${n}`);
  assert.notEqual(routeOf(r2.line?.workerMember), "local");
  assert.deepEqual(b.h.router.routing.children.get("r2")!.failover.filter((m) => routeOf(m) === "local"), []);
  const [esc] = escalates(b);
  assert.deepEqual([esc?.taskId, esc?.from, esc?.fromModel, esc?.fromLevel], ["r2", routeOf(C), defaults().models[C]!.model, n], JSON.stringify(esc));
});

test("MEAS-12 a chain whose first triggered spawn is a re-spawn after an as-used attempt on L escalates from L", async () => {
  // a second local member one write level up: the re-spawn of a card that ran on qwen-local is planned on it (triggered)
  const big = { models: { "qwen-big": { model: "llama/qwen-big", tier: "qwen", route: "local", abilities: { write: 1, read: 1 }, efforts: ["xhigh"],
    contextWindow: 262144, cost: 0.5, order: 0, slots: 1, health: "http://localhost:11545" } } }; // cheaper than every cloud member
  const b = v2("s-12b", 1, big);
  // the root names the local model: chosen, so not triggered; it runs on L as used
  const r1 = await place(b, "r1", card(), { model: QWEN });
  assert.ok(!("reject" in r1.r), JSON.stringify(r1.r));
  assert.deepEqual([r1.line?.workerMember, r1.line?.triggered, "arms" in r1.line!], ["qwen-local", false, false]);
  b.h.clock.t += 61_000;
  const r2 = await place(b, "r2", card({ attemptOf: "r1" }));
  assert.ok(!("reject" in r2.r), JSON.stringify(r2.r));
  assert.deepEqual([r2.line?.planned, r2.line?.triggered, r2.line?.arms], ["qwen-big", true, ["E0b=cloud-only"]]);
  assert.notEqual(routeOf(r2.line?.workerMember), "local");
  const [esc] = escalates(b);
  assert.deepEqual([esc?.taskId, esc?.from, esc?.fromModel], ["r2", "local", QWEN], JSON.stringify(esc));
});

test("MEAS-12 a sticky re-spawn at a level only a local member reaches is refused with a refuse line (no-plan, cloud-only)", async () => {
  // the local member sits above every cloud member (lf-e0 › "MEAS-4 triggered: a card only a local member reaches"): a critical card has no
  // cloud plan
  const top = { models: { "qwen-local": { abilities: { write: 2, read: 3 } }, sonnet: { model: "" }, opus: { model: "" } } };
  const b = v2("s-12c", 1, top);
  const r1 = await place(b, "r1", card());
  assert.ok(!("reject" in r1.r), JSON.stringify(r1.r));
  assert.deepEqual([r1.line?.triggered, r1.line?.arms], [true, ["E0b=cloud-only"]]);
  b.h.clock.t += 61_000;
  const r2 = await place(b, "r2", card({ attemptOf: "r1", importance: "critical" }));
  assert.ok("reject" in r2.r && /E0b/.test(String(r2.r.reject)), JSON.stringify(r2.r));
  // the refused spawn has no cloud plan, so it is not triggered (review I1: `triggered` ⇒ a cloud plan), as at s = 0 (MEAS-9)
  assert.deepEqual(refuses(b).map((l) => [l.taskId, l.attemptOf, l.reason, l.planned, l.triggered, l.arms]),
    [["r2", "r1", "no-plan", "qwen-local", false, ["E0b=cloud-only"]]]);
  assert.equal(lineOf(b, "r2"), undefined);
  const z = v2("s-12c", 0, top);
  await place(z, "r1", card());
  z.h.clock.t += 61_000;
  const z2 = await place(z, "r2", card({ attemptOf: "r1", importance: "critical" }));
  const inv = (l: Record<string, unknown> | undefined) => [l?.planned, l?.localUp, l?.triggered];
  assert.deepEqual(inv(refuses(b)[0]), inv(z2.line), "the counterfactual of the refused spawn equals its s = 0 line's");
  // review M1: a card's skills are checked before the level applies, as on the other paths: an unknown skill is refused for itself,
  // arm-invariantly, and writes no refuse line, also when the sticky cloud plan would fail too
  b.h.clock.t += 61_000;
  const r3 = await place(b, "r3", card({ attemptOf: "r1", importance: "critical", skills: ["no-such-skill"] }));
  assert.ok("reject" in r3.r && /unknown skill "no-such-skill"/.test(String(r3.r.reject)), JSON.stringify(r3.r));
  assert.deepEqual(refuses(b).map((l) => l.taskId), ["r2"], "no refuse line for a skills refusal");
});

test("MEAS-12 a forced or explicit-model re-spawn of a sticky chain takes the chosen path (no arm); the chain stays sticky after it", async () => {
  const b = v2("s-12d", 1);
  const r1 = await place(b, "r1", card());
  assert.deepEqual(r1.line?.arms, ["E0b=cloud-only"]);
  b.h.clock.t += 61_000;
  const r2 = await place(b, "r2", card({ attemptOf: "r1" }), { model: "anthropic/claude-sonnet-5-5" });
  assert.deepEqual([r2.line?.workerMember, "arms" in r2.line!], ["sonnet", false]);
  b.h.clock.t += 61_000;
  await b.h.f.commands.get("force")!.handler("qwen-local next:1", b.c);
  const r3 = await place(b, "r3", card({ attemptOf: "r2" }));
  assert.deepEqual([r3.line?.forced, r3.line?.workerMember, "arms" in r3.line!], [true, "qwen-local", false]);
  b.h.clock.t += 61_000;
  const r4 = await place(b, "r4", card({ attemptOf: "r3" }));
  assert.deepEqual(r4.line?.arms, ["E0b=cloud-only"], "the chain r1 → r2 → r3 → r4 keeps its arm");
  assert.notEqual(routeOf(r4.line?.workerMember), "local");
});

// ---- MEAS-13 (D111): the force is read once before planning; only an unchosen spawn drawn cloud-only awaits its probe before the
// selection, and never reads the force again; after an await a spawn commits only its own key (`d.attempts`, `shadow`) ----
/** A health probe the test answers: each `/health` request waits until the test releases it (`go(i)`: the i-th request; `open()`:
 *  every pending one and every later one at once); `/slots` answers free at once. */
function heldProbe() {
  const held: (() => void)[] = [];
  let opened = false;
  const fetch = (url: string) => url.includes("/slots") || opened ? Promise.resolve({ status: 200 })
    : new Promise<{ status: number }>((res) => held.push(() => res({ status: 200 })));
  return { fetch, held, go: (i: number) => held[i]!(), open: () => { opened = true; held.forEach((g) => g()); } };
}
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const forceLines = (b: Begun) => b.h.lines().filter((l) => l.event === "force").map((l) => [l.action, l.source]);
/** A v2 session at share `s` whose health probes the test answers; `other/model` is a model the registry knows (a force off the table). */
const heldSession = (id: string, s: number) => {
  const p = heldProbe(), b = v2(id, s, {}, { extra: { fetch: p.fetch } });
  Object.assign(b.c, { modelRegistry: { find: (provider: string, mid: string) => ({ provider, id: mid }), getAvailable: () => [] } });
  return { b, p, force: (a: string) => b.h.f.commands.get("force")!.handler(a, b.c as never) };
};
const emitSpawn = (b: Begun, name: string) => b.h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
const ran = (b: Begun, name: string) => {
  emitSpawn(b, name);
  return lineOf(b, name)!;
};

test("MEAS-13 a: /force X next:1 and two triggered spawns at once (s = 1): exactly one runs forced; force lines set, used, expired", async () => {
  const { b, p, force } = heldSession("s-13a", 1);
  await force("other/model next:1");
  // the actor writes the child's spawn event when the policy answers (a forced child off the table is no member: nothing lists it)
  const go = async (name: string) => { const r = await b.h.a.spawn({ name, task: card() }); emitSpawn(b, name); return r; };
  const both = Promise.all([go("c1"), go("c2")]);
  await settle();
  assert.ok(p.held.length > 0, "the probe is held: a spawn awaits it");
  p.open();
  const [r1, r2] = (await both) as { model: string }[];
  assert.deepEqual([r1!.model, LOCAL.includes(r2!.model) || r2!.model === "other/model"], ["other/model", false], `${r1!.model}, ${r2!.model}`);
  // (c1's entry, a forced child off the table, is swept by c2's selection as a ghost: the harness lists no child; its answer shows it)
  const l2 = lineOf(b, "c2")!;
  assert.deepEqual([l2.forced, l2.arms, l2.triggered], [undefined, ["E0b=cloud-only"], true]);
  assert.deepEqual(forceLines(b), [["set", "command"], ["used", "command"], ["expired", "command"]]);
});

test("MEAS-13 b: a force set while a spawn drawn cloud-only awaits its probe: that spawn runs unforced in its arm, the next one forced", async () => {
  const { b, p, force } = heldSession("s-13b", 1);
  const a = b.h.a.spawn({ name: "a", task: card() });
  await settle();
  assert.equal(p.held.length, 1, "a awaits its probe");
  await force("other/model next:1");
  p.open();
  const ra = (await a) as { model: string };
  assert.ok(!LOCAL.includes(ra.model) && ra.model !== "other/model", ra.model);
  const la = ran(b, "a");
  assert.deepEqual([la.forced, la.arms, la.triggered], [undefined, ["E0b=cloud-only"], true]);
  const rb = (await b.h.a.spawn({ name: "b", task: card() })) as { model: string };
  assert.equal(rb.model, "other/model");
  assert.deepEqual([ran(b, "b").forced, forceLines(b)], [true, [["set", "command"], ["used", "command"], ["expired", "command"]]]);
});

test("MEAS-13 c: two parallel spawns, one drawn cloud-only (awaiting its probe), one as-used: both keep their entries in d.attempts and shadow", async () => {
  for (const first of ["cloud-only", "as-used"] as const) {
    for (const order of [[0, 1], [1, 0]]) {
      const tag = `${first} first, released ${order}`;
      const { b, p } = heldSession("s-13c", 0.5);
      const x = b.h.router.arms.snapshot()!;
      const id = (want: E0bLevel) => { let k = 0; while (assign(x, "E0b", `s-13c:${want[0]}${k}`) !== want) k++; return `${want[0]}${k}`; };
      const names = first === "cloud-only" ? [id("cloud-only"), id("as-used")] : [id("as-used"), id("cloud-only")];
      const one = b.h.a.spawn({ name: names[0]!, task: card() });
      await settle();
      b.h.clock.t += 31_000; // a fresh probe for the second spawn (the cache holds 30 s)
      const two = b.h.a.spawn({ name: names[1]!, task: card() });
      await settle();
      assert.equal(p.held.length, 2, `${tag}: both spawns await a probe`);
      for (const i of order) { p.go(i); await settle(); }
      const rs = (await Promise.all([one, two])) as Record<string, unknown>[];
      assert.ok(rs.every((r) => !("reject" in r)), `${tag}: ${JSON.stringify(rs)}`);
      const { attempts, shadow } = b.h.router.routing;
      assert.deepEqual(names.map((n) => attempts.has(n)), [true, true], `${tag}: d.attempts`);
      assert.deepEqual(names.map((n) => shadow.has(n)), [true, true], `${tag}: shadow`);
    }
  }
});

// ---- MEAS-10 (D96, D102): exclusions; an explicit local model in a v2 session runs (owner Q6); a switch to cloud-first draws ----
/** Whether a line carries an E0b arm (a local-first session's line carries its own factors' `arms`, possibly empty). */
const e0b = (l: Record<string, any> | undefined) => ((l?.arms ?? []) as string[]).some((a) => a.startsWith("E0b="));
test("MEAS-10 exclusions: force, ticket, explicit model, routing off, a local-first spawn, an ineligible session carry no arm", async () => {
  const cf = (l: Record<string, any> | undefined) => [l?.triggered, e0b(l), l?.workerMember];
  // forced onto and off the local member (s = 1, local up: the card triggers when unchosen)
  for (const [to, member] of [["qwen-local", "qwen-local"], ["sonnet", "sonnet"]]) {
    const b = v2(`s-10f-${to}`, 1);
    await b.h.f.commands.get("force")!.handler(`${to} next:1`, b.c);
    const { r, line } = await place(b, "f1", card());
    assert.ok(!("reject" in r), JSON.stringify(r));
    assert.deepEqual([line?.forced, ...cf(line)], [true, false, false, member], `forced onto ${to}`);
    assert.deepEqual(cf((await place(b, "f2", card())).line), [true, true, "haiku"], "the next spawn is unchosen again: drawn");
  }
  // an explicit local model: runs on its member, never refused (D96, owner Q6); an explicit cloud model: runs there
  for (const [model, member] of [[QWEN, "qwen-local"], ["anthropic/claude-sonnet-5-5", "sonnet"]]) {
    const b = v2(`s-10e-${member}`, 1);
    const { r, line } = await place(b, "e1", card(), { model });
    assert.ok(!("reject" in r), `${model}: ${JSON.stringify(r)}`);
    assert.deepEqual(cf(line), [false, false, member], `explicit ${model}`);
  }
  // the router's own child (a ticket): no counterfactual, no arm
  {
    const b = v2("s-10t", 1), s = b.h.router.settings;
    const id = b.h.router.tickets.issue({ role: "merge", reviewId: "rv-0000abcd", member: "opus", model: s.models.opus!.model, effort: "high", cwd: "/wt",
      tools: s.overseer.tools, childTools: [], toolGuard: () => undefined });
    const { r } = await place(b, "ovs-merge-1", { ticket: id } as never);
    assert.ok(!("reject" in r), JSON.stringify(r));
    const line = b.h.lines().find((l) => l.event === "spawn" && l.taskId === "ovs-merge-1");
    assert.equal(line?.ticket, "merge", "the ticket line");
    assert.deepEqual(["planned", "localUp", "triggered", "arms"].filter((k) => line && k in line), [], JSON.stringify(line));
  }
  // routing off: the unrouted line has none of them
  {
    const b = v2("s-10r", 1, { routing: false });
    b.h.a.agents.push({ name: "u1", parent: "main", sessionId: "s-u1", model: "anthropic/claude-sonnet-5-5", thinkingLevel: "medium", state: "idle" } as never);
    await place(b, "u1", card());
    const line = b.h.lines().find((l) => l.event === "spawn" && l.taskId === "u1");
    assert.ok(line, "an unrouted line");
    assert.deepEqual(["planned", "localUp", "triggered", "arms"].filter((k) => k in line!), []);
  }
  // after /profile local-first: a local-first spawn (out of E0b's scope, D102) draws nothing, triggered or not
  {
    const b = v2("s-10l", 1, { localFirst: { experimental: true } });
    await b.h.f.commands.get("profile")!.handler("local-first", b.c);
    const { line } = await place(b, "l1", card());
    assert.deepEqual(cf(line), [true, false, "qwen-local"], "local-first: as used, no arm");
  }
  // an ineligible session (no enabled cloud member): no E0 at all
  {
    const blank = { models: { haiku: { model: "" }, sonnet: { model: "" }, opus: { model: "" } } };
    const b = v2("s-10i", 1, blank);
    assert.equal(b.sessions()[0]?.cloudOnlyShare, undefined, "an ineligible session's line carries no share");
    const { line } = await place(b, "i1", card());
    assert.deepEqual(cf(line), [false, false, "qwen-local"], "ineligible: no cloud plan, no arm");
  }
});

test("MEAS-10 a v2 session started local-first, switched to cloud-first, draws E0b at its triggered spawns (D102, I4)", async () => {
  const b = v2("s-10s", 1, { profile: "local-first", localFirst: { experimental: true } });
  assert.deepEqual(b.sessions().map((l) => [l.profile, l.cloudOnlyShare]), [["local-first", 1]]);
  const before = await place(b, "a1", card());
  assert.equal(e0b(before.line), false, "local-first: no E0b arm");
  await b.h.f.commands.get("profile")!.handler("cloud-first", b.c);
  b.h.clock.t += 61_000;
  const after = await place(b, "a2", card());
  assert.deepEqual([after.line?.triggered, after.line?.arms], [true, ["E0b=cloud-only"]]);
  assert.notEqual(routeOf(after.line?.workerMember), "local");
});

// ---- MEAS-8 through the policy (D94, D109): a chain keeps its root's draw, across a reload too (the chain store) ----
/** A ladder of local members, one per write level and each cheaper than the cloud members there: every attempt of a chain is planned
 *  on a local member, so each of its spawns is triggered while the servers are up. */
const LADDER = { models: Object.fromEntries([["qwen-big", 1, 0.5], ["qwen-huge", 2, 0.6]].map(([n, w, cost]) => [n, { model: `llama/${n}`, tier: "qwen",
  route: "local", abilities: { write: w, read: w }, efforts: ["xhigh"], contextWindow: 262144, cost, order: 0, slots: 1, health: `http://localhost:1155${w}` }])) };
const levelOf = (l: Record<string, any> | undefined) => ((l?.arms ?? []) as string[]).find((a) => a.startsWith("E0b="))?.slice(4);
const chainOf = (b: Begun, taskId: string) => b.h.f.entries.filter((e) => e.type === CHAIN_TYPE && (e.data as { taskId: string }).taskId === taskId)
  .map((e) => (e.data as { root: string }).root);

test("MEAS-8 a chain root → retry → escalation keeps the root's level at every drawn spawn; the unit is mainSid:root", async () => {
  const b = v2("s-8", 0.5, LADDER), x = b.h.router.arms.snapshot()!;
  const seen = { "as-used": 0, "cloud-only": 0 };
  for (let i = 0; i < 30; i++) {
    const want = assign(x, "E0b", `s-8:r${i}`) as E0bLevel;
    const names = [`r${i}`, `r${i}-retry`, `r${i}-esc`];
    for (const [j, name] of names.entries()) {
      const { r, line } = await place(b, name, card(j ? { attemptOf: names[j - 1] } : {}));
      b.h.clock.t += 61_000;
      assert.ok(!("reject" in r), `${name}: ${JSON.stringify(r)}`);
      assert.equal(levelOf(line), want, `${name}: the root's level (${line?.planned}, triggered ${line?.triggered})`);
      assert.deepEqual(chainOf(b, name), [`r${i}`], `${name}: its chain entry's root`);
    }
    seen[want]++;
  }
  assert.ok(seen["as-used"] > 5 && seen["cloud-only"] > 5, JSON.stringify(seen));
});

test("MEAS-8 reload: after a reload or a resume between attempts the chain store gives the re-spawn its root's unit and level", async () => {
  const seen = { "as-used": 0, "cloud-only": 0 };
  for (let k = 0; k < 16; k++) {
    const reason = k % 2 ? "resume" : "reload";
    const id = `s-8r-${k}`, first = v2(id, 0.5, LADDER), want = assign(first.h.router.arms.snapshot()!, "E0b", `${id}:a`) as E0bLevel;
    await place(first, "a", card());
    first.h.clock.t += 61_000;
    await place(first, "b", card({ attemptOf: "a" }));
    // a reload or a resume: a new process over the same branch (snapshot, chain entries); its attempt state starts empty (RG6)
    const again = begin(id, { settings: share(0.5, LADDER), routerVersion: V2 }, first.h.f.entries, reason);
    provideSkills(again.h, SKILLS);
    again.h.clock.t = first.h.clock.t + 61_000;
    const { r, line } = await place(again, "c", card({ attemptOf: "b" }));
    assert.ok(!("reject" in r), `${id} (${reason}): ${JSON.stringify(r)}`);
    assert.deepEqual(chainOf(again, "c"), ["a"], `${id}: c's root`);
    if (want === "cloud-only") assert.equal(levelOf(line), "cloud-only", `${id}: a chain drawn cloud-only stays cloud-only`);
    else if (levelOf(line) !== undefined) assert.equal(levelOf(line), want, `${id}: the root's level`);
    seen[want]++;
  }
  assert.ok(seen["as-used"] > 2 && seen["cloud-only"] > 2, JSON.stringify(seen));
});

// ---- D103: `estTokens`, the card files' estimate (verifyT0's `tokens`, rounded), a pre-treatment covariate only the router knows ----
test("D103 estTokens: every routed spawn line and every refuse line carry round(the files' estimate); unrouted and ticket lines none", async () => {
  // the harness's files: every path under /work/src exists, 1000 bytes each
  const fs = { exists: (p: string) => p.startsWith("/work/src/"), size: () => 1000, isDir: (p: string) => p === "/work" || p.startsWith("/work/src") };
  const est = (b: Begun, c: Card) => Math.round(verifyT0(c, "/work", fs, b.h.router.settings).tokens ?? 0);
  for (const s of [0, 0.5, 1]) {
    const b = v2(`s-est-${s}`, s);
    const seen = new Set<number>();
    for (const [i, c] of rootCards(40, 909).entries()) {
      const { r, line } = await place(b, `e${i}`, c);
      b.h.clock.t += 61_000;
      assert.ok(!("reject" in r), JSON.stringify(r));
      assert.equal(line?.estTokens, est(b, c), `s ${s}, e${i}`);
      seen.add(line!.estTokens as number);
    }
    assert.ok(seen.size > 1, `the estimate varies with the files (${[...seen]})`);
  }
  // a refuse line (cloud-only, every cloud member capped)
  const off = v2("s-est-r", 1, CAPPED), many = card({ files: ["src/a.ts", "src/b.ts", "src/c.ts"] });
  await place(off, "r1", many);
  assert.deepEqual(refuses(off).map((l) => l.estTokens), [est(off, many)]);
  // routing off and the router's own child: no estimate
  const un = v2("s-est-u", 1, { routing: false });
  un.h.a.agents.push({ name: "u1", parent: "main", sessionId: "s-u1", model: "anthropic/claude-sonnet-5-5", thinkingLevel: "medium", state: "idle" } as never);
  await place(un, "u1", card());
  const tk = v2("s-est-t", 1), ts = tk.h.router.settings;
  const id = tk.h.router.tickets.issue({ role: "merge", reviewId: "rv-0000abcd", member: "opus", model: ts.models.opus!.model, effort: "high", cwd: "/wt",
    tools: ts.overseer.tools, childTools: [], toolGuard: () => undefined });
  await place(tk, "ovs-merge-1", { ticket: id } as never);
  const lines = [...un.h.lines(), ...tk.h.lines()].filter((l) => l.event === "spawn");
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.filter((l) => "estTokens" in l), []);
});

// ---- MEAS-9: the counterfactual is arm-invariant; an untriggered spawn's whole line is (P1), outside a cloud-only chain. Roots and
// their direct retries (every third card re-spawns the one before, review M5): a retry of a chain drawn cloud-only is sticky at s = 1
// (its line, or its refuse line, carries E0b=cloud-only) and keeps the counterfactual of s = 0 (review I1). Deeper chains are not
// covered: path S's cloud lineage escalates from the member that ran (D107 a), the as-used arm's from its own dry cloud plan. ----
test("MEAS-9 arm-invariance: planned, localUp, triggered, estTokens, kind, importance, ability equal at s = 0 and 1; untriggered lines equal", async () => {
  const INV = ["planned", "localUp", "triggered", "estTokens", "kind", "importance", "ability"];
  const pick = (l: Record<string, any> | undefined) => Object.fromEntries(INV.filter((k) => l && k in l).map((k) => [k, l![k]]));
  const cards = rootCards(300, 1009).map((c, i) => (i % 3 === 2 ? card({ ...c, attemptOf: `p${i - 1}` }) : c));
  const HEALTH = { up: [200, {}], down: [0, {}], capped: [200, { models: { "qwen-local": { dailyCap: 0 } } }] } as const;
  let triggered = 0, compared = 0, rejected = 0, sticky = 0;
  for (const [state, [health, more]] of Object.entries(HEALTH)) {
    for (const chosen of ["none", "force", "explicit"] as const) {
      const run = async (s: number) => {
        const b = v2(`s-9-${state}-${chosen}`, s, more, { health: { health, slots: 200 } });
        if (chosen === "force") await b.h.f.commands.get("force")!.handler("sonnet session", b.c);
        const lines: { r: Record<string, unknown>; line?: Record<string, any> }[] = [];
        for (const [i, c] of cards.entries()) {
          const extra = chosen === "explicit" ? { model: i % 2 ? QWEN : "anthropic/claude-sonnet-5-5" } : {};
          const p = await place(b, `p${i}`, c, extra);
          lines.push({ r: p.r, line: p.line ?? refuses(b).find((l) => l.taskId === `p${i}`) });
          b.h.clock.t += 61_000;
        }
        return lines;
      };
      const [zero, one] = [await run(0), await run(1)];
      const cloud = new Set<number>(); // the s = 1 chains drawn cloud-only
      for (const [i, { r: r0, line: l0 }] of zero.entries()) {
        const { r: r1, line: l1 } = one[i]!, tag = `${state}/${chosen}/p${i}`;
        const retryOfCloud = cards[i]!.attemptOf !== undefined && cloud.has(i - 1);
        if ("reject" in r0 && !l1) { assert.deepEqual(r1, r0, `${tag}: refused alike (the explicit model's own check)`); rejected++; continue; }
        assert.ok(l0 && l1, `${tag}: both logged`);
        assert.deepEqual(pick(l1), pick(l0), `${tag}: the counterfactual`);
        assert.equal(levelOf(l0), undefined, `${tag}: no arm at s = 0`);
        if (levelOf(l1) === "cloud-only") cloud.add(i);
        if (retryOfCloud && chosen === "none") { assert.equal(levelOf(l1), "cloud-only", `${tag}: sticky`); sticky++; continue; }
        if (l0.triggered === true) {
          // the drawn-on value is the logged one (MEAS-5): a triggered spawn at s = 1 carries its unit's level, cloud-only
          assert.equal(levelOf(l1), "cloud-only", `${tag}: the triggered spawn's arm`);
          triggered++; continue;
        }
        if (retryOfCloud) continue; // a chosen retry of a cloud-only chain: its chain ran elsewhere
        const { arms: _a, ...rest1 } = l1!, { arms: _b, ...rest0 } = l0;
        assert.deepEqual(rest1, rest0, `${tag}: an untriggered line`);
        assert.equal(levelOf(l1), undefined, `${tag}: no arm`);
        compared++;
      }
    }
  }
  // (an explicit model below the card's level is refused in both arms alike: about half of the explicit spawns)
  assert.ok(triggered > 40 && sticky > 10 && compared > 1200, `triggered ${triggered}, sticky ${sticky}, compared ${compared}, rejected ${rejected}`);
});

// LF20 review I2 (D97): with randomized legs (`randomize` on), the cloud-only arm's plans replay the as-used plan's draws, so the
// router's random stream and every line outside a cloud-only chain are the same at s = 0 and s = 1 (re-spawns included). The
// reviewer's case: seen red against a fresh-rng plant (the run plan drawing from `base.rng` instead of replaying).
test("MEAS-9 randomized legs: the router's rng stream and untriggered lines are arm-invariant (D97)", async () => {
  const cards = rootCards(300, 4242);
  const run = async (s: number) => {
    const r = seeded(99); let calls = 0;
    const rng = () => { calls++; return r(1_000_000) / 1_000_000; };
    const b = v2("s-rz", s, { randomize: { enabled: true, share: 0.5 } }, { extra: { rng } });
    const lines: (Record<string, any> | undefined)[] = [];
    for (const [i, c] of cards.entries()) {
      const t = i % 5 === 4 ? card({ ...c, attemptOf: `p${i - 1}` }) : c; // every fifth a re-spawn
      lines.push((await place(b, `p${i}`, t)).line);
      b.h.clock.t += 61_000;
    }
    return { lines, calls };
  };
  const [z, o] = [await run(0), await run(1)];
  assert.equal(o.calls, z.calls, "the router's rng stream");
  let cmp = 0, trig = 0; const cloud = new Set<number>();
  for (let i = 0; i < cards.length; i++) {
    const a = z.lines[i], b = o.lines[i]; if (!a || !b) continue;
    if (b.arms?.includes("E0b=cloud-only")) { trig++; cloud.add(i); continue; }
    if (i % 5 === 4 && cloud.has(i - 1)) continue; // a cloud-only ancestor
    const { arms: _x, ...ra } = a, { arms: _y, ...rb } = b;
    assert.deepEqual(rb, ra, `p${i}`); cmp++;
  }
  assert.ok(trig > 20 && cmp > 150, `${trig} ${cmp}`);
});

// r081 item 7 (MEAS-9, deeper chains): a spawn made by a child (a grandchild of the session: the child's own card, no `attemptOf`) is
// pinned as it behaves now. Spec MEAS-9 covers roots and their direct retries; a child's spawn is a root of its own chain
// (`mainSid:name`), so the same invariance holds for it: the counterfactual fields equal at s = 0 and 1, a triggered one carries
// E0b=cloud-only at s = 1 and none at s = 0, an untriggered one has its whole line equal. Its `parent` is the child's name.
test("MEAS-9 child spawns: a spawn made by a child is a chain root of its own, arm-invariant like a root's", async () => {
  const INV = ["planned", "localUp", "triggered", "estTokens", "kind", "importance", "ability"];
  const pick = (l: Record<string, any> | undefined) => Object.fromEntries(INV.filter((k) => l && k in l).map((k) => [k, l![k]]));
  const cards = rootCards(120, 3131);
  const run = async (s: number) => {
    const b = v2("s-9c", s, {}, { health: { health: 200, slots: 200 } });
    const out: { r: Record<string, unknown>; line?: Record<string, any> }[] = [], t0 = b.h.clock.t;
    for (const [i, c] of cards.entries()) {
      b.h.clock.t = t0 + i * 122_000; // the same clock in both runs: a wait of one arm's member must not shift the other's lines
      const kid = await place(b, `k${i}`, card());
      assert.ok(!("reject" in kid.r), JSON.stringify(kid.r));
      // the child k<i> is the caller: its name, its session and the policy meta its own spawn carried
      const r = (await b.h.a.spawn({ name: `g${i}`, task: c } as never, { name: `k${i}`, sessionId: `s-k${i}`, policyMeta: (kid.r as { meta?: unknown }).meta })) as unknown as Record<string, unknown>;
      if (!("reject" in r)) b.h.a.emit({ type: "spawn", name: `g${i}`, by: `k${i}`, parent: `k${i}`, childSessionId: `s-g${i}`, ts: 1 });
      if (!("reject" in r)) assert.equal(b.h.router.routing.children.get(`g${i}`)?.parent, `k${i}`, `g${i}: a child's spawn`);
      out.push({ r, line: b.h.lines().find((l) => l.event === "spawn" && l.taskId === `g${i}`) });
    }
    return out;
  };
  const [zero, one] = [await run(0), await run(1)];
  let triggered = 0, compared = 0;
  for (const [i, { line: l0 }] of zero.entries()) {
    const l1 = one[i]!.line, tag = `g${i}`;
    assert.ok(l0 && l1, `${tag}: both logged`);

    assert.deepEqual(pick(l1), pick(l0), `${tag}: the counterfactual`);
    assert.equal(levelOf(l0), undefined, `${tag}: no arm at s = 0`);
    if (l0.triggered === true) { assert.equal(levelOf(l1), "cloud-only", `${tag}: the triggered spawn's arm`); triggered++; continue; }
    const { arms: _a, ...rest1 } = l1, { arms: _b, ...rest0 } = l0;
    assert.deepEqual(rest1, rest0, `${tag}: an untriggered line`);
    assert.equal(levelOf(l1), undefined, `${tag}: no arm`);
    compared++;
  }
  assert.ok(triggered > 5 && compared > 30, `triggered ${triggered}, compared ${compared}`);
});
