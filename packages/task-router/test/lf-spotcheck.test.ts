// Local-first plan LF8.T15–T16 (spec CON-8, design §5.5, §6; plan D79, D90): spot-checks. A share (`localFirst.spotCheckShare`)
// of inert merges, ungated local output and gate reviews gets a bounded Opus shadow review after the fact; it never gates.
// Which units are sampled is a deterministic draw per unit (D79): the instrument, not a factor (no `arms` entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_KINDS, shadowShare, spotDue, type SpotUnit } from "../core/local/spot.ts";
import { parseSettings } from "../core/settings.ts";
import { ENUMS_V2 } from "../core/outcome.ts";
import type { Verdict } from "../core/local/verdict.ts";
import { APPROVE, REVISE, finding } from "./merge-rig.ts";
import { accepted, card, provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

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

/** A local-first session that samples every spot unit (`spotCheckShare` 1 unless given); the actor answers each overseer with
 *  APPROVE, a spot-check with the next of `spots` (default APPROVE). `settled(n)`: waits until `n` spot review lines are written. */
function spotRig(share = 1, more: Record<string, unknown> = {}, stored?: Parameters<typeof treeRig>[1]) {
  const raw = { ...LF, localFirst: { experimental: true, spotCheckShare: share }, mergeGate: { extraChecks: ["true"] }, ...more };
  const s = treeRig(raw, stored, { apiExt: true, ...(more.experiments !== undefined && { extra: { settings: parseSettings(raw, "9.9.9").settings } }) });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  const spots: Verdict[] = [];
  let answered = 0;
  s.h.hooks.onSleep = () => {
    while (answered < s.h.a.apiSpawns.length) {
      const sp = s.h.a.apiSpawns[answered++]!;
      const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
      if (sp.result.ok && submit) void submit.execute(sp.args.name.startsWith("ovs-spot") ? spots.shift() ?? APPROVE : APPROVE);
    }
  };
  const lines = (event: string) => s.h.lines().filter((l) => l.event === event) as Record<string, any>[];
  const spotLines = () => lines("review").filter((l) => l.role === "spot");
  const settled = async (n: number) => {
    for (let i = 0; i < 400 && spotLines().length < n; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(spotLines().length, n, `the spot-checks ran: ${s.h.a.apiSpawns.map((x) => x.args.name)} ${JSON.stringify(spotLines().at(-1))}`);
  };
  const node = async (slug: string, files: Record<string, string>, kind = "code") => {
    const started = await s.start({ slug, goal: `do ${slug}`, check: "true", estimate: { kind, lines: kind === "code" ? 40 : 0 } });
    assert.equal(started.isError, undefined, started.content[0]!.text);
    for (const [p, t] of Object.entries(files)) s.r.commit(p, t, slug, started.details.worktree);
    return (await s.call("request_merge", { branch: started.details.branch })).details as Record<string, any>;
  };
  const OPUS = s.h.router.settings.models.opus!.model;
  return { s, spots, lines, spotLines, settled, node, OPUS };
}
const code = (n: number): string => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};\n`).join("");
/** The main session's entry for a child's message to main, as the actor delivers it (X44: `sendCustomMessage`). */
const report = (from: string, content: string) => ({ type: "custom_message", customType: "agent-message", content: `[message from ${from}]: ${content}`,
  display: true, details: { parts: [{ from, content }] } });

test("CON-8", async () => {
  // (i) a sampled inert merge: merged without a review, then one bounded Opus spot ticket; its revise reverts and blocks nothing
  const x = spotRig();
  x.spots.push({ ...REVISE, findings: [finding("F1", true, "docs/guide.md:1")] });
  const m = await x.node("docs", { "docs/guide.md": "# guide\n" }, "inert");
  assert.equal(m.status, "merged");
  assert.equal(m.reviewId, undefined);
  await x.settled(1);
  const [inert] = x.spotLines();
  assert.deepEqual([inert!.sample, inert!.of, inert!.member, inert!.model, inert!.binding, inert!.outcome],
    ["inert", "lm/docs", "opus", x.OPUS, false, "revise"]);
  assert.match(x.s.h.a.apiSpawns.at(-1)!.args.name, /^ovs-spot-/);
  const all = x.s.h.lines().map((l) => `${l.event}:${l.role ?? ""}`);
  assert.ok(all.indexOf("merge:") >= 0 && all.indexOf("merge:") < all.indexOf("review:spot"), `the spot-check after the merge: ${all}`);
  assert.ok(String(x.s.h.a.apiSpawns.at(-1)!.args.message).includes("docs/guide.md"), "the merged diff is its input");
  assert.equal(x.s.r.git(["rev-parse", "main"]).trim(), m.commit, "main keeps the merge");
  assert.equal(x.s.h.router.tree.tree().nodes.docs!.state, "merged");
  assert.deepEqual(x.lines("contact").filter((l) => l.kind === "spot").map((l) => [l.node, l.shape, l.member, l.outcome]), [["docs", "bounded", "opus", "revise"]]);
  // (iii) a sampled gate review: after its merge, a fresh Opus shadow of the same review, `of` = the shadowed review id
  const g = await x.node("feat", { "src/feat.ts": code(40) });
  assert.equal(g.status, "merged");
  await x.settled(2);
  const shadow = x.spotLines()[1]!;
  assert.deepEqual([shadow.sample, shadow.of, shadow.member, shadow.binding], ["shadow", g.reviewId, "opus", false]);
  const gate = x.lines("review").find((l) => l.role === "merge")!;
  assert.equal(gate.taskId, g.reviewId);
  // (ii) a sampled ungated output: a child placed local by its kind (D90) ends; its report as main received it is the artifact
  const k1 = accepted(await x.s.h.a.spawn({ name: "k1", task: card({ kind: "scout", files: ["src/a.ts"] }) } as never));
  assert.equal(((k1 as { meta: Record<string, unknown> }).meta).ungated, true);
  const listed = (name: string) => x.s.h.a.agents.push({ name, parent: "main", sessionId: `s-${name}`, model: "m", thinkingLevel: undefined, state: "idle" });
  listed("k1"); // the actor lists its children (else the next spawn sweeps k1 as a ghost)
  await x.s.h.a.spawn({ name: "k2", task: card({ kind: "scout", files: ["src/b.ts"] }) } as never);
  listed("k2");
  const branch = x.s.ctx.sessionManager.getBranch() as unknown[];
  branch.push(report("k1", "found it: src/a.ts:3 parses the header"));
  x.s.h.a.emit({ type: "kill", name: "k2", ts: 0 }); // no report: not sampled
  x.s.h.a.emit({ type: "kill", name: "k1", ts: 0 });
  await x.settled(3);
  const ungated = x.spotLines()[2]!;
  assert.deepEqual([ungated.sample, ungated.of, ungated.member], ["ungated", "k1", "opus"]);
  const input = String(x.s.h.a.apiSpawns.at(-1)!.args.message);
  assert.ok(input.includes("found it: src/a.ts:3 parses the header") && input.includes("do it"), input);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(x.spotLines().length, 3, "k2 ended without a report");
  // share 0: nothing sampled
  const none = spotRig(0);
  assert.equal((await none.node("docs", { "docs/guide.md": "# guide\n" }, "inert")).status, "merged");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(none.spotLines().length, 0);
});

// Review rv-lf8 M3: an ungated child's spot unit is its own session (the spawn event's `childSessionId`; else the main session's
// id and its name), never its name alone: the main reuses names across sessions, and one name must not decide every draw.
test("M3: two same-name ungated children of two sessions draw independently", async () => {
  const ids = Array.from({ length: 64 }, (_, i) => `c-${i}`);
  const hit = ids.find((u) => spotDue("ungated", u, 0.5))!, miss = ids.find((u) => !spotDue("ungated", u, 0.5))!;
  const run = async (childSession: string, n: number) => {
    const x = spotRig(0.5);
    accepted(await x.s.h.a.spawn({ name: "scout", task: card({ kind: "scout", files: ["src/a.ts"] }) } as never));
    x.s.h.a.agents.push({ name: "scout", parent: "main", sessionId: childSession, model: "m", thinkingLevel: undefined, state: "idle" });
    x.s.h.a.emit({ type: "spawn", name: "scout", by: "main", parent: "main", childSessionId: childSession, ts: 0 });
    (x.s.ctx.sessionManager.getBranch() as unknown[]).push(report("scout", "found it"));
    x.s.h.a.emit({ type: "kill", name: "scout", ts: 0 });
    if (n) await x.settled(n); else await new Promise((r) => setTimeout(r, 50));
    return x.spotLines().map((l) => [l.sample, l.of]);
  };
  assert.deepEqual(await run(hit, 1), [["ungated", "scout"]]);
  assert.deepEqual(await run(miss, 0), []);
});

// LF18.T5a (spec REV-11, D87; design §5.4): a review in an E17 stratum is shadowed at `localFirst.e17ShadowShare` (0.5), in both
// arms; every other review keeps `spotCheckShare`. The shadow is the CON-8 ticket (a fresh Opus reviewer after the merge,
// `sample: shadow`, `of` the shadowed review's id) and its line carries the arm of the shadowed review.
test("REV-11 the shadow rate: e17ShadowShare in an E17 stratum, in both arms; spotCheckShare outside", () => {
  const s = { spotCheckShare: 0.1, e17ShadowShare: 0.5 };
  const unit = (arm: string | undefined, i: number): SpotUnit => ({ sample: "shadow", unit: `rv-${arm}-${i}`, of: `rv-${arm}-${i}`, input: async () => "", cwd: ".",
    ...(arm && { arms: [`E17=${arm}`] }) });
  const freq = (arm: string | undefined, share: { spotCheckShare: number; e17ShadowShare: number }) => {
    const us = Array.from({ length: 20000 }, (_, i) => unit(arm, i));
    return us.filter((u) => spotDue(u.sample, u.unit, shadowShare(u, share))).length / us.length;
  };
  // 0.5 in both arms (the stratum does not change the rate: the units are the strata's reviews, drawn per review id)
  for (const arm of ["cloud", "qwen"]) assert.ok(Math.abs(freq(arm, s) - 0.5) <= 0.02, `${arm}: ${freq(arm, s)}`);
  // outside E17 (no E17 arm on the review): spotCheckShare
  assert.ok(Math.abs(freq(undefined, s) - 0.1) <= 0.02, `outside: ${freq(undefined, s)}`);
  assert.deepEqual([shadowShare(unit("qwen", 0), s), shadowShare(unit("cloud", 0), s), shadowShare(unit(undefined, 0), s)], [0.5, 0.5, 0.1]);
  // an arm of another factor is no E17 stratum; the two shares are settings: 1 and 0 are the edges
  assert.equal(shadowShare({ ...unit(undefined, 0), arms: ["E3=sonnet"] }, s), 0.1);
  assert.equal(shadowShare(unit("qwen", 0), { spotCheckShare: 0, e17ShadowShare: 1 }), 1);
  // only a gate review's shadow is E17's: an inert merge or an ungated child's sample keeps spotCheckShare whatever its arms
  assert.equal(shadowShare({ ...unit("qwen", 0), sample: "inert" }, s), 0.1);
});

test("REV-11 end to end: a small review with E17 is shadowed (e17ShadowShare 1), a standard-tier one is not (spotCheckShare 0); the shadow's line carries the arm", async () => {
  const x = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 1 }, experiments: { cloudOnlyShare: 0, factors: { E17: { enabled: true, weights: [0, 1] } } } });
  // 40 lines: small, in the small stratum; E17 = qwen
  const g = await x.node("feat", { "src/feat.ts": code(40) });
  assert.equal(g.status, "merged");
  await x.settled(1);
  const gate = x.lines("review").find((l) => l.role === "merge")!, shadow = x.spotLines()[0]!;
  assert.deepEqual([gate.reviewer, gate.binding, gate.arms], ["qwen", true, ["E17=qwen"]]);
  assert.deepEqual([shadow.sample, shadow.of, shadow.member, shadow.binding, shadow.arms], ["shadow", g.reviewId, "opus", false, ["E17=qwen"]]);
  // 100 lines: the standard tier (Opus), in no stratum: no E17 arm, spotCheckShare 0: no shadow
  const h = await x.node("big", { "src/big.ts": code(100) });
  assert.equal(h.status, "merged");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(x.spotLines().length, 1, "the standard-tier review is no E17 shadow");
});

// rv-lf18 m5 (RND-5): the shadow share is frozen with E17 in the session's snapshot: the resumed session whose settings now say 0 (E17 off in
// the settings, an invalid share) still draws qwen from its snapshot and shadows at the share it began with (1 here).
test("REV-11 a resumed session shadows at its snapshot's share, not at the share the settings now say (m5)", async () => {
  const on = { cloudOnlyShare: 0, factors: { E17: { enabled: true, weights: [0, 1] } } };
  const first = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 1 }, experiments: on });
  const entries = first.s.h.f.entries.filter((e) => e.type === "task-router/arms");
  assert.equal(entries.length, 1);
  const x = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 0 }, experiments: on }, () => entries);
  assert.equal(x.s.h.router.settings.experiments.factors.E17!.enabled, false, "the settings turned E17 off: the share is invalid");
  const g = await x.node("feat", { "src/feat.ts": code(40) });
  assert.equal(g.status, "merged");
  await x.settled(1);
  const gate = x.lines("review").find((l) => l.role === "merge")!, shadow = x.spotLines()[0]!;
  assert.deepEqual([gate.reviewer, gate.arms], ["qwen", ["E17=qwen"]], "the snapshot still draws qwen");
  assert.deepEqual([shadow.sample, shadow.of, shadow.arms], ["shadow", g.reviewId, ["E17=qwen"]]);
});

// rv-lf18 M2 (REV-11): a failed advisory review (qwen's invalid verdicts, twice) lets the merge go and is shadowed like the one that
// succeeded: the shadowed subset must not exclude the reviews that gave no verdict, whose rate differs by arm (qwen fails more often).
test("REV-11 a failed advisory E17 review is shadowed too (e17ShadowShare 1): one shadow line, the arm kept, `of` its last attempt", async () => {
  const x = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 1 }, mergeGate: { extraChecks: [] },
    experiments: { cloudOnlyShare: 0, factors: { E17: { enabled: true, weights: [0, 1] } } } });
  const answer = x.s.h.hooks.onSleep!;
  let seen = 0;
  x.s.h.hooks.onSleep = () => {
    for (; seen < x.s.h.a.apiSpawns.length; seen++) {
      const sp = x.s.h.a.apiSpawns[seen]!, p = sp.policy as { model?: string; childTools?: { execute(v: unknown): unknown }[] } | undefined;
      if (sp.result.ok && p?.model === x.s.h.router.settings.models["qwen-local"]!.model) for (let k = 0; k < 3; k++) void p.childTools![0]!.execute({ nope: k });
    }
    answer();
  };
  const m = await x.node("docs", { "docs/guide.md": "# guide\n" });
  assert.equal(m.status, "merged", JSON.stringify(m));
  assert.equal(m.reviewId, undefined, "no verdict, no approval");
  await x.settled(1);
  const gate = x.lines("review").filter((l) => l.role === "merge"), shadow = x.spotLines()[0]!;
  assert.deepEqual(gate.map((l) => [l.attempt, l.member, l.outcome, l.binding, l.arms]), [
    [1, "qwen-local", "invalid", false, ["E17=qwen"]], [2, "qwen-local", "invalid", false, ["E17=qwen"]]]);
  assert.deepEqual([shadow.sample, shadow.of, shadow.member, shadow.binding, shadow.arms], ["shadow", gate[1]!.taskId, "opus", false, ["E17=qwen"]]);
  // a failed advisory review outside E17 (no arm) is no E17 shadow: spotCheckShare (0) decides
  const y = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 1 }, mergeGate: { extraChecks: [] } });
  const y0 = y.s.h.hooks.onSleep!;
  let k = 0;
  y.s.h.hooks.onSleep = () => {
    for (; k < y.s.h.a.apiSpawns.length; k++) {
      const sp = y.s.h.a.apiSpawns[k]!, p = sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined;
      if (sp.result.ok && sp.args.name.startsWith("ovs-merge")) for (let j = 0; j < 3; j++) void p!.childTools![0]!.execute({ nope: j });
    }
    y0();
  };
  const n = await y.node("docs", { "docs/guide.md": "# guide\n" });
  assert.equal(n.status, "merged", JSON.stringify(n));
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(y.spotLines(), []);
});

// rv-lf18 m6 (the merge with LF17, D131): a shadow's line carries the shadowed review's arms: the review's E17 and the unit arms of its node
// (E6, E16 of its request, E8 of the node, E10 of its package), not E17 alone; the failed advisory review's shadow (M2) is the same site.
const M6 = { cloudOnlyShare: 0, factors: Object.fromEntries(["E17", "E6", "E8", "E10", "E16"].map((id) => [id, { enabled: true, weights: [0, 1] }])) };
const M6_ARMS = ["E10=1", "E16=opus", "E17=qwen", "E6=flat", "E8=off"];

test("REV-11 m6: the shadow's line carries the shadowed review's unit arms (E6, E8, E10, E16) with its E17", async () => {
  const x = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 1 }, experiments: M6 });
  const g = await x.node("feat", { "src/feat.ts": code(40) });
  assert.equal(g.status, "merged");
  await x.settled(1);
  const gate = x.lines("review").find((l) => l.role === "merge")!, shadow = x.spotLines()[0]!;
  assert.deepEqual(gate.arms, M6_ARMS, "the review's line: E17 and the node's units");
  assert.deepEqual([shadow.sample, shadow.of, shadow.arms], ["shadow", g.reviewId, M6_ARMS], "the shadow has the shadowed review's arms");
});

test("REV-11 m6: the failed advisory E17 review's shadow carries the review's unit arms too", async () => {
  const x = spotRig(0, { localFirst: { experimental: true, spotCheckShare: 0, e17ShadowShare: 1 }, mergeGate: { extraChecks: [] }, experiments: M6 });
  const answer = x.s.h.hooks.onSleep!;
  let seen = 0;
  x.s.h.hooks.onSleep = () => {
    for (; seen < x.s.h.a.apiSpawns.length; seen++) {
      const sp = x.s.h.a.apiSpawns[seen]!, p = sp.policy as { model?: string; childTools?: { execute(v: unknown): unknown }[] } | undefined;
      if (sp.result.ok && p?.model === x.s.h.router.settings.models["qwen-local"]!.model) for (let k = 0; k < 3; k++) void p.childTools![0]!.execute({ nope: k });
    }
    answer();
  };
  const m = await x.node("docs", { "docs/guide.md": "# guide\n" });
  assert.equal(m.status, "merged", JSON.stringify(m));
  await x.settled(1);
  const gate = x.lines("review").filter((l) => l.role === "merge"), shadow = x.spotLines()[0]!;
  assert.deepEqual(gate.map((l) => l.outcome), ["invalid", "invalid"]);
  assert.deepEqual([shadow.sample, shadow.of, shadow.arms], ["shadow", gate[1]!.taskId, M6_ARMS]);
});
