// Local-first plan LF11.T4– (spec MQ-1 b, MQ-2; design §5.2, §12.14; plan S45, D70): the merge queue against real git. A local-first
// node behind its target is rebased onto the target's tip in its own worktree, never refused as `behind`; a rebase that changes the
// tree is reviewed again (`rereview: true`); an unchanged commit and tree reuse their approval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeRig } from "./node-rig.ts";

test("MQ-2", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  // the parent moves while the child's first review runs (as a sibling's merge would): the review approves, the ff fails
  let moved = "";
  x.hooks.review = () => { x.hooks.review = undefined; moved = x.r.commit("docs/other.md", "x\n", "the parent moves", root.worktree); };
  const approvedTip = x.r.git(["rev-parse", child.branch]);
  const first = await x.merge({ branch: child.branch });
  assert.deepEqual([first.status, first.reason], ["error", "git"], first.detail);
  assert.equal(x.reviews.length, 1);
  assert.equal(x.reviews[0]!.line?.rereview, undefined);
  // the next request: the child is rebased onto the parent's tip in its worktree (a new commit and tree), reviewed again
  const second = await x.merge({ branch: child.branch });
  assert.equal(second.status, "merged", second.detail);
  const rebased = second.commit!; // the branch and worktree are cleaned up after the merge
  assert.notEqual(rebased, approvedTip);
  assert.equal(x.r.git(["rev-parse", `${rebased}~1`]), moved);
  assert.equal(x.reviews.length, 2, "a second ticket for the new tree");
  assert.equal(x.reviews[1]!.line?.rereview, true);
  assert.equal(x.reviews[1]!.commit, rebased);
  assert.ok(String(x.reviews[1]!.input).includes(`Diff ${moved}..${rebased}`), String(x.reviews[1]!.input));
  // ff-only into the parent: the merged tree is the reviewed one
  assert.equal(x.r.git(["rev-parse", root.branch]), rebased);
  assert.equal(x.r.git(["rev-parse", `${root.branch}^{tree}`]), x.r.git(["rev-parse", `${rebased}^{tree}`]));
});

test("MQ-2 unchanged: the approval is reused, no ticket", async () => {
  const x = nodeRig();
  const { root, child } = await x.shape();
  // the parent's worktree turns dirty while the first review runs: the review approves, the move into the parent is refused
  x.hooks.review = () => { x.hooks.review = undefined; writeFileSync(join(root.worktree, "docs/auth.md"), "changed\n"); };
  const tip = x.r.git(["rev-parse", child.branch]);
  const first = await x.merge({ branch: child.branch });
  assert.deepEqual([first.status, first.reason], ["refused", "dirty"], first.detail);
  assert.equal(x.reviews.length, 1);
  x.r.git(["checkout", "-q", "--", "docs/auth.md"], root.worktree);
  // the parent did not move: no rebase, the same commit and tree, the approval reused
  const second = await x.merge({ branch: child.branch });
  assert.equal(second.status, "merged", second.detail);
  assert.equal(x.reviews.length, 1, "no second ticket");
  assert.equal(second.commit, tip);
  assert.equal(x.r.git(["rev-parse", root.branch]), tip);
});

