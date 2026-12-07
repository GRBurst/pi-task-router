// Local-first plan LF8.T8–T13 (spec CON-4, CON-7, CON-10; design §5.5; plan S40): the ladder driver. A breaker trip or a failed
// check enters a node's ladder: the strategy's next step (S40), the tree op `ladder`, one `ladder` line, the step's action through
// its port. An action that cannot run is an `error` step and the next step is taken; `stop` is final.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLadderDrive, type LadderActions } from "../core/local/ladderdrive.ts";
import { createTreeStore } from "../core/local/treestore.ts";
import type { Node, SplitPlan } from "../core/local/tree.ts";
import { renderSplit, splitFile } from "../core/local/split.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { parseSettings } from "../core/settings.ts";
import { FACTORS } from "../core/strategy/arms.ts";
import { card, provideSkills } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";

const SETTINGS = parseSettings({}).settings;
const node = (over: Partial<Node> = {}): Node => ({ id: "auth.form", parent: "auth", depth: 1, kind: "leaf", branch: "lm/auth.form",
  worktree: "/r/w/auth.form", base: "0".repeat(40), profile: "local-first", estimate: { lines: 60, kind: "code" }, state: "active",
  started: [], merged: [], contacts: {}, ladder: [], effort: "medium", ...over });
const ROOT_NODE = node({ id: "auth", parent: undefined, depth: 0, kind: "plan", branch: "lm/auth", state: "split",
  split: { summary: "s", children: [{ slug: "form", goal: "the form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" }] },
  started: ["form"] });

/** A driver over a live tree store with recording action fakes; `fail`: the steps whose action cannot run. */
function driver(o: { fail?: string[]; actions?: (keyof LadderActions)[]; quotaWait?: boolean; arms?: Record<string, string>; unitArms?: (node: string) => Record<string, string>;
  unit?: (unit: string) => Record<string, string> } = {}) {
  const entries: { type: string; data: Record<string, any> }[] = [], lines: Record<string, unknown>[] = [], acts: [string, string, string][] = [];
  const tree = createTreeStore((type, data) => entries.push({ type, data: data as Record<string, any> }));
  tree.apply({ op: "add", node: ROOT_NODE });
  tree.apply({ op: "add", node: node() });
  const actions: LadderActions = {};
  for (const s of o.actions ?? ["retry-xhigh", "split", "corrective", "handoff", "steer", "stop"] as const) {
    actions[s] = async (n, e) => { acts.push([s, n.id, e.failure]); return o.fail?.includes(s) ? { ok: false, detail: `${s} refused` } : { ok: true, detail: `${s} ran` }; };
  }
  // LF17 review M2: a node's unit arms (E6 of its request) reach its ladder; the session's arms do not
  const arms = (node?: string) => (node === undefined ? o.arms ?? {} : o.unitArms?.(node) ?? o.arms ?? {});
  const asked: string[] = [];
  const d = createLadderDrive({ tree, strategy: localFirst(SETTINGS), arms, log: { ladder: (i, arms) => lines.push({ ...i, ...(arms && arms.length > 0 ? { arms } : {}) }) },
    ladderArms: (unit) => { asked.push(unit); return o.unit?.(unit) ?? {}; }, quotaWait: () => o.quotaWait ?? false, actions });
  return { d, tree, entries, lines, acts, asked, ops: () => entries.filter((e) => e.data.op === "ladder").map((e) => [e.data.node, e.data.step]) };
}

test("driver", async () => {
  const x = driver();
  const r = await x.d.enter({ node: "auth.form", reason: "check", failure: "2 tests failing" });
  // a medium child's first step: the strategy's (S40), the op, one line, its action through the port
  assert.deepEqual(r, { step: "retry-xhigh", detail: "retry-xhigh ran" });
  assert.deepEqual(x.ops(), [["auth.form", "retry-xhigh"]]);
  assert.deepEqual(x.lines, [{ node: "auth.form", step: "retry-xhigh", reason: "check", outcome: "started" }]);
  assert.deepEqual(x.acts, [["retry-xhigh", "auth.form", "2 tests failing"]]);
  // a breaker's entry names its trip; each step once per node: the next entry takes the next step
  await x.d.enter({ node: "auth.form", reason: "breaker", trip: "same-test", failure: "npm test ×3" });
  assert.deepEqual(x.lines.at(-1), { node: "auth.form", step: "split", reason: "breaker", trip: "same-test", outcome: "started" });
  assert.deepEqual(x.tree.tree().nodes["auth.form"]!.ladder, ["retry-xhigh", "split"]);
});

test("driver: an action that cannot run is an error step, the next is taken; stop is final", async () => {
  const x = driver({ fail: ["retry-xhigh", "split", "corrective"], actions: ["retry-xhigh", "split", "corrective", "stop"] });
  const r = await x.d.enter({ node: "auth.form", reason: "check", failure: "red" });
  // handoff has no port here: an error too; stop's report is done
  assert.deepEqual(x.lines.map((l) => [l.step, l.outcome]), [["retry-xhigh", "error"], ["split", "error"], ["corrective", "error"], ["handoff", "error"], ["stop", "done"]]);
  assert.equal(r.step, "stop");
  assert.deepEqual(x.ops().map(([, s]) => s), ["retry-xhigh", "split", "corrective", "handoff", "stop"]);
  // after stop: no further step, line or action for the node
  const n = x.lines.length, a = x.acts.length;
  assert.equal((await x.d.enter({ node: "auth.form", reason: "breaker", trip: "turns", failure: "again" })).step, "none");
  assert.equal(x.lines.length, n);
  assert.equal(x.acts.length, a);
});

test("driver: a quota wait, an unknown or closed node: no step", async () => {
  const w = driver({ quotaWait: true });
  assert.equal((await w.d.enter({ node: "auth.form", reason: "check", failure: "red" })).step, "wait");
  assert.deepEqual([w.lines, w.ops(), w.acts], [[], [], []]);
  const x = driver();
  assert.equal((await x.d.enter({ node: "nope", reason: "check", failure: "red" })).step, "none");
  x.tree.apply({ op: "state", node: "auth.form", state: "merged" });
  assert.equal((await x.d.enter({ node: "auth.form", reason: "check", failure: "red" })).step, "none");
  assert.deepEqual([x.lines, x.acts], [[], []]);
});

test("driver: two entries at once take one step each, in turn", async () => {
  const x = driver({ arms: { E11: "corrective" } });
  await Promise.all([x.d.enter({ node: "auth.form", reason: "check", failure: "a" }), x.d.enter({ node: "auth.form", reason: "check", failure: "b" })]);
  assert.deepEqual(x.ops().map(([, s]) => s), ["retry-xhigh", "split"]);
});

// ── the shell: the driver's ports ──
const ROOT = { slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } };
const ONE: SplitPlan = { summary: "one package", children: [
  { slug: "form", goal: "build the login form", files: ["lib/form/**"], estimate: { lines: 60, kind: "code" }, check: "true" }] };
/** A local-first session with the spawn API: node auth split into form, form started, its package child `p1` spawned. */
async function pkgRig(raw: Record<string, unknown> = LF, extra?: Record<string, unknown>) {
  const s = treeRig(raw, undefined, { apiExt: true, ...(extra && { extra }) });
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s.start(ROOT);
  assert.equal((await s.call("split", ONE as never)).isError, undefined);
  assert.equal((await s.start({ parent: "auth", child: "form" })).isError, undefined);
  const p1 = await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "do the form",
    task: card({ kind: "implement", files: ["lib/form/a.ts"], package: "auth.form" } as never) });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  return { ...s, ladder: () => s.h.lines().filter((l) => l.event === "ladder") };
}

test("driver: the shell's split step kills the node's child and spawns a fresh one that splits", async () => {
  const s = await pkgRig();
  const r = await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "2 tests failing" });
  assert.equal(r.step, "split");
  // the node runs at xhigh (E12 off, LF8.T9): no retry, the split first
  assert.deepEqual(s.ladder().map((l) => [l.node, l.step, l.reason, l.outcome, l.sessionId]), [["auth.form", "split", "check", "started", "s-main"]]);
  assert.deepEqual(s.ops().filter((o) => o.op === "ladder").map((o) => o.step), ["split"]);
  assert.deepEqual(s.h.a.killed, ["p1"]);
  const sp = s.h.a.apiSpawns.at(-1)!;
  assert.equal(sp.result.ok, true, JSON.stringify(sp.result));
  assert.equal((sp.args.task as { package?: string }).package, "auth.form");
  assert.ok(sp.args.message.startsWith("Package auth.form: build the login form\n"), sp.args.message);
  assert.ok(sp.args.message.includes("submit_split"), sp.args.message);
  assert.ok(sp.args.message.includes("2 tests failing"), sp.args.message);
  assert.deepEqual((sp.policy as { childTools?: { name: string }[] }).childTools?.map((t) => t.name), ["submit_split"]);
});

test("driver: review LF4 m4: a split committed before its op is taken as it is", async () => {
  const s = treeRig(LF);
  await s.start(ROOT);
  const auth = s.h.router.tree.tree().nodes.auth!, file = splitFile(s.h.router.settings.plans.dir, "auth");
  const head = s.r.commit(file, renderSplit("auth", ONE), "task-router: split auth", auth.worktree); // the crash: committed, no op
  const r = await s.call("split", ONE as never);
  assert.equal(r.isError, undefined, r.content[0]!.text);
  assert.equal(r.details.commit, head);
  assert.equal(s.h.router.tree.tree().nodes.auth!.state, "split");
  assert.equal(s.r.git(["rev-parse", "HEAD"], auth.worktree), head, "no second commit");
});

test("driver: review LF4 m9: a submit_split across a reload reaches the live instance", async () => {
  const s = await pkgRig();
  const p1 = s.h.a.apiSpawns.find((x) => x.args.name === "p1")!;
  const submit = (p1.policy as { childTools: { name: string; execute(v: unknown): Promise<{ text: string; isError?: boolean }> }[] }).childTools
    .find((t) => t.name === "submit_split")!;
  // the reload: the old instance's session-bound calls throw (pi 1.7: "This extension ctx is stale ..."), a new instance starts
  const stale = () => { throw new Error("This extension ctx is stale after session replacement or reload."); };
  Object.assign(s.h.f.pi, { appendEntry: stale, sendMessage: stale });
  const s2 = treeRig(LF, () => s.h.f.entries.map((e) => ({ type: e.type, data: e.data })), { apiExt: true, extra: { git: s.git } });
  await s2.h.router.ready();
  const r = await submit.execute({ summary: "two parts", children: [
    { slug: "view", goal: "the view", files: ["lib/form/view.ts"], estimate: { lines: 30, kind: "code" }, check: "true" },
    { slug: "logic", goal: "the logic", files: ["lib/form/logic.ts"], estimate: { lines: 30, kind: "code" }, check: "true" }] });
  assert.equal(r.isError, undefined, r.text);
  assert.equal(s2.h.router.tree.tree().nodes["auth.form"]!.state, "split");
  assert.ok(s2.ops().some((o) => o.op === "split" && o.node === "auth.form"), "the op is the live session's entry");
  assert.ok(s2.h.f.sent.some((m) => (m.msg as { customType?: string }).customType === "task-router/split"), "the live instance tells the main");
});

/** pkgRig whose corrective tickets are answered with a valid correction (LF8.T10). */
async function climbRig() {
  const s = await pkgRig();
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-corrective-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    void submit?.execute({ rootCause: "the fixture is missing", card: { ...ONE.children[0]!, goal: "build the login form with a fixture" } });
  };
  return { ...s, contacts: () => s.h.lines().filter((l) => l.event === "contact") };
}

test("handoff", async () => {
  const s = await climbRig();
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f1" })).step, "split");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f2" })).step, "corrective");
  const corrected = s.h.a.apiSpawns.at(-1)!.args.name;
  assert.match(corrected, /^form-corrective-/);
  // the corrective's child failed too: one open-ended agent one tier up (qwen-local → sonnet), today's fixer ticket
  const r = await s.h.router.ladder!.enter({ node: "auth.form", reason: "breaker", trip: "same-test", failure: "f3: `npm test` failed 3 times in a row" });
  assert.equal(r.step, "handoff", r.detail);
  const sp = s.h.a.apiSpawns.at(-1)!, policy = sp.policy as { model?: string; cwd?: string; childTools?: unknown[]; toolGuard?: unknown };
  assert.match(sp.args.name, /^form-handoff-/);
  assert.equal(sp.result.ok, true, JSON.stringify(sp.result));
  const wt = s.h.router.tree.tree().nodes["auth.form"]!.worktree;
  assert.equal(policy.model, s.h.router.settings.models.sonnet!.model);
  assert.equal(policy.cwd, wt);
  assert.equal(typeof policy.toolGuard, "function");
  assert.ok(String(sp.args.systemPrompt).includes("report to main"), sp.args.systemPrompt);
  assert.ok(sp.args.message.startsWith("Package auth.form: build the login form\n"), sp.args.message);
  assert.ok(sp.args.message.includes(wt) && sp.args.message.includes("f3: `npm test` failed 3 times"), sp.args.message);
  assert.ok(s.h.a.killed.includes(corrected), JSON.stringify(s.h.a.killed));
  const ho = s.contacts().filter((l) => l.kind === "handoff");
  assert.deepEqual(ho.map((l) => [l.node, l.shape, l.member, l.model, l.class, l.round, l.outcome]),
    [["auth.form", "open", "sonnet", s.h.router.settings.models.sonnet!.model, "standard", 1, "done"]]);
  assert.equal(s.h.router.tree.tree().nodes["auth.form"]!.contacts.handoff, 1);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "ladder").map((l) => [l.step, l.reason, l.outcome]),
    [["split", "check", "started"], ["corrective", "check", "started"], ["handoff", "breaker", "started"]]);
  // the hand-off failed too: stop
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f4" })).step, "stop");
  assert.equal(s.contacts().filter((l) => l.kind === "handoff").length, 1);
});

test("CON-7", async () => {
  const s = await climbRig();
  for (const f of ["f1", "f2", "f3"]) await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: f });
  const handoff = s.contacts().length;
  const r = await s.h.router.ladder!.enter({ node: "auth.form", reason: "breaker", trip: "verify", failure: "f4: `true` exit 1\nlast lines" });
  assert.equal(r.step, "stop", r.detail);
  // the node is blocked (its op and its node line), the ladder's stop is done
  const t = s.h.router.tree.tree();
  assert.equal(t.nodes["auth.form"]!.state, "blocked");
  assert.ok(s.ops().some((o) => o.op === "state" && o.node === "auth.form" && o.state === "blocked"));
  assert.deepEqual(s.h.lines().filter((l) => l.event === "node" && l.taskId === "auth.form").map((l) => l.outcome).at(-1), "blocked");
  assert.deepEqual(s.ladder().at(-1) && [s.ladder().at(-1)!.step, s.ladder().at(-1)!.reason, s.ladder().at(-1)!.trip, s.ladder().at(-1)!.outcome],
    ["stop", "breaker", "verify", "done"]);
  // one message to the main: the node, the steps taken, the last failure
  const sent = s.h.f.sent.filter((m) => (m.msg as { customType?: string }).customType === "task-router/ladder");
  assert.equal(sent.length, 1);
  const text = (sent[0]!.msg as { content: string }).content.split("\n");
  assert.ok(text[0]!.startsWith("task-router: node auth.form is blocked: the ladder stopped"), text[0]);
  assert.ok(text.some((l) => l.startsWith("Steps taken: split, corrective, handoff, stop")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("Last failure: f4: `true` exit 1")), text.join("\n"));
  // property: no later contact, ladder step or message for the node, whatever comes
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
  const KINDS = ["review", "plan-review", "integration", "corrective", "handoff", "spot", "fit", "worker"] as const;
  const REASONS = ["breaker", "check", "fit", "conflict"] as const;
  const lines0 = s.ladder().length;
  for (let i = 0; i < 40; i++) {
    if (rnd(2) === 0) await s.h.router.ladder!.enter({ node: "auth.form", reason: REASONS[rnd(4)]!, failure: `again ${i}` });
    else s.h.router.contacts.record({ node: "auth.form", kind: KINDS[rnd(KINDS.length)]!, shape: "bounded", member: "sonnet", model: "m",
      class: "standard", tier: "standard", round: 1, durationMs: 1, outcome: "approve" });
  }
  assert.equal(s.contacts().length, handoff);
  assert.equal(s.ladder().length, lines0);
  assert.equal(s.h.f.sent.filter((m) => (m.msg as { customType?: string }).customType === "task-router/ladder").length, 1);
  assert.deepEqual(s.h.router.tree.tree().nodes["auth.form"]!.contacts, t.nodes["auth.form"]!.contacts);
  // its merge is refused before any contact (CON-7: no further contact)
  const m = await s.call("request_merge", { branch: t.nodes["auth.form"]!.branch } as never);
  assert.match(m.content[0]!.text, /the ladder stopped/);
  assert.equal(s.contacts().length, handoff);
});

// LF8.T13 (spec CON-10, design §5.5): an Opus steer into a local-first session is an experiment arm only. A persistent trip in a
// local-first main session gets the escalation block, no steer overseer, unless the session's E11 is `steer` (E11's `ladder`
// unit is drawn by LF18.T1; here a registry with a `session` unit stands in for it). A cloud-first session with hints on: `local-steer`.
test("CON-10", async () => {
  const LATER = "9.9.9";
  const session = (factors?: Record<string, unknown>) => {
    const raw = { ...LF, ...(factors && { experiments: { cloudOnlyShare: 0, factors: { E11: { enabled: true, weights: [0, 0, 1] } } } }) };
    const s = treeRig(raw, undefined, { apiExt: true, extra: { settings: parseSettings(raw, LATER).settings, ...(factors && { factors }) } });
    let n = 0;
    const pair = () => {
      const id = `tc${++n}`, input = { path: "a.ts" }, ctx = { ...s.ctx, getContextUsage: () => ({ tokens: 1000, percent: 10 }) };
      s.h.f.fire("tool_call", { toolName: "read", toolCallId: id, input }, ctx);
      return s.h.f.fire("tool_result", { toolName: "read", toolCallId: id, input, content: [{ type: "text", text: `r ${id}` }], isError: false }, ctx)
        .find((r) => r !== undefined) as { content: { text: string }[] } | undefined;
    };
    const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
    return { s, pair, settle, steers: () => s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-steer")) };
  };
  // the default (E11 off, or another level): five identical reads → the escalation block, no steer spawned
  const off = session();
  for (let i = 0; i < 4; i++) off.pair();
  const block = off.pair();
  await off.settle();
  assert.deepEqual(off.steers(), []);
  assert.ok(block?.content.some((c) => c.text.includes("identical-call")), JSON.stringify(block));
  assert.equal(off.s.h.router.budget.steerUsed, 0);
  // E11 = steer: the steer overseer runs, as in a cloud-first session with hints on
  const factors = { ...FACTORS, E11: { ...FACTORS.E11, unit: "session" } };
  const on = session(factors);
  assert.deepEqual(on.s.h.router.arms.armsFor("session", "s-main").filter((a) => a.startsWith("E11")), ["E11=steer"]);
  for (let i = 0; i < 4; i++) on.pair();
  assert.equal(on.pair(), undefined, "no escalation block: the steer stands in");
  await on.settle();
  assert.equal(on.steers().length, 1);
});

// Review rv-lf8 M4: after a /reload the package children the actor restored (its list keeps their policy meta: `node`) are the
// new instance's too: their events feed the breakers and a ladder step kills them before a fresh child starts (no two writers in
// one worktree). The hand-off agent carries its node in its ticket's meta, so `stop` kills it.
test("M4: after a reload a restored package child feeds the breakers and the ladder kills it", async () => {
  const s = await pkgRig();
  const s2 = treeRig(LF, () => s.h.f.entries.map((e) => ({ type: e.type, data: e.data })), { apiExt: true, policyApi: 3, extra: { git: s.git } });
  provideSkills(s2.h, ["tdd-implementation-planner", "code-reviewer"]);
  await s2.h.router.ready();
  const p1 = s.h.a.agents.find((a) => a.name === "p1")!;
  assert.equal((p1.policyMeta as { node?: string }).node, "auth.form");
  s2.h.a.agents.push({ ...p1 });
  for (let i = 0; i < 12; i++) s2.h.a.emit({ type: "turn", name: "p1", ts: 0 });
  for (let i = 0; i < 100 && !s2.h.lines().some((l) => l.event === "ladder"); i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(s2.h.lines().filter((l) => l.event === "hint").map((l) => [l.taskId, l.trip]), [["p1", "turns"]]);
  assert.deepEqual(s2.h.lines().filter((l) => l.event === "ladder").map((l) => [l.node, l.step, l.reason, l.trip]), [["auth.form", "split", "breaker", "turns"]]);
  assert.ok(s2.h.a.killed.includes("p1"), JSON.stringify(s2.h.a.killed));
});

test("M4: stop kills the hand-off agent", async () => {
  const s = await climbRig();
  for (const f of ["f1", "f2", "f3"]) await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: f });
  const ho = s.h.a.apiSpawns.at(-1)!.args.name;
  assert.match(ho, /^form-handoff-/);
  assert.equal((s.h.a.agents.find((a) => a.name === ho)?.policyMeta as { node?: string } | undefined)?.node, "auth.form");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f4" })).step, "stop");
  assert.ok(s.h.a.killed.includes(ho), JSON.stringify(s.h.a.killed));
});

// Review rv-lf8 m1: the ladder's taken steps and a retry's effort are tree ops: after a resume no step is taken twice.
test("driver: after a resume the taken steps and the retry's effort persist", async () => {
  const x = driver();
  assert.equal((await x.d.enter({ node: "auth.form", reason: "check", failure: "red" })).step, "retry-xhigh");
  x.tree.restore(x.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data }))); // the resume: the replay only
  const n = x.tree.tree().nodes["auth.form"]!;
  assert.deepEqual([n.ladder, n.effort], [["retry-xhigh"], "xhigh"]);
  assert.equal((await x.d.enter({ node: "auth.form", reason: "check", failure: "red again" })).step, "split");
});

// LF17 review M2 (E6 flat, TREE-10, TREE-13): a depth-1 node under `flat` takes no split step: its ladder goes on to the corrective,
// where the settings' depth (recursive) would split it. The session's arms do not carry E6 (its unit is the request).
test("E6 flat: the ladder skips split at depth 1 (TREE-10)", async () => {
  const flat = driver({ unitArms: () => ({ E6: "flat" }) });
  await flat.d.enter({ node: "auth.form", reason: "check", failure: "red" }); // retry-xhigh (a medium child)
  await flat.d.enter({ node: "auth.form", reason: "breaker", trip: "same-test", failure: "red" });
  assert.equal(flat.lines.at(-1)!.step, "corrective", JSON.stringify(flat.lines));
  const rec = driver({ unitArms: () => ({}) });
  await rec.d.enter({ node: "auth.form", reason: "check", failure: "red" });
  await rec.d.enter({ node: "auth.form", reason: "breaker", trip: "same-test", failure: "red" });
  assert.equal(rec.lines.at(-1)!.step, "split", "no E6: the depth-1 node may split");
});

// LF18.T1 (spec §2.8 E11, CON-4, CON-10; plan S40): E11's unit is the ladder entry (the node's id and its entry count: the steps it
// has taken so far). The driver draws it through `ladderArms(unit)` once per entry: the variant picks the steps after the split, the
// entry's steps, their contacts and their `ladder` lines carry the arm.
test("E11: per ladder entry the drawn variant picks the steps; the arm is on the entry's lines", async () => {
  const steps = async (x: ReturnType<typeof driver>, n: number) => {
    for (let i = 0; i < n; i++) await x.d.enter({ node: "auth.form", reason: "check", failure: `f${i}` });
    return x.ops().map(([, s]) => s);
  };
  // steer: a steer step instead of corrective and hand-off, then stop
  const st = driver({ unit: () => ({ E11: "steer" }) });
  assert.deepEqual(await steps(st, 4), ["retry-xhigh", "split", "steer", "stop"]);
  assert.deepEqual(st.acts.map(([s]) => s), ["retry-xhigh", "split", "steer", "stop"]);
  assert.deepEqual(st.lines.map((l) => l.arms), [["E11=steer"], ["E11=steer"], ["E11=steer"], ["E11=steer"]]);
  // the unit: the node and the steps it had taken when the entry came (its entry count)
  assert.deepEqual(st.asked, ["auth.form:0", "auth.form:1", "auth.form:2", "auth.form:3"]);
  // corrective: stop after it, no hand-off
  const co = driver({ unit: () => ({ E11: "corrective" }) });
  assert.deepEqual(await steps(co, 4), ["retry-xhigh", "split", "corrective", "stop"]);
  // the default (E11 off: nothing drawn): corrective, hand-off, stop; no arms on the lines
  const off = driver();
  assert.deepEqual(await steps(off, 5), ["retry-xhigh", "split", "corrective", "handoff", "stop"]);
  assert.deepEqual(off.lines.filter((l) => l.arms !== undefined), []);
  // per entry: another entry of the node may draw another level
  const mixed = driver({ unit: (u) => ({ E11: u === "auth.form:2" ? "steer" : "corrective" }) });
  assert.deepEqual(await steps(mixed, 5), ["retry-xhigh", "split", "steer", "corrective", "stop"]);
  assert.deepEqual(mixed.lines.map((l) => l.arms), [["E11=corrective"], ["E11=corrective"], ["E11=steer"], ["E11=corrective"], ["E11=corrective"]]);
});

// rv-lf18 m6 (the merge with LF17): the ladder reads the node's request arms (E6: LF17's `arms(node)`) under the entry's (E11: LF18's `ladderArms`):
// a depth-1 node of an E6 `flat` request takes no split, and the entry's E11 `steer` picks the steer; the session's arms alone (no node)
// would split first, E11 alone would split and then take the default corrective.
test("E11 m6: the entry's E11 and the node's request arms (E6 flat) both reach the ladder", async () => {
  const x = driver({ unitArms: () => ({ E6: "flat" }), unit: () => ({ E11: "steer" }) });
  for (let i = 0; i < 3; i++) await x.d.enter({ node: "auth.form", reason: "check", failure: `f${i}` });
  assert.deepEqual(x.ops().map(([, s]) => s), ["retry-xhigh", "steer", "stop"], "flat: no split at depth 1; steer: the entry's variant");
  // rv-lf18m minor 3: the entry's lines carry the node's request arm with the entry's
  assert.deepEqual(x.lines.map((l) => l.arms), [["E11=steer", "E6=flat"], ["E11=steer", "E6=flat"], ["E11=steer", "E6=flat"]]);
});

/** A local-first session with E11 enabled (weights over corrective-handoff, corrective, steer) whose steer tickets are answered. */
async function e11Rig(weights: number[], more: Record<string, number[]> = {}) {
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors: { E11: { enabled: true, weights },
    ...Object.fromEntries(Object.entries(more).map(([id, w]) => [id, { enabled: true, weights: w }])) } } };
  const s = await pkgRig(raw, { settings: parseSettings(raw, "9.9.9").settings });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-steer-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    void submit?.execute({ verdict: "APPROVE", summary: "the form test needs the fixture first", findings: [] });
  };
  return { ...s, contacts: () => s.h.lines().filter((l) => l.event === "contact") };
}

test("E11: steer in the shell: one steer contact instead of the corrective and the hand-off; a fresh child is told", async () => {
  const s = await e11Rig([0, 0, 1]);
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f1" })).step, "split");
  const r = await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f2: the form test fails" });
  assert.equal(r.step, "steer", r.detail);
  // the steer overseer (the Opus member) read the package; its summary reaches a fresh package child
  const ticket = s.h.a.apiSpawns.find((x) => x.args.name.startsWith("ovs-steer-"))!;
  assert.equal((ticket.policy as { model?: string }).model, s.h.router.settings.models.opus!.model);
  const sp = s.h.a.apiSpawns.at(-1)!;
  assert.match(sp.args.name, /^form-steer-/);
  assert.equal(sp.result.ok, true, JSON.stringify(sp.result));
  assert.equal((sp.args.task as { package?: string }).package, "auth.form");
  assert.ok(sp.args.message.includes("the form test needs the fixture first") && sp.args.message.includes("f2: the form test fails"), sp.args.message);
  // one counted contact (the corrective's slot: no new contact kind), the arm on its line; no hand-off, no corrective ticket
  assert.deepEqual(s.contacts().map((l) => [l.node, l.kind, l.shape, l.member, l.outcome, l.arms]),
    [["auth.form", "corrective", "bounded", "opus", "done", ["E11=steer"]]]);
  assert.equal(s.h.router.tree.tree().nodes["auth.form"]!.contacts.corrective, 1);
  assert.deepEqual(s.h.a.apiSpawns.filter((x) => /^ovs-corrective-|handoff/.test(x.args.name)), []);
  // the steer ticket's own review line (role steer) carries the entry's arm too
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.role === "steer").map((l) => l.arms), [["E11=steer"]]);
  assert.deepEqual(s.ladder().map((l) => [l.step, l.outcome, l.arms]), [["split", "started", ["E11=steer"]], ["steer", "started", ["E11=steer"]]]);
  // the next entry stops (no corrective, no hand-off after a steer)
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f3" })).step, "stop");
  assert.equal(s.h.router.tree.tree().nodes["auth.form"]!.state, "blocked");
  assert.equal(s.contacts().length, 1);
  // the draw is the entry's (its unit: the session, the node, the steps taken so far)
  assert.deepEqual(s.h.router.arms.armsFor("ladder", "s-main:auth.form:1"), ["E11=steer"]);
});

// rv-lf18 m6 (the merge with LF17, D131): the lines of a ladder entry's steps carry the arms of the node's own units (E10 of the package, E16
// of the request: LF17's `unitLines`) with the entry's (E11: LF18's), the union, in the contact and in the ladder line.
test("E11 m6: a steer's contact and the entry's ladder lines carry the node's unit arms with the entry's E11", async () => {
  const s = await e11Rig([0, 0, 1], { E10: [0, 1], E16: [1, 0] });
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f1" })).step, "split");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f2" })).step, "steer");
  const ALL = ["E10=1", "E11=steer", "E16=local"];
  assert.deepEqual(s.contacts().map((l) => [l.kind, l.arms]), [["corrective", ALL]]);
  assert.deepEqual(s.ladder().map((l) => [l.step, l.arms]), [["split", ALL], ["steer", ALL]]);
  // rv-lf18m minor 3 (D131: "a line about a node carries the arms of its request and of its own units"): the steer ticket's review line too,
  // so a failed ticket (no `reviewId` on its contact, no `branch` on its review line) is still attributable to E10 and E16
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.role === "steer").map((l) => l.arms), [ALL]);
});

test("E11 m6: the corrective ticket's review line carries the node's unit arms with the entry's E11 (rv-lf18m minor 3)", async () => {
  const s = await e11Rig([0, 1, 0], { E10: [0, 1], E16: [1, 0] });
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-corrective-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    void submit?.execute({ rootCause: "the fixture is missing", card: { ...ONE.children[0]!, goal: "build the login form with a fixture" } });
  };
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f1" })).step, "split");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f2" })).step, "corrective");
  const ALL = ["E10=1", "E11=corrective", "E16=local"];
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.role === "corrective").map((l) => l.arms), [ALL]);
  assert.deepEqual(s.contacts().map((l) => [l.kind, l.arms]), [["corrective", ALL]]);
});

test("E11: corrective in the shell: the node stops after the corrective, no hand-off", async () => {
  const s = await e11Rig([0, 1, 0]);
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-corrective-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    void submit?.execute({ rootCause: "the fixture is missing", card: { ...ONE.children[0]!, goal: "build the login form with a fixture" } });
  };
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f1" })).step, "split");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f2" })).step, "corrective");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f3" })).step, "stop");
  assert.deepEqual(s.contacts().map((l) => [l.kind, l.arms]), [["corrective", ["E11=corrective"]]]);
  assert.deepEqual(s.ladder().map((l) => [l.step, l.arms]), [["split", ["E11=corrective"]], ["corrective", ["E11=corrective"]], ["stop", ["E11=corrective"]]]);
  // rv-lf18 m3: the corrective ticket's own review line carries the entry's arm too (as the steer ticket's does), so the per-arm cost of
  // the ticket is attributable for both variants, not for the steer alone
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.role === "corrective").map((l) => l.arms), [["E11=corrective"]]);
});

test("E11: the corrective-handoff variant: the corrective ticket's review line carries the entry's arm (rv-lf18 m3)", async () => {
  const s = await e11Rig([1, 0, 0]);
  let answered = 0;
  s.h.hooks.onSleep = () => {
    const ovs = s.h.a.apiSpawns.filter((x) => x.args.name.startsWith("ovs-corrective-"));
    if (ovs.length <= answered) return;
    const sp = ovs[answered++]!, submit = (sp.policy as { childTools?: { execute(v: unknown): unknown }[] } | undefined)?.childTools?.[0];
    void submit?.execute({ rootCause: "the fixture is missing", card: { ...ONE.children[0]!, goal: "build the login form with a fixture" } });
  };
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f1" })).step, "split");
  assert.equal((await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f2" })).step, "corrective");
  assert.deepEqual(s.h.lines().filter((l) => l.event === "review" && l.role === "corrective").map((l) => l.arms), [["E11=corrective-handoff"]]);
  // rv-lf18m nit 5: the hand-off's contact carries the entry's arm too (the step after the corrective in this variant)
  const h = await s.h.router.ladder!.enter({ node: "auth.form", reason: "check", failure: "f3" });
  assert.equal(h.step, "handoff", h.detail);
  assert.deepEqual(s.h.lines().filter((l) => l.event === "contact").map((l) => [l.kind, l.arms]), [["corrective", ["E11=corrective-handoff"]], ["handoff", ["E11=corrective-handoff"]]]);
});
