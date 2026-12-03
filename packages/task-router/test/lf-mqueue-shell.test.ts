// Local-first plan LF11.T7 (spec MQ-5; design §5.2, §5.8; plan D119): the merge queue in a local-first session. A request_merge
// aborted while it waits for its target's lock leaves the queue (`aborted-queue`, one `mqueue` line `left`); every queued
// request writes one `mqueue` line with its wait and whether its review was a re-review.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCheck, type Runner } from "../core/gate.ts";
import { MQUEUE_TYPE } from "../core/local/mqueue.ts";
import { APPROVE, REVISE, finding } from "./merge-rig.ts";
import { provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

const TWO = { summary: "two packages", children: [
  { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 2, kind: "code" }, check: "true" },
  { slug: "docs", goal: "document the form", files: ["lib/docs/**"], estimate: { lines: 2, kind: "code" }, check: "true" }] };
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

test("MQ-5", async () => {
  // the checks of the worktree `held` wait for `gate` (the lock's holder stays in its checks while the test acts)
  let gate: Promise<void> | undefined, held = "";
  const run: Runner = async (cmd, cwd, ms, sig) => { if (gate && cwd === held) await gate; return runCheck(cmd, cwd, ms, sig); };
  const s = treeRig(LF, undefined, { apiExt: true, extra: { run } });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  const verdicts: unknown[] = [];
  let answered = 0;
  s.h.hooks.onSleep = () => {
    while (s.h.a.apiSpawns.length > answered) {
      const sp = s.h.a.apiSpawns[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
      if (sp.result.ok && submit && sp.args.name.startsWith("ovs-")) void submit.execute(verdicts.shift() ?? APPROVE);
    }
  };
  assert.equal((await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } })).isError, undefined);
  assert.equal((await s.call("split", TWO as never)).isError, undefined);
  const form = (await s.start({ parent: "auth", child: "form" })).details, docs = (await s.start({ parent: "auth", child: "docs" })).details;
  s.r.commit("lib/form/a.ts", "a\n", "form", form.worktree);
  s.r.commit("lib/docs/a.ts", "a\n", "docs", docs.worktree);
  const mq = () => s.h.f.entries.filter((e) => e.type === MQUEUE_TYPE).map((e) => e.data as { child: string; op: string });
  // 1. docs is reviewed first: revise
  verdicts.push({ ...REVISE, findings: [finding("F1", true, "lib/docs/a.ts:1")] });
  const r1 = await s.call("request_merge", { branch: docs.branch });
  assert.equal(r1.details.status, "revise");
  // 2. form holds the lock in its checks; docs asks again, waits, and is aborted: it leaves the queue
  let open!: () => void;
  gate = new Promise<void>((resolve) => { open = resolve; });
  held = form.worktree;
  const a = s.call("request_merge", { branch: form.branch });
  while (!mq().some((e) => e.child === "auth.form" && e.op === "acquire")) await turn();
  const ac = new AbortController();
  const b = s.h.f.callTool("request_merge", { branch: docs.branch }, s.ctx, ac.signal) as Promise<{ content: { text: string }[]; details: Record<string, any>; isError?: boolean }>;
  while (!mq().some((e) => e.child === "auth.docs" && e.op === "enqueue")) await turn();
  ac.abort();
  const rb = await b;
  assert.equal(rb.isError, true);
  assert.deepEqual([rb.details.status, rb.details.reason], ["error", "aborted-queue"]);
  assert.equal(rb.content[0]!.text, `status: error (aborted-queue)\naborted while waiting in the merge queue of ${form.branch.replace(/\.form$/, "")}`);
  assert.deepEqual(s.h.router.mqueue.snapshot(), { "lm/auth": { holder: "auth.form", waiters: [] } });
  assert.equal(mq().at(-1)!.op, "leave");
  open();
  assert.equal((await a).details.status, "merged");
  // 3. docs fixes its finding and asks again: rebased onto form's merge, reviewed again, merged
  s.r.commit("lib/docs/b.ts", "b\n", "docs fix", docs.worktree);
  const r3 = await s.call("request_merge", { branch: docs.branch });
  assert.equal(r3.details.status, "merged", r3.content[0]!.text);
  // one mqueue line per queued request: its node, target, branch, wait, outcome, re-review
  const lines = s.h.lines().filter((l) => l.event === "mqueue");
  assert.deepEqual(lines.map((l) => [l.taskId, l.outcome, l.rereview]), [
    ["auth.docs", "revise", undefined], ["auth.docs", "left", undefined], ["auth.form", "merged", undefined], ["auth.docs", "merged", true]]);
  for (const l of lines) {
    assert.equal(l.target, "lm/auth");
    assert.equal(l.branch, l.taskId === "auth.form" ? form.branch : docs.branch);
    assert.ok(Number.isInteger(l.waitMs) && (l.waitMs as number) >= 0, JSON.stringify(l));
    assert.equal(l.sessionId, "s-main");
  }
  assert.deepEqual(s.h.router.mqueue.snapshot(), {});
});
