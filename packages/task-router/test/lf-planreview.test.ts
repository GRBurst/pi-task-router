// Local-first plan LF8.T4a (spec CON-12 a, §2.3; plan S49): the plan-review verdict, pure. `approve` keeps the plan; a valid
// `amend` (validated as the split it replaces, `validateSplit`) is the new plan; anything else is invalid with its reasons. The
// reviewer is Opus for an elevated node, else Sonnet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planReviewer, planReviewVerdict } from "../core/local/planreview.ts";
import { parseSettings } from "../core/settings.ts";
import { accepted, card } from "./harness.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyAmendment, contractOf, replay, type Node, type SplitChild, type SplitPlan, type TreeOp } from "../core/local/tree.ts";
import { normalizeSplit, renderSplit, splitFile } from "../core/local/split.ts";
import { LF, treeRig, type Reply } from "./tree-rig.ts";

const CAPS = { maxDepth: 3, maxChildren: 5, planLines: 150 };
const kid = (slug: string, over: Partial<SplitChild> = {}): SplitChild =>
  ({ slug, goal: "add the parser", files: ["src/form/parse.ts"], estimate: { lines: 80, kind: "code" }, check: "npm test", ...over });
const plan = (over: Partial<SplitPlan> = {}): SplitPlan => ({ summary: "parser, then the CLI", children: [kid("parser"), kid("cli")], ...over });
/** The node under review: its split is committed (state `split`), as when the ticket runs. */
const node = (over: Partial<Node> = {}): Node => ({ id: "auth.form", parent: "auth", depth: 1, kind: "plan", branch: "lm/auth.form",
  worktree: "/r/w/auth.form", base: "0".repeat(40), profile: "local-first", estimate: { lines: 0, kind: "plan" }, state: "split",
  split: plan(), started: [], merged: [], contacts: {}, ladder: [], effort: "xhigh", ...over });
const CONTRACT: SplitChild = { slug: "form", goal: "the form", files: ["src/form/**", "test/form.test.ts"], estimate: { lines: 200, kind: "plan" },
  check: "npm test", forbidden: ["src/db/**"] };
const ctx = { caps: CAPS, contract: CONTRACT };

test("verdict: approve keeps the plan", () => {
  assert.deepEqual(planReviewVerdict({ verdict: "approve", reasons: ["the split is fine"] }, node(), ctx), { ok: true, plan: null, reasons: ["the split is fine"] });
  assert.deepEqual(planReviewVerdict({ verdict: "approve", reasons: [] }, node(), ctx), { ok: true, plan: null, reasons: [] });
});

test("verdict: a valid amendment is the new plan, normalised", () => {
  const amend = plan({ summary: "parser, form, CLI", children: [kid("parser"), kid("form-ui", { files: ["src/form/ui/**"] }), kid("cli")] });
  const r = planReviewVerdict({ verdict: "amend", amend: { ...amend, extra: 1 }, reasons: ["the UI is its own package"] }, node(), ctx);
  // an unknown key of the amendment is not schema-valid: the verdict is invalid
  assert.equal(r.ok, false);
  const v = planReviewVerdict({ verdict: "amend", amend, reasons: ["the UI is its own package"] }, node(), ctx);
  assert.deepEqual(v, { ok: true, plan: amend, reasons: ["the UI is its own package"] });
  // the amendment is validated as the split it replaces: the node being split already is no violation
  assert.deepEqual(planReviewVerdict({ verdict: "amend", amend, reasons: [] }, node({ split: plan() }), ctx).ok, true);
  // without a contract (a root) only the S37 rules apply
  assert.equal(planReviewVerdict({ verdict: "amend", amend: plan({ children: [kid("a", { files: ["lib/x.ts"] })] }), reasons: [] },
    node({ id: "auth", parent: undefined, depth: 0, branch: "lm/auth" }), { caps: CAPS }).ok, true);
});

test("verdict: an invalid amendment is invalid with the split's reasons", () => {
  const six = plan({ children: ["a", "b", "c", "d", "e", "f"].map((s) => kid(s)) });
  const r = planReviewVerdict({ verdict: "amend", amend: six, reasons: ["more packages"] }, node(), ctx);
  assert.equal(r.ok, false);
  assert.deepEqual(r.ok ? [] : r.reasons, ["amend: children: 6; a split has 1 to maxChildren 5"]);
  // a child outside the node's contract (TREE-15) or inside its forbidden
  const out = planReviewVerdict({ verdict: "amend", amend: plan({ children: [kid("other", { files: ["src/other.ts"] })] }), reasons: [] }, node(), ctx);
  assert.deepEqual(out.ok ? [] : out.reasons, ["amend: children[0].files: src/other.ts is outside the contract of auth.form (src/form/**, test/form.test.ts)"]);
  const db = planReviewVerdict({ verdict: "amend", amend: plan({ children: [kid("db", { files: ["src/db/x.ts"] })] }), reasons: [] }, node(), { caps: CAPS, contract: { ...CONTRACT, files: ["src/**"] } });
  assert.match(db.ok ? "" : db.reasons.join("\n"), /^amend: children\[0\]\.files: src\/db\/x\.ts is in the forbidden of auth\.form/);
  // a node past its plan (merged, blocked) takes no amendment
  const merged = planReviewVerdict({ verdict: "amend", amend: plan(), reasons: [] }, node({ state: "merged" }), ctx);
  assert.deepEqual(merged.ok ? [] : merged.reasons, ["amend: node auth.form is merged: only an active node splits"]);
  // an amendment too deep for the caps
  const deep = planReviewVerdict({ verdict: "amend", amend: plan(), reasons: [] }, node({ depth: 3 }), ctx);
  assert.match(deep.ok ? "" : deep.reasons.join("\n"), /maxDepth 3/);
});

test("verdict: a malformed verdict is invalid", () => {
  const reasons = (x: unknown) => { const r = planReviewVerdict(x, node(), ctx); assert.equal(r.ok, false, JSON.stringify(x)); return r.ok ? [] : r.reasons; };
  assert.deepEqual(reasons({ verdict: "amend", reasons: [] }), ["amend: an amend verdict needs the amended plan"]);
  assert.deepEqual(reasons({ verdict: "approve", amend: plan(), reasons: [] }), ["amend: an approve verdict carries no amendment"]);
  assert.match(reasons({ verdict: "revise", reasons: [] }).join("\n"), /^\$\.verdict: must be one of approve, amend/);
  assert.match(reasons({ verdict: "approve" }).join("\n"), /^\$\.reasons: is required/);
  assert.match(reasons({ verdict: "approve", reasons: ["1", "2", "3", "4", "5", "6"] }).join("\n"), /\$\.reasons: /);
  assert.match(reasons({ verdict: "approve", reasons: ["x".repeat(201)] }).join("\n"), /\$\.reasons\[0\]: /);
  assert.match(reasons(null).join("\n"), /^\$: must be object/);
  assert.match(reasons("approve").join("\n"), /^\$: must be object/);
});

test("verdict: the reviewer is Opus iff the node is elevated, else Sonnet (S49)", () => {
  assert.equal(planReviewer("elevated"), "opus");
  assert.equal(planReviewer("standard"), "sonnet");
  assert.equal(planReviewer("inert"), "sonnet");
});

// LF8.T4b (spec CON-12 b; plan S49): at a plan-review point (CON-3), after `split` commits the plan: one bounded ticket, role
// `plan-review`, Sonnet (Opus for an elevated node); payload = the canonical split JSON, the node's goal and contract, the caps;
// the overseer's read-only tools; no child starts before the verdict (TREE-5: the split op marks the node `pendingPlanReview`,
// the verdict's contact op clears it); one counted `contact` line. A 1-child standard split is no plan-review point.
const ROOT = { slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } };
const TWO: SplitPlan = { summary: "form, then docs", children: [
  { slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" },
  { slug: "docs", goal: "document it", files: ["docs/login.md"], estimate: { lines: 0, kind: "inert" }, check: "true" },
] };
/** A local-first session whose actor answers a plan review with the next scripted verdict (default approve), after `during`.
 *  `everywhere` (F4): E9 on and the settings parsed for every factor, so the plan review runs at every depth and a package
 *  child's own split is a review point too. */
const E9_ON = { enabled: true, weights: [1, 0] }, LATER = "9.9.9"; // every factor available, whatever the release
function reviewed(everywhere = false) {
  const raw = everywhere ? { ...LF, experiments: { cloudOnlyShare: 0, factors: { E9: E9_ON } } } : LF;
  const s = treeRig(raw, undefined, { apiExt: true, ...(everywhere && { extra: { settings: parseSettings(raw, LATER).settings } }) });
  const verdicts: unknown[] = [], replies: { text: string; isError?: boolean; terminate?: boolean }[] = [], spawns = () => s.h.a.apiSpawns;
  const hooks: { during?: () => Promise<unknown> } = {};
  let answered = 0, busy: Promise<unknown> | undefined;
  s.h.hooks.onSleep = () => {
    if (spawns().length <= answered) return;
    if (hooks.during && !busy) { busy = hooks.during().finally(() => { hooks.during = undefined; }); return; }
    if (hooks.during) return; // wait for `during` to settle
    const sp = spawns()[answered++]!;
    const submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    const v = verdicts.shift() ?? { verdict: "approve", reasons: ["fine"] }; // an array: one submit each (a re-ask)
    if (sp.result.ok && submit) void (async () => { for (const x of Array.isArray(v) ? v : [v]) replies.push(await submit.execute(x) as never); })();
  };
  return { ...s, verdicts, replies, spawns, hooks, contacts: () => s.h.lines().filter((l) => l.event === "contact") };
}

test("ticket", async () => {
  const s = reviewed();
  assert.equal((await s.start(ROOT)).isError, undefined);
  let during: Reply | undefined;
  s.hooks.during = async () => { during = await s.start({ parent: "auth", child: "form" }); };
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  // no child before the verdict
  assert.equal(during?.isError, true);
  assert.match(during!.content[0]!.text, /plan review of auth is pending/);
  // one bounded ticket: role plan-review, Sonnet (a standard node), the overseer's read-only tools, submit_plan_review
  assert.equal(s.spawns().length, 1);
  const sp = s.spawns()[0]!, policy = sp.policy as { model?: string; tools?: string[]; childTools?: { name: string }[] };
  assert.match(sp.args.name, /^ovs-plan-review-/);
  assert.equal(policy.model, s.h.router.settings.models.sonnet!.model);
  assert.deepEqual(policy.tools, s.h.router.settings.overseer.tools);
  assert.deepEqual(policy.childTools?.map((t) => t.name), ["submit_plan_review"]);
  assert.ok(String(sp.args.systemPrompt).includes("submit_plan_review"));
  // the payload: the node, its goal and contract (none: the root), the caps, the canonical split JSON
  const input = String(sp.args.message).split("\n");
  assert.ok(input[0]!.startsWith("Plan review of node auth "), input[0]);
  assert.ok(input.some((l) => l.startsWith("Goal: add a login form")));
  assert.ok(input.some((l) => l.startsWith("Contract: none (the root)")));
  assert.ok(input.some((l) => l.startsWith("Caps: maxDepth 3, maxChildren 5, planLines 150")));
  assert.ok(String(sp.args.message).endsWith(renderSplit("auth", TWO)), "the canonical split JSON closes the payload");
  // the review line and the counted contact
  const rv = s.h.lines().filter((l) => l.event === "review");
  assert.deepEqual(rv.map((l) => [l.role, l.member, l.outcome]), [["plan-review", "sonnet", "approve"]]);
  assert.deepEqual(s.contacts().map((l) => [l.node, l.kind, l.shape, l.member, l.round, l.outcome, l.class, l.reviewId]),
    [["auth", "plan-review", "bounded", "sonnet", 1, "approve", "standard", rv[0]!.taskId]]);
  const auth = s.h.router.tree.tree().nodes.auth!;
  assert.equal(auth.contacts["plan-review"], 1);
  assert.equal(auth.pendingPlanReview, undefined);
  // after the verdict the children start
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  // the split's reply names the verdict, the gate it cleared and what the verdict meant
  assert.deepEqual(split.details.review, { verdict: "approve", reasons: ["fine"], meaning: "the reviewer approved the plan",
    state: "cleared", childrenMayStart: true });
});

test("ticket: no plan-review point, no ticket", async () => {
  const s = reviewed();
  await s.start(ROOT);
  const one = await s.call("split", { summary: "one", children: [TWO.children[0]!] } as never);
  assert.equal(one.isError, undefined, one.content[0]!.text);
  assert.equal(s.spawns().length, 0);
  assert.deepEqual(s.contacts(), []);
  assert.equal(s.h.router.tree.tree().nodes.auth!.pendingPlanReview, undefined);
  assert.equal(one.details.review, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
});

// LF8.T4c (CON-12 c): an amendment replaces the unstarted children as one tree op `split` (`amend`), the split file recommitted
// path-limited (D66), one `split` line `reason: review`; an invalid amendment is re-asked once, then the reviewed plan stands
// (`contact.outcome = invalid`). Property: for any verdict, the tree keeps TREE-2 (caps) and TREE-3 (replay = live tree).
const AMEND: SplitPlan = { summary: "form, its tests, then docs", children: [TWO.children[0]!,
  { slug: "tests", goal: "test the form", files: ["test/form.test.ts"], estimate: { lines: 40, kind: "code" }, check: "true" }, TWO.children[1]!] };

test("amend", async () => {
  const s = reviewed();
  await s.start(ROOT);
  const auth0 = s.h.router.tree.tree().nodes.auth!;
  // a staged file of the node's worktree stays out of both split commits (path-limited, D66)
  s.r.commit("src/other.ts", "x\n", "other", auth0.worktree);
  writeFileSync(join(auth0.worktree, "src/other.ts"), "y\n");
  s.r.git(["add", "src/other.ts"], auth0.worktree);
  s.verdicts.push({ verdict: "amend", amend: AMEND, reasons: ["the form needs its tests"] });
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  const auth = s.h.router.tree.tree().nodes.auth!, file = splitFile(s.h.router.settings.plans.dir, "auth");
  assert.deepEqual(auth.split, normalizeSplit(AMEND));
  assert.equal(auth.pendingPlanReview, undefined);
  // the reply names the amended children and the amendment's commit
  assert.deepEqual(split.details.children, ["form", "tests", "docs"]);
  assert.deepEqual(split.details.review, { verdict: "amend", reasons: ["the form needs its tests"],
    meaning: "the reviewer replaced the plan: the reply's children are the amended ones", state: "cleared", childrenMayStart: true });
  assert.equal(split.details.commit, s.r.git(["rev-parse", "HEAD"], auth.worktree));
  // the file recommitted: two path-limited commits on the node's branch, the amended plan last
  assert.equal(s.r.git(["show", "--name-only", "--format=", "HEAD"], auth.worktree), file);
  assert.equal(s.r.git(["show", "--name-only", "--format=", "HEAD~1"], auth.worktree), file);
  assert.equal(s.r.git(["show", `HEAD:${file}`], auth.worktree) + "\n", renderSplit("auth", AMEND));
  assert.equal(s.r.git(["diff", "--cached", "--name-only"], auth.worktree), "src/other.ts");
  // one tree op `split` (amend), one `split` line reason review, the contact's outcome amend
  const ops = s.ops().filter((o) => o.op === "split");
  assert.deepEqual(ops.map((o) => [o.node, o.amend, o.plan.children.length]), [["auth", undefined, 2], ["auth", true, 3]]);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => [l.node, l.reason, l.children]),
    [["auth", "choice", 2], ["auth", "review", 3]]);
  assert.deepEqual(s.contacts().map((l) => l.outcome), ["amend"]);
  // the amended children start; the replaced plan's are gone
  assert.equal((await s.start({ parent: "auth", child: "tests" })).isError, undefined);
});

test("amend: an invalid amendment is re-asked once, then the plan stands", async () => {
  const s = reviewed();
  await s.start(ROOT);
  const bad = { verdict: "amend", amend: { summary: "none", children: [] }, reasons: ["drop all"] };
  s.verdicts.push([bad, bad]);
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  assert.equal(s.spawns().length, 1, "the re-ask is the ticket's one resubmit");
  assert.deepEqual(s.replies.map((r) => [r.isError, /resubmit$/.test(r.text), r.terminate === true]), [[true, true, false], [true, false, true]]);
  const auth = s.h.router.tree.tree().nodes.auth!;
  assert.deepEqual(auth.split, normalizeSplit(TWO));
  assert.equal(auth.pendingPlanReview, undefined);
  assert.deepEqual(s.ops().filter((o) => o.op === "split").length, 1);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "split").map((l) => l.reason), ["choice"]);
  assert.deepEqual(s.contacts().map((l) => [l.kind, l.outcome]), [["plan-review", "invalid"]]);
  assert.equal(split.details.review.verdict, "invalid");
  assert.deepEqual(split.details.children, ["form", "docs"]);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
});

// Issue docs/local-mode/issue-split-tree-entry-friction.md §3: a reply carrying `review` means the review is over, the gate is
// cleared and the children may start — which `{"verdict":"invalid","reasons":[]}` does not say. The reply carries the state the
// tree holds after the review (never anything derived from the verdict), whether the children may start, and what the verdict was.
test("the reply says the gate is cleared and what the verdict meant", async () => {
  const ok = reviewed();
  await ok.start(ROOT);
  const split = await ok.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  assert.deepEqual(split.details.review, { verdict: "approve", reasons: ["fine"], meaning: "the reviewer approved the plan",
    state: "cleared", childrenMayStart: true });
  // the verdict an operator misreads: invalid after the one re-ask, and the opposite of what it reads like
  const bad = reviewed();
  await bad.start(ROOT);
  const nonsense = { verdict: "nonsense", reasons: [] };
  bad.verdicts.push([nonsense, nonsense]);
  const no = await bad.call("split", TWO as never);
  assert.equal(no.isError, undefined, no.content[0]!.text);
  assert.equal(no.details.review.verdict, "invalid");
  assert.deepEqual(no.details.review.reasons, []);
  assert.equal(no.details.review.state, "cleared");
  assert.equal(no.details.review.childrenMayStart, true);
  assert.ok(no.details.review.meaning.includes("re-ask"), no.details.review.meaning);
  assert.equal((await bad.start({ parent: "auth", child: "form" })).isError, undefined);
});

// CON-7 (tree.ts:85: a node the ladder stopped takes no further contact): the contact the review ends with is refused, so
// `pendingPlanReview` stays and the reply must not collapse that into "cleared". It is the one way that happens: a contact the
// store refuses on a stale instance leaves the tree already cleared (treestore.ts moves the tree before it appends), which the
// M1 test below pins. The reply names that cause beside the verdict, so `approve` next to `pending` is not a contradiction.
test("the reply keeps a refused contact pending: no child starts", async () => {
  const s = reviewed();
  await s.start(ROOT);
  assert.equal(s.h.router.tree.apply({ op: "ladder", node: "auth", step: "stop" }), undefined);
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  assert.equal(s.spawns().length, 1, "the review still runs; only its contact is refused");
  assert.equal(s.h.router.tree.tree().nodes.auth!.pendingPlanReview, true);
  assert.equal(split.details.review.state, "pending");
  assert.equal(split.details.review.childrenMayStart, false);
  assert.equal(split.details.review.verdict, "approve");
  assert.ok(split.details.review.meaning.includes("ladder"), split.details.review.meaning);
  const child = await s.start({ parent: "auth", child: "form" });
  assert.equal(child.isError, true);
  assert.match(child.content[0]!.text, /plan review of auth is pending/);
});

// F4: `submit_split` runs the same `splitNode`, so its reply carries the same `review` object — and the message it sends the main
// must not tell the main to start children while the gate stands.
test("submit_split: the reply and the message carry the gate", async () => {
  const kid = (slug: string) => ({ slug, goal: `the ${slug}`, files: [`src/form/${slug}.ts`], estimate: { lines: 20, kind: "code" }, check: "true" });
  const two = { summary: "a and b", children: [kid("a"), kid("b")] };
  /** A package child of `auth` submits its own split; `stopped`: its node's ladder stopped it before the submission. */
  const run = async (stopped: boolean) => {
    const s = reviewed(true);
    assert.equal((await s.start(ROOT)).isError, undefined);
    assert.equal((await s.call("split", TWO as never)).isError, undefined);
    const form = await s.start({ parent: "auth", child: "form" });
    assert.equal(form.isError, undefined, form.content[0]!.text);
    if (stopped) assert.equal(s.h.router.tree.apply({ op: "ladder", node: "auth.form", step: "stop" }), undefined);
    const r = accepted(await s.h.a.spawn({ name: "p1", task: card({ package: "auth.form" }) } as never));
    const out = await r.childTools![0]!.execute(two);
    const told = s.h.f.sent.map((m: { msg?: { content?: unknown } }) => String(m.msg?.content)).filter((t) => t.startsWith("Package auth.form split itself"));
    return { v: JSON.parse(out.text) as Record<string, any>, told, isError: out.isError, text: out.text };
  };
  const open = await run(false);
  assert.deepEqual([open.isError, open.v.review.verdict, open.v.review.state, open.v.review.childrenMayStart],
    [undefined, "approve", "cleared", true], open.text);
  assert.equal(open.told.length, 1, open.told.join("\n"));
  assert.ok(open.told[0]!.includes('start_branch({parent: "auth.form", child: <slug>})'), open.told[0]!);
  // the ladder stopped the node: the review's contact is refused, the gate stands, and the message must not say to start
  const held = await run(true);
  assert.deepEqual([held.v.review.verdict, held.v.review.state, held.v.review.childrenMayStart], ["approve", "pending", false], held.text);
  // the message says the gate stands and why, and promises no clearing: a stopped node's gate never clears
  assert.ok(held.told[0]!.includes("the gate stands") && held.told[0]!.includes("ladder"), held.told[0]!);
  // review F4: the old phrase pinned ("once it is") occurs in no message, so it could never fail; rule out the clearing
  // promises the message could actually make instead — that the gate clears later, or the review will be closed — and the
  // instruction to start ("spawn its package card")
  assert.ok(!held.told[0]!.includes("clear") && !held.told[0]!.includes("clos") && !held.told[0]!.includes("will")
    && !held.told[0]!.includes("spawn its package card"), held.told[0]!);
});

test("amend: property: for any verdict the tree keeps TREE-2 and TREE-3; a started child keeps its slug and contract", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const SLUGS = ["parser", "cli", "ui", "db", "docs", "api", "x.y"];
  const wild = (slug: string): SplitChild => kid(slug, { files: [rnd() < 0.9 ? pick(["src/form/a.ts", "src/form/b/**", "test/form.test.ts"]) : pick(["src/db/x.ts", "../up"])],
    estimate: { lines: pick([0, 40, 80, 900]), kind: pick(["code", "inert", "plan"] as const) } });
  let amended = 0, full = 0;
  for (let i = 0; i < 400; i++) {
    const parent = node({ state: "active", split: undefined });
    const ops: TreeOp[] = [{ op: "add", node: { ...parent, id: "auth", parent: undefined, depth: 0, branch: "lm/auth", state: "split",
      split: { summary: "s", children: [kid("form")] }, started: [] } }, { op: "add", node: parent }];
    const first = plan({ children: ["parser", "cli", "ui"].map((x) => kid(x)) });
    ops.push({ op: "split", node: "auth.form", plan: first, review: true });
    const started = SLUGS.slice(0, 3).filter(() => rnd() < 0.4);
    for (const s of started) ops.push({ op: "add", node: { ...parent, id: `auth.form.${s}`, parent: "auth.form", depth: 2, branch: `lm/auth.form.${s}`, split: undefined } });
    let live = replay(ops);
    const n = live.nodes["auth.form"]!;
    const pool = [...SLUGS.slice(0, 6)].sort(() => rnd() - 0.5), size = Math.floor(rnd() * 7);
    const kids = rnd() < 0.8 ? pool.slice(0, size).map(wild) : Array.from({ length: size }, () => wild(pick(SLUGS)));
    const raw = pick([{ verdict: "approve", reasons: [] }, { verdict: "amend", amend: { summary: "amended", children: kids }, reasons: ["r"] },
      { verdict: "amend", reasons: [] }, { verdict: pick(["amend", "approve", "x"]), amend: { summary: "", children: kids }, reasons: [] }]);
    const v = planReviewVerdict(raw, n, ctx);
    if (v.ok && v.plan) {
      const r = applyAmendment(live, "auth.form", v.plan);
      assert.equal(r.problem, undefined);
      ops.push({ op: "split", node: "auth.form", plan: v.plan, amend: true });
      live = r.tree;
      amended++;
    }
    if (live.nodes["auth.form"]!.split!.children.length === CAPS.maxChildren) full++;
    const after = live.nodes["auth.form"]!;
    // TREE-2: the caps hold
    assert.ok(after.split!.children.length >= 1 && after.split!.children.length <= CAPS.maxChildren, JSON.stringify(raw));
    assert.ok(after.depth + 1 <= CAPS.maxDepth);
    // a started child keeps its slug and its contract (the replaced plan's entry); TREE-5 still finds it started
    for (const s of started) {
      assert.deepEqual(after.split!.children.find((c) => c.slug === s), first.children.find((c) => c.slug === s));
      assert.deepEqual(contractOf(live, live.nodes[`auth.form.${s}`]!), first.children.find((c) => c.slug === s));
    }
    assert.equal(new Set(after.split!.children.map((c) => c.slug)).size, after.split!.children.length);
    // TREE-3: the ops written replay to the live tree
    assert.deepEqual(replay(ops), live);
  }
  assert.ok(amended > 40 && full >= 5, `${amended} amendments, ${full} at maxChildren: the generator reaches the caps`);
  // an amendment needs a split node
  assert.match(applyAmendment(replay([{ op: "add", node: node({ id: "auth", parent: undefined, depth: 0, state: "active", split: undefined }) }]), "auth", plan()).problem ?? "",
    /not split/);
});

// Review rv-lf8 M1: `pendingPlanReview` is saved, so a review a quit, crash or reload interrupts must not hold the node's children
// back forever. The review records its contact whatever happens (a throw: `error`); session_start closes a pending review it
// restores (one `contact` `outcome: error`, the plan stands, one notice to the main); a late amendment applies only while the
// live tree still waits for it.
test("M1: a review that throws counts one error contact and the plan stands", async () => {
  const s = reviewed();
  await s.start(ROOT);
  (s.h.router.overseer as { run: unknown }).run = async () => { throw new Error("boom"); };
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  assert.equal((split.details.review as { verdict: string }).verdict, "error");
  assert.deepEqual(s.contacts().map((l) => [l.node, l.kind, l.outcome]), [["auth", "plan-review", "error"]]);
  assert.equal(s.h.router.tree.tree().nodes.auth!.pendingPlanReview, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
});

test("M1: a resume closes the review a quit interrupted: one error contact, the children start", async () => {
  const s = reviewed();
  await s.start(ROOT);
  let snap: { type: string; data: unknown }[] = [];
  s.hooks.during = async () => { snap = s.h.f.entries.map((e) => ({ type: e.type, data: structuredClone(e.data) })); };
  await s.call("split", TWO as never);
  assert.ok(snap.some((e) => (e.data as { review?: boolean }).review === true), "the snapshot holds the marked split op");
  const s2 = treeRig(LF, () => snap, { apiExt: true, extra: { git: s.git } });
  await s2.h.router.ready();
  const auth = s2.h.router.tree.tree().nodes.auth!;
  assert.equal(auth.pendingPlanReview, undefined);
  assert.equal(auth.contacts["plan-review"], 1);
  const c = s2.h.lines().filter((l) => l.event === "contact");
  assert.deepEqual(c.map((l) => [l.node, l.kind, l.shape, l.member, l.class, l.round, l.durationMs, l.outcome]),
    [["auth", "plan-review", "bounded", "sonnet", "standard", 1, 0, "error"]]);
  const told = s2.h.f.sent.map((m) => String((m.msg as { content?: unknown }).content));
  assert.equal(told.filter((t) => t.startsWith("task-router: the plan review of auth was interrupted")).length, 1, told.join("\n"));
  assert.equal((await s2.start({ parent: "auth", child: "form" })).isError, undefined);
  // a second resume replays the closing contact: nothing more
  const s3 = treeRig(LF, () => [...snap, ...s2.h.f.entries.map((e) => ({ type: e.type, data: e.data }))], { apiExt: true, extra: { git: s.git } });
  await s3.h.router.ready();
  assert.deepEqual(s3.h.lines().filter((l) => l.event === "contact"), []);
  assert.equal(s3.h.router.tree.tree().nodes.auth!.contacts["plan-review"], 1);
});

test("M1: a late amendment after a reload is not applied: the live tree's plan stands, no commit", async () => {
  const s = reviewed();
  await s.start(ROOT);
  const wt = s.h.router.tree.tree().nodes.auth!.worktree;
  let s2: ReturnType<typeof treeRig> | undefined, head = "";
  s.verdicts.push({ verdict: "amend", amend: AMEND, reasons: ["the form needs its tests"] });
  s.hooks.during = async () => {
    head = s.r.git(["rev-parse", "HEAD"], wt);
    const stale = () => { throw new Error("This extension ctx is stale after session replacement or reload."); };
    const entries = s.h.f.entries.map((e) => ({ type: e.type, data: structuredClone(e.data) }));
    Object.assign(s.h.f.pi, { appendEntry: stale, sendMessage: stale });
    s2 = treeRig(LF, () => entries, { apiExt: true, extra: { git: s.git } }); // its start closes the review synchronously
  };
  const split = await s.call("split", TWO as never);
  assert.equal(split.isError, undefined, split.content[0]!.text);
  assert.equal((split.details.review as { verdict: string }).verdict, "error");
  // review F1: the contact the stale store refuses leaves the tree already cleared (`treestore.ts` moves the tree before it
  // appends) and the live instance closed the review at its start, so the reply says `cleared` — the ladder stop is the only
  // way a reply can carry a review while the gate stands.
  assert.equal((split.details.review as { state: string }).state, "cleared");
  assert.equal((split.details.review as { childrenMayStart: boolean }).childrenMayStart, true);
  await s2!.h.router.ready();
  assert.equal(s.r.git(["rev-parse", "HEAD"], wt), head, "no amendment commit");
  const auth = s2!.h.router.tree.tree().nodes.auth!;
  assert.deepEqual(auth.split, normalizeSplit(TWO));
  assert.equal(auth.pendingPlanReview, undefined);
  assert.deepEqual(s2!.ops().filter((o) => o.op === "split").map((o) => o.amend), [], "no op in the live session");
  assert.equal(s2!.h.lines().filter((l) => l.event === "split" && l.reason === "review").length, 0);
});
