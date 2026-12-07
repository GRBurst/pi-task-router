// Local-first plan LF11.T8a (spec CON-13 a; design §5.5; plan S50, S39): the integration's reviewer, pure. The combined diff
// `target..node tip` is classified over its files and sized by its actual lines (the router's split files dropped, D85); the
// reviewer is the leaf table's (S39) for that class and tier, never the session's drawn tier.
import { test } from "node:test";
import assert from "node:assert/strict";
import { integrationReviewer } from "../core/local/integration.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { defaults } from "../core/settings.ts";
import { globMatch } from "../core/glob.ts";
import { isSplitFile } from "../core/local/split.ts";
import type { Arms, ClassifyContext, FileFact, Policy } from "../core/strategy/types.ts";
import { seeded } from "./rand.ts";
import { nodeRig } from "./node-rig.ts";
import { startNode } from "../core/local/branchtool.ts";
import { createLadderDrive } from "../core/local/ladderdrive.ts";
import { finding } from "./merge-rig.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const POLICY: Policy = {
  inertGlobs: ["**/*.md", "**/*.txt"],
  testGlobs: ["test/**", "**/*.test.ts"],
  ciGlobs: [".github/**", "flake.nix"],
  riskGlobs: ["**/auth/**"],
  configGlobs: ["**/*.json"],
  publicApiGlobs: ["api/**"],
  componentDepth: 1,
};
const PLANS = "docs/plans";
const CTX: ClassifyContext =
  { plansDir: PLANS, policyFile: ".pi/task-router-policy.json", glob: globMatch, inertChecked: false, isSplit: (p) => isSplitFile(PLANS, p) };
const S = localFirst(defaults());
const deps = { strategy: S, ctx: CTX };
const f = (path: string, added: number, deleted = 0): FileFact => ({ path, added, deleted });

test("reviewer: 40 lines of docs and tests → the inert-like reviewer", () => {
  const r = integrationReviewer({ files: [f("docs/a.md", 20), f("test/a.test.ts", 15, 5)] }, POLICY, {}, deps);
  assert.deepEqual([r.class.cls, r.class.inertLike, r.actual], ["standard", true, "small"]);
  assert.deepEqual(r.choice, { reviewer: "haiku", binding: false, fresh: true, orthogonal: false, stratum: "inert-like" });
});

test("reviewer: 200 standard lines → the large tier's reviewer (Opus), whatever the drawn tier", () => {
  const d = { files: [f("src/a.ts", 120), f("src/b.ts", 50, 30)] };
  for (const a of [{}, { E2: "small" }, { E3: "sonnet" }] as Arms[]) {
    const r = integrationReviewer(d, POLICY, a, deps);
    assert.deepEqual([r.class.cls, r.actual, r.choice.reviewer, r.choice.binding], ["standard", "large", "opus", true]);
  }
  // the standard tier reads the review's E3 draw, as for a leaf
  assert.equal(integrationReviewer({ files: [f("src/a.ts", 100)] }, POLICY, { E3: "sonnet" }, deps).choice.reviewer, "sonnet");
});

test("reviewer: one elevated file → elevated (Opus fresh + an orthogonal check)", () => {
  const r = integrationReviewer({ files: [f("src/a.ts", 10), f("src/auth/x.ts", 2)] }, POLICY, {}, deps);
  assert.equal(r.class.cls, "elevated");
  assert.deepEqual(r.choice, { reviewer: "opus", binding: true, fresh: true, orthogonal: true });
});

test("reviewer: the router's split files count toward neither size nor class (D85)", () => {
  const r = integrationReviewer({ files: [f("src/a.ts", 30), f(`${PLANS}/split/n1.json`, 400)] }, POLICY, {}, deps);
  assert.deepEqual([r.lines, r.actual, r.class.cls], [30, "small", "standard"]);
});

test("reviewer property: integrationReviewer(d) = reviewer({cls: classify(d.files), actual: tierOfLines(d.lines), inertLike, review: arms})", () => {
  const r = seeded(13);
  const paths = ["src/a.ts", "src/b/c.ts", "docs/x.md", "test/t.test.ts", "src/auth/k.ts", "api/v.ts", "cfg/x.json", "flake.nix", `${PLANS}/split/n.json`, `${PLANS}/p.md`];
  const e2 = ["small", "standard", "large"], e3 = ["opus", "sonnet"];
  for (let i = 0; i < 1000; i++) {
    const files = Array.from({ length: 1 + r(4) }, () => f(paths[r(paths.length)], r(200), r(60)));
    const arms: Arms = { ...(r(2) ? { E2: e2[r(3)] } : {}), ...(r(2) ? { E3: e3[r(2)] } : {}) };
    const counted = files.filter((x) => !isSplitFile(PLANS, x.path));
    const lines = counted.reduce((n, x) => n + x.added + x.deleted, 0);
    const c = S.classify(files, POLICY, CTX);
    const want = S.reviewer({ cls: c.cls, actual: S.tierOfLines(lines), inertLike: c.inertLike, review: arms });
    const got = integrationReviewer({ files }, POLICY, arms, deps);
    assert.deepEqual([got.choice, got.lines, got.actual, got.class], [want, lines, S.tierOfLines(lines), c], JSON.stringify({ files, arms }));
  }
});

// ── LF11.T8 (TREE-8, D76): the level's checks, the parent's and each merged child's (by command, once each), on the rebased tree ──

type Kid = { slug: string; check: string; file?: string; text?: string };
/** The root `auth` (a plan node, `check`) split into `kids`; each started, one commit each, merged into the root in order. */
async function level(x: ReturnType<typeof nodeRig>, check: string, kids: Kid[]) {
  const root = await x.node({ slug: "auth", estimate: { kind: "plan", lines: 0 }, check });
  x.r.commit("docs/auth.md", "one\n", "plan", root.worktree);
  const pkg = (k: Kid) => ({ slug: k.slug, goal: `do ${k.slug}`, files: [k.file ?? `${k.slug}.ts`], estimate: { lines: 1, kind: "code" as const }, check: k.check });
  assert.equal(x.tree.apply({ op: "split", node: "auth", plan: { summary: "kids", children: kids.map(pkg) } }), undefined);
  for (const k of kids) {
    const r = await startNode({ git: x.git, store: x.store, settings: x.settings }, x.nodes, { parent: "auth", child: k.slug }, x.r.dir);
    if (!r.ok) throw new Error(r.errors.join("; "));
    x.r.commit(k.file ?? `${k.slug}.ts`, k.text ?? "a\n", k.slug, r.value.worktree);
    const m = await x.merge({ branch: r.value.branch });
    assert.equal(m.status, "merged", m.detail);
  }
  return root;
}

test("TREE-8: the parent's and its merged children's checks, deduplicated, on the rebased tree", async () => {
  const x = nodeRig();
  // the root's own check passes only on the rebased tree (main moves after the split); `docs` shares `form`'s command
  const root = await level(x, "test -f moved.txt", [{ slug: "form", check: "test -f form.ts" }, { slug: "docs", check: "test -f form.ts" }]);
  x.r.commit("moved.txt", "moved\n", "main moves");
  const before = x.runs.length;
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  const there = x.runs.slice(before).filter((c) => c.cwd === root.worktree).map((c) => c.cmd);
  assert.deepEqual(there, ["test -f moved.txt", "test -f form.ts"]);
  assert.equal(x.r.git(["rev-parse", "main"]), r.commit);
});

test("TREE-8: a merged child's check red on the combined tree → MQ-3's fix, then the ladder", async () => {
  const x = nodeRig();
  // `docs` passes alone (merged first); with `form` merged beside it, its check is red on the combined tree
  const root = await level(x, "true", [{ slug: "docs", check: "test ! -f form.ts" }, { slug: "form", check: "true" }]);
  const fixes: Array<{ node: string; kind: string; failure: string }> = [], entered: Array<{ node: string; reason: string }> = [];
  x.ports.mqfix = async (f) => { fixes.push({ node: f.node.id, kind: f.kind, failure: f.failure }); return { ok: true, detail: "auth-mqfix-0a works on auth" }; };
  x.ports.ladder = async (e) => { entered.push({ node: e.node, reason: e.reason }); return { detail: "the ladder took retry-xhigh" }; };
  const first = await x.merge({ branch: root.branch });
  assert.deepEqual([first.status, first.reason], ["refused", "check"], first.detail);
  assert.deepEqual(fixes, [{ node: "auth", kind: "red", failure: "`test ! -f form.ts` exit 1" }]);
  assert.deepEqual(x.mqueueLines.at(-1)?.outcome, "red");
  const again = await x.merge({ branch: root.branch });
  assert.deepEqual([again.status, again.reason], ["refused", "check"], again.detail);
  assert.deepEqual(entered, [{ node: "auth", reason: "check" }]);
});

test("TREE-8 property: no node merge is refused for size", async () => {
  const r = seeded(8);
  for (let i = 0; i < 3; i++) {
    const x = nodeRig({ mergeGate: { maxDiffLines: 20, maxDiffFiles: 2 } });
    const body = (n: number) => Array.from({ length: n }, (_, j) => `line ${j}`).join("\n") + "\n";
    const kids = ["form", "docs", "core"].map((slug) => ({ slug, check: "true", text: body(1 + r(700)) }));
    const root = await level(x, "true", kids);
    const m = await x.merge({ branch: root.branch });
    assert.equal(m.status, "merged", m.detail);
  }
});

// ── LF11.T8b–d (CON-13, CON-14, D120; S45, S50): the review step of a node with merged children ──

const body = (n: number, tag = "line") => Array.from({ length: n }, (_, j) => `${tag} ${j}`).join("\n") + "\n";
/** The tree's real ladder drive over `x`'s tree, every step's action recorded and successful. */
function realLadder(x: ReturnType<typeof nodeRig>) {
  const taken: string[] = [];
  const act = (step: string) => async () => { taken.push(step); return { ok: true, detail: `${step} runs` }; };
  const drive = createLadderDrive({ tree: x.tree, strategy: x.nodes.strategy, arms: () => ({}), ladderArms: () => ({}), log: { ladder() {} }, quotaWait: () => false,
    actions: { "retry-xhigh": act("retry-xhigh"), split: act("split"), corrective: act("corrective"), handoff: act("handoff"), steer: act("steer"), stop: act("stop") } });
  x.ports.ladder = (e) => drive.enter(e);
  return taken;
}

test("contact: 160 combined lines → one integration ticket by the chosen reviewer, one counted contact; approve → ff", async () => {
  const x = nodeRig();
  const root = await level(x, "true", [{ slug: "form", check: "true", text: body(80) }, { slug: "docs", check: "true", text: body(79) }]);
  const tickets = x.reviews.length, contacts = x.contactLines.length;
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.equal(x.reviews.length, tickets + 1, "one ticket");
  const t = x.reviews.at(-1)!, s = x.nodes.strategy;
  assert.equal(t.role, "integration");
  assert.deepEqual([x.lines.at(-1)!.class, x.lines.at(-1)!.nLines], ["standard", 160]);
  assert.deepEqual(t.choice, s.reviewer({ cls: "standard", actual: s.tierOfLines(160), inertLike: false, review: {} }));
  assert.equal(t.line?.actualTier, "large");
  assert.ok(String(t.input).includes("diff --git a/form.ts") && String(t.input).includes("diff --git a/docs.ts"), "the combined diff");
  assert.deepEqual(x.contactLines.slice(contacts).map((c) => [c.node, c.kind, c.outcome]), [["auth", "integration", "approve"]]);
  assert.deepEqual(x.tree.tree().nodes.auth!.contacts, { integration: 1 });
  assert.equal(r.reviewId, `rv-${x.reviews.length}`);
  assert.equal(x.r.git(["rev-parse", "main"]), r.commit, "ff into the target");
});

test("contact: a binding revise → the ladder's first step for the node at once, never split (TREE-10)", async () => {
  const x = nodeRig();
  const root = await level(x, "true", [{ slug: "form", check: "true", text: body(80) }, { slug: "docs", check: "true", text: body(80) }]);
  const taken = realLadder(x);
  x.verdicts.push({ verdict: "REVISE", summary: "no", findings: [finding("F1", true, "form.ts:1")] });
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "revise", r.detail);
  assert.deepEqual(taken, ["corrective"], "no rounds; a node with merged children never splits");
  assert.ok(r.detail.endsWith("corrective runs"), r.detail);
  assert.deepEqual(x.contactLines.at(-1) && [x.contactLines.at(-1)!.kind, x.contactLines.at(-1)!.outcome], ["integration", "revise"]);
  assert.deepEqual(x.tree.tree().nodes.auth!.ladder, ["corrective"]);
});

test("contact: an unchanged commit and tree on a retry reuse the approval (MQ-2)", async () => {
  const x = nodeRig();
  x.r.commit("main.txt", "m\n", "a file of main's checkout");
  const root = await level(x, "true", [{ slug: "form", check: "true", text: body(80) }, { slug: "docs", check: "true", text: body(80) }]);
  // main's checkout turns dirty while the integration review runs: approved, the move refused
  x.hooks.review = (a) => { if (a.role === "integration") writeFileSync(join(x.r.dir, "main.txt"), "dirty\n"); };
  const first = await x.merge({ branch: root.branch });
  assert.deepEqual([first.status, first.reason], ["refused", "main-dirty"], first.detail);
  x.r.git(["checkout", "-q", "--", "main.txt"]);
  const tickets = x.reviews.length;
  const second = await x.merge({ branch: root.branch });
  assert.equal(second.status, "merged", second.detail);
  assert.equal(x.reviews.length, tickets, "no second ticket");
  assert.equal(x.tree.tree().nodes.auth!.contacts.integration, 1);
});

test("contact: CON-9 (D120): the body omits a file only batch-reviewed commits touched; the numstat keeps it", async () => {
  const x = nodeRig();
  x.nodes.arms = () => ({ E4: "on" });
  const root = await level(x, "true", [{ slug: "form", check: "true", text: body(20) }, { slug: "docs", check: "true", text: body(20) }]);
  assert.equal(x.reviews.length, 0, "both leaves batched");
  x.r.commit("big.ts", body(150, "big"), "the root's own work", root.worktree);
  x.r.commit("form.ts", body(21), "the root touches form.ts too", root.worktree);
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.deepEqual(x.reviews.map((t) => t.role), ["merge", "integration"], "the batch's review, then the integration's");
  const input = String(x.reviews[1]!.input), at = input.indexOf("\nDiff ");
  const head = input.slice(0, at), diff = input.slice(at);
  for (const f of ["docs.ts", "form.ts", "big.ts"]) assert.ok(head.split("\n").some((l) => l.endsWith(`\t${f}`)), `numstat ${f}`);
  assert.ok(diff.includes("diff --git a/form.ts") && diff.includes("diff --git a/big.ts"), diff);
  assert.ok(!diff.includes("diff --git a/docs.ts"), "a file only the batch touched is not read again");
  assert.ok(head.includes("docs.ts") && /batch/i.test(head), head);
});


// rv-lf11 M5: D120 on a root the merge rebases (main moved after the batches) and whose split files leave in their own commit: the
// batch-reviewed ranges are on the history before this rebase; the body still leaves out what only they touched
test("contact: CON-9 (D120) on a rebased root: the body still omits a file only batch-reviewed commits touched", async () => {
  const x = nodeRig();
  x.nodes.arms = () => ({ E4: "on" });
  const root = await level(x, "true", [{ slug: "form", check: "true", text: body(20) }, { slug: "docs", check: "true", text: body(20) }]);
  x.r.commit(`${x.settings.plans.dir}/split/auth.json`, "{}\n", "the split file", root.worktree);
  x.r.commit("big.ts", body(150, "big"), "the root's own work", root.worktree);
  x.r.commit("form.ts", body(21), "the root touches form.ts too", root.worktree);
  const moved = x.r.commit("main.txt", "moved\n", "main moves");
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.equal(x.r.git(["merge-base", "--is-ancestor", moved, r.commit!]), "", "rebased onto the moved main");
  assert.equal(x.r.git(["log", "-1", "--format=%s", r.commit!]), `task-router: the split plans leave ${root.branch} (D85)`);
  assert.deepEqual(x.reviews.map((t) => t.role), ["merge", "integration"]);
  const input = String(x.reviews[1]!.input), diff = input.slice(input.indexOf("\nDiff "));
  assert.ok(diff.includes("diff --git a/form.ts") && diff.includes("diff --git a/big.ts"), diff);
  assert.ok(!diff.includes("diff --git a/docs.ts"), "a file only the batch touched is not read again");
  assert.ok(input.includes("Batch-reviewed (CON-9: in the numstat, not in the diff): docs.ts"), input.slice(0, 800));
});

// rv-lf11 M4: an earlier request rebased the root (then its check was red): the batch ranges are on the history before that rebase,
// which the tree op `rebase` records; the integration review of a later request still leaves out the batch-only file
test("contact: CON-9 (D120) after an earlier request's rebase: the body still omits the batch-only file", async () => {
  const x = nodeRig();
  x.nodes.arms = () => ({ E4: "on" });
  const root = await level(x, "test -f ok.txt", [{ slug: "form", check: "true", text: body(20) }, { slug: "docs", check: "true", text: body(20) }]);
  x.r.commit("big.ts", body(150, "big"), "the root's own work", root.worktree);
  x.r.commit("form.ts", body(21), "the root touches form.ts too", root.worktree);
  const from = x.r.git(["rev-parse", "HEAD"], root.worktree);
  const moved = x.r.commit("main.txt", "moved\n", "main moves");
  const first = await x.merge({ branch: root.branch });
  assert.deepEqual([first.status, first.reason], ["refused", "check"], first.detail);
  const to = x.r.git(["rev-parse", "HEAD"], root.worktree);
  assert.equal(x.r.git(["merge-base", "--is-ancestor", moved, to]), "", "the first request rebased the root");
  assert.deepEqual(x.tree.tree().nodes.auth!.rebases?.map((b) => [b.from, b.to]), [[from, to]]);
  x.r.commit("ok.txt", "ok\n", "the root's fix", root.worktree);
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.deepEqual(x.reviews.map((t) => t.role), ["merge", "integration"]);
  const input = String(x.reviews[1]!.input), diff = input.slice(input.indexOf("\nDiff "));
  assert.ok(diff.includes("diff --git a/form.ts") && diff.includes("diff --git a/big.ts") && diff.includes("diff --git a/ok.txt"), diff);
  assert.ok(!diff.includes("diff --git a/docs.ts"), "a file only the batch touched is not read again");
  assert.ok(input.includes("Batch-reviewed (CON-9: in the numstat, not in the diff): docs.ts"), input.slice(0, 800));
});
test("checks only: 90 combined lines, standard → merged after the level checks, no ticket, no review id", async () => {
  const x = nodeRig();
  const root = await level(x, "true", [{ slug: "form", check: "test -f form.ts", text: body(45) }, { slug: "docs", check: "true", text: body(44) }]);
  const tickets = x.reviews.length, runs = x.runs.length, contacts = x.contactLines.length;
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.equal(x.lines.at(-1)!.nLines, 90);
  assert.equal(x.reviews.length, tickets, "no ticket");
  assert.equal(r.reviewId, undefined);
  assert.equal(x.lines.at(-1)!.reviewId, undefined);
  assert.equal(x.contactLines.length, contacts, "no contact");
  assert.ok(x.runs.slice(runs).some((c) => c.cmd === "test -f form.ts" && c.cwd === root.worktree), "the level checks ran");
});

test("checks only property: a ticket iff points(...).integrationReview, over (lines, class, E8)", async () => {
  const r = seeded(14);
  for (const E8 of ["on", "off"]) for (const big of [false, true]) for (const risky of [false, true]) {
    const x = nodeRig();
    x.nodes.arms = () => ({ E8 });
    const n = () => (big ? 76 + r(60) : 1 + r(69));
    const form = risky ? { slug: "form", file: "lib/auth/form.ts", check: "test -f lib/auth/form.ts" } : { slug: "form", check: "true" };
    const root = await level(x, risky ? "test -f lib/auth/form.ts" : "true", [{ ...form, text: body(n()) }, { slug: "docs", check: "true", text: body(n()) }]);
    const tickets = x.reviews.length;
    const m = await x.merge({ branch: root.branch });
    assert.equal(m.status, "merged", m.detail);
    const line = x.lines.at(-1)!;
    const want = x.nodes.strategy.points({ depth: 0, kind: "plan", children: 2, cls: line.class!, lines: line.nLines! }, { E8 }).integrationReview;
    assert.equal(x.reviews.length - tickets, want ? 1 : 0, JSON.stringify({ E8, big, risky, cls: line.class, lines: line.nLines }));
    assert.equal(line.class, risky ? "elevated" : "standard");
  }
});

test("over-cap: 900 combined lines → the over-cap input with the level checks' output, the over row's reviewer, counted", async () => {
  const x = nodeRig();
  const root = await level(x, "true", [{ slug: "form", check: "echo form-check-ran", text: body(450) }, { slug: "docs", check: "true", text: body(449) }]);
  const tickets = x.reviews.length, contacts = x.contactLines.length;
  const r = await x.merge({ branch: root.branch });
  assert.equal(r.status, "merged", r.detail);
  assert.equal(x.reviews.length, tickets + 1);
  const t = x.reviews.at(-1)!, s = x.nodes.strategy, input = String(t.input);
  assert.equal(t.role, "integration");
  assert.equal(t.overCap, true);
  assert.deepEqual(t.choice, s.reviewer({ cls: "standard", actual: "over", inertLike: false, review: {} }));
  assert.equal(t.choice?.reviewer, "opus");
  assert.ok(input.includes("Over-cap review:") && input.includes("form-check-ran"), input.slice(0, 400));
  assert.ok(Buffer.byteLength(input) <= x.settings.localFirst.overCapBytes);
  assert.deepEqual(x.contactLines.slice(contacts).map((c) => [c.kind, c.outcome]), [["integration", "approve"]]);
});
