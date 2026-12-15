// Local-first plan LF6.T8–T13 (spec §3.6 REV-1, REV-3, REV-4, REV-9, REV-10; CLS-2; design §5.4): the local-first gate classes
// the change by the policy at the main branch's tip, picks the reviewer by the class and the diff's actual tier, and runs it.
// Real git (the node rig); the overseer rig for the member a ticket names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nodeRig } from "./node-rig.ts";
import { REVISE } from "./merge-rig.ts";
import { forcePort, rig as overseerRig, reviewer, VALID } from "./overseer-rig.ts";
import { isTransient, PROMPT, verdictSubmit } from "../core/local/overseer.ts";
import { parseSettings } from "../core/settings.ts";
import { accepted, card, harness } from "./harness.ts";
import type { PolicyResult } from "../core/api.ts";
import type { PolicyGit } from "../core/local/policyfile.ts";
import type { ReviewerChoice } from "../core/strategy/types.ts";
import type { ReviewFields } from "../core/outcome.ts";
import { APPROVAL_TYPE, createApprovals } from "../core/local/merge.ts";

const text = (n: number, tag: string): string => Array.from({ length: n }, (_, k) => `export const ${tag}${k} = ${k};\n`).join("");

/** The node rig with one local-first node `feat` (after `onMain` is committed on main; its check `check`); `put(files)` commits
 *  `{path: lines or text}` on its branch. */
async function gate(settings: Record<string, unknown> = {}, onMain?: Record<string, number | string>, check = "true") {
  const x = nodeRig(settings);
  const put = (files: Record<string, number | string>, dir = n.worktree): void => {
    for (const [p, k] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), typeof k === "number" ? text(k, "v") : k);
    }
    x.r.git(["add", "-A"], dir);
    x.r.git(["commit", "-q", "-m", "work"], dir);
  };
  if (onMain) put(onMain, x.r.dir);
  const n = await x.node({ slug: "feat", check, estimate: { kind: "code", lines: 100 } });
  return { ...x, n, put, mergeIt: () => x.merge({ branch: n.branch }) };
}

test("REV-1", async () => {
  // the gate: class standard, 200 lines (tier large) → Opus, binding; the review and merge lines carry the class and tiers
  const x = await gate();
  x.put({ "src/a.ts": 200 });
  const r = await x.mergeIt();
  assert.equal(r.status, "merged", r.detail);
  const a = x.reviews[0]!;
  assert.deepEqual(a.choice, { reviewer: "opus", binding: true, fresh: true, orthogonal: false });
  assert.deepEqual(a.line, { class: "standard", classBy: [], tier: "standard", actualTier: "large", reviewer: "opus", binding: true });
  const m = x.lines.at(-1)!;
  assert.deepEqual([m.class, m.classBy, m.tier, m.actualTier, m.node], ["standard", [], "standard", "large", "feat"]);
  // the ticket names the member `localFirst.reviewers` maps the choice to, never the Opus budget's pick
  const o = overseerRig({ budget: { opusUsed: 15 } });
  o.h.router.settings.localFirst.reviewers.opus = "sonnet";
  o.on.each = async () => { await o.tool().execute(VALID); };
  const out = await o.run({ choice: { reviewer: "opus", binding: true, fresh: true, orthogonal: false } });
  assert.equal(out.ok, true);
  assert.equal(o.spawned()[1], "anthropic/claude-sonnet-5-5");
  const line = o.h.lines().find((l) => l.event === "review")!;
  assert.equal(line.fallback, undefined, "no budget fallback (CON-11)");
  // no choice (a capped overseer: a cloud-first session's): pickMember (the budget spent → the fallback member, `budget`)
  const legacy = overseerRig({ budget: { opusUsed: 15 } });
  legacy.on.each = async () => { await legacy.tool().execute(VALID); };
  await legacy.run();
  assert.equal(legacy.h.lines().find((l) => l.event === "review")!.fallback, "budget");
});

test("SIZE-2 the gate's size drops the split files (D85)", async () => {
  // review lf56 M1: a 200-line split file of the router's plus 10 code lines is a small change: the tier, the reviewer and nLines
  const x = await gate();
  x.put({ "docs/plans/split/feat.json": 200, "src/a.ts": 10 });
  const r = await x.mergeIt();
  assert.equal(r.status, "merged", r.detail);
  assert.deepEqual([x.reviews[0]!.line!.actualTier, x.reviews[0]!.choice!.reviewer, x.reviews[0]!.overCap], ["small", "sonnet", undefined]);
  assert.deepEqual([x.lines.at(-1)!.actualTier, x.lines.at(-1)!.nLines, x.lines.at(-1)!.nFiles], ["small", 10, 1]);
  // the same file under another path counts
  const y = await gate();
  y.put({ "docs/other/feat.json": 200, "src/a.ts": 10 });
  assert.equal((await y.mergeIt()).status, "merged");
  assert.deepEqual([y.lines.at(-1)!.actualTier, y.lines.at(-1)!.nLines], ["large", 210]);
});

test("REV-1 the policy at main's tip", async () => {
  // a policy file on main marks src/pay/** risky; a node's change there is elevated, classed by main's policy (CLS-2)
  const x = await gate();
  x.put({ ".pi/task-router-policy.json": JSON.stringify({ riskGlobs: ["src/pay/**"] }) }, x.r.dir);
  // (elevated: the branch checks are not vacuous, the orthogonal check of REV-3)
  const n = await x.node({ slug: "pay", check: "test -f src/pay/a.ts", estimate: { kind: "code", lines: 10 } });
  x.put({ "src/pay/a.ts": 5 }, n.worktree);
  assert.equal((await x.merge({ branch: n.branch })).status, "merged");
  assert.deepEqual([x.reviews.at(-1)!.line!.class, x.reviews.at(-1)!.line!.classBy], ["elevated", ["risk"]]);
  // a node → parent merge reads main's tip too: the parent's branch rewrites the policy, its child is still classed by main's
  const p = await x.node({ slug: "par", estimate: { kind: "plan", lines: 0 } });
  x.put({ ".pi/task-router-policy.json": JSON.stringify({ riskGlobs: [] }) }, p.worktree);
  const c = await x.node({ parent: "par", slug: "kid", check: "test -f src/pay/b.ts", estimate: { kind: "code", lines: 10 } });
  x.put({ "src/pay/b.ts": 5 }, c.worktree);
  assert.equal((await x.merge({ branch: c.branch })).status, "merged");
  assert.deepEqual([x.lines.at(-1)!.target, x.reviews.at(-1)!.line!.class], [p.branch, "elevated"]);
});

test("REV-1 policy errors fail closed", async () => {
  // a malformed file at main's tip, an unresolvable base and a git failure: elevated, classBy ["error"] on review and merge
  const real = "test -f src/a.ts"; // not vacuous: the orthogonal check of an elevated change (REV-3)
  const malformed = await gate({}, { ".pi/task-router-policy.json": "{ not json" }, real);
  const fakes: Record<string, PolicyGit> = {
    base: { sha: async () => undefined, show: async () => ({ absent: true }) },
    git: { sha: async () => "0".repeat(40), show: async () => ({ error: "git ls-tree: fatal" }) },
  };
  for (const [name, x] of [["malformed", malformed], ...await Promise.all(Object.entries(fakes).map(async ([k, f]) => {
    const y = await gate({}, undefined, real);
    y.ports.policy = f;
    return [k, y] as const;
  }))] as const) {
    x.put({ "src/a.ts": 5 });
    const r = await x.mergeIt();
    assert.equal(r.status, "merged", `${name}: ${r.detail}`);
    assert.deepEqual([x.reviews[0]!.line!.class, x.reviews[0]!.line!.classBy, x.reviews[0]!.choice!.reviewer], ["elevated", ["error"], "opus"], name);
    assert.deepEqual([x.lines.at(-1)!.class, x.lines.at(-1)!.classBy], ["elevated", ["error"]], name);
  }
});

test("REV-4", async () => {
  // inert-like (docs only, no extra check: class standard) and small → Haiku, advisory: its revise is logged, never blocks
  const x = await gate();
  x.put({ "docs/guide.md": 5 });
  x.verdicts.push(REVISE);
  const r = await x.mergeIt();
  assert.equal(r.status, "merged", r.detail);
  assert.equal(r.reviewId, "rv-1");
  assert.deepEqual(x.reviews[0]!.choice, { reviewer: "haiku", binding: false, fresh: true, orthogonal: false, stratum: "inert-like" });
  assert.deepEqual([x.reviews[0]!.line!.reviewer, x.reviews[0]!.line!.binding], ["haiku", false]);
  // a binding reviewer's revise still blocks: a small code change → Sonnet
  const y = await gate();
  y.put({ "src/a.ts": 5 });
  y.verdicts.push(REVISE);
  const b = await y.mergeIt();
  assert.equal(b.status, "revise", b.detail);
  assert.deepEqual([y.reviews[0]!.choice!.reviewer, y.reviews[0]!.choice!.binding], ["sonnet", true]);
});

test("REV-4 an advisory review that fails never blocks (review lf56 m2)", async () => {
  // Haiku could not run (timeout, invalid, error): the inert-like change merges without a review id and records no approval
  const x = await gate();
  x.put({ "docs/guide.md": 5 });
  x.verdicts.push("fail");
  const r = await x.mergeIt();
  assert.deepEqual([r.status, r.reviewId, x.reviews[0]!.choice!.binding], ["merged", undefined, false], r.detail);
  assert.deepEqual([x.lines.at(-1)!.outcome, x.lines.at(-1)!.reviewId], ["merged", undefined]);
  // a binding reviewer that fails still leaves review-unavailable
  const y = await gate();
  y.put({ "src/a.ts": 5 });
  y.verdicts.push("fail");
  const b = await y.mergeIt();
  assert.deepEqual([b.status, b.reason], ["error", "review-unavailable"], b.detail);
});

test("REV-4 an approval holds only for a reviewer at least as strong (review lf56 m6)", async () => {
  // the very commit approved by an advisory Haiku (e.g. before a failure at step 9, or before main's policy made it stronger): a
  // small code change asks for Sonnet, binding, so it is reviewed again; the approval keeps its reviewer
  const keyOf = (x: Awaited<ReturnType<typeof gate>>) => {
    const commit = x.r.git(["rev-parse", x.n.branch]);
    return { repo: x.store.all().find((r) => r.branch === x.n.branch)!.repo, branch: x.n.branch, commit,
      tree: x.r.git(["rev-parse", `${commit}^{tree}`]) };
  };
  const x = await gate();
  x.put({ "src/a.ts": 5 });
  x.approvals.add(keyOf(x), "rv-haiku", { reviewer: "haiku", binding: false });
  const r = await x.mergeIt();
  assert.deepEqual([r.status, r.reviewId, x.reviews.length], ["merged", "rv-1", 1], r.detail);
  const stored = x.entries.filter((e) => e.type === APPROVAL_TYPE).at(-1)!.data;
  assert.deepEqual([stored.reviewId, stored.reviewer, stored.binding], ["rv-1", "sonnet", true]);
  // an Opus approval holds for the Sonnet choice: no second review
  const y = await gate();
  y.put({ "src/a.ts": 5 });
  const k = keyOf(y);
  y.approvals.add(k, "rv-opus", { reviewer: "opus", binding: true });
  const b = await y.mergeIt();
  assert.deepEqual([b.status, b.reviewId, y.reviews.length], ["merged", "rv-opus", 0], b.detail);
  // a restart keeps the reviewer; an approval without one (the legacy gate's) holds only where no strength is asked
  const a = createApprovals(() => undefined);
  a.rebuild([{ customType: APPROVAL_TYPE, data: { ...k, reviewId: "rv-h", reviewer: "haiku", binding: false } }]);
  const find = a.find;
  assert.deepEqual([find(k, 2), find(k, 1), find(k)], [undefined, "rv-h", "rv-h"]);
  a.rebuild([{ customType: APPROVAL_TYPE, data: { ...k, reviewId: "rv-l" } }]);
  assert.deepEqual([find(k, 1), find(k, 0), find(k)], [undefined, "rv-l", "rv-l"]);
});

// Owner, 2026-12-15 (the `/force reviewer` override, Q1): a review that ran under the override records the member and the model
// that ran, and its approval is ranked by the family of that model — D127's one rule, `inFamily` — not by the class's reviewer;
// a model whose id names no family carries no strength, so no ranked `find` reuses it. Every other entry is as REV-4 above.
test("an override's approval names the member that ran and is ranked by its model's family (owner, 2026-12-15)", async () => {
  const msg = "pi-task-router: an approval of an overridden review is ranked by the member that ran";
  const s = parseSettings({ mode: "local" }).settings;
  const haiku = s.models.haiku!.model;
  const k = { repo: "/repo", branch: "lm/x", commit: "c0", tree: "t0" };
  // an Opus-class change reviewed by the override's Haiku member: it holds for a Haiku choice, never for Sonnet or Opus
  const a = createApprovals(() => undefined);
  a.add(k, "rv-1", { reviewer: "opus", binding: true, member: "haiku", model: haiku });
  assert.deepEqual([a.find(k, 3), a.find(k, 2), a.find(k, 1), a.find(k)], [undefined, undefined, "rv-1", "rv-1"], msg);
  // a model whose id names no family: no strength, so a ranked `find` does not reuse it and an unranked one still does
  const b = createApprovals(() => undefined);
  b.add(k, "rv-2", { reviewer: "opus", binding: true, member: "local", model: "ollama/llama-3.3-70b" });
  assert.deepEqual([b.find(k, 1), b.find(k, 0), b.find(k)], [undefined, "rv-2", "rv-2"], msg);
  // a restart keeps both the attribution and the ranking
  const c = createApprovals(() => undefined);
  c.rebuild([{ customType: APPROVAL_TYPE, data: { ...k, reviewId: "rv-1", reviewer: "opus", binding: true, member: "haiku", model: haiku } }]);
  assert.deepEqual([c.find(k, 3), c.find(k, 1)], [undefined, "rv-1"], `${msg}: rebuilt`);
  // negative: nothing recorded of the run, the class's own reviewer ranks it (REV-4 above)
  const d = createApprovals(() => undefined);
  d.add(k, "rv-3", { reviewer: "opus", binding: true });
  assert.deepEqual([d.find(k, 3), d.find(k, 1)], ["rv-3", "rv-3"], `${msg}: the class's strength without an override`);
  // the gate: an Opus-class change (200 lines, REV-1) reviewed under the override records the member that ran beside the class's
  const x = await gate();
  x.put({ "src/a.ts": 200 });
  Object.assign(x.ran, { member: "haiku", model: haiku, forced: { source: "command", routedModel: s.models.opus!.model, routedEffort: "high" } });
  assert.equal((await x.mergeIt()).status, "merged", msg);
  const stored = x.entries.filter((e) => e.type === APPROVAL_TYPE).at(-1)!.data;
  assert.deepEqual([stored.reviewer, stored.binding, stored.member, stored.model], ["opus", true, "haiku", haiku], msg);
  // and that commit approved by the member is reviewed again where the choice asks for Opus (REV-4's rule, by family)
  const y = await gate();
  y.put({ "src/a.ts": 200 });
  const commit = y.r.git(["rev-parse", y.n.branch]);
  y.approvals.add({ repo: y.store.all().find((r) => r.branch === y.n.branch)!.repo, branch: y.n.branch, commit,
    tree: y.r.git(["rev-parse", `${commit}^{tree}`]) }, "rv-h", { reviewer: "opus", binding: true, member: "haiku", model: haiku });
  assert.equal((await y.mergeIt()).status, "merged", msg);
  assert.equal(y.reviews.length, 1, `${msg}: a Haiku member's approval does not stand in for Opus`);
  // negative: unforced, the entry is the one the gate writes today, no member and no model
  const z = await gate();
  z.put({ "src/a.ts": 200 });
  assert.equal((await z.mergeIt()).status, "merged", msg);
  const bare = z.entries.filter((e) => e.type === APPROVAL_TYPE).at(-1)!.data;
  assert.deepEqual(Object.keys(bare).sort(), ["binding", "branch", "commit", "repo", "reviewId", "reviewer", "tree"], `${msg}: unforced`);
});

test("REV-3", async () => {
  // elevated (riskGlobs `**/auth/**`): Opus in a fresh session plus the orthogonal check, the red run and the extra checks
  const real = "test -f src/auth/a.ts"; // fails at the target, passes on the branch: not vacuous
  // a red extra check → refused `check`, no ticket (the scripted Opus approve is never asked)
  const red = await gate({ mergeGate: { extraChecks: ["exit 3"] } });
  const n1 = await red.node({ slug: "a1", check: real, estimate: { kind: "code", lines: 10 } });
  red.put({ "src/auth/a.ts": 5 }, n1.worktree);
  const r1 = await red.merge({ branch: n1.branch });
  assert.deepEqual([r1.status, r1.reason, red.reviews.length], ["refused", "check", 0], r1.detail);
  // decision (lf56-fix, review m1): orthogonal = (≥ 1 configured extra check, all passed) OR (the red run failed). A vacuous branch
  // check (it passes at the target too) beside a passing extra check merges after the Opus review, which reads the red run's note
  const vac = await gate({ mergeGate: { extraChecks: ["true"] } });
  const n2 = await vac.node({ slug: "a2", check: "true", estimate: { kind: "code", lines: 10 } });
  vac.put({ "src/auth/a.ts": 5 }, n2.worktree);
  const r2 = await vac.merge({ branch: n2.branch });
  assert.deepEqual([r2.status, vac.reviews.length, vac.reviews[0]?.choice?.reviewer], ["merged", 1, "opus"], r2.detail);
  assert.ok((vac.reviews[0]!.input as string).split("\n").includes("Red run at base: passed — the check may be vacuous"));
  // a vacuous branch check and no extra check: no orthogonal check → refused `check`, no ticket
  const bare = await gate();
  const n5 = await bare.node({ slug: "a5", check: "true", estimate: { kind: "code", lines: 10 } });
  bare.put({ "src/auth/a.ts": 5 }, n5.worktree);
  const r5 = await bare.merge({ branch: n5.branch });
  assert.deepEqual([r5.status, r5.reason, bare.reviews.length], ["refused", "check", 0], r5.detail);
  // no red run (redRun off) and no extra check: no orthogonal check at all → refused
  const none = await gate({ mergeGate: { redRun: false } });
  const n3 = await none.node({ slug: "a3", check: real, estimate: { kind: "code", lines: 10 } });
  none.put({ "src/auth/a.ts": 5 }, n3.worktree);
  const r3 = await none.merge({ branch: n3.branch });
  assert.deepEqual([r3.status, r3.reason, none.reviews.length], ["refused", "check", 0], r3.detail);
  // both green → merged after one Opus ticket, never a second LLM
  const ok = await gate({ mergeGate: { extraChecks: ["true"] } });
  const n4 = await ok.node({ slug: "a4", check: real, estimate: { kind: "code", lines: 10 } });
  ok.put({ "src/auth/a.ts": 5 }, n4.worktree);
  const r4 = await ok.merge({ branch: n4.branch });
  assert.equal(r4.status, "merged", r4.detail);
  assert.equal(ok.reviews.length, 1);
  assert.deepEqual(ok.reviews[0]!.choice, { reviewer: "opus", binding: true, fresh: true, orthogonal: true });
  assert.deepEqual(ok.lines.at(-1)!.classBy, ["risk"]);
});

test("REV-10", async () => {
  // inert (docs only) with a configured extra check that passes → merged without a ticket, `merge.class = inert`
  const x = await gate({ mergeGate: { extraChecks: ["true"] } });
  x.put({ "docs/guide.md": 5, "NOTICE": 2 });
  const r = await x.mergeIt();
  assert.equal(r.status, "merged", r.detail);
  assert.equal(x.reviews.length, 0);
  assert.equal(r.reviewId, undefined);
  assert.deepEqual([x.lines.at(-1)!.class, x.lines.at(-1)!.classBy], ["inert", []]);
  // no configured extra check: not inert (CLS-3), the standard path (inert-like, small: Haiku advisory)
  const y = await gate();
  y.put({ "docs/guide.md": 5 });
  assert.equal((await y.mergeIt()).status, "merged");
  assert.equal(y.reviews.length, 1);
  assert.deepEqual([y.lines.at(-1)!.class, y.reviews[0]!.choice!.reviewer], ["standard", "haiku"]);
});

/** The overseer rig on a chosen Opus review; `sleeps` records every sleep but the 2 s polls (the backoffs). */
function retryRig() {
  const o = overseerRig();
  const sleeps: number[] = [], poll = o.d.sleep;
  o.d.sleep = async (ms) => { if (ms !== 2000) sleeps.push(ms); await poll(ms); };
  const choice: ReviewerChoice = { reviewer: "opus", binding: true, fresh: true, orthogonal: false };
  const reviews = () => o.h.lines().filter((l) => l.event === "review").map((l) => [l.attempt, l.member, l.outcome, l.fallback ?? null]);
  /** The i-th spawn (1-based) fails with `reason` once it runs. */
  const fail = (reason: string) => (i: number) => o.h.a.emit({ type: "error", name: `ovs-merge-${i}`, reason, ts: 0 });
  return { ...o, sleeps, choice, reviews, fail };
}

test("REV-9 retry", async () => {
  // local-first: a transient error (429/503/overloaded) on the first attempt → a second attempt after 5 s, approve → ok;
  // never the closed gate
  for (const reason of ["429 Too Many Requests", "503 Service Unavailable", "Overloaded"]) {
    const o = retryRig();
    let failed = 0;
    o.on.each = async () => {
      const n = o.h.a.apiSpawns.length;
      if (n === 1 && !failed++) o.fail(reason)(1);
      if (n === 2) await o.tool().execute(VALID);
    };
    const out = await o.run({ choice: o.choice, retryTransient: true });
    assert.equal(out.ok, true, reason);
    assert.deepEqual(o.sleeps, [5000], reason);
    assert.deepEqual(o.reviews(), [[1, "opus", "error", null], [2, "opus", "approve", null]], reason);
  }
  // three transient errors → backoffs 5 s and 20 s; the second attempt would rerun the same chosen member, so the last retry ends
  // the run (review lf56 m3: never a third retry): its line has `fallback: transient`, the run the existing `error` outcome
  const o = retryRig();
  const seen = new Set<number>();
  o.on.each = async () => { const n = o.h.a.apiSpawns.length; if (!seen.has(n)) { seen.add(n); o.fail("429 rate limit")(n); } };
  const out = await o.run({ choice: o.choice, retryTransient: true });
  assert.deepEqual(out, { ok: false, outcome: "error" });
  assert.deepEqual(o.sleeps, [5000, 20000]);
  assert.deepEqual(o.reviews(), [[1, "opus", "error", null], [2, "opus", "error", null], [3, "opus", "error", "transient"]]);
  // a non-transient error is not retried: the existing second attempt at once
  const p = retryRig();
  p.on.each = async () => { const n = p.h.a.apiSpawns.length; if (n === 1 && !seen.has(-1)) { seen.add(-1); p.fail("boom")(1); } if (n === 2) await p.tool().execute(VALID); };
  assert.equal((await p.run({ choice: p.choice, retryTransient: true })).ok, true);
  assert.deepEqual(p.sleeps, []);
  assert.deepEqual(p.reviews(), [[1, "opus", "error", null], [2, "opus", "approve", "error"]]);
  // no choice (a capped overseer): a transient error fails the attempt; the fallback member at once (`local-overseer`)
  const l = retryRig();
  l.on.each = async () => { const n = l.h.a.apiSpawns.length; if (n === 1 && !seen.has(-2)) { seen.add(-2); l.fail("429 Too Many Requests")(1); } if (n === 2) await l.tool().execute(VALID); };
  assert.equal((await l.run()).ok, true);
  assert.deepEqual(l.sleeps, []);
  assert.deepEqual(l.reviews(), [[1, "opus", "error", null], [2, "sonnet", "approve", "error"]]);
});

test("REV-9 retry: the local-first gate asks for the retries; legacy does not", async () => {
  const x = await gate();
  x.put({ "src/a.ts": 20 });
  assert.equal((await x.mergeIt()).status, "merged");
  assert.equal(x.reviews[0]!.retryTransient, true);
  // a branch without a node
  const b = await x.start("legacy");
  x.r.commit("legacy.ts", "a\n", "legacy", b.worktree);
  assert.equal((await x.merge({ branch: b.branch })).status, "merged");
  assert.equal(x.reviews.length, 2);
  assert.equal(x.reviews[1]!.retryTransient, undefined);
});

test("REV-9 attempt numbers count the steps, then the retries (review lf56 nit)", async () => {
  // no choice (a capped overseer): a first member without a model is skipped; the fallback's line is attempt 2, as before LF6.T13
  const o = retryRig();
  o.h.router.settings.models[o.h.router.settings.overseer.member]!.model = "";
  o.on.each = async () => { await o.tool().execute(VALID); };
  assert.equal((await o.run()).ok, true);
  assert.deepEqual(o.reviews(), [[2, "sonnet", "approve", "error"]]);
});

test("REV-9 an Esc during a backoff ends the run at once; network errors are transient (review lf56 nit)", async () => {
  const o = retryRig(), ac = new AbortController(), poll = o.d.sleep;
  // the backoff never ends by itself: only the abort can end the run
  o.d.sleep = async (ms) => { if (ms === 2000) return poll(ms); ac.abort(); await new Promise(() => undefined); };
  let failed = false;
  o.on.each = async () => { if (!failed) { failed = true; o.fail("read ECONNRESET")(1); } };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const out = await Promise.race([o.run({ choice: o.choice, retryTransient: true, signal: ac.signal }),
    new Promise((r) => { timer = setTimeout(() => r("hung"), 3000); })]).finally(() => clearTimeout(timer));
  assert.deepEqual(out, { ok: false, outcome: "aborted" });
  for (const reason of ["read ECONNRESET", "TypeError: fetch failed", "socket hang up"]) assert.equal(isTransient(reason), true, reason);
});

// LF14.T1 (REV-2; review lf56 m9): the gate draws E3 per review, through the node deps' `reviewArms(unit)` (the unit is the reviewed
// commit: a REVISE and a new commit is a new review), never from the session's arms. The review's arms go to its lines (`arms`).
test("REV-2 E3 per review", async () => {
  const x = await gate();
  const asked: string[] = [];
  const levels = ["sonnet", "opus"];
  x.nodes.reviewArms = (unit) => ({ E3: levels[asked.push(unit) - 1]! });
  x.nodes.arms = () => ({ E3: "sonnet" }); // a stray session arm: E3 has none, the gate never reads it
  x.put({ "src/a.ts": 100 });
  x.verdicts.push(REVISE);
  assert.equal((await x.mergeIt()).status, "revise");
  x.put({ "src/b.ts": 1 });
  assert.equal((await x.mergeIt()).status, "merged");
  assert.deepEqual(x.reviews.map((r) => [r.choice!.reviewer, r.arms]), [["sonnet", ["E3=sonnet"]], ["opus", ["E3=opus"]]]);
  assert.deepEqual(asked, x.reviews.map((r) => `feat:${r.commit}`), "one draw per review, keyed by its node and its commit");
  assert.equal(new Set(asked).size, 2);
  // the draw is made once for a review: its second attempt (the same commit) never asks again
  const y = await gate();
  const units: string[] = [];
  y.nodes.reviewArms = (unit) => { units.push(unit); return { E3: "sonnet" }; };
  y.put({ "src/a.ts": 100 });
  y.verdicts.push("fail", "fail");
  assert.equal((await y.mergeIt()).status, "error");
  assert.equal((await y.mergeIt()).status, "error");
  assert.equal(units.length, 2);
  assert.equal(units[0], units[1], "the same commit is the same review: the same unit, so the same draw");
  // the rigs' stub (`reviewArms: () => []`, a session without E3): the default level, no arms
  const z = await gate();
  z.put({ "src/a.ts": 100 });
  assert.equal((await z.mergeIt()).status, "merged");
  assert.deepEqual([z.reviews[0]!.choice!.reviewer, z.reviews[0]!.arms], ["opus", undefined]);
});

// LF14 review H1: a node merges into its parent by fast-forward, so the parent's tip is its last child's reviewed commit; the
// parent's own review (another diff, another approval key) must not share the child's draw: the unit is the node and the commit.
test("REV-2 E3 unit: a child's review and its parent's, at the same commit, are two draws", async () => {
  const x = nodeRig();
  const units: string[] = [];
  x.nodes.reviewArms = (unit) => { units.push(unit); return { E3: units.length === 1 ? "opus" : "sonnet" }; };
  const root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 } });
  x.r.commit("docs/auth.md", "one\ntwo\nthree\n", "plan", root.worktree);
  const child = await x.node({ parent: "auth", slug: "form", estimate: { kind: "code", lines: 2 } });
  // LF11.T8b: more than 150 lines, so the parent's merge up takes its integration review (CON-13)
  x.r.commit("form.ts", Array.from({ length: 160 }, (_, i) => `l${i}\n`).join(""), "form", child.worktree);
  assert.equal((await x.merge({ branch: child.branch })).status, "merged");
  assert.equal((await x.merge({ branch: root.branch })).status, "merged");
  const [a, b] = x.reviews;
  assert.equal(a!.commit, b!.commit, "the fast-forward made the parent's tip the child's reviewed commit");
  assert.deepEqual(units, [`auth.form:${a!.commit}`, `auth:${a!.commit}`]);
  assert.deepEqual(x.reviews.map((r) => r.arms), [["E3=opus"], ["E3=sonnet"]], "each review has its own draw");
});
// LF9.T8 (spec REV-9 b; design §5.6; D121): a review attempt that errs while quota-wait's `waits()` lists its provider waits the
// episode out (quota-wait's `end`, re-checked every 60 s), then reruns its step: no retry spent, never `fallback: error` for it.
test("REV-9 wait", async () => {
  const g = globalThis as { __quotaWait_v1?: unknown };
  const fns = new Set<(e: unknown) => void>(), active: Record<string, unknown>[] = [];
  g.__quotaWait_v1 = { version: 1, waits: () => [...active], subscribe(fn: (e: unknown) => void) { fns.add(fn); return () => void fns.delete(fn); } };
  try {
    const h = harness({ apiExt: true, policyApi: 3, extra: { argv: ["--model"], settings: parseSettings({ profile: "local-first",
      localFirst: { experimental: true }, experiments: { cloudOnlyShare: 0 } }, "0.4.0").settings } as never });
    const ctx = { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, model: { provider: "anthropic", id: "claude-opus-5-5" },
      sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } };
    h.f.fire("session_start", { reason: "startup" }, ctx);
    const spawns = () => h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-"));
    const at = new Date(h.clock.t + 3_600_000).toISOString();
    let phase = 0, spawnsAtEnd = -1;
    h.hooks.onSleep = () => {
      const n = spawns().length;
      if (phase === 0 && n === 1) {
        phase = 1; // the main's quota-wait holds the provider; the reviewer (without quota-wait) fails on the same window
        active.push({ waitId: "w1", sessionId: "s-x", provider: "anthropic", model: "claude-opus-5-5", window: "5h", resetAt: at, wakeAt: at,
          since: new Date(h.clock.t).toISOString(), role: "lead", mode: "hold" });
        h.a.emit({ type: "error", name: spawns()[0]!.args.name, reason: "Claude usage limit reached", ts: 0 });
      } else if (phase === 1 && n === 1) {
        phase = 2;
        spawnsAtEnd = n;
        active.length = 0;
        for (const f of [...fns]) f({ v: 1, ts: at, type: "end", sessionId: "s-x", provider: "anthropic", model: "claude-opus-5-5", waitId: "w1",
          window: "5h", resetAt: at, waitedMs: 1000, rearms: 0, role: "lead", mode: "hold", outcome: "resumed" });
      } else if (phase === 2 && n === 2) {
        phase = 3;
        void (spawns()[1]!.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute(VALID);
      }
    };
    const out = await h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work", submit: verdictSubmit(), retryTransient: true,
      choice: { reviewer: "opus", binding: true, fresh: true, orthogonal: false }, line: { class: "standard", reviewer: "opus" } });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(spawnsAtEnd, 1, "the rerun waited for the end");
    const reviews = h.lines().filter((l) => l.event === "review").map((l) => [l.attempt, l.member, l.outcome, l.fallback ?? null]);
    assert.deepEqual(reviews, [[1, "opus", "error", null], [2, "opus", "approve", null]]);
    assert.ok(h.sleeps.includes(60_000), JSON.stringify(h.sleeps.slice(0, 5)));
  } finally { delete g.__quotaWait_v1; }
});
// review rv-lf9 M1 (D125): quota-wait loaded in the reviewer child holds its failed turn until the reset: while `waits()` lists the
// child's session its attempt's clock (`overseer.timeoutSec`) stands and nothing nudges it; at the `end` the clock runs again. A
// held reviewer past timeoutSec is neither killed nor timed out (REV-9: never a closed gate for a quota episode).
test("REV-9 held", async () => {
  const g = globalThis as { __quotaWait_v1?: unknown };
  const fns = new Set<(e: unknown) => void>(), active: Record<string, unknown>[] = [];
  g.__quotaWait_v1 = { version: 1, waits: () => [...active], subscribe(fn: (e: unknown) => void) { fns.add(fn); return () => void fns.delete(fn); } };
  try {
    const h = harness({ apiExt: true, policyApi: 3, extra: { argv: ["--model"], settings: parseSettings({ profile: "local-first",
      localFirst: { experimental: true }, experiments: { cloudOnlyShare: 0 } }, "0.4.0").settings } as never });
    const ctx = { hasUI: true, ui: { notify: () => {}, setStatus: () => {} }, model: { provider: "anthropic", id: "claude-opus-5-5" },
      sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } };
    h.f.fire("session_start", { reason: "startup" }, ctx);
    const spawns = () => h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-"));
    const timeout = h.router.settings.overseer.timeoutSec * 1000, at = new Date(h.clock.t + 2 * timeout).toISOString();
    let phase = 0, t1 = 0, killedInHold = false;
    h.hooks.onSleep = () => {
      if (phase === 0 && spawns().length === 1) {
        phase = 1; // the child's first turn hits the exhausted window; its quota-wait holds the turn
        t1 = h.clock.t;
        const name = spawns()[0]!.args.name;
        h.a.emit({ type: "turn", name, ts: 0 });
        active.push({ waitId: "w1", sessionId: `s-${name}`, provider: "anthropic", model: "claude-opus-5-5", window: "5h", resetAt: at, wakeAt: at,
          since: new Date(h.clock.t).toISOString(), role: "lead", mode: "hold" });
      } else if (phase === 1 && h.clock.t - t1 > 1.5 * timeout) {
        phase = 2; // past timeoutSec: the reset; the held turn is resent and the child submits
        killedInHold = h.a.killed.length > 0;
        active.length = 0;
        for (const f of [...fns]) f({ v: 1, ts: at, type: "end", sessionId: `s-${spawns()[0]!.args.name}`, provider: "anthropic", model: "claude-opus-5-5",
          waitId: "w1", window: "5h", resetAt: at, waitedMs: 1.5 * timeout, rearms: 0, role: "lead", mode: "hold", outcome: "resumed" });
        void (spawns()[0]!.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute(VALID);
      }
    };
    const out = await h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work", submit: verdictSubmit(), retryTransient: true,
      choice: { reviewer: "opus", binding: true, fresh: true, orthogonal: false }, line: { class: "standard", reviewer: "opus" } });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(phase, 2);
    assert.equal(killedInHold, false, "not killed while held");
    assert.equal(spawns().length, 1, "one attempt");
    assert.deepEqual(h.a.sent.filter((m) => m.to === spawns()[0]!.args.name).map((m) => m.text), [], "no nudge while held");
    const reviews = h.lines().filter((l) => l.event === "review").map((l) => [l.attempt, l.member, l.outcome, l.fallback ?? null]);
    assert.deepEqual(reviews, [[1, "opus", "approve", null]]);
  } finally { delete g.__quotaWait_v1; }
});
// review rv-lf9 m6: T8's reruns are bounded: one per quota-wait episode (its `waitId`), and none for a spawn the actor refused (a
// member at its dailyCap or without a slot: deterministic, an episode does not change it).
function qwRig() {
  const g = globalThis as { __quotaWait_v1?: unknown };
  const fns = new Set<(e: unknown) => void>(), active: Record<string, unknown>[] = [];
  g.__quotaWait_v1 = { version: 1, waits: () => [...active], subscribe(fn: (e: unknown) => void) { fns.add(fn); return () => void fns.delete(fn); } };
  const h = harness({ apiExt: true, policyApi: 3, extra: { argv: ["--model"], settings: parseSettings({ profile: "local-first",
    localFirst: { experimental: true }, experiments: { cloudOnlyShare: 0 } }, "0.4.0").settings } as never });
  h.f.fire("session_start", { reason: "startup" }, { hasUI: true, ui: { notify: () => {}, setStatus: () => {} },
    model: { provider: "anthropic", id: "claude-opus-5-5" }, sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } });
  const at = new Date(h.clock.t + 3_600_000).toISOString();
  const w1 = { waitId: "w1", sessionId: "s-x", provider: "anthropic", model: "claude-opus-5-5", window: "5h", resetAt: at, wakeAt: at,
    since: new Date(h.clock.t).toISOString(), role: "lead", mode: "hold" };
  const end = () => { for (const f of [...fns]) f({ v: 1, ts: at, type: "end", sessionId: "s-x", provider: "anthropic", model: "claude-opus-5-5",
    waitId: "w1", window: "5h", resetAt: at, waitedMs: 1000, rearms: 0, role: "lead", mode: "hold", outcome: "resumed" }); };
  const spawns = () => h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-"));
  const run = (reviewer: "opus" | "sonnet" = "opus") => h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work", submit: verdictSubmit(),
    retryTransient: true, choice: { reviewer, binding: true, fresh: true, orthogonal: false }, line: { class: "standard", reviewer } });
  const reviews = () => h.lines().filter((l) => l.event === "review").map((l) => [l.attempt, l.member, l.outcome, l.fallback ?? null]);
  return { h, active, w1, end, spawns, run, reviews, close: () => { delete g.__quotaWait_v1; } };
}

test("REV-9 wait bounds", async () => {
  // one rerun per episode: the rerun errs while the same wait is listed again → no second wait-out, the next step runs
  const x = qwRig();
  try {
    let phase = 0, waitedAgain = false;
    x.h.hooks.onSleep = () => {
      const n = x.spawns().length;
      if (phase === 0 && n === 1) { phase = 1; x.active.push(x.w1); x.h.a.emit({ type: "error", name: x.spawns()[0]!.args.name, reason: "Claude usage limit reached", ts: 0 }); }
      else if (phase === 1 && n === 1) { phase = 2; x.active.length = 0; x.end(); }
      else if (phase === 2 && n === 2) { phase = 3; x.active.push(x.w1); x.h.a.emit({ type: "error", name: x.spawns()[1]!.args.name, reason: "Claude usage limit reached", ts: 0 }); }
      else if (phase === 3 && n === 2) { waitedAgain = true; x.active.length = 0; x.end(); }
      else if (phase === 3 && n === 3) { phase = 4; void (x.spawns()[2]!.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute(VALID); }
    };
    const out = await x.run();
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(waitedAgain, false, "the same episode is waited out once");
    assert.deepEqual(x.reviews(), [[1, "opus", "error", null], [2, "opus", "error", null], [3, "opus", "approve", "error"]]);
  } finally { x.close(); }
  // a spawn refusal during an episode: no wait-out, no rerun
  const y = qwRig();
  try {
    y.active.push(y.w1);
    y.h.a.control.spawnFail = "opus is at its dailyCap";
    let recheck = 0;
    y.h.hooks.onSleep = () => { if (y.h.sleeps.at(-1) === 60_000 && ++recheck === 3) { y.active.length = 0; y.end(); } };
    const out = await y.run();
    assert.deepEqual(out, { ok: false, outcome: "error", why: "opus is at its dailyCap" });
    assert.equal(recheck, 0, "no wait-out");
    assert.equal(y.h.a.apiSpawns.length, 2, "steps 1 and 2, no rerun");
  } finally { y.close(); }
});

// review rv-lf9 nit: a wait with a `scope` (quota-wait: a per-model window, such as one model family's weekly limit) holds only its
// own model: a Sonnet reviewer's error during an Opus-scoped episode is no episode of its own (the next step runs at once).
test("REV-9 wait scope", async () => {
  const x = qwRig();
  try {
    x.active.push({ ...x.w1, window: "7d", scope: "opus" });
    let waited = false;
    x.h.hooks.onSleep = () => {
      const n = x.spawns().length;
      if (x.h.sleeps.at(-1) === 60_000 && !waited) { waited = true; x.active.length = 0; x.end(); return; }
      if (n === 1 && !x.h.lines().some((l) => l.event === "review")) x.h.a.emit({ type: "error", name: x.spawns()[0]!.args.name, reason: "Claude usage limit reached", ts: 0 });
      if (n === 2) void (x.spawns()[1]!.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute(VALID);
    };
    const out = await x.run("sonnet");
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(waited, false, "an Opus-scoped wait does not hold a Sonnet review");
    assert.deepEqual(x.reviews(), [[1, "sonnet", "error", null], [2, "sonnet", "approve", "error"]]);
  } finally { x.close(); }
});

// LF18.T5 (spec REV-5): the E17 arm is on the lines of a review in an E17 stratum only (small, inert-like): a standard-tier or
// elevated review has neither the arm nor qwen, whatever the draw of its unit says.
test("REV-5 the arm is in-stratum only", async () => {
  const x = await gate();
  x.nodes.reviewArms = () => ({ E17: "qwen" });
  x.put({ "src/a.ts": 30 });
  assert.equal((await x.mergeIt()).status, "merged");
  assert.deepEqual([x.reviews[0]!.choice!.reviewer, x.reviews[0]!.choice!.stratum, x.reviews[0]!.arms], ["qwen", "small", ["E17=qwen"]]);
  // 100 lines: the standard tier (Opus): no qwen, no E17 arm although the unit drew it
  const y = await gate();
  y.nodes.reviewArms = () => ({ E3: "opus", E17: "qwen" });
  y.put({ "src/a.ts": 100 });
  assert.equal((await y.mergeIt()).status, "merged");
  assert.deepEqual([y.reviews[0]!.choice!.reviewer, y.reviews[0]!.arms], ["opus", ["E3=opus"]]);
  // an elevated change (a risk glob of main's policy) of 5 lines, small: Opus, no E17 arm
  const z = await gate();
  z.nodes.reviewArms = () => ({ E17: "qwen" });
  z.put({ ".pi/task-router-policy.json": JSON.stringify({ riskGlobs: ["src/pay/**"] }) }, z.r.dir);
  const n = await z.node({ slug: "pay", check: "test -f src/pay/a.ts", estimate: { kind: "code", lines: 10 } });
  z.put({ "src/pay/a.ts": 5 }, n.worktree);
  assert.equal((await z.merge({ branch: n.branch })).status, "merged");
  assert.deepEqual([z.reviews[0]!.line!.class, z.reviews[0]!.choice!.reviewer, z.reviews[0]!.arms], ["elevated", "opus", undefined]);
});

// LF18.T6 (REV-6, RND-7; design §5.4): a qwen review its server cannot run (down, no free slot, no answer in time) goes to the
// stratum's cloud reviewer, `fallback: local-unavailable`; the unit stays in its assigned arm (intention to treat).
const QWEN = { small: "qwen-local", cloud: "anthropic/claude-sonnet-5-5" };
type Placed = Extract<PolicyResult, { model: string }>;
function qwenRig(stratum: "small" | "inert-like") {
  const o = overseerRig();
  const choice: ReviewerChoice = { reviewer: "qwen", binding: stratum === "small", fresh: true, orthogonal: false, stratum };
  const line: ReviewFields = { class: "standard", classBy: [], tier: "small", actualTier: "small", reviewer: "qwen", binding: choice.binding };
  /** The accepted spawns that `answers` (by model) submit an approval at their first poll. */
  const done = new Set<string>();
  let answers = (_model: string): boolean => true;
  o.on.each = async () => {
    for (const s of o.h.a.apiSpawns) {
      const p = s.policy as { model?: string; childTools?: { execute(x: unknown): Promise<unknown> }[] } | undefined;
      if (s.result.ok && p?.childTools && !done.has(s.args.name) && answers(p.model!)) { done.add(s.args.name); await p.childTools[0]!.execute(VALID); }
    }
  };
  const run = () => o.run({ choice, line, arms: ["E17=qwen"], retryTransient: true });
  const reviews = () => o.h.lines().filter((l) => l.event === "review")
    .map((l) => ({ attempt: l.attempt, member: l.member, outcome: l.outcome, fallback: l.fallback ?? null, reviewer: l.reviewer, binding: l.binding, arms: l.arms }));
  const spawns = () => o.h.a.apiSpawns.map((s) => [s.result.ok, (s.policy as { model?: string } | undefined)?.model]);
  return { ...o, choice, run, reviews, spawns, only: (f: (model: string) => boolean) => { answers = f; } };
}

// `/force reviewer` on the local-first gate (a `choice`) sits *below* the class selection and *above* the class → tier →
// `localFirst.reviewers` map, REV-6's qwen → cloud reroute and the D123/D127 quota downgrade (Q1). What the class decided — no
// review, an elevated node's orthogonal check, binding versus advisory, the E3/E17 draws and the line's `reviewer` arm — is untouched.
test("/force reviewer (local-first gate): above the reviewers map, REV-6 and the quota downgrade; the arm stays on the line", async () => {
  const msg = "pi-task-router: the override wins over the class's reviewer";
  const HAIKU_MODEL = "anthropic/claude-haiku-5-5", SONNET_MODEL = "anthropic/claude-sonnet-5-5", OPUS_MODEL = "anthropic/claude-opus-5-5";
  const choice: ReviewerChoice = { reviewer: "opus", binding: true, fresh: true, orthogonal: false };
  const line: ReviewFields = { class: "standard", classBy: [], tier: "standard", actualTier: "large", reviewer: "opus", binding: true };
  /** An overseer on an Opus class; `localFirst.reviewers.opus` names the member the class would have run (`mapOpus`). */
  const gate = (member?: string, mapOpus = "sonnet") => {
    const o = overseerRig();
    o.h.router.settings.localFirst.reviewers.opus = mapOpus;
    o.d.force = forcePort(member === undefined ? undefined : reviewer(member)).port;
    o.on.each = async () => { await o.tool().execute(VALID); };
    return o;
  };
  // the class asks for Sonnet (the map) and the override says Haiku: Haiku runs, and the line still names the class's reviewer
  const x = gate("haiku");
  const res = await x.run({ choice, line, arms: ["E3=opus"] });
  assert.ok(res.ok, msg);
  assert.deepEqual([res.member, res.model], ["haiku", HAIKU_MODEL], `${msg}: the override, not the map`);
  assert.equal(x.spawned()[2], "high", `${msg}: the member's own highest effort`);
  const l = x.h.lines().find((c) => c.event === "review")!;
  assert.deepEqual([l.member, l.model, l.reviewer, l.binding, l.arms, l.fallback, l.forced, l.forceSource, l.routedModel],
    ["haiku", HAIKU_MODEL, "opus", true, ["E3=opus"], undefined, true, "command", SONNET_MODEL], `${msg}: its line`);
  // negative: the same class and the same map without an override review on the map's member, and its line names no force
  const y = gate();
  assert.ok((await y.run({ choice, line, arms: ["E3=opus"] })).ok, msg);
  assert.equal(y.spawned()[1], SONNET_MODEL, `${msg}: reviewers.opus`);
  const bare = y.h.lines().find((c) => c.event === "review")!;
  assert.deepEqual([bare.reviewer, bare.binding], ["opus", true], `${msg}: the class decides on its own`);
  for (const k of ["forced", "forceSource", "routedModel", "routedEffort"]) assert.ok(!(k in bare), `${msg}: ${k} without an override`);
  // an override of Sonnet on the default map: Sonnet runs where the class asked for Opus, the arm and the binding stay
  const z = gate("sonnet", "opus");
  assert.ok((await z.run({ choice, line })).ok, msg);
  assert.deepEqual([z.spawned()[1], z.spawned()[2]], [SONNET_MODEL, "xhigh"], msg);
  const zl = z.h.lines().find((c) => c.event === "review")!;
  assert.deepEqual([zl.member, zl.reviewer, zl.binding, zl.forced, zl.routedModel, zl.routedEffort],
    ["sonnet", "opus", true, true, OPUS_MODEL, "high"], msg);
  // REV-6 does not reroute an overridden reviewer: a qwen override whose server is down stays on qwen, both attempts, no fall back
  const q = qwenRig("small");
  q.h.health.health = 0;
  q.d.force = forcePort(reviewer("qwen-local")).port;
  assert.deepEqual(await q.run(), { ok: false, outcome: "error", why: "task-router: qwen-local is down (its health check fails)" }, msg);
  assert.deepEqual(q.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback, l.reviewer]),
    [[1, "qwen-local", "error", null, "qwen"], [2, "qwen-local", "error", "error", "qwen"]], `${msg}: no local-unavailable`);
  assert.deepEqual(q.spawns(), [[false, undefined], [false, undefined]], msg);
  // D123/D127: a quota gate that asks for a tier down is not offered one under the override, and its ask names the override's model
  const w = gate("opus", "opus");
  const asks: unknown[] = [];
  w.d.gate = { enter: async (g) => { asks.push([g.canDrop, (g.ask as { models?: string[] }).models]); return { decision: "downgrade", tier: 1, leave() {} }; }, inFlight: () => 0 };
  assert.ok((await w.run({ choice, line })).ok, msg);
  assert.deepEqual(asks, [[false, [OPUS_MODEL]]], `${msg}: no tier to drop to`);
  assert.deepEqual([w.spawned()[1], w.h.lines().find((c) => c.event === "review")!.reviewer], [OPUS_MODEL, "opus"], msg);
});

/** A rig that runs `choice` with `retryTransient`, on `line`: the backoffs it slept, its review lines and a way to end the
 *  i-th spawn (1-based) with `reason`. */
function retryOf(choice: ReviewerChoice, line?: ReviewFields) {
  const o = overseerRig();
  const sleeps: number[] = [], poll = o.d.sleep;
  o.d.sleep = async (ms) => { if (ms !== 2000) sleeps.push(ms); await poll(ms); };
  const reviews = () => o.h.lines().filter((l) => l.event === "review")
    .map((l) => [l.attempt, l.member, l.outcome, l.fallback ?? null, l.forced === true]);
  const fail = (reason: string) => (i: number) => o.h.a.emit({ type: "error", name: `ovs-merge-${i}`, reason, ts: 0 });
  return { ...o, sleeps, reviews, fail, run: () => o.run({ choice, line, retryTransient: true }) };
}

// review lf56 m3 under the override: the override's member is what every attempt of the run asks for, so its transient retries
// end the run at the last retry (`fallback: transient`) instead of running a fourth attempt on the same member (Q1) — and
// REV-6's "no retry on a failed local server" does not break them, since the override's member is what was asked for.
test("/force reviewer: REV-9 retries under the override end the run at its last retry, and the qwen break does not apply", async () => {
  const msg = "pi-task-router: the override's retries end the run, never a fourth attempt";
  const qwen: ReviewerChoice = { reviewer: "qwen", binding: true, fresh: true, orthogonal: false, stratum: "small" };
  const line: ReviewFields = { class: "standard", classBy: [], tier: "small", actualTier: "small", reviewer: "qwen", binding: true };
  // three transient errors on a qwen class under a `qwen-local` override: three attempts on it, the last `transient`, the run `error`
  const x = retryOf(qwen, line);
  x.d.force = forcePort(reviewer("qwen-local")).port;
  const seen = new Set<number>();
  x.on.each = async () => { const n = x.h.a.apiSpawns.length; if (!seen.has(n)) { seen.add(n); x.fail("429 rate limit")(n); } };
  assert.deepEqual(await x.run(), { ok: false, outcome: "error" }, msg);
  assert.deepEqual(x.sleeps, [5000, 20000], `${msg}: both backoffs, the retries ran`);
  assert.deepEqual(x.reviews(), [
    [1, "qwen-local", "error", null, true], [2, "qwen-local", "error", null, true], [3, "qwen-local", "error", "transient", true],
  ], `${msg}: the last retry ends the run`);
  // negative: the same class without the override gets no retry at all — REV-6 reroutes it to the stratum's cloud reviewer
  const y = retryOf(qwen, line);
  let first = true;
  y.on.each = async () => {
    const n = y.h.a.apiSpawns.length;
    if (n === 1 && first) { first = false; y.fail("429 rate limit")(n); }
    if (n === 2) await y.tool().execute(VALID);
  };
  assert.ok((await y.run()).ok, msg);
  assert.deepEqual(y.sleeps, [], `${msg}: no retry on a failed local server`);
  assert.deepEqual(y.reviews(), [
    [1, "qwen-local", "error", null, false], [2, "sonnet", "approve", "local-unavailable", false],
  ], `${msg}: REV-6 reroutes instead`);
});

// Q1: the quota fallback still runs under the override, on the override's ask (its provider and model, no tier to drop to).
// A queue for a slot or a wait for the reset holds the attempt and then goes; a deny or an Esc ends it with its review line,
// and that line still names the override and the routed pick it replaced.
test("/force reviewer under the quota gate: its ask is the override's, a waited-out queue goes, a deny keeps `forced` on its line", async () => {
  const msg = "pi-task-router: the quota gate still runs under the override, on its ask";
  const HAIKU_MODEL = "anthropic/claude-haiku-5-5", SONNET_MODEL = "anthropic/claude-sonnet-5-5";
  const choice: ReviewerChoice = { reviewer: "opus", binding: true, fresh: true, orthogonal: false };
  const line: ReviewFields = { class: "standard", classBy: [], tier: "standard", actualTier: "large", reviewer: "opus", binding: true };
  /** An overseer on an Opus class (the map says Sonnet) under a Haiku override, with a gate that answers `decision` and
   *  records its ask; `wait` ms pass inside it, as a queue for a slot or a wait for the reset would. */
  const gated = (decision: "go" | "deny" | "aborted", wait = 0, member?: string) => {
    const o = overseerRig();
    o.h.router.settings.localFirst.reviewers.opus = "sonnet";
    o.d.force = forcePort(member === undefined ? undefined : reviewer(member)).port;
    o.on.each = async () => { await o.tool().execute(VALID); };
    const asks: unknown[][] = [];
    o.d.gate = { enter: async (g) => {
      asks.push([g.provider, g.hold, g.canDrop, (g.ask as { models?: string[] }).models]);
      o.h.clock.t += wait;
      return { decision, leave() {} };
    }, inFlight: () => 0 };
    const reviews = () => o.h.lines().filter((l) => l.event === "review")
      .map((l) => [l.outcome, l.member, l.forced === true, l.forceSource ?? null, l.routedModel ?? null, l.routedEffort ?? null]);
    return { o, asks, reviews, run: () => o.run({ choice, line }) };
  };
  // a queue for a slot and a wait for the reset: the attempt is held, then goes — the review runs on the override's member
  const g = gated("go", 120_000, "haiku");
  assert.ok((await g.run()).ok, msg);
  assert.deepEqual(g.asks, [["anthropic", true, false, [HAIKU_MODEL]]], `${msg}: the override's provider and model, no tier to drop`);
  assert.deepEqual(g.reviews(), [["approve", "haiku", true, "command", SONNET_MODEL, "xhigh"]], `${msg}: the wait did not stop it`);
  // a deny: no spawn, and the attempt's line still carries the override and the pick the class had made
  const d = gated("deny", 0, "haiku");
  assert.deepEqual(await d.run(), { ok: false, outcome: "error", why: "the quota fallback denied the contact" }, msg);
  assert.equal(d.o.h.a.apiSpawns.length, 0, msg);
  assert.deepEqual(d.reviews(), [
    ["error", "haiku", true, "command", SONNET_MODEL, "xhigh"], ["error", "haiku", true, "command", SONNET_MODEL, "xhigh"],
  ], `${msg}: both denied attempts keep their line's force`);
  // an Esc at the gate: the same line, and the run is aborted
  const a = gated("aborted", 0, "haiku");
  assert.deepEqual(await a.run(), { ok: false, outcome: "aborted" }, msg);
  assert.deepEqual(a.reviews(), [["error", "haiku", true, "command", SONNET_MODEL, "xhigh"]], msg);
  // negative: the same class without the override is asked for the map's member and may drop a tier; nothing is forced
  const n = gated("deny", 0);
  assert.ok(!(await n.run()).ok, msg);
  assert.deepEqual([n.asks[0]![0], n.asks[0]![2], (n.asks[0]![3] as string[])[0]], ["anthropic", true, SONNET_MODEL], `${msg}: the class's own ask`);
  assert.ok((n.asks[0]![3] as string[]).length > 1, `${msg}: a tier below it to drop to`);
  assert.deepEqual(n.reviews(), [
    ["error", "sonnet", false, null, null, null], ["error", "sonnet", false, null, null, null],
  ], `${msg}: no force on its line`);
});

test("REV-6 qwen's server is down or has no free slot → the stratum's cloud reviewer (small: Sonnet, binding)", async () => {
  for (const [why, down] of [["down", () => ({ health: 0 })], ["busy", () => ({ slots: 503 })]] as const) {
    const x = qwenRig("small");
    Object.assign(x.h.health, down());
    const out = await x.run();
    assert.equal(out.ok && out.member, "sonnet", why);
    assert.deepEqual(x.spawns(), [[false, undefined], [true, QWEN.cloud]], why);
    // qwen's refused attempt, then Sonnet's on the line that says why: the arm (RND-7) and the stratum's `binding` stay
    assert.deepEqual(x.reviews(), [
      { attempt: 1, member: "qwen-local", outcome: "error", fallback: null, reviewer: "qwen", binding: true, arms: ["E17=qwen"] },
      { attempt: 2, member: "sonnet", outcome: "approve", fallback: "local-unavailable", reviewer: "sonnet", binding: true, arms: ["E17=qwen"] },
    ], why);
  }
});

// rv-lf18m minor 1: the slot timeout is the request's leaving the local queue by the actor's hook timeout (`slotTimedOut`, `holds`), seen
// at the next poll, not the run clock's timeout: a request that waits runs on no clock (D125's way), so the hook timeout (600 s)
// comes before the run's (900 s) with the defaults. The virtual clock is the rig's `sleep`.
test("REV-6 qwen's request leaves the local queue by the hook timeout (the slot timeout) → Sonnet; a transient error is no retry on qwen", async () => {
  const x = qwenRig("small");
  x.only((model) => model !== "llama/qwen3.8"); // the qwen child never submits
  const t0 = x.h.clock.t, at = () => x.h.clock.t - t0, WAIT = 700_000; // the request waits 700 s, then the hook timeout ends the wait
  x.d.queued = (name) => name === "ovs-merge-1" && at() < WAIT;
  x.d.slotTimedOut = (name) => name === "ovs-merge-1" && at() >= WAIT;
  const out = await x.run();
  assert.equal(out.ok && out.member, "sonnet");
  assert.ok(at() < 900_000, `the fall back came at the hook timeout (${at()} ms), not at the run's own`);
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]),
    [[1, "qwen-local", "timeout", null], [2, "sonnet", "approve", "local-unavailable"]]);
  assert.deepEqual(x.reviews().map((l) => l.arms), [["E17=qwen"], ["E17=qwen"]]);
  // a transient provider error of the qwen child: no backoff, no retry on a server that failed; the cloud reviewer at once
  const y = qwenRig("small");
  const slept: number[] = [], poll = y.d.sleep;
  y.d.sleep = async (ms) => { if (ms !== 2000) slept.push(ms); await poll(ms); };
  y.h.a.control.spawnFail = undefined;
  const on = y.on.each!;
  y.on.each = async () => {
    if (y.h.a.apiSpawns.length === 1 && !y.reviews().length) y.h.a.emit({ type: "error", name: "ovs-merge-1", reason: "503 Service Unavailable", ts: 0 });
    await on();
  };
  const b = await y.run();
  assert.deepEqual([b.ok && b.member, slept], ["sonnet", []]);
  assert.deepEqual(y.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "error", null], [2, "sonnet", "approve", "local-unavailable"]]);
});

// rv-lf18 M1 (REV-6, RND-7): only an outage falls back: a refused spawn, a provider error, a timeout while the request still waits in
// the local queue. A qwen child that idles twice without a verdict, or that runs out of time on the stream, is qwen's own result (as
// `invalid` is): attempt 2 stays on qwen, so the cloud reviewer's verdict never masks the treatment effect.
test("REV-6 idle twice without a verdict is qwen's own result: attempt 2 on qwen, no local-unavailable", async () => {
  const x = qwenRig("small");
  const turn = () => x.h.a.emit({ type: "turn", name: "ovs-merge-1", ts: 0 });
  x.script.push(turn, turn); // busy, idle (the reminder), busy, idle: the second idle ends the attempt
  x.only(() => x.h.a.apiSpawns.length >= 2); // qwen answers its second attempt
  const out = await x.run();
  assert.equal(out.ok && out.member, "qwen-local");
  assert.deepEqual(x.h.a.sent.map((m) => m.text), ["Submit with submit_verdict."]);
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback, l.reviewer, l.arms]), [
    [1, "qwen-local", "error", null, "qwen", ["E17=qwen"]],
    [2, "qwen-local", "approve", "error", "qwen", ["E17=qwen"]],
  ]);
  assert.deepEqual(x.spawns().map(([, model]) => model), ["llama/qwen3.8", "llama/qwen3.8"]);
});

// rv-lf18m minor 2: a `kill` event (someone ended the review) and a child gone from the list are qwen's own result too, not outages.
test("REV-6 a kill of the qwen child is qwen's own result: attempt 2 on qwen, no local-unavailable", async () => {
  const x = qwenRig("small");
  const on = x.on.each!;
  x.on.each = async () => {
    if (x.h.a.apiSpawns.length === 1 && !x.reviews().length) x.h.a.emit({ type: "kill", name: "ovs-merge-1", ts: 0 });
    else await on();
  };
  const out = await x.run();
  assert.equal(out.ok && out.member, "qwen-local", JSON.stringify(out));
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "error", null], [2, "qwen-local", "approve", "error"]]);
  assert.deepEqual(x.spawns().map(([, model]) => model), ["llama/qwen3.8", "llama/qwen3.8"]);
});

test("REV-6 a qwen child gone from the actor's list is qwen's own result: attempt 2 on qwen, no local-unavailable", async () => {
  const x = qwenRig("small");
  const on = x.on.each!;
  x.on.each = async () => {
    const i = x.h.a.agents.findIndex((a) => a.name === "ovs-merge-1");
    if (x.h.a.apiSpawns.length === 1 && i >= 0) x.h.a.agents.splice(i, 1);
    else await on();
  };
  const out = await x.run();
  assert.equal(out.ok && out.member, "qwen-local", JSON.stringify(out));
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "error", null], [2, "qwen-local", "approve", "error"]]);
  assert.deepEqual(x.spawns().map(([, model]) => model), ["llama/qwen3.8", "llama/qwen3.8"]);
});

test("REV-6 a wait in the local queue is off the run clock: a request granted after more than overseer.timeoutSec still answers on qwen", async () => {
  const x = qwenRig("small");
  const t0 = x.h.clock.t, at = () => x.h.clock.t - t0, WAIT = 2_000_000; // 2000 s in the queue, the run's limit is 900 s
  x.d.queued = (name) => name === "ovs-merge-1" && at() < WAIT;
  x.only(() => at() >= WAIT); // qwen answers once its request is granted
  const out = await x.run();
  assert.equal(out.ok && out.member, "qwen-local", JSON.stringify(out));
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "approve", null]]);
  assert.deepEqual(x.spawns().map(([, model]) => model), ["llama/qwen3.8"]);
});

test("REV-6 the slot timeout ends only a qwen choice's attempt: a cloud reviewer's ticket is never cut at it", async () => {
  const x = qwenRig("small");
  const t0 = x.h.clock.t;
  x.d.slotTimedOut = () => true; // whatever the local queue says, a Sonnet review has none
  x.only(() => x.h.clock.t - t0 >= 10_000); // it answers at its sixth poll, not the first
  const out = await x.ov.run({ role: "merge", input: "review this", cwd: "/wt", submit: verdictSubmit(), retryTransient: true,
    choice: { reviewer: "sonnet", binding: true, fresh: true, orthogonal: false } });
  assert.equal(out.ok && out.member, "sonnet", JSON.stringify(out));
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "sonnet", "approve", null]]);
});

test("REV-6 the run clock still runs outside the queue: 800 s waiting, then 900 s of run time ends the attempt, on qwen", async () => {
  const x = qwenRig("small");
  const t0 = x.h.clock.t, WAIT = 800_000;
  x.d.queued = (name) => name === "ovs-merge-1" && x.h.clock.t - t0 < WAIT;
  x.only(() => false);
  const out = await x.run();
  assert.deepEqual(out, { ok: false, outcome: "timeout" });
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "timeout", null], [2, "qwen-local", "timeout", "error"]]);
  const ms = x.h.lines().filter((l) => l.event === "review").map((l) => l.durationMs as number);
  assert.ok(ms[0]! >= WAIT + 896_000 && ms[0]! < WAIT + 904_000, `attempt 1 ran ${ms[0]} ms: the wait, then the run's limit (within two polls of the sum)`);
});

test("REV-6 a run timeout outside the local queue is qwen's own result: both attempts on qwen, the run times out", async () => {
  const x = qwenRig("small");
  x.only(() => false); // qwen never submits, and its request never waited (`queued` is absent)
  const out = await x.run();
  assert.deepEqual(out, { ok: false, outcome: "timeout" });
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]),
    [[1, "qwen-local", "timeout", null], [2, "qwen-local", "timeout", "error"]]);
  assert.deepEqual(x.spawns().map(([, model]) => model), ["llama/qwen3.8", "llama/qwen3.8"]);
});

test("REV-6 any provider error of the qwen child (not only a transient one) is an outage → the cloud reviewer", async () => {
  const x = qwenRig("small");
  const on = x.on.each!;
  x.on.each = async () => {
    if (x.h.a.apiSpawns.length === 1 && !x.reviews().length) x.h.a.emit({ type: "error", name: "ovs-merge-1", reason: "model failed to load", ts: 0 });
    await on();
  };
  const out = await x.run();
  assert.equal(out.ok && out.member, "sonnet");
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "error", null], [2, "sonnet", "approve", "local-unavailable"]]);
});

// rv-lf18m minor 1 (REV-6): the shell, with the real queue (`holds`) and the fake actor's hook timeout on the same virtual clock as the
// overseer's polls (no real-time timer). A local child holds the stream; the qwen review's request waits behind it; `freeAtMs`: when that
// child's request ends (never: absent). The review's request is sent once, at its first poll.
async function queuedReview(o: { hookTimeoutSec?: number; freeAtMs?: number }) {
  const h = harness({ apiExt: true, policyApi: 3, extra: { argv: ["--model"], settings: parseSettings({ profile: "local-first",
    localFirst: { experimental: true }, experiments: { cloudOnlyShare: 0 } }, "0.4.0").settings } as never });
  h.virtualHookTimer();
  h.f.fire("session_start", { reason: "startup" }, { hasUI: true, ui: { notify: () => {}, setStatus: () => {} },
    model: { provider: "anthropic", id: "claude-opus-5-5" }, sessionManager: { getSessionId: () => "s-x", getBranch: () => [] } });
  h.router.settings.models["qwen-local"]!.slots = 4;
  if (o.hookTimeoutSec !== undefined) h.router.settings.localFirst.localQueue.hookTimeoutSec = o.hookTimeoutSec;
  const c1 = accepted(await h.a.spawn({ name: "c1", task: card({ kind: "scout" }) } as never)) as Placed;
  const r1 = await h.a.request("c1", c1, {});
  const spawns = () => h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-"));
  const t0 = h.clock.t;
  let asked = false, freed = false;
  const answer = (s: { policy?: unknown }) => void (s.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute(VALID);
  h.hooks.onSleep = () => {
    const [first, second] = spawns();
    if (first?.result.ok && !asked) { asked = true; void h.a.request(first.args.name, first.policy as Placed, { n: 1 }); }
    if (o.freeAtMs !== undefined && !freed && h.clock.t - t0 >= o.freeAtMs) { freed = true; h.a.usage("c1", r1.requestId); }
    // qwen answers once its request was sent; the cloud reviewer (the second spawn) answers at once
    if (first?.result.ok && h.a.requests.some((r) => r.name === first.args.name && r.outcome === "sent")) answer(first);
    if (second?.result.ok) answer(second);
  };
  const out = await h.router.overseer.run({ role: "merge", input: "review this", cwd: "/work", submit: verdictSubmit(), retryTransient: true,
    choice: { reviewer: "qwen", binding: true, fresh: true, orthogonal: false, stratum: "small" }, arms: ["E17=qwen"],
    line: { class: "standard", tier: "small", actualTier: "small", reviewer: "qwen", binding: true } });
  const reviews = h.lines().filter((l) => l.event === "review").map((l) => [l.attempt, l.member, l.outcome, l.fallback ?? null]);
  return { h, out, reviews, elapsed: h.clock.t - t0 };
}

test("REV-6 the shell: a qwen review whose request leaves the local queue by the hook timeout falls back (the slot timeout), before the run's own", async () => {
  const { h, out, reviews, elapsed } = await queuedReview({}); // hookTimeoutSec 600 < overseer.timeoutSec 900, nobody frees the stream
  assert.equal(out.ok && out.member, "sonnet", JSON.stringify(out));
  assert.deepEqual(reviews, [[1, "qwen-local", "timeout", null], [2, "sonnet", "approve", "local-unavailable"]]);
  assert.ok(elapsed >= 600_000 && elapsed < 610_000, `the fall back came at the hook timeout (${elapsed} ms)`);
  assert.deepEqual(h.lines().filter((l) => l.event === "lqueue").map((l) => [l.waiter, l.outcome]), [["review", "timeout"]]);
});

test("REV-6 the shell: a wait in the queue is off the run clock: granted after 1000 s (hook timeout 1500 s, run limit 900 s), qwen answers", async () => {
  const { h, out, reviews, elapsed } = await queuedReview({ hookTimeoutSec: 1500, freeAtMs: 1_000_000 });
  assert.equal(out.ok && out.member, "qwen-local", JSON.stringify(out));
  assert.deepEqual(reviews, [[1, "qwen-local", "approve", null]]);
  assert.ok(elapsed >= 1_000_000 && elapsed < 1_030_000, `${elapsed} ms`);
  assert.deepEqual(h.lines().filter((l) => l.event === "lqueue").map((l) => [l.waiter, l.outcome]), [["review", "granted"]]);
});

// rv-lf18 n3: a qwen member without a model ran no attempt: the cloud reviewer's attempt is numbered 1, not 2 (no phantom attempt; its line
// says `local-unavailable`).
test("REV-6 a qwen member without a model: the cloud attempt is attempt 1, local-unavailable (n3)", async () => {
  const x = qwenRig("small");
  x.h.router.settings.models["qwen-local"]!.model = "";
  const out = await x.run();
  assert.equal(out.ok && out.member, "sonnet");
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback, l.arms]), [[1, "sonnet", "approve", "local-unavailable", ["E17=qwen"]]]);
});

// rv-lf18 n4: a fallen-back review whose cloud retries ran out keeps `local-unavailable` on its last line (the E17 fallback is the unit's
// identity, RND-7); `transient` stands for a run that did not fall back.
test("REV-6 the last line of a fallen-back review whose transient retries ran out stays local-unavailable (n4)", async () => {
  const x = qwenRig("small");
  x.h.health.health = 0; // qwen's server is down: Sonnet runs, and fails with a provider limit each time
  const on = x.on.each!;
  let answered = 0;
  x.on.each = async () => {
    for (const s of x.h.a.apiSpawns.slice(answered)) { answered++; if (s.result.ok) x.h.a.emit({ type: "error", name: s.args.name, reason: "503 Service Unavailable", ts: 0 }); }
    await on();
  };
  const out = await x.run();
  assert.equal(out.ok, false);
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [
    [1, "qwen-local", "error", null], [2, "sonnet", "error", "local-unavailable"], [3, "sonnet", "error", "local-unavailable"], [4, "sonnet", "error", "local-unavailable"]]);
  // without a fall back, the same limit gives the retries' last line `transient`, as before
  const y = overseerRig();
  const o2 = y.on.each;
  let seen = 0;
  y.on.each = async () => {
    for (const s of y.h.a.apiSpawns.slice(seen)) { seen++; if (s.result.ok) y.h.a.emit({ type: "error", name: s.args.name, reason: "503 Service Unavailable", ts: 0 }); }
    await o2?.();
  };
  await y.run({ choice: { reviewer: "sonnet", binding: true, fresh: true, orthogonal: false }, retryTransient: true });
  assert.equal(y.h.lines().filter((l) => l.event === "review").at(-1)!.fallback, "transient");
});

// rv-lf18m minor 4 (PE-6 a): qwen's own failure first, then an outage, then the cloud reviewer's retries: `attempt` reaches 5, every line after the fall
// back `local-unavailable` (the consumer's LOGS.md says "reaches 3").
test("REV-6 attempt numbers: qwen's own failure, an outage, then the cloud reviewer's two retries are attempts 1–5 (PE-6 a)", async () => {
  const x = qwenRig("small");
  let answered = 0;
  x.on.each = async () => {
    for (const sp of x.h.a.apiSpawns.slice(answered)) {
      answered++;
      if (!sp.result.ok) continue;
      if (answered === 1) x.h.a.emit({ type: "kill", name: sp.args.name, ts: 0 }); // attempt 1: qwen's own (a kill)
      else x.h.a.emit({ type: "error", name: sp.args.name, reason: "503 Service Unavailable", ts: 0 }); // qwen again: down; then Sonnet: limits
    }
  };
  const out = await x.run();
  assert.equal(out.ok, false);
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [
    [1, "qwen-local", "error", null], [2, "qwen-local", "error", "error"],
    [3, "sonnet", "error", "local-unavailable"], [4, "sonnet", "error", "local-unavailable"], [5, "sonnet", "error", "local-unavailable"]]);
});

// rv-lf18 n2: the steer ticket's quota ask is a `corrective` contact: the kind its contact line has (the rule treats it as the open-ended or
// bounded non-review it is, as before: `worker` and `corrective` are both outside S43's reviews).
test("the quota ask of a steer ticket is a corrective contact (n2)", async () => {
  const x = overseerRig();
  const asks: string[] = [];
  x.d.gate = { enter: async (g) => { asks.push(g.ask.kind); return { decision: "go", leave() {} }; }, inFlight: () => 0 };
  x.on.each = async () => { const s = x.h.a.apiSpawns.at(-1); if (s?.result.ok) await (s.policy as { childTools: { execute(v: unknown): unknown }[] }).childTools[0]!.execute(VALID); };
  const out = await x.run({ role: "steer", submit: verdictSubmit() });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(asks, ["corrective"]);
});

test("REV-6 the inert-like stratum falls back to Haiku, advisory", async () => {
  const x = qwenRig("inert-like");
  x.h.health.health = 0;
  const out = await x.run();
  assert.equal(out.ok && out.member, "haiku");
  assert.deepEqual(x.spawns(), [[false, undefined], [true, "anthropic/claude-haiku-5-5"]]);
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.fallback, l.reviewer, l.binding, l.arms]), [
    [1, "qwen-local", null, "qwen", false, ["E17=qwen"]],
    [2, "haiku", "local-unavailable", "haiku", false, ["E17=qwen"]],
  ]);
});

test("REV-6 an invalid qwen verdict is no outage: qwen runs again; a cloud reviewer never changes", async () => {
  // qwen ran and answered badly: its own result (attempt 2 on qwen, `error` as for every chosen reviewer), no switch
  const x = qwenRig("small");
  x.only((model) => model !== "llama/qwen3.8");
  const bad = x.on.each!;
  x.on.each = async () => {
    const s = x.h.a.apiSpawns.at(-1);
    const p = s?.policy as { model?: string; childTools?: { execute(v: unknown): Promise<unknown> }[] } | undefined;
    if (s?.result.ok && p?.model === "llama/qwen3.8" && !x.reviews().some((l) => l.attempt === Number(s.args.name.split("-")[2]))) {
      for (let k = 0; k < 3; k++) await p.childTools![0]!.execute({ nope: k });
    }
    await bad();
  };
  const out = await x.run();
  assert.equal(out.ok, false);
  assert.deepEqual(x.reviews().map((l) => [l.attempt, l.member, l.outcome, l.fallback]), [[1, "qwen-local", "invalid", null], [2, "qwen-local", "invalid", "error"]]);
  // a Sonnet choice that fails has no further tier: attempt 2 on Sonnet, `error`, never `local-unavailable`
  const y = overseerRig();
  y.h.a.control.spawnFail = "boom";
  const o = await y.run({ choice: { reviewer: "sonnet", binding: true, fresh: true, orthogonal: false } });
  assert.equal(o.ok, false);
  assert.deepEqual(y.h.lines().filter((l) => l.event === "review").map((l) => [l.attempt, l.member, l.fallback ?? null]), [[1, "sonnet", null], [2, "sonnet", "error"]]);
});

test("RND-7 a unit's recorded level is the assigned one, also after a fallback (E17)", async () => {
  // the qwen-arm unit that fell back to Sonnet: every line of its review says E17=qwen, though Sonnet ran it (intention to treat);
  // the cloud-arm unit's lines say E17=cloud, and the two differ only in who ran, never in the level they are recorded at
  const qwen = qwenRig("small");
  qwen.h.health.health = 0;
  await qwen.run();
  const cloud = qwenRig("small");
  const choice: ReviewerChoice = { reviewer: "sonnet", binding: true, fresh: true, orthogonal: false, stratum: "small" };
  await cloud.ov.run({ role: "merge", input: "x", cwd: "/wt", submit: verdictSubmit(), choice, arms: ["E17=cloud"], retryTransient: true });
  assert.deepEqual(qwen.reviews().map((l) => [l.member, l.arms]), [["qwen-local", ["E17=qwen"]], ["sonnet", ["E17=qwen"]]]);
  assert.deepEqual(cloud.reviews().map((l) => [l.member, l.fallback, l.arms]), [["sonnet", null, ["E17=cloud"]]]);
});

// LF18.T7 (REV-7; design §5.4): qwen's review is bounded like every reviewer's: the triad payload, read-only tools, the harness'
// verdict tool, a fresh session (never the author's), its requests through the local queue.
test("REV-7 qwen's review is bounded: the triad payload, read-only tools, the verdict tool, a fresh session, the local queue", async () => {
  // the gate: the same payload shape in both arms of a small review (goal, the check with the red run, numstat, diff) and the verdict tool
  const shape = async (arm: "qwen" | "cloud") => {
    const x = await gate();
    x.nodes.reviewArms = () => ({ E17: arm });
    x.put({ "src/a.ts": 30 });
    assert.equal((await x.mergeIt()).status, "merged");
    const r = x.reviews[0]!;
    assert.equal(r.choice!.reviewer, arm === "qwen" ? "qwen" : "sonnet");
    assert.equal(r.submit.name, "submit_verdict");
    assert.notEqual(r.cwd, r.worktree, "the reviewer's cwd is the main checkout, never the tree under review");
    return (r.input as string).split("\n").filter((l) => /^(Goal: |Check: |Red run at base: |Risky paths: |Numstat:|Diff )/.test(l)).map((l) => l.split(/[: ]/)[0]);
  };
  const triad = await shape("qwen");
  assert.deepEqual(triad.filter((w, k) => triad.indexOf(w) === k), ["Goal", "Check", "Red", "Risky", "Numstat", "Diff"]);
  assert.deepEqual(triad, await shape("cloud"), "the qwen review reads what the cloud reviewer reads");
  // the ticket: a stronger server holds the stream (a local child), the qwen review waits behind it and passes the queue
  const o = qwenRig("small");
  o.h.router.settings.models["qwen-local"]!.slots = 4;
  const c1 = accepted(await o.h.a.spawn({ name: "c1", task: card({ kind: "scout" }) } as never)) as Placed;
  assert.equal(c1.model, "llama/qwen3.8");
  await o.h.a.request("c1", c1, {});
  let asked = false;
  o.on.each = async () => {
    const s = o.h.a.apiSpawns.at(-1)!;
    if (!s.result.ok || asked) return;
    asked = true;
    const p = s.policy as Placed;
    const req = o.h.a.request(s.args.name, p, { n: 1 });
    await new Promise((res) => setImmediate(res));
    assert.equal(o.h.a.held().length, 1, "the review's request waits while the child holds the stream");
    o.h.clock.t += 1000;
    o.h.a.emit({ type: "kill", name: "c1", ts: 0 });
    assert.equal((await req).outcome, "sent");
    await p.childTools![0]!.execute(VALID);
  };
  const out = await o.run();
  assert.equal(out.ok && out.member, "qwen-local");
  const s = o.h.a.apiSpawns.at(-1)!, p = s.policy as Placed;
  assert.equal(p.model, "llama/qwen3.8");
  assert.deepEqual(p.tools, ["read", "grep", "find", "ls"], "read-only tools");
  assert.deepEqual(p.childTools!.map((t) => t.name), ["submit_verdict"], "the verdict is the harness' tool");
  for (const tool of ["bash", "edit", "write", "spawn_subagent"]) assert.match(String(p.toolGuard!(tool, {}) ?? ""), /not available/, tool);
  for (const tool of ["read", "grep", "submit_verdict"]) assert.equal(p.toolGuard!(tool, {}), undefined, tool);
  // a fresh child of its own (a router-issued name and an own system prompt), not a message to the author's session
  assert.match(s.args.name, /^ovs-merge-\d+$/);
  assert.equal(s.args.systemPrompt, PROMPT.merge);
  assert.deepEqual(o.h.a.sent.filter((m) => m.to !== s.args.name), []);
  assert.deepEqual(o.h.a.apiSpawns.map((x) => x.args.name), [s.args.name]);
  // the request hook is the local queue's (the same `holds`, role `review`), and it waited behind the child
  assert.equal(typeof p.beforeRequest, "function");
  assert.deepEqual(o.h.lines().filter((l) => l.event === "lqueue").map((l) => [l.taskId, l.waiter, l.holder, l.waitedMs, l.outcome]),
    [[s.args.name, "review", "child", 1000, "granted"]]);
});
