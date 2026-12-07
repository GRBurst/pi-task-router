// Local-first plan LF4.T1 (spec TREE-3, plan S35): the work tree is a pure fold of tree ops. `replay(ops)` = folding
// `apply` from the empty tree; an op on an unknown node leaves the tree unchanged and yields one problem.
import { test } from "node:test";
import assert from "node:assert/strict";
import { seeded } from "./rand.ts";
import { EMPTY_TREE, apply, canSplit, replay, step, unitArmLines, type Node, type Tree, type TreeOp } from "../core/local/tree.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { TREE_TYPE } from "../core/local/treestore.ts";
import { placePackage, type Placement } from "../core/local/package.ts";
import { harness } from "./harness.ts";
import { LF, treeRig } from "./tree-rig.ts";
import type { ContactKind, LadderStep } from "../core/strategy/types.ts";

const CONTACTS: ContactKind[] = ["review", "plan-review", "integration", "corrective", "handoff", "spot", "fit", "worker"];
const STEPS: LadderStep[] = ["retry-xhigh", "split", "corrective", "handoff", "steer", "stop"];
const STATES: Node["state"][] = ["active", "split", "merged", "blocked", "abandoned"];
const child = (slug: string) => ({ slug, goal: "g", files: ["src/a.ts"], estimate: { lines: 10, kind: "code" as const }, check: "true" });
export const node = (id: string, parent?: { id: string; depth: number }, over: Partial<Node> = {}): Node => ({
  id, ...(parent && { parent: parent.id }), depth: parent ? parent.depth + 1 : 0, kind: parent ? "leaf" : "plan",
  branch: `lm/${id}`, worktree: `/r/.worktrees/${id}`, base: "0".repeat(40), profile: "local-first",
  estimate: { lines: 0, kind: parent ? "code" : "plan" }, state: "active", started: [], merged: [], contacts: {}, ladder: [], effort: "xhigh", ...over,
});

/** Random ops over a small id space, some on ids never added. */
function randomOps(rnd: (n: number) => number): TreeOp[] {
  const ops: TreeOp[] = [], known: { id: string; depth: number }[] = [];
  for (let n = 1 + rnd(25); n > 0; n--) {
    const k = rnd(7), pick = known.length && rnd(5) ? known[rnd(known.length)]!.id : `ghost${rnd(3)}`;
    if (k === 0 || known.length === 0) {
      const p = known.length && rnd(3) ? known[rnd(known.length)] : undefined;
      const id = p ? `${p.id}.c${rnd(4)}` : `r${rnd(3)}`;
      ops.push({ op: "add", node: node(id, p) });
      if (!known.some((x) => x.id === id)) known.push({ id, depth: p ? p.depth + 1 : 0 });
    } else if (k === 1) ops.push({ op: "state", node: pick, state: STATES[rnd(STATES.length)]! });
    else if (k === 2) ops.push({ op: "split", node: pick, plan: { summary: "s", children: [child("c0"), child("c1")] } });
    else if (k === 3) ops.push({ op: "contact", node: pick, kind: CONTACTS[rnd(CONTACTS.length)]! });
    else if (k === 4) ops.push({ op: "ladder", node: pick, step: STEPS[rnd(STEPS.length)]! });
    else ops.push({ op: "fit", node: pick, child: { ...child("fix"), estimate: { lines: 5, kind: "code" } } });
  }
  return ops;
}

test("TREE-3 replay", () => {
  const rnd = seeded(43);
  let unknown = 0, added = 0;
  for (let i = 0; i < 300; i++) {
    const ops = randomOps(rnd);
    assert.deepEqual(replay(ops), ops.reduce(apply, EMPTY_TREE), "replay = folding apply");
    let t = EMPTY_TREE;
    for (const o of ops) {
      const r = step(t, o);
      const target = o.op === "add" ? o.node.parent : o.node;
      if (target !== undefined && !Object.hasOwn(t.nodes, target)) {
        unknown++;
        assert.deepEqual(r.tree, t, `an op on the unknown node ${target} leaves the tree unchanged`);
        assert.equal(typeof r.problem, "string", "one problem");
      } else if ((o.op === "add" && Object.hasOwn(t.nodes, o.node.id)) || (o.op === "fit" && !t.nodes[o.node]!.split)
        || (o.op === "split" && (t.nodes[o.node]!.state !== "active" || t.nodes[o.node]!.split !== undefined))
        || (o.op === "contact" && t.nodes[o.node]!.ladder.includes("stop"))) {
        assert.deepEqual(r.tree, t, "a second add of an id, a fit without a split, a split of a split or inactive node, or a contact of a "
          + "stopped node (CON-7), changes nothing");
        assert.equal(typeof r.problem, "string");
      } else {
        assert.equal(r.problem, undefined, JSON.stringify(o));
        if (o.op === "add") added++;
      }
      t = r.tree;
    }
  }
  assert.ok(unknown > 50 && added > 50, `both kinds exercised (${unknown}, ${added})`);
});

test("TREE-3 ops: started, merged, split, contacts, ladder, fit", () => {
  const root = node("req");
  let t = replay([
    { op: "add", node: root },
    { op: "split", node: "req", plan: { summary: "two", children: [child("a"), child("b")] } },
    { op: "add", node: node("req.a", root) },
    { op: "contact", node: "req.a", kind: "review" }, { op: "contact", node: "req.a", kind: "review" },
    { op: "ladder", node: "req.a", step: "retry-xhigh" },
    { op: "state", node: "req.a", state: "merged" },
    { op: "fit", node: "req", child: child("fix") },
  ]);
  assert.equal(t.nodes.req!.state, "split");
  assert.deepEqual(t.nodes.req!.started, ["a"]);
  assert.deepEqual(t.nodes.req!.merged, ["a"]);
  assert.deepEqual(t.nodes.req!.split!.children.map((c) => c.slug), ["a", "b", "fix"]);
  assert.equal(t.nodes["req.a"]!.contacts.review, 2);
  assert.deepEqual(t.nodes["req.a"]!.ladder, ["retry-xhigh"]);
  t = apply(t, { op: "state", node: "req.a", state: "merged" });
  assert.deepEqual(t.nodes.req!.merged, ["a"], "merged once");
  assert.equal(step(t, { op: "fit", node: "req.a", child: child("x") }).problem !== undefined, true, "fit needs a split");
});

test("TREE-3 split guard (review m4)", () => {
  const t = replay([{ op: "add", node: node("req") }, { op: "split", node: "req", plan: { summary: "one", children: [child("a")] } },
    { op: "add", node: node("done") }, { op: "state", node: "done", state: "merged" }]);
  // a second split of a split node, a split of a node that is not active: refused, the tree unchanged
  for (const id of ["req", "done"]) {
    const r = step(t, { op: "split", node: id, plan: { summary: "two", children: [child("b")] } });
    assert.deepEqual([typeof r.problem, r.tree], ["string", t], id);
  }
  assert.equal(t.nodes.req!.split!.summary, "one");
});

// LF4.T2 (spec TREE-2, S35): a split may not put a child below `maxDepth` (levels 1…maxDepth under the request's 0) nor give a
// node more than `maxChildren` children; the refusal names the cap. The caps come from the strategy (settings now; E6/E15 later).
test("TREE-2", () => {
  const caps = localFirst(defaults()).treeCaps({});
  assert.deepEqual(caps, { maxDepth: 3, maxChildren: 5, planLines: 150 });
  const chain = (depth: number): Tree => {
    const ops: TreeOp[] = [];
    let p: { id: string; depth: number } | undefined;
    for (let d = 0; d <= depth; d++) { const n = node(p ? `${p.id}.n${d}` : "req", p); ops.push({ op: "add", node: n }); p = { id: n.id, depth: d }; }
    return replay(ops);
  };
  const deep = chain(3), at3 = Object.values(deep.nodes).find((n) => n.depth === 3)!.id;
  assert.match(canSplit(deep, at3, 2, caps) ?? "", /maxDepth 3/);
  const at2 = Object.values(deep.nodes).find((n) => n.depth === 2)!.id;
  assert.equal(canSplit(deep, at2, 5, caps), undefined, "depth 2 with 5 children is allowed");
  assert.match(canSplit(deep, at2, 6, caps) ?? "", /maxChildren 5/);
  assert.match(canSplit(deep, "nope", 1, caps) ?? "", /unknown node nope/);
  const tight = localFirst(parseSettings({ localFirst: { tree: { maxDepth: 1, maxChildren: 2, planLines: 40 } } }).settings).treeCaps({});
  assert.deepEqual(tight, { maxDepth: 1, maxChildren: 2, planLines: 40 });
  assert.match(canSplit(deep, "req.n1", 1, tight) ?? "", /maxDepth 1/);
  assert.equal(canSplit(deep, "req", 2, tight), undefined);
});

// LF4.T3 (spec TREE-3, §2.2, S36): every tree op is one `task-router/tree` entry `{v: 1, …op}`; session_start replays them. A
// fold keeps the entries and drops messages; the resumed session's tree deep-equals the live one.
test("TREE-3 resume", () => {
  const rnd = seeded(7);
  const lf = { profile: "local-first", localFirst: { experimental: true } } as never;
  for (let i = 0; i < 40; i++) {
    const live = harness({ settings: lf });
    live.f.fire("session_start", { reason: "startup" }, { sessionManager: { getSessionId: () => "s-tree", getBranch: () => [] } });
    let problems = 0;
    const ops = randomOps(rnd);
    for (const o of ops) if (live.router.tree.apply(o) !== undefined) problems++;
    const written = live.f.entries.filter((e) => e.type === TREE_TYPE);
    assert.equal(written.length, ops.length - problems, "one entry per op that changed the tree");
    for (const e of written) assert.equal((e.data as { v?: unknown }).v, 1);
    // a fold: entries kept, messages dropped (none here but the noise below); a malformed entry is ignored
    const branch = [{ type: "message" }, ...live.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data })),
      { type: "custom", customType: TREE_TYPE, data: { v: 2, op: "add", node: node("later") } }, { type: "custom", customType: TREE_TYPE, data: null }];
    const resumed = harness({ settings: lf });
    resumed.f.fire("session_start", { reason: "resume" }, { sessionManager: { getSessionId: () => "s-tree", getBranch: () => branch } });
    assert.deepEqual(resumed.router.tree.tree(), live.router.tree.tree());
  }
});

// LF12.T10 (spec PRO-9 b, D81): the work tree, its tools and the placement view need no `localFirst.experimental` once the actor is at
// API 3: a bare `profile: "local-first"` session starts a root node and its tree op is written, as with the flag before.
test("PRO-9 b: the work tree needs no localFirst.experimental at API 3", async () => {
  for (const settings of [{ profile: "local-first", localFirst: { spotCheckShare: 0 } }, { profile: "local-first", localFirst: { experimental: true, spotCheckShare: 0 } }]) {
    const s = treeRig(settings, undefined, { apiExt: true, policyApi: 3 });
    assert.equal(s.h.router.profile.current(), "local-first", JSON.stringify(settings));
    const r = await s.start({ slug: "auth", goal: "add a login form", check: "true", estimate: { kind: "plan", lines: 0 } });
    assert.equal(r.isError, undefined, JSON.stringify([settings, r]));
    assert.deepEqual(s.ops().map((o) => [o.op, o.node?.id]), [["add", "auth"]], JSON.stringify(settings));
    assert.deepEqual(s.nodes().map((l) => [l.event, l.taskId]), [["node", "auth"]], JSON.stringify(settings));
    assert.deepEqual([s.h.f.tools.has("split"), s.h.f.tools.has("request_merge")], [true, true], JSON.stringify(settings));
  }
});

// Local-first plan LF17.T1 (spec E6, TREE-2, TREE-13; design §6): E6 `flat` caps the tree at depth 1 (the request node splits,
// its children do not): a depth-1 package gets no `submit_split` and the ladder takes no split step below the cap.
test("E6", () => {
  const strategy = localFirst(defaults());
  assert.deepEqual(strategy.treeCaps({ E6: "flat" }), { maxDepth: 1, maxChildren: 5, planLines: 150 });
  assert.deepEqual(strategy.treeCaps({ E6: "recursive" }), strategy.treeCaps({}), "recursive is the settings' depth");
  // the request `auth` split into `form` (depth 1, active): a package child whose tool is submit_split while the cap allows
  const tree = replay([
    { op: "add", node: node("auth", undefined, { state: "split", split: { summary: "s", children: [child("form")] }, started: ["form"] }) },
    { op: "add", node: node("auth.form", { id: "auth", depth: 0 }) },
  ]);
  const view = (arms: Record<string, string>) => ({ tree, strategy, arms, nodeArms: () => arms, childArms: () => ({}), submitSplit: () => ({ name: "submit_split" }) as never });
  const card = { kind: "implement", files: ["src/form/a.ts"], package: "auth.form", t2: [] } as never;
  const flat = placePackage(card, view({ E6: "flat" }) as never) as { value: Placement };
  assert.equal(flat.value.childTools, undefined, "flat: the depth-1 package has no submit_split");
  const recursive = placePackage(card, view({}) as never) as { value: Placement };
  assert.equal(recursive.value.childTools?.length, 1, "no E6 level: the depth-1 package may split (cap 3)");
  // the ladder takes no split at depth 1 under flat, and does under the settings' depth
  const state = (maxDepth: number) => ({ effort: "xhigh" as const, taken: [], mergedChildren: 0, state: "active" as const, depth: 1, maxDepth, quotaWait: false });
  assert.equal(strategy.ladder(state(strategy.treeCaps({ E6: "flat" }).maxDepth), { E6: "flat" }), "corrective");
  assert.equal(strategy.ladder(state(strategy.treeCaps({}).maxDepth), {}), "split");
});

// LF17.T2 review M1 (D131): a node's unit arms ask the snapshot by `<sid>:<request root>` (E6, E7, E9) and `<sid>:<node>` (E8 of the
// node, E10 of its package), and by no other key; a node outside the tree is its own request.
test("D131 unit keys", () => {
  const t = replay([
    { op: "add", node: node("auth", undefined, { state: "split", split: { summary: "s", children: [child("form")] }, started: ["form"] }) },
    { op: "add", node: node("auth.form", { id: "auth", depth: 0 }, { state: "split", split: { summary: "s", children: [child("x")] }, started: ["x"] }) },
    { op: "add", node: node("auth.form.x", { id: "auth.form", depth: 1 }) },
  ]);
  const asked = (id: string) => {
    const calls: string[] = [];
    const lines = unitArmLines(t, "s-main", id, (kind, unit) => { calls.push(`${kind} ${unit}`); return [`${kind}=${unit}`]; });
    return { calls: calls.sort(), lines };
  };
  assert.deepEqual(asked("auth.form"), {
    calls: ["node s-main:auth.form", "package s-main:auth.form", "request s-main:auth"],
    lines: ["node=s-main:auth.form", "package=s-main:auth.form", "request=s-main:auth"],
  });
  assert.deepEqual(asked("auth.form.x").calls, ["node s-main:auth.form.x", "package s-main:auth.form.x", "request s-main:auth"]);
  assert.deepEqual(asked("auth").calls, ["node s-main:auth", "package s-main:auth", "request s-main:auth"]);
  assert.deepEqual(asked("ghost").calls, ["node s-main:ghost", "package s-main:ghost", "request s-main:ghost"], "outside the tree: its own request");
});

// LF18.T3 (spec §2.8 E15, TREE-2): E15 sets the plan budgets, `<children>x<lines>`: `5x150` (the default, the settings') or `3x80`.
// A drawn level replaces maxChildren and planLines alone; a level that is no `<n>x<n>` leaves the settings' caps.
test("E15", async () => {
  const s = localFirst(defaults()), base = s.treeCaps({});
  assert.deepEqual(s.treeCaps({ E15: "3x80" }), { maxDepth: 3, maxChildren: 3, planLines: 80 });
  assert.deepEqual(s.treeCaps({ E15: "5x150" }), base, "the first level is the default");
  assert.deepEqual(s.treeCaps({ E15: "many" }), base);
  assert.deepEqual(s.treeCaps({ E15: "0x80" }), base, "no split has 0 children");
  const own = localFirst(parseSettings({ localFirst: { tree: { maxDepth: 2, maxChildren: 4, planLines: 100 } } }).settings);
  assert.deepEqual(own.treeCaps({ E15: "3x80" }), { maxDepth: 2, maxChildren: 3, planLines: 80 });
  // rv-lf18 m6 (the merge with LF17): E6 (a request's depth) and E15 (the session's budgets) are independent fields of one cap set
  assert.deepEqual(s.treeCaps({ E6: "flat", E15: "3x80" }), { maxDepth: 1, maxChildren: 3, planLines: 80 }, "both spreads");
  assert.deepEqual(own.treeCaps({ E6: "flat", E15: "3x80" }), { maxDepth: 1, maxChildren: 3, planLines: 80 }, "E6 flat caps the depth whatever the settings' depth");
  assert.deepEqual(s.treeCaps({ E6: "recursive", E15: "3x80" }), { maxDepth: 3, maxChildren: 3, planLines: 80 });
  // the shell: a session whose E15 is `3x80` refuses a split of four children, and says maxChildren 3
  const raw = { ...LF, experiments: { cloudOnlyShare: 0, factors: { E15: { enabled: true, weights: [0, 1] } } } };
  const x = treeRig(raw, undefined, { extra: { settings: parseSettings(raw, "9.9.9").settings } });
  assert.deepEqual(x.h.router.arms.armsFor("session", "s-main"), ["E15=3x80"]);
  await x.start({ slug: "auth", goal: "add a login", check: "true", estimate: { kind: "plan", lines: 0 } });
  const kids = ["a", "b", "c", "d"].map((slug) => ({ slug, goal: slug, files: [`src/${slug}/**`], estimate: { lines: 20, kind: "code" }, check: "true" }));
  const four = await x.call("split", { summary: "four", children: kids });
  assert.equal(four.isError, true);
  assert.match(four.content[0]!.text, /a split has 1 to maxChildren 3/);
  const three = await x.call("split", { summary: "three", children: kids.slice(0, 3) });
  assert.equal(three.isError, undefined, three.content[0]!.text);
});
