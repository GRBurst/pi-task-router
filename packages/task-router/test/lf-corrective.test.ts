// CON-6 (LF8.T10): the corrective contact, the ladder's bounded step after the split: an overseer ticket (role `corrective`,
// Sonnet for a standard package, Opus for an elevated one) reads the goal, the check, the last failures (≤ 4 kB) and the focal
// diff (≤ 8 kB) and submits a revised card (`submit_correction`); a fresh local child runs it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CORRECTION_BYTES, correctionCheck, correctiveInput } from "../core/local/corrective.ts";
import { nodeOf, type Node, type SplitChild, type SplitPlan } from "../core/local/tree.ts";
import { card, provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

const ROOT = { slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } };
const plan = (files: string[]): SplitPlan => ({ summary: "one package", children: [
  { slug: "form", goal: "build the login form", files, estimate: { kind: "code", lines: 60 }, check: "true" }] });
const REVISED = (files: string[]): SplitChild => ({ slug: "form", goal: "build the login form with a test fixture", files,
  estimate: { kind: "code", lines: 40 }, check: "true" });

/** A package node auth.form with a routed child p1 and a large commit in its worktree; the overseer's spawns are answered with
 *  `corrections` (one submit each, in turn). */
async function corrective(files = ["lib/form/**"]) {
  const s = treeRig(LF, undefined, { apiExt: true });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s.start(ROOT);
  assert.equal((await s.call("split", plan(files) as never)).isError, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  const p1 = await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "do the form",
    task: card({ kind: "implement", files: [files[0]!.replace("**", "a.ts")], package: "auth.form" } as never) });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  const n = nodeOf(s.h.router.tree.tree(), "auth.form")!;
  const big = Array.from({ length: 1200 }, (_, i) => `export const line${i} = "${"z".repeat(20)}";`).join("\n");
  s.r.commit(files[0]!.replace("**", "big.ts"), `${big}\n`, "the child's work", n.worktree);
  const corrections: unknown[] = [], replies: unknown[] = [];
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    // an elevated split's plan review (CON-3) is approved
    const v = sp.args.name.startsWith("ovs-plan-review-") ? { verdict: "approve", reasons: ["fine"] } : corrections.shift();
    if (sp.result.ok && submit && v !== undefined) void (async () => { for (const x of Array.isArray(v) ? v : [v]) replies.push(await submit.execute(x)); })();
  };
  const enter = (failure: string) => s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure });
  return { ...s, n, corrections, replies, enter, p1: s.h.a.apiSpawns.find((x) => x.args.name === "p1")!,
    ovs: () => s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-corrective-")),
    lines: (event: string) => s.h.lines().filter((l) => l.event === event && (event !== "contact" || l.kind === "corrective")) };
}
/** The payload's section after the line starting with `from`, up to the line starting with `to` (or the end). */
const section = (text: string, from: string, to?: string): string => {
  const lines = text.split("\n"), a = lines.findIndex((l) => l.startsWith(from)), b = to ? lines.findIndex((l, i) => i > a && l.startsWith(to)) : -1;
  assert.ok(a >= 0, `no line ${from}`);
  return lines.slice(a + 1, b < 0 ? undefined : b).join("\n");
};

test("CON-6", async () => {
  const s = await corrective();
  assert.equal((await s.enter("first: 2 tests failing")).step, "split");
  s.corrections.push({ rootCause: "the form test needs a fixture", card: REVISED(["lib/form/**"]) });
  const r = await s.enter("second: the fixture is missing");
  assert.equal(r.step, "corrective", r.detail);
  // one bounded ticket: role corrective, Sonnet (a standard package), the overseer's read-only tools, submit_correction
  assert.equal(s.ovs().length, 1);
  const sp = s.ovs()[0]!, policy = sp.policy as { model?: string; tools?: string[]; childTools?: { name: string }[] };
  assert.match(sp.args.name, /^ovs-corrective-/);
  assert.equal(policy.model, s.h.router.settings.models.sonnet!.model);
  assert.deepEqual(policy.tools, s.h.router.settings.overseer.tools);
  assert.deepEqual(policy.childTools?.map((t) => t.name), ["submit_correction"]);
  assert.ok(String(sp.args.systemPrompt).includes("submit_correction"));
  // the payload: the goal, the check, the last failures, the focal diff (cut at 8 kB)
  const input = String(sp.args.message), lines = input.split("\n");
  assert.ok(lines.some((l) => l.startsWith("Corrective contact for package auth.form ")), input.slice(0, 400));
  assert.ok(lines.some((l) => l === "Goal: build the login form"));
  assert.ok(lines.some((l) => l === "Check: true"));
  const failures = section(input, "The last failures", "The focal diff");
  assert.ok(failures.includes("first: 2 tests failing") && failures.includes("second: the fixture is missing"), failures);
  assert.ok(failures.indexOf("first") < failures.indexOf("second"));
  const diff = section(input, "The focal diff");
  assert.ok(diff.includes("+export const line0 "), diff.slice(0, 300));
  assert.ok(diff.length <= 8 * 1024, `${diff.length}`);
  assert.ok(!diff.includes("line1199"), "the diff is cut");
  // one corrective contact and its review line
  const contacts = s.lines("contact");
  assert.deepEqual(contacts.map((l) => [l.node, l.kind, l.shape, l.member, l.class, l.round, l.outcome]),
    [["auth.form", "corrective", "bounded", "sonnet", "standard", 1, "revise"]]);
  assert.equal(typeof contacts[0]!.reviewId, "string");
  const reviews = s.lines("review").filter((l) => l.role === "corrective");
  assert.deepEqual(reviews.map((l) => [l.taskId, l.member, l.outcome]), [[contacts[0]!.reviewId, "sonnet", "revise"]]);
  assert.equal(nodeOf(s.h.router.tree.tree(), "auth.form")!.contacts.corrective, 1);
  // a fresh local child with the revised card, placed as the package's first child was
  const fresh = s.h.a.apiSpawns.at(-1)!;
  assert.match(fresh.args.name, /^form-corrective-/);
  assert.equal(fresh.result.ok, true, JSON.stringify(fresh.result));
  const task = fresh.args.task as { package?: string; files?: string[]; acceptance?: string[] };
  assert.equal(task.package, "auth.form");
  assert.deepEqual(task.files, ["lib/form/**"]);
  assert.deepEqual(task.acceptance, ["build the login form with a test fixture"]);
  assert.ok(fresh.args.message.startsWith("Package auth.form: build the login form with a test fixture\n"), fresh.args.message);
  assert.ok(fresh.args.message.includes("the form test needs a fixture"), fresh.args.message);
  assert.equal((fresh.policy as { model?: string }).model, (s.p1.policy as { model?: string }).model);
  assert.deepEqual(s.lines("ladder").map((l) => [l.step, l.outcome]), [["split", "started"], ["corrective", "started"]]);
});

test("CON-6: an elevated package's corrective is Opus", async () => {
  const s = await corrective(["src/auth/form/**"]);
  await s.enter("first");
  s.corrections.push({ rootCause: "r", card: REVISED(["src/auth/form/**"]) });
  assert.equal((await s.enter("second")).step, "corrective");
  assert.equal((s.ovs()[0]!.policy as { model?: string }).model, s.h.router.settings.models.opus!.model);
  assert.deepEqual(s.lines("contact").map((l) => [l.member, l.class]), [["opus", "elevated"]]);
});

test("CON-6: an invalid correction is re-asked once; a failed contact is an error step and the ladder climbs on", async () => {
  const s = await corrective();
  await s.enter("first");
  const outside = { rootCause: "r", card: REVISED(["lib/other/**"]) };
  s.corrections.push([outside, outside]);
  const r = await s.enter("second");
  // the corrective could not run: the hand-off is next (no action yet: an error step too), then stop
  assert.equal(s.replies.length, 2);
  assert.match(JSON.stringify(s.replies[0]), /outside the contract of auth\.form/);
  assert.deepEqual(s.lines("contact").map((l) => [l.kind, l.outcome]), [["corrective", "invalid"]]);
  assert.deepEqual(s.lines("ladder").map((l) => [l.step, l.outcome]).slice(0, 2), [["split", "started"], ["corrective", "error"]]);
  assert.ok(!s.h.a.apiSpawns.some((x) => x.args.name.startsWith("form-corrective-")));
  assert.notEqual(r.step, "corrective");
});

test("CON-6: the revised card is the package's own", () => {
  const n = { id: "auth.form", parent: "auth", depth: 1, kind: "leaf", branch: "lm/auth.form", worktree: "/r/w", base: "0".repeat(40),
    profile: "local-first", estimate: { lines: 60, kind: "code" }, state: "active", started: [], merged: [], contacts: {}, ladder: ["split"],
    effort: "xhigh" } as Node;
  const contract = plan(["lib/form/**"]).children[0]!;
  const ok = correctionCheck({ rootCause: "r", card: REVISED(["lib/form/x/**"]) }, n, contract);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const why = (x: unknown): string => { const c = correctionCheck(x, n, contract); assert.equal(c.ok, false); return (c as { reasons: string[] }).reasons.join("; "); };
  assert.match(why({ rootCause: "r", card: { ...REVISED(["lib/form/**"]), slug: "other" } }), /card\.slug: the package's slug is form/);
  assert.match(why({ rootCause: "r", card: { ...REVISED(["lib/form/**"]), check: "npm test" } }), /card\.check: the gate runs the contract's check `true`/);
  assert.match(why({ rootCause: "r", card: REVISED(["lib/other/**"]) }), /outside the contract of auth\.form/);
  assert.match(why({ rootCause: "", card: REVISED(["lib/form/**"]) }), /rootCause/);
  assert.match(why({ card: REVISED(["lib/form/**"]) }), /rootCause/);
  // a node already split, at the depth cap: the card is still checked as one package, not as a split of the node
  assert.equal(correctionCheck({ rootCause: "r", card: REVISED(["lib/form/**"]) }, { ...n, depth: 3, state: "active" }, contract).ok, true);
});

test("CON-6: the payload is bounded: the newest failures within 4 kB, never the transcript", () => {
  const n = { id: "auth.form", depth: 1, base: "a".repeat(40), ladder: ["split"] } as unknown as Node;
  const contract = plan(["lib/form/**"]).children[0]!;
  const old = `old ${"x".repeat(3000)}`, newest = `newest ${"y".repeat(3000)} END`;
  const input = correctiveInput(n, contract, [old, newest], "+a\n".repeat(5000));
  const failures = section(input, "The last failures", "The focal diff");
  assert.ok(failures.length <= CORRECTION_BYTES.failures, `${failures.length}`);
  assert.ok(failures.endsWith("END"), failures.slice(-50));
  assert.ok(section(input, "The focal diff").length <= CORRECTION_BYTES.diff);
  assert.ok(input.length <= CORRECTION_BYTES.failures + CORRECTION_BYTES.diff + 1024, `${input.length}`);
});
