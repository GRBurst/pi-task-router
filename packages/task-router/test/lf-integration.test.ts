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
