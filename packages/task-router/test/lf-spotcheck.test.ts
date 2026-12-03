// Local-first plan LF8.T15–T16 (spec CON-8, design §5.5, §6; plan D79, D90): spot-checks. A share (`localFirst.spotCheckShare`)
// of inert merges, ungated local output and gate reviews gets a bounded Opus shadow review after the fact; it never gates.
// Which units are sampled is a deterministic draw per unit (D79): the instrument, not a factor (no `arms` entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_KINDS, spotDue } from "../core/local/spot.ts";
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
function spotRig(share = 1) {
  const raw = { ...LF, localFirst: { experimental: true, spotCheckShare: share }, mergeGate: { extraChecks: ["true"] } };
  const s = treeRig(raw, undefined, { apiExt: true });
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
