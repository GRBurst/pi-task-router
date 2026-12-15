// Local mode L6.T6 (design §3.4.2 steps 1–3, AC-M2; plan S26): the refusals that run before any check or review. Each leaves
// main where it was and never calls the overseer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH_STATES } from "../core/local/branches.ts";
import { REASONS, reasonText, refusal } from "../core/local/merge.ts";
import type { Facts, MergeReason } from "../core/local/merge.ts";
import { tempBase, tempRepo } from "./git-repo.ts";
import { mergeRig } from "./merge-rig.ts";

test("refusal: the table over every Facts, in the fixed order of S26", () => {
  const order: Array<[MergeReason, (f: Facts) => boolean]> = [
    ["main-branch", (f) => f.isMain], ["abandoned", (f) => f.state === "abandoned"], ["blocked", (f) => f.state === "blocked"],
    ["fixer-running", (f) => f.state === "fixer"], ["dirty", (f) => f.dirty], ["behind", (f) => f.behind],
  ];
  let n = 0;
  for (const isMain of [false, true]) for (const state of [undefined, ...BRANCH_STATES]) for (const dirty of [false, true]) for (const behind of [false, true]) {
    const f: Facts = { isMain, state, dirty, behind };
    assert.equal(refusal(f), order.find(([, p]) => p(f))?.[0], JSON.stringify(f));
    n++;
  }
  assert.equal(n, 48);
});

test("reasonText: the texts (Q18), one per reason", () => {
  const x = { branch: "lm/x", main: "main", worktree: "/w/lm--x", fixer: "fixer-1", lines: "151", files: "7", maxLines: "150", maxFiles: "6",
    cmd: "npm test", exit: "1", tail: "boom", err: "fatal: x", checkout: "/r", paths: "a.ts, b.ts" };
  const texts: Record<MergeReason, string> = {
    "main-branch": "lm/x is a main branch; make a branch with start_branch and request its merge",
    dirty: "the worktree /w/lm--x has uncommitted changes; commit them, then request again",
    behind: "main is not an ancestor of the branch; rebase onto main in the worktree, then request again",
    "fixer-running": "fixes were delegated to fixer-1; wait for its report, then call request_merge",
    abandoned: "lm/x is abandoned; start a new branch",
    blocked: "lm/x is blocked: the fixer's changes were rejected again; abandon the branch and start a new one with a smaller goal",
    size: "the branch changes 151 lines in 7 files (at most 150 lines and 6 files); split the branch",
    scope: "the branch changes files outside its plan task",
    check: "`npm test` exit 1\nboom",
    "main-dirty": "the main checkout /r has uncommitted changes; the merge needs it clean",
    "plan-changed": "the plan changed since the branch started",
    "no-worktree": "lm/x has no worktree; start_branch makes one",
    "review-unavailable": "error: review unavailable",
    aborted: "aborted",
    git: "git failed: fatal: x",
    // LF11 (the merge queue)
    conflict: "rebasing lm/x onto main conflicts in a.ts, b.ts; the rebase was aborted",
    "aborted-queue": "aborted while waiting in the merge queue of main",
  };
  assert.deepEqual([...REASONS].sort(), Object.keys(texts).sort());
  for (const r of REASONS) assert.equal(reasonText(r, x), texts[r], r);
});

/** A rig with one started branch that has one commit (x.ts), ready to merge but for what a case changes. */
async function ready(settings?: Record<string, unknown>, local = true) {
  const m = mergeRig({ settings, local });
  const rec = await m.start("x");
  m.r.commit("x.ts", "x\n", "x", rec.worktree);
  return { ...m, rec, before: m.mainSha() };
}
async function refused(m: Awaited<ReturnType<typeof ready>>, reason: MergeReason, input: { branch?: string } = {}) {
  const res = await m.merge(input);
  assert.equal(res.status, "refused", JSON.stringify(res));
  assert.equal(res.reason, reason);
  assert.equal(m.reviews.length, 0, "no review");
  assert.equal(m.mainSha(), m.before, "main unchanged");
  return res;
}

test("AC-M2 main-branch: a main branch is refused", async () => {
  const m = await ready();
  const res = await refused(m, "main-branch", { branch: "main" });
  assert.equal(res.detail, reasonText("main-branch", { branch: "main" }));
});

test("AC-M2 dirty: uncommitted changes in the worktree", async () => {
  const m = await ready();
  writeFileSync(join(m.rec.worktree, "scratch"), "s\n");
  const res = await refused(m, "dirty");
  assert.equal(res.detail, reasonText("dirty", { worktree: m.rec.worktree }));
  assert.equal(res.commit, m.r.git(["rev-parse", "HEAD"], m.rec.worktree));
});

test("AC-M2 behind: main moved past the branch point", async () => {
  const m = await ready();
  m.r.commit("README", "r\nmoved\n", "main moves");
  m.before = m.mainSha();
  const res = await refused(m, "behind");
  assert.equal(res.detail, reasonText("behind", { main: "main" }));
});

test("AC-M2 abandoned, blocked, fixer-running: the state in the store (without a branch: the one a fixer owns, or a blocked one)", async () => {
  for (const [state, reason, input] of [["abandoned", "abandoned", { branch: "lm/x" }], ["blocked", "blocked", {}], ["fixer", "fixer-running", {}]] as const) {
    const m = await ready();
    m.store.put({ ...m.rec, state, ...(state === "fixer" && { fixer: "fx-1" }) });
    const res = await refused(m, reason, input);
    assert.equal(res.detail, reasonText(reason, { branch: "lm/x", fixer: "fx-1" }));
  }
});

// LF19.T2 (spec RET-1 b; local mode retired, D59; superseded by REQ-SIZE-8): a local session's gate never refuses on size, a
// branch without a node too; above `large` the review reads the over-cap input (`overCap`). A cloud-first session with the merge
// gate switched on keeps the legacy refusal above maxDiffLines/maxDiffFiles.
test("RET-1 b size: 151 lines, then 7 files, reach the review in a local session; cloud-first with mergeGate on refuses them", async () => {
  for (const local of [true, false]) {
    const m = await ready(local ? undefined : { mode: "default" }, local);
    m.r.commit("big.ts", Array.from({ length: 150 }, (_, i) => `${i}\n`).join(""), "big", m.rec.worktree); // + x.ts = 151
    const n = await ready(local ? undefined : { mode: "default" }, local);
    for (let i = 0; i < 6; i++) n.r.commit(`f${i}.ts`, "1\n", `f${i}`, n.rec.worktree); // + x.ts = 7 files, 7 lines
    if (!local) {
      assert.equal((await refused(m, "size")).detail, reasonText("size", { lines: "151", files: "2", maxLines: "150", maxFiles: "6" }));
      assert.equal((await refused(n, "size")).detail, reasonText("size", { lines: "7", files: "7", maxLines: "150", maxFiles: "6" }));
      continue;
    }
    for (const x of [m, n]) {
      const res = await x.merge();
      assert.equal(res.status, "merged", res.detail);
      assert.equal(x.reviews.length, 1);
      assert.equal(x.reviews[0]!.overCap, undefined, "large at most: the whole diff");
    }
  }
  // 400 changed lines (above `large`): the over-cap review input, never the diff budget's refusal
  const o = await ready();
  o.r.commit("huge.ts", Array.from({ length: 399 }, (_, i) => `${i}\n`).join(""), "huge", o.rec.worktree); // + x.ts = 400
  const res = await o.merge();
  assert.equal(res.status, "merged", res.detail);
  assert.equal(o.reviews[0]!.overCap, true);
  assert.ok(String(o.reviews[0]!.input).split("\n").includes("399\t0\thuge.ts"), "the numstat");
});

test("AC-M2 no-worktree: a branch without a worktree, and no branch at all", async () => {
  const m = await ready();
  m.r.git(["branch", "lm/none"]);
  const res = await refused(m, "no-worktree", { branch: "lm/none" });
  assert.equal(res.detail, reasonText("no-worktree", { branch: "lm/none" }));
  const n = mergeRig();
  const res2 = await n.merge();
  assert.equal(res2.status, "refused");
  assert.equal(res2.reason, "no-worktree");
});

test("a branch made by hand in a worktree (D40) passes steps 1–3; a directory outside a repository is a git error", async () => {
  const m = mergeRig();
  const wt = join(m.r.base, "hand");
  m.r.git(["worktree", "add", "-q", "-b", "hand", wt]);
  m.r.commit("h.ts", "h\n", "h", wt);
  const res = await m.merge({ branch: "hand" });
  assert.notEqual(res.status, "refused", JSON.stringify(res));
  const res2 = await m.merge({ branch: "hand" }, tempBase().base);
  assert.equal(res2.status, "error");
  assert.equal(res2.reason, "git");
});

// Issue §2.1 (§5.1): a named branch's repository comes from the branch record, which holds `repo` and `worktree`; the caller's
// cwd answers only when no record holds the branch (the two tests above). §5.2: several repositories holding the name are
// refused, every one named, and none is picked.
test("issue §2.1: a recorded branch merges in its record's repository, not in the cwd's — a repository, or none at all", async () => {
  const m = await ready();
  const other = tempRepo();
  const theirMain = other.git(["rev-parse", "main"]);
  const res = await m.merge({ branch: "lm/x" }, other.dir);
  assert.equal(res.status, "merged", res.detail);
  assert.equal(m.mainSha(), res.commit, "the record's repository moved");
  assert.equal(other.git(["rev-parse", "main"]), theirMain, "the cwd's repository did not");
  const n = await ready();
  const nowhere = await n.merge({ branch: "lm/x" }, tempBase().base); // a session whose cwd is a folder of repositories
  assert.equal(nowhere.status, "merged", nowhere.detail);
  assert.equal(n.mainSha(), nowhere.commit);
});

test("issue §5.2: two repositories holding the same branch name are refused, both named", async () => {
  const m = await ready();
  const other = tempRepo();
  const wt = join(other.base, "second");
  other.git(["worktree", "add", "-q", "-b", "lm/x", wt]);
  other.commit("y.ts", "y\n", "y", wt);
  m.store.put({ repo: other.dir, branch: "lm/x", worktree: wt, base: "main", state: "active", rejections: 0, fixerRuns: 0 });
  const res = await refused(m, "no-worktree", { branch: "lm/x" });
  assert.equal(res.detail.includes(m.r.dir), true, res.detail);
  assert.equal(res.detail.includes(other.dir), true, res.detail);
  assert.equal(res.detail, `lm/x is recorded in more than one repository (${m.r.dir}, ${other.dir}); request_merge takes no `
    + "repository, so start the branch there with start_branch and request the merge without a branch");
});

// The review's finding: a merge leaves its record at `merged` (`worktree.ts`: `merged` and `abandoned` are final), so a settled
// record must not make another repository's same-named branch ambiguous for good. Only a live record counts.
test("issue §2.1 (review): a merged record makes no branch ambiguous; with no live record the cwd answers, as before", async () => {
  const m = await ready();
  const first = await m.merge({ branch: "lm/x" });
  assert.equal(first.status, "merged", first.detail);
  assert.equal(m.store.get(m.r.dir, "lm/x")!.state, "merged", "the record stays, settled");
  const other = tempRepo();
  const wt = join(other.base, "second");
  other.git(["worktree", "add", "-q", "-b", "lm/x", wt]);
  other.commit("y.ts", "y\n", "y", wt);
  m.store.put({ repo: other.dir, branch: "lm/x", worktree: wt, base: "main", state: "active", rejections: 0, fixerRuns: 0 });
  const res = await m.merge({ branch: "lm/x" }, other.dir); // at main this refused: two records of the name
  assert.equal(res.status, "merged", res.detail);
  assert.ok(res.detail.includes(other.dir), res.detail);
  assert.equal(other.git(["rev-parse", "main"]), res.commit, "the live record's repository moved");
  assert.equal(m.mainSha(), first.commit, "the settled one did not move again");
  const back = await m.merge({ branch: "lm/x" }, tempBase().base); // no live record left: the working directory answers
  assert.deepEqual([back.status, back.reason], ["error", "git"], back.detail);
});

// The live set's membership is what decides, so pin both ends of it. A `blocked` record is a holder: its own merge would be
// refused, but the record knows the repository and picking the other one would be a guess (§5.2). An `abandoned` record is
// settled, like `merged`, and makes the branch no more ambiguous than a branch nobody recorded.
test("issue §2.1 (review): a blocked record is a holder, an abandoned one is not", async () => {
  const m = await ready();
  const other = tempRepo();
  const wt = join(other.base, "second");
  other.git(["worktree", "add", "-q", "-b", "lm/x", wt]);
  other.commit("y.ts", "y\n", "y", wt);
  m.store.put({ repo: other.dir, branch: "lm/x", worktree: wt, base: "main", state: "blocked", rejections: 0, fixerRuns: 0 });
  const res = await refused(m, "no-worktree", { branch: "lm/x" });
  assert.equal(res.detail.includes(m.r.dir), true, res.detail);
  assert.equal(res.detail.includes(other.dir), true, res.detail);
  const m2 = await ready();
  const other2 = tempRepo();
  const theirMain = other2.git(["rev-parse", "main"]);
  const wt2 = join(other2.base, "second");
  other2.git(["worktree", "add", "-q", "-b", "lm/x", wt2]);
  other2.commit("y.ts", "y\n", "y", wt2);
  m2.store.put({ repo: other2.dir, branch: "lm/x", worktree: wt2, base: "main", state: "abandoned", rejections: 0, fixerRuns: 0 });
  const r2 = await m2.merge({ branch: "lm/x" }, other2.dir);
  assert.equal(r2.status, "merged", r2.detail);
  assert.ok(r2.detail.includes(m2.r.dir), r2.detail); // the live record's repository, not the settled one's
  assert.equal(other2.git(["rev-parse", "main"]), theirMain, "the settled record's repository did not move");
});

// ── step 5: checks (L6.T7, AC-M2 `check`) ──
/** A rig whose branch check is `check`, with one commit (x.ts). */
async function checked(check: string, settings?: Record<string, unknown>) {
  const m = mergeRig({ settings });
  const rec = await m.start("x", check);
  m.r.commit("x.ts", "x\n", "x", rec.worktree);
  return { ...m, rec, before: m.mainSha() };
}

test("AC-M2 check: a failing branch check refuses with its exit and the output tail", async () => {
  const m = await checked("echo boom; false");
  const res = await refused(m, "check");
  assert.equal(res.detail, reasonText("check", { cmd: "echo boom; false", exit: "1", tail: "boom" }));
  assert.equal(res.detail, "`echo boom; false` exit 1\nboom");
});

test("AC-M2 check: extraChecks run after the branch check; the first failure refuses", async () => {
  const m = await checked("true", { mergeGate: { extraChecks: ["true", "(exit 3)", "echo never"] } });
  const res = await refused(m, "check");
  assert.equal(res.detail, "`(exit 3)` exit 3"); // a subshell: `exit` in the login shell would run bash_logout
  assert.deepEqual(m.runs.map((x) => x.cmd), ["true", "true", "(exit 3)"]);
});

test("checks that pass reach the red run (step 6); they run in the worktree", async () => {
  const m = await checked("test -f only-in-branch", { mergeGate: { extraChecks: ["true"], redRun: false } });
  m.r.commit("only-in-branch", "1\n", "b", m.rec.worktree);
  const res = await m.merge();
  assert.notEqual(res.reason, "check", JSON.stringify(res));
  assert.deepEqual(m.runs, [{ cmd: "test -f only-in-branch", cwd: m.rec.worktree }, { cmd: "true", cwd: m.rec.worktree }]);
});

test("review F7: a branch check the git classifier blocks is not run; refused check (a record from before start_branch checked it)", async () => {
  const m = await checked("true");
  const cmd = `true && git -C ${m.r.dir} merge --ff-only lm/x`;
  m.store.put({ ...m.rec, check: cmd });
  const res = await refused(m, "check");
  assert.deepEqual(m.runs, [], "nothing ran");
  assert.equal(res.detail, `the check \`${cmd}\` was not run: merging into main goes through request_merge`);
});
