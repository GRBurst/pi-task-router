// Local-first plan LF1.T4 (spec §2.1): the `experiments` settings. E0 runs from the first release (D64). An unset share has no
// code default: the session's snapshot fills it by its design, 0.5 for E0 v2, 0.1 for v1 (D104 as amended by the LF20 review M6,
// `lf-e0v2` "D104 default by design"); so the parsed default and a bad share leave the key unset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BUILTIN_PROFILES, parseSettings } from "../core/settings.ts";
import { createRoutingProfile, profileFor } from "../core/profile.ts";

test("experiments keys", () => {
  const set = parseSettings({ experiments: { seed: "s", cloudOnlyShare: 0.2 } });
  assert.deepEqual(set.problems, []);
  assert.deepEqual(set.settings.experiments, { seed: "s", cloudOnlyShare: 0.2, factors: {} });
  assert.deepEqual(parseSettings({}).settings.experiments, { seed: "task-router", factors: {} }); // D104, review M6: unset
  for (const bad of [2, -0.1, "0.5"]) {
    const r = parseSettings({ experiments: { cloudOnlyShare: bad } });
    assert.equal("cloudOnlyShare" in r.settings.experiments, false, String(bad));
    assert.equal(r.problems.length, 1, JSON.stringify(r.problems));
  }
  // a value of the wrong type is a problem, never a crash at session_start (review LF1 m)
  const DEFAULT = { seed: "task-router", factors: {} };
  for (const bad of [null, 5, "x", [], true]) {
    const r = parseSettings({ experiments: bad });
    assert.deepEqual(r.settings.experiments, DEFAULT, String(bad));
    assert.equal(r.problems.length, 1, JSON.stringify([bad, r.problems]));
    assert.ok(r.problems[0]!.startsWith("experiments: must be an object"), r.problems[0]);
  }
  for (const [k, bad] of [["seed", 5], ["seed", null], ["factors", null], ["factors", 5]] as const) {
    const r = parseSettings({ experiments: { [k]: bad } });
    assert.deepEqual(r.settings.experiments, DEFAULT, `${k} ${bad}`);
    assert.equal(r.problems.length, 1, JSON.stringify([k, bad, r.problems]));
    assert.ok(r.problems[0]!.startsWith(`experiments.${k}: `), r.problems[0]);
  }
  const off = parseSettings({ experiments: { cloudOnlyShare: 0 } });
  assert.deepEqual([off.settings.experiments.cloudOnlyShare, off.problems], [0, []]);
});

// LF2.T4 (spec §2.1, §2.8): `experiments.factors.<id>` = {enabled?, weights?}, checked against the registry; a factor is
// available from its `from` release (the router's version is a parameter, so the cases survive releases).
test("factor keys", () => {
  const ok = parseSettings({ experiments: { factors: { E2: { enabled: true, weights: [1, 1, 1] }, E3: { weights: [0, 1] } } } }, "0.4.0");
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.settings.experiments.factors, { E2: { enabled: true, weights: [1, 1, 1] }, E3: { weights: [0, 1] } });
  const one = (factors: unknown, version = "0.8.0") => {
    const r = parseSettings({ experiments: { factors } }, version);
    assert.equal(r.problems.length, 1, `${JSON.stringify(factors)}: ${JSON.stringify(r.problems)}`);
    assert.ok(r.problems[0]!.startsWith("experiments.factors"), r.problems[0]);
    return r;
  };
  assert.deepEqual(one({ E1: { enabled: true } }).settings.experiments.factors, {}, "an unknown id is dropped");
  assert.deepEqual(one({ E2: { enabled: true, weights: [1, 1] } }).settings.experiments.factors, { E2: { enabled: true } }, "a wrong weight count");
  assert.deepEqual(one({ E2: { enabled: true, weights: [1, -1, 1] } }).settings.experiments.factors, { E2: { enabled: true } }, "a negative weight");
  assert.deepEqual(one({ E2: { weights: [0, 0, 0] } }).settings.experiments.factors, { E2: {} }, "no positive weight");
  assert.deepEqual(one({ E2: { enabled: "yes" } }).settings.experiments.factors, { E2: {} }, "enabled not a boolean");
  assert.deepEqual(one({ E2: true }).settings.experiments.factors, {}, "not an object");
  assert.deepEqual(one({ E2: { enabled: true, weight: [1, 0, 0] } }).settings.experiments.factors, { E2: { enabled: true } }, "an unknown key");
  assert.deepEqual(one({ E0: { enabled: true } }).settings.experiments.factors, {}, "E0 runs by cloudOnlyShare");
  // E0 v2 (D99): E0b runs by the share too
  const e0b = one({ E0b: { enabled: true, weights: [1, 1] } });
  assert.deepEqual([e0b.settings.experiments.factors, e0b.problems], [{}, ["experiments.factors.E0b: E0b runs while experiments.cloudOnlyShare is above 0; ignored"]]);
  assert.deepEqual(one([]).settings.experiments.factors, {}, "factors not an object");
  // before its release a factor stays disabled, with the problem the spec names
  const early = one({ E2: { enabled: true, weights: [1, 1, 1] } }, "0.3.0");
  assert.equal(early.problems[0], "experiments.factors.E2 is available from 0.4.0");
  assert.deepEqual(early.settings.experiments.factors, { E2: { enabled: false, weights: [1, 1, 1] } });
  assert.deepEqual(parseSettings({ experiments: { factors: { E2: { enabled: true } } } }, "0.10.0").problems, [], "a numeric compare");
  assert.deepEqual(parseSettings({ experiments: { factors: { E2: { enabled: false } } } }, "0.3.0").problems, [], "disabled is always fine");
});

// LF2 review minor 1: a key that names an Object.prototype member is no factor id: a problem, never a throw, and the
// file's other settings stay (the whole file is not dropped to defaults).
test("factor ids are own keys", () => {
  for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const raw = JSON.parse(`{"experiments":{"seed":"s","factors":{"${id}":{"weights":[1]},"E2":{"enabled":true}}}}`);
    let r: ReturnType<typeof parseSettings> | undefined;
    assert.doesNotThrow(() => { r = parseSettings(raw, "0.8.0"); }, id);
    assert.deepEqual(r!.problems, [`experiments.factors.${id}: unknown factor; ignored`], id);
    assert.deepEqual(r!.settings.experiments, { seed: "s", factors: { E2: { enabled: true } } }, id);
  }
});

// LF3.T2 (spec §2.1, PRO-1, D82): the routing profile `profile` beside the card-kind `profiles`; `profile` wins over the
// legacy `mode` when both are set. An invalid value is a problem and the key is dropped (the effective profile then follows
// `mode`, cloud-first by default). LF19.T1 (local mode retired, D59; superseded by RET-1 a): `mode` alone is read as `profile`
// with the deprecation problem ("RET-1" below).
const OPEN = "0.5.0", PREVIEW = "0.4.0"; // the router's version is a parameter, so the cases survive releases
const XP = { localFirst: { experimental: true } };
test("PRO-1", () => {
  const p = (raw: Record<string, unknown>, version = OPEN) => {
    const r = parseSettings(raw, version);
    return { profile: r.settings.profile, mode: r.settings.mode, problems: r.problems };
  };
  assert.deepEqual(p({}), { profile: undefined, mode: "default", problems: [] }, "no profile: cloud-first by default");
  assert.deepEqual(p({ profile: "cloud-first" }), { profile: "cloud-first", mode: "default", problems: [] });
  assert.deepEqual(p({ profile: "local-first", ...XP }, PREVIEW), { profile: "local-first", mode: "default", problems: [] });
  assert.deepEqual(p({ profile: "local-first" }), { profile: "local-first", mode: "default", problems: [] }, "from 0.5.0 no gate");
  for (const bad of ["local", "", 1, true, null, []]) {
    const r = p({ profile: bad }, PREVIEW);
    assert.deepEqual([r.profile, r.mode], [undefined, "default"], JSON.stringify(bad));
    assert.deepEqual(r.problems, ['profile: must be "cloud-first" or "local-first"; default kept'], JSON.stringify(bad));
  }
  // a card-kind profile in the wrong key
  assert.deepEqual(p({ profile: { tools: "all" } }), { profile: undefined, mode: "default",
    problems: ["profile takes cloud-first | local-first; card-kind profiles go under profiles.<kind>"] });
  // both set: profile wins (LF19.T1: and `mode` is reported deprecated)
  const DEPRECATED = "mode is deprecated; use profile";
  assert.deepEqual(p({ profile: "cloud-first", mode: "local" }), { profile: "cloud-first", mode: "default", problems: [DEPRECATED] });
  assert.deepEqual(p({ profile: "local-first", mode: "local" }), { profile: "local-first", mode: "default", problems: [DEPRECATED] });
  assert.deepEqual(p({ mode: "local", profile: 5 }, PREVIEW).profile, "local-first", "an invalid profile: mode decides");
});

// LF19.T1 (spec RET-1 a, §2.1 `mode`, D59): after the retirement `mode` is read as `profile` ("local" → local-first, "default" →
// the default, cloud-first) with the problem "mode is deprecated; use profile"; an invalid value is reported as before and changes
// nothing. The session store starts the aliased profile: there is no legacy local mode any more.
test("RET-1", () => {
  const DEPRECATED = "mode is deprecated; use profile";
  const p = (raw: Record<string, unknown>) => {
    const r = parseSettings(raw);
    return { profile: r.settings.profile, mode: r.settings.mode, problems: r.problems };
  };
  assert.deepEqual(p({ mode: "local" }), { profile: "local-first", mode: "default", problems: [DEPRECATED] });
  assert.deepEqual(p({ mode: "default" }), { profile: undefined, mode: "default", problems: [DEPRECATED] });
  assert.deepEqual(p({ mode: "x" }), { profile: undefined, mode: "default", problems: ['mode: must be "default" or "local"; default kept'] });
  assert.equal(createRoutingProfile(parseSettings({ mode: "local" }).settings, () => undefined).current(), "local-first");
  assert.equal(createRoutingProfile(parseSettings({ mode: "default" }).settings, () => undefined).current(), "cloud-first");
});

// LF3.T2 (spec §2.1): the `localFirst` keys and their defaults, one nested object; `experimental` false (D81).
test("localFirst defaults", () => {
  const LF = {
    experimental: false, startMember: "qwen-local", tiers: { small: 60, standard: 150, large: 300 }, tree: { maxDepth: 3, maxChildren: 5, planLines: 150 },
    reviewers: { haiku: "haiku", sonnet: "sonnet", opus: "opus", local: "qwen-local" }, spotCheckShare: 0.1,
    context: { childSoftTokens: 65536, mainSoftTokens: 98304, mainFoldTokens: 204800, uncachedBreakerTokens: 65536 },
    breakers: { sameTest: 3, diffApply: 2, verify: 2, turns: 12 }, localQueue: { enabled: true, affinitySec: 10, mainHoldSec: 600, hookTimeoutSec: 600 },
    policyFile: ".pi/task-router-policy.json", e17ShadowShare: 0.5, quotaFallback: { maxCloud: 2, q5hOpenEnded: 0.8 }, overCapBytes: 60000,
  };
  assert.deepEqual(parseSettings({}).settings.localFirst, LF);
  // breakers.turns defaults to plans.taskTurns; its own value wins
  assert.equal(parseSettings({ plans: { taskTurns: 20 } }).settings.localFirst.breakers.turns, 20);
  assert.equal(parseSettings({ plans: { taskTurns: 20 }, localFirst: { breakers: { turns: 7 } } }).settings.localFirst.breakers.turns, 7);
  assert.deepEqual(parseSettings({ localFirst: { experimental: true, tree: { maxDepth: 2 } } }).settings.localFirst.tree, { maxDepth: 2, maxChildren: 5, planLines: 150 });
});

// docs/local-mode/issue-spawn-model-is-a-hint.md §4a: `startMember` names an entry of `models`, not a provider model id. A name that
// is no enabled member is reported at load and kept as written; the spawn refuses it with a reason of its own (core/policy.ts).
test("localFirst.startMember: a name that is no member is reported and kept", () => {
  const a = parseSettings({ localFirst: { startMember: "llama/qwen4-fast" } });
  assert.equal(a.problems.length, 1, JSON.stringify(a.problems));
  assert.ok(a.problems[0]!.startsWith('localFirst.startMember: "llama/qwen4-fast" is not a member'), a.problems[0]);
  assert.equal(a.settings.localFirst.startMember, "llama/qwen4-fast", "kept as written");
  // the negative: a member that exists reports nothing, blank or not (MP2: the selection skips a blank member)
  assert.deepEqual(parseSettings({ localFirst: { startMember: "qwen-local" } }).problems, []);
  assert.deepEqual(parseSettings({ models: { "qwen-local": { model: "" } } }).problems, []);
});

// LF7 review M1 (spec §2.6): the actor waits `hookTimeoutSec` × 1000 ms; it reads ≤ 0 as its default and caps at node's largest
// timer (2^31 − 1 ms), so a value outside (0, 2147483.647] is reported and the default kept.
test("localQueue.hookTimeoutSec", () => {
  for (const ok of [0.5, 600, 2147483.647]) {
    const r = parseSettings({ localFirst: { localQueue: { hookTimeoutSec: ok } } });
    assert.deepEqual([r.settings.localFirst.localQueue.hookTimeoutSec, r.problems], [ok, []], String(ok));
  }
  for (const bad of [0, -5, 2147484, 1e9]) {
    const r = parseSettings({ localFirst: { localQueue: { hookTimeoutSec: bad } } });
    assert.deepEqual([r.settings.localFirst.localQueue.hookTimeoutSec, r.problems],
      [600, ["localFirst.localQueue.hookTimeoutSec: must be a number in (0, 2147483.647]; default kept"]], String(bad));
  }
});

// rv-lf10 m1: `mainHoldSec` bounds every wait of the main (D115) and `affinitySec` arms the queue's timer: both are node timers
// (2^31 − 1 ms at most; a longer one fires after 1 ms). A main bound ≤ 0 would let the main pass at once; an affinity of 0 hands
// the stream over at a request's end.
test("localQueue.mainHoldSec and affinitySec", () => {
  const q = (localQueue: Record<string, number>) => parseSettings({ localFirst: { localQueue } });
  for (const ok of [0.5, 600, 2147483.647]) {
    const r = q({ mainHoldSec: ok });
    assert.deepEqual([r.settings.localFirst.localQueue.mainHoldSec, r.problems], [ok, []], String(ok));
  }
  for (const bad of [0, -5, 2147484, 1e9]) {
    const r = q({ mainHoldSec: bad });
    assert.deepEqual([r.settings.localFirst.localQueue.mainHoldSec, r.problems],
      [600, ["localFirst.localQueue.mainHoldSec: must be a number in (0, 2147483.647]; default kept"]], String(bad));
  }
  for (const ok of [0, 0.5, 10, 2147483.647]) {
    const r = q({ affinitySec: ok });
    assert.deepEqual([r.settings.localFirst.localQueue.affinitySec, r.problems], [ok, []], String(ok));
  }
  for (const bad of [-1, 2147484, 1e9]) {
    const r = q({ affinitySec: bad });
    assert.deepEqual([r.settings.localFirst.localQueue.affinitySec, r.problems],
      [10, ["localFirst.localQueue.affinitySec: must be a number in [0, 2147483.647]; default kept"]], String(bad));
  }
});

// review rv-lf9 m1 (Q-4, S43): `maxCloud` 0 or a fraction would queue every cloud contact for good (only a contact's end wakes the
// queue); `q5hOpenEnded` is a utilization fraction.
test("quotaFallback limits", () => {
  const q = (quotaFallback: Record<string, number>) => parseSettings({ localFirst: { quotaFallback } });
  for (const ok of [1, 2, 7]) assert.deepEqual([q({ maxCloud: ok }).settings.localFirst.quotaFallback.maxCloud, q({ maxCloud: ok }).problems], [ok, []], String(ok));
  for (const bad of [0, -1, 1.5]) {
    const r = q({ maxCloud: bad });
    assert.deepEqual([r.settings.localFirst.quotaFallback.maxCloud, r.problems],
      [2, ["localFirst.quotaFallback.maxCloud: must be a positive integer; default kept"]], String(bad));
  }
  for (const ok of [0.05, 0.8, 1]) assert.deepEqual([q({ q5hOpenEnded: ok }).settings.localFirst.quotaFallback.q5hOpenEnded, q({ q5hOpenEnded: ok }).problems], [ok, []], String(ok));
  for (const bad of [0, -0.5, 1.2, 80]) {
    const r = q({ q5hOpenEnded: bad });
    assert.deepEqual([r.settings.localFirst.quotaFallback.q5hOpenEnded, r.problems],
      [0.8, ["localFirst.quotaFallback.q5hOpenEnded: must be a number in (0, 1]; default kept"]], String(bad));
  }
});

// LF3.T2 (spec PRO-9 a, D81), ended by LF12.T10 (PRO-9 b): local-first needs no `localFirst.experimental` at any router version
// (the gate is gone, not only open from 0.5.0); `experimental` keeps its API-2 preview meaning alone (XR-2, `lf-api3`).
test("PRO-9", () => {
  for (const version of ["0.3.0", PREVIEW, "0.4.9", OPEN, "1.0.0", ""]) {
    for (const raw of [{}, { localFirst: { experimental: false } }, XP]) {
      const r = parseSettings({ profile: "local-first", ...raw }, version);
      assert.deepEqual([r.problems, r.settings.profile], [[], "local-first"], JSON.stringify([version, raw]));
    }
  }
  // a malformed flag is its own problem at most, never a gate
  assert.equal(parseSettings({ profile: "local-first", localFirst: { experimental: "yes" } }, PREVIEW).settings.profile, "local-first");
});

// LF3.T2a (spec §2.1, PRO-10, D82, S34b): a card kind's placement in a local-first session, `profiles.<kind>.localFirst`.
// The field is optional and read only in a local-first session (LF4.T12); every other field and reader of `Profile` stays.
test("PRO-10", () => {
  const ok = parseSettings({ profiles: { scout: { localFirst: { placement: "cloud" } } } }, PREVIEW);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.settings.profiles.scout?.localFirst, { placement: "cloud" });
  const pf = profileFor("scout", ok.settings);
  assert.ok(pf.ok && pf.value.localFirst?.placement === "cloud" && pf.value.tools === "read-only");
  for (const bad of [{ placement: "x" }, { placement: "local", extra: 1 }, "local", null, {}]) {
    const r = parseSettings({ profiles: { scout: { localFirst: bad, report: "default" } } }, PREVIEW);
    assert.deepEqual(r.problems, ['profiles.scout.localFirst: must be {placement: "local" | "cloud"}; dropped'], JSON.stringify(bad));
    assert.deepEqual(r.settings.profiles.scout, { report: "default" }, JSON.stringify(bad));
  }
  // the built-ins (S34b): executors local, review, plan and spec cloud (the reviewer table and E16 decide those)
  const want: Record<string, string> = { scout: "local", lookup: "local", mechanical: "local", implement: "local", "debug-design": "local", review: "cloud", plan: "cloud", spec: "cloud" };
  assert.deepEqual(Object.fromEntries(Object.entries(BUILTIN_PROFILES).map(([k, p]) => [k, p.localFirst])),
    Object.fromEntries(Object.entries(want).map(([k, v]) => [k, { placement: v }])));
  // property: profileFor minus localFirst = before the task (test/fixtures/profile-for-before.json, recorded at its RED from the
  // code before it: every built-in kind and a custom one, seeded random overrides without localFirst, through parseSettings).
  // `spec` postdates that fixture, so its 21 rows are not an oracle for it: they reuse `plan`'s overrides and were recorded from
  // the code that introduced `spec`, so they cannot fail for what `spec` itself left out. They still guard the property for that
  // kind against later changes (review F3).
  const before: { kind: string; over: Record<string, unknown> | null; profile: Record<string, unknown> }[] =
    JSON.parse(readFileSync(new URL("./fixtures/profile-for-before.json", import.meta.url), "utf8"));
  assert.equal(before.length, 189);
  for (const b of before) {
    const r = profileFor(b.kind, parseSettings(b.over === null ? {} : { profiles: { [b.kind]: b.over } }, PREVIEW).settings);
    assert.ok(r.ok, b.kind);
    const { localFirst: _, ...rest } = r.value;
    assert.deepEqual(rest, b.profile, JSON.stringify(b));
  }
});

// LF6.T7 gate-wiring obligations 2 and 6 (wired by LF6.T8): the classifier's paths are repository-relative (no leading `/` or
// `./`, no trailing `/`, no `.` or `..` segment), else `policy-edit` and the split filter silently miss; the tiers are positive
// integers with small ≤ standard ≤ large (`tierOfLines` assumes it). A bad value is a problem and keeps the default.
test("gate paths and tiers", () => {
  const ok = parseSettings({ plans: { dir: "doc/plans" }, localFirst: { policyFile: "cfg/policy.json", tiers: { small: 10, standard: 10, large: 20 } } });
  assert.deepEqual(ok.problems, []);
  const d = parseSettings({}).settings;
  // review lf56 m8: what legacy accepted is normalised as git prints paths, in every profile, without a problem
  for (const [given, want] of [["./docs/plans", "docs/plans"], ["docs/plans/", "docs/plans"], ["docs//plans", "docs/plans"], ["./docs/./plans/", "docs/plans"]]) {
    const a = parseSettings({ plans: { dir: given }, localFirst: { policyFile: `${given}/p.json` } });
    assert.deepEqual([a.settings.plans.dir, a.settings.localFirst.policyFile, a.problems], [want, `${want}/p.json`, []], given);
  }
  // only an absolute path, a `..` segment or nothing at all is reset
  for (const bad of ["/abs/plans", "", "docs/../x", ".", "..", "./"]) {
    const a = parseSettings({ plans: { dir: bad } });
    assert.deepEqual([a.settings.plans.dir, a.problems.length], [d.plans.dir, 1], `plans.dir ${bad}: ${a.problems}`);
    assert.ok(a.problems[0]!.startsWith("plans.dir: "), a.problems[0]);
    const b = parseSettings({ localFirst: { policyFile: bad } });
    assert.deepEqual([b.settings.localFirst.policyFile, b.problems.length], [d.localFirst.policyFile, 1], `policyFile ${bad}: ${b.problems}`);
    assert.ok(b.problems[0]!.startsWith("localFirst.policyFile: "), b.problems[0]);
  }
  for (const tiers of [{ small: 0 }, { small: 1.5 }, { standard: -1 }, { small: 200 }, { large: 100 }, { standard: 400 }]) {
    const r = parseSettings({ localFirst: { tiers } });
    assert.deepEqual([r.settings.localFirst.tiers, r.problems.length], [d.localFirst.tiers, 1], `${JSON.stringify(tiers)}: ${r.problems}`);
    assert.ok(r.problems[0]!.startsWith("localFirst.tiers: "), r.problems[0]);
  }
});

// LF19.T6b (spec RET-1 f, D59): the local-mode rules (core/local/settings.ts, plan D2) run for a session that starts local-first,
// as they do for the legacy `mode: "local"` and for a component switched on; a cloud-first start with every component "auto"
// checks no member reference (G6, AC-N2). D40's plans rule reads the components as the start profile has them.
test("RET-1 f validateLocal", () => {
  const overseer = (raw: Record<string, unknown>) => parseSettings(raw).problems.filter((l) => l.startsWith("overseer."));
  const blank = { models: { opus: { model: "" } } };
  assert.deepEqual(overseer({ profile: "local-first", ...blank }), ['overseer.member: "opus" is not an enabled member; default kept']);
  assert.deepEqual(overseer({ profile: "cloud-first", ...blank }), []);
  assert.deepEqual(overseer(blank), []);
  const plans = parseSettings({ profile: "local-first", plans: { enabled: "on" } });
  assert.deepEqual([plans.problems, plans.settings.plans.enabled], [[], "on"], "worktrees and mergeGate are auto-on in a local-first start");
});
