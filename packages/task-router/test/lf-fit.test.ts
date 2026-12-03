// TREE-9 (LF11.T9; design §5.2, §12.16; plan D77, D126): the advisory fit check. Once every child of a node's split has merged,
// one fresh local child (a `fit` ticket on the local reviewer) compares the combined result with the node's goal and submits
// `submit_fit`; it never blocks a merge. A `miss` adds exactly one fix package (op `fit`, a node of kind `fix` once started) and
// sends one message to the main; a failed fix package enters the ladder at its first step, its ladder lines with reason `fit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fitCheck, fitDue, fixChild } from "../core/local/fit.ts";
import type { Node } from "../core/local/tree.ts";
import { APPROVE } from "./merge-rig.ts";
import { provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

const ROOT = { slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } };
const TWO = { summary: "two packages", children: [
  { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 2, kind: "code" }, check: "true" },
  { slug: "docs", goal: "document the form", files: ["lib/docs/**"], estimate: { lines: 2, kind: "code" }, check: "true" }] };
const MISS = { verdict: "miss", reasons: ["the form is never wired into the login page"] };
const FIT = { verdict: "fit", reasons: [] };

/** A root `auth` split into form and docs, each with a commit; merge reviews approve, each fit ticket takes the next of `fits`. */
async function fitRig(fits: unknown[]) {
  const s = treeRig(LF, undefined, { apiExt: true });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  let answered = 0;
  s.h.hooks.onSleep = () => {
    while (s.h.a.apiSpawns.length > answered) {
      const sp = s.h.a.apiSpawns[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
      if (sp.result.ok && submit && sp.args.name.startsWith("ovs-")) void submit.execute(sp.args.name.startsWith("ovs-fit-") ? fits.shift() : APPROVE);
    }
  };
  assert.equal((await s.start(ROOT)).isError, undefined);
  assert.equal((await s.call("split", TWO as never)).isError, undefined);
  const form = await s.start({ parent: "auth", child: "form" }), docs = await s.start({ parent: "auth", child: "docs" });
  s.r.commit("lib/form/a.ts", "export const form = 1;\n", "form", form.details.worktree);
  s.r.commit("lib/docs/a.ts", "export const docs = 1;\n", "docs", docs.details.worktree);
  const until = async (ok: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok(), `timed out waiting for ${what}`);
  };
  const fitSpawns = () => s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-fit-"));
  const contacts = () => s.h.lines().filter((l) => l.event === "contact" && l.kind === "fit");
  const told = () => s.h.f.sent.filter((m) => m.msg.customType === "task-router/fit");
  const node = (id: string) => s.h.router.tree.tree().nodes[id]!;
  return { ...s, form, docs, until, fitSpawns, contacts, told, node };
}

test("TREE-9", async () => {
  const x = await fitRig([MISS]);
  assert.equal((await x.call("request_merge", { branch: x.form.details.branch })).details.status, "merged");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(x.fitSpawns().length, 0, "a child still unmerged: no fit check");
  // the last child merges: its merge stands (the fit check runs after it, in the background)
  const m = await x.call("request_merge", { branch: x.docs.details.branch });
  assert.equal(m.details.status, "merged", m.content[0]!.text);
  assert.equal(x.node("auth.docs").state, "merged");
  await x.until(() => x.contacts().length === 1, "the fit contact");
  // one fresh local child: the fit ticket on the local reviewer, read-only, with submit_fit and the fit brief
  const [sp] = x.fitSpawns();
  assert.equal(x.fitSpawns().length, 1);
  const policy = sp!.policy as { model?: string; childTools?: { name: string }[]; tools?: string[] };
  assert.equal(policy.model, x.h.router.settings.models["qwen-local"]!.model);
  assert.deepEqual(policy.childTools!.map((t) => t.name), ["submit_fit"]);
  assert.deepEqual(policy.tools, x.h.router.settings.overseer.tools);
  for (const s of ["add a login form", "build the login form", "document the form", "lib/form/a.ts", "lib/docs/a.ts", x.node("auth").worktree]) {
    assert.ok(sp!.args.message.includes(s), `the brief names ${s}`);
  }
  const lines = x.h.lines(), at = (f: (l: Record<string, unknown>) => boolean) => lines.findIndex(f);
  const review = lines.find((l) => l.event === "review" && l.role === "fit")!;
  assert.deepEqual([review.reviewer, review.binding, review.outcome], ["qwen", false, "revise"]);
  assert.ok(at((l) => l.event === "merge" && l.node === "auth.docs") < at((l) => l === review), "the merge line before the fit check's");
  assert.deepEqual(x.contacts().map((l) => [l.node, l.outcome, l.shape]), [["auth", "revise", "bounded"]]);
  // a miss: exactly one fix package on the parent, one message to the main
  const fix = x.node("auth").split!.children.at(-1)!;
  assert.deepEqual(x.node("auth").split!.children.map((c) => c.slug), ["form", "docs", "fix"]);
  assert.deepEqual([fix.check, fix.estimate.kind, [...fix.files].sort()], ["true", "code", ["lib/docs/a.ts", "lib/form/a.ts"]]);
  assert.ok(fix.goal.includes(MISS.reasons[0]!), fix.goal);
  assert.equal(x.told().length, 1);
  assert.ok(x.told()[0]!.msg.content.includes("fix") && x.told()[0]!.msg.content.includes(MISS.reasons[0]!), x.told()[0]!.msg.content);
  // started, the package is a node of kind fix; its merge does not start a second fit check
  const f = await x.start({ parent: "auth", child: "fix" });
  assert.equal(f.isError, undefined, f.content[0]!.text);
  assert.equal(x.node("auth.fix").kind, "fix");
  x.r.commit("lib/form/a.ts", "export const form = 1;\nexport const wired = 1;\n", "wire the form", f.details.worktree);
  assert.equal((await x.call("request_merge", { branch: f.details.branch })).details.status, "merged");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(x.fitSpawns().length, 1);
  assert.equal(x.told().length, 1);
});


// rv-lf11 M7: the last child's merge says a fit check is pending; a miss that arrives while the node's own merge up holds (or waits
// for) its target's lock is its contact only: no fix package is added to a node about to merge, no message steers the main to it
test("TREE-9: a miss while the node merges up → its contact only", async () => {
  const x = await fitRig([MISS]);
  assert.equal((await x.call("request_merge", { branch: x.form.details.branch })).details.status, "merged");
  const mq = (x.h.router as unknown as { mqueue: { acquire(t: string, n: string): Promise<{ ok: true; release(): void }> } }).mqueue;
  const held = await mq.acquire("main", "auth"); // the root's merge up holds main's lock
  const m = await x.call("request_merge", { branch: x.docs.details.branch });
  assert.equal(m.details.status, "merged", m.content[0]!.text);
  assert.ok(m.content[0]!.text.includes("a fit check of auth runs in the background"), m.content[0]!.text);
  await x.until(() => x.contacts().length === 1, "the fit contact");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(x.contacts().map((l) => [l.node, l.outcome]), [["auth", "revise"]]);
  assert.deepEqual(x.node("auth").split!.children.map((c) => c.slug), ["form", "docs"], "no fix package");
  assert.equal(x.node("auth").fitFix, undefined);
  assert.equal(x.told().length, 0, "no message");
  held.release();
});
test("TREE-9: fit → nothing", async () => {
  const x = await fitRig([FIT]);
  assert.equal((await x.call("request_merge", { branch: x.form.details.branch })).details.status, "merged");
  assert.equal((await x.call("request_merge", { branch: x.docs.details.branch })).details.status, "merged");
  await x.until(() => x.contacts().length === 1, "the fit contact");
  assert.deepEqual(x.contacts().map((l) => [l.node, l.outcome]), [["auth", "approve"]]);
  assert.deepEqual(x.node("auth").split!.children.map((c) => c.slug), ["form", "docs"]);
  assert.equal(x.told().length, 0);
  assert.equal(x.node("auth").contacts.fit, 1);
});

test("TREE-9: a failed fix package → the ladder's first step, reason fit", async () => {
  const x = await fitRig([MISS]);
  assert.equal((await x.call("request_merge", { branch: x.form.details.branch })).details.status, "merged");
  assert.equal((await x.call("request_merge", { branch: x.docs.details.branch })).details.status, "merged");
  await x.until(() => x.told().length === 1, "the fit message");
  assert.equal((await x.start({ parent: "auth", child: "fix" })).isError, undefined);
  const before = x.h.lines().length;
  await x.h.router.ladder!.enter({ node: "auth.fix", reason: "check", failure: "the check is red" });
  const ladder = x.h.lines().slice(before).filter((l) => l.event === "ladder");
  assert.ok(ladder.length >= 1);
  assert.equal(ladder[0]!.step, x.node("auth.fix").ladder[0]);
  assert.deepEqual(ladder.map((l) => [l.node, l.reason]), ladder.map(() => ["auth.fix", "fit"]));
});

// ── the pure parts ──

test("TREE-9: submit_fit", () => {
  assert.deepEqual(fitCheck(MISS), { ok: true, value: MISS });
  assert.deepEqual(fitCheck(FIT), { ok: true, value: FIT });
  for (const bad of [{ verdict: "miss", reasons: [] }, { verdict: "maybe", reasons: [] }, { verdict: "fit" },
    { verdict: "miss", reasons: ["a", "b", "c", "d", "e", "f"] }, { verdict: "miss", reasons: ["x".repeat(201)] },
    { verdict: "miss", reasons: [" "] }, { verdict: "fit", reasons: [], extra: 1 }]) {
    const r = fitCheck(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
});

const NODE: Node = { id: "auth", depth: 0, kind: "plan", branch: "lm/auth", worktree: "/w/auth", base: "b", profile: "local-first",
  estimate: { lines: 0, kind: "plan" }, state: "split", split: { summary: "s", children: TWO.children as never }, started: ["form", "docs"],
  merged: ["form", "docs"], contacts: {}, ladder: [], effort: "xhigh" };

test("TREE-9: due once, when every child of the split merged", () => {
  assert.equal(fitDue(NODE), true);
  assert.equal(fitDue({ ...NODE, merged: ["form"] }), false);
  assert.equal(fitDue({ ...NODE, split: undefined }), false);
  assert.equal(fitDue({ ...NODE, contacts: { fit: 1 } }), false);
  assert.equal(fitDue({ ...NODE, state: "merged" }), false);
  const fix = fixChild(NODE, ["a reason"], ["lib/a.ts"], 120, "true");
  assert.equal(fitDue({ ...NODE, split: { ...NODE.split!, children: [...NODE.split!.children, fix] }, fitFix: fix.slug }), false);
});

test("TREE-9: the fix package's slug, goal, files and estimate", () => {
  const fix = fixChild(NODE, ["first", "second"], ["lib/a.ts", "lib/b.ts"], 120, "npm test");
  assert.deepEqual([fix.slug, fix.check, fix.files, fix.estimate], ["fix", "npm test", ["lib/a.ts", "lib/b.ts"], { lines: 120, kind: "code" }]);
  assert.ok(fix.goal.includes("first") && fix.goal.includes("second") && fix.goal.length <= 400, fix.goal);
  const taken = { ...NODE, split: { ...NODE.split!, children: [...NODE.split!.children, { ...fix }, { ...fix, slug: "fix-2" }] } };
  assert.equal(fixChild(taken, ["x"], ["a"], 1, "true").slug, "fix-3");
  const many = Array.from({ length: 40 }, (_, i) => `lib/f${i}.ts`);
  assert.equal(fixChild(NODE, ["x".repeat(500)], many, 1, "true").files.length, 30);
  assert.ok(fixChild(NODE, ["x".repeat(500)], many, 1, "true").goal.length <= 400);
});
