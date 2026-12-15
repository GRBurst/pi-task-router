// The work tree (local-first design §5.2; plan S35, spec TREE-3): nodes are branches with worktrees; the request node is
// level 0, a split's children are one level below. The tree is a pure fold of tree ops, so the session's `task-router/tree`
// entries replay to the live tree (S36). Pure: no I/O.
import { subtreeGlob } from "../glob.ts";
import type { NodeLogInput } from "../outcome.ts";
import type { ContactKind, LadderStep, NodeKind, RoutingProfile } from "../strategy/types.ts";
import type { FactorUnit } from "../strategy/arms.ts";
import { select, type Batch, type BatchLeaf } from "./batch.ts";

/** A package's size estimate (spec §2.3). */
export type Estimate = { lines: number; kind: "code" | "plan" | "inert" };
/** One package of a split plan (spec §2.3); `forbidden`: globs the package must not touch. */
export type SplitChild = { slug: string; goal: string; files: string[]; estimate: Estimate; check: string; forbidden?: string[] };
/** A node's split plan (spec §2.3; its file adds `v` and `node`). */
export type SplitPlan = { summary: string; children: SplitChild[] };
export type NodeState = "active" | "split" | "merged" | "blocked" | "abandoned";
/** A node: `id` = the request's slug at level 0, `<parent>.<slug>` below (a dot never occurs in a slug, so ids, branches and
 *  worktrees of different nodes never collide); `profile`: the routing profile it was started in (PRO-6); `started`/`merged`:
 *  the slugs of its split's children that started and merged; `contacts`: counts per contact kind (absent = 0); `reviewed`: the
 *  last commit a review contact judged (CON-1: a re-review reads the diff since it); `pendingPlanReview`: its split awaits the plan
 *  review's verdict (CON-12, TREE-5: no child starts meanwhile), set by the split op, cleared by the plan-review contact;
 *  `batches`: its leaves' batches (CON-9, E4 on), each reviewed once before it merges up. */
export interface Node {
  id: string; parent?: string; depth: number; kind: NodeKind; branch: string; worktree: string; base: string; profile: RoutingProfile;
  estimate: Estimate; state: NodeState; split?: SplitPlan; started: string[]; merged: string[];
  contacts: Partial<Record<ContactKind, number>>; ladder: LadderStep[]; effort: "xhigh" | "medium"; reviewed?: string; pendingPlanReview?: true;
  batches?: Batch[];
  /** MQ-3 (LF11.T6): its one bounded fix after a merge-queue conflict or red check was spawned (a later one enters the ladder). */
  mqfix?: true;
  /** TREE-9 (LF11.T9, D126): the slug of the fix package its fit check's miss added (op `fit`); started, a node of kind `fix`. */
  fitFix?: string;
  /** rv-lf11 M4 (D120): the router's rebases of its branch (MQ-1 b), in order: its base before, its HEAD before (`from`) and after
   *  (`to`). The history before each rebase still holds the batch ranges reviewed on it. */
  rebases?: Rebase[];
}
export type Rebase = { base: string; from: string; to: string };
export type TreeOp =
  | { op: "add"; node: Node } | { op: "state"; node: string; state: NodeState }
  | { op: "split"; node: string; plan: SplitPlan; review?: true; amend?: true } | { op: "contact"; node: string; kind: ContactKind; commit?: string }
  | { op: "ladder"; node: string; step: LadderStep } | { op: "fit"; node: string; child: SplitChild }
  | { op: "batch"; node: string; leaf: BatchLeaf; cap: number } | { op: "batch-review"; node: string; head: string; outcome: "approve" | "revise" }
  | { op: "mqfix"; node: string } | { op: "rebase"; node: string; from: string; to: string; onto: string };
export type Tree = { readonly nodes: Readonly<Record<string, Node>> };
export const EMPTY_TREE: Tree = { nodes: {} };

/** `name` passes `git check-ref-format --branch` (its rules, without git; test/merge-log.test.ts compares them with git). A
 *  node's branch must (review m2: the child `lock` of `auth` would be `lm/auth.lock`, a name git refuses). */
export const refFormatOk = (name: string): boolean =>
  name !== "" && name !== "@" && name.length <= 256 && !name.startsWith("-") && !name.startsWith("/") && !name.endsWith("/") &&
  !name.endsWith(".") && !/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\//.test(name) &&
  name.split("/").every((c) => !c.startsWith(".") && !c.endsWith(".lock"));
/** The slug of a child node within its parent's split (the request node: its id). */
export const slugOf = (n: Pick<Node, "id" | "parent">): string => (n.parent === undefined ? n.id : n.id.slice(n.parent.length + 1));
const put = (t: Tree, ...ns: Node[]): Tree => ({ nodes: { ...t.nodes, ...Object.fromEntries(ns.map((n) => [n.id, n])) } });
const add = (xs: readonly string[], x: string): string[] => (xs.includes(x) ? [...xs] : [...xs, x]);

/** One op: the new tree, or the tree unchanged and the problem (an unknown node, a second add of an id, a fit without a split,
 *  a split of a node that is split or not active). */
export function step(t: Tree, o: TreeOp): { tree: Tree; problem?: string } {
  const keep = (problem: string) => ({ tree: t, problem });
  if (o.op === "add") {
    const n = structuredClone(o.node), p = n.parent === undefined ? undefined : t.nodes[n.parent];
    if (Object.hasOwn(t.nodes, n.id)) return keep(`tree: node ${n.id} exists`);
    if (n.parent !== undefined && !p) return keep(`tree: unknown parent ${n.parent} of ${n.id}`);
    return { tree: p ? put(t, n, { ...p, started: add(p.started, slugOf(n)) }) : put(t, n) };
  }
  const n = Object.hasOwn(t.nodes, o.node) ? t.nodes[o.node]! : undefined;
  if (!n) return keep(`tree: unknown node ${o.node} (${o.op})`);
  switch (o.op) {
    case "state": {
      const p = o.state === "merged" && n.parent !== undefined ? t.nodes[n.parent] : undefined;
      const next = { ...n, state: o.state };
      return { tree: p ? put(t, next, { ...p, merged: add(p.merged, slugOf(n)) }) : put(t, next) };
    }
    case "split": { // review m4: only an active node that is not split yet splits (a second, concurrent split is refused)
      if (o.amend === true) { // CON-12 c: a plan review's amendment replaces the split's unstarted children
        if (n.state !== "split" || !n.split) return keep(`tree: node ${n.id} is ${n.state}, not split: no amendment`);
        return { tree: put(t, { ...n, split: amendedPlan(n, o.plan) }) };
      }
      if (n.state !== "active" || n.split) return keep(`tree: node ${n.id} is ${n.state}${n.split ? " (split already)" : ""}: no split`);
      return { tree: put(t, { ...n, state: "split", split: structuredClone(o.plan), ...(o.review === true && { pendingPlanReview: true as const }) }) };
    }
    case "contact": {
      // CON-7: a node the ladder stopped takes no further contact
      if (n.ladder.includes("stop")) return keep(`tree: node ${n.id} is stopped by its ladder: no contact`);
      const { pendingPlanReview: _, ...rest } = n; // the plan review's contact is its verdict (CON-12): the children may start
      return { tree: put(t, { ...(o.kind === "plan-review" ? rest : n), contacts: { ...n.contacts, [o.kind]: (n.contacts[o.kind] ?? 0) + 1 },
        ...(typeof o.commit === "string" && { reviewed: o.commit }) }) };
    }
    // LOC-4: the retry runs the package at xhigh from then on
    case "ladder": return { tree: put(t, { ...n, ladder: [...n.ladder, o.step], ...(o.step === "retry-xhigh" && { effort: "xhigh" as const }) }) };
    case "fit": {
      if (!n.split) return keep(`tree: node ${n.id} has no split to add ${o.child.slug} to`);
      return { tree: put(t, { ...n, split: { ...n.split, children: [...n.split.children, structuredClone(o.child)] }, fitFix: o.child.slug }) };
    }
    // CON-9 (LF8.T18): a leaf merged into `node` (E4 on), batched or closing the open batch (`select`, the cap the op carries)
    case "batch": {
      if (t.nodes[o.leaf.id]?.parent !== n.id) return keep(`tree: ${o.leaf.id} is no child of ${n.id}: no batch`);
      return { tree: put(t, { ...n, batches: select(n.batches ?? [], o.leaf, o.cap).batches }) };
    }
    case "batch-review": {
      const i = (n.batches ?? []).findIndex((b) => b.head === o.head && !b.reviewed);
      if (i < 0) return keep(`tree: node ${n.id} has no batch to review at ${o.head}`);
      const b = n.batches![i]!, next: Batch = o.outcome === "approve" ? { ...b, closed: true, reviewed: true } : { ...b, closed: true, revised: true };
      return { tree: put(t, { ...n, batches: n.batches!.map((x, k) => (k === i ? next : x)) }) };
    }
    // MQ-3 (LF11.T6): the node's one bounded fix is used
    case "mqfix": return { tree: put(t, { ...n, mqfix: true }) };
    // rv-lf11 M4, M6: the merge queue rebased the node's branch from `from` to `to` onto its target's tip `onto`: its new base
    case "rebase": return { tree: put(t, { ...n, base: o.onto, rebases: [...(n.rebases ?? []), { base: n.base, from: o.from, to: o.to }] }) };
    default: { const _: never = o; return keep(`tree: unknown op ${JSON.stringify(_)}`); }
  }
}
/** CON-12 c (LF8.T4c): the split `n` has after the amendment `plan`: its children, a started one as the replaced split had it
 *  (its slug, branch and contract stay; one the amendment dropped is kept, last). Idempotent: the result amends to itself. */
export function amendedPlan(n: Pick<Node, "split" | "started">, plan: SplitPlan): SplitPlan {
  const old = (s: string) => n.split?.children.find((c) => c.slug === s);
  const kept = n.started.flatMap((s) => old(s) ?? []);
  const children = plan.children.map((c) => old(c.slug) && n.started.includes(c.slug) ? old(c.slug)! : c);
  return structuredClone({ summary: plan.summary, children: [...children, ...kept.filter((c) => !plan.children.some((x) => x.slug === c.slug))] });
}
/** CON-12 c: the tree op of a plan review's amendment (`split` with `amend`); a node that is not split is the problem. */
export const applyAmendment = (t: Tree, id: string, plan: SplitPlan): { tree: Tree; problem?: string } =>
  step(t, { op: "split", node: id, plan, amend: true });
/** Pure: an unknown node leaves the tree unchanged (its problem: `step`). */
export const apply = (t: Tree, o: TreeOp): Tree => step(t, o).tree;
export const replay = (ops: readonly TreeOp[]): Tree => ops.reduce(apply, EMPTY_TREE);

/** The tree's caps (spec §2.1 `localFirst.tree`, the strategy's `treeCaps`). */
export type Caps = { maxDepth: number; maxChildren: number; planLines: number };
/** TREE-2: the reason a split of `id` into `n` children is refused (the cap named), or undefined. The request node is level 0; a
 *  split puts its children one level below, at most `maxDepth`. */
export function canSplit(t: Tree, id: string, n: number, caps: Caps): string | undefined {
  const node = Object.hasOwn(t.nodes, id) ? t.nodes[id] : undefined;
  if (!node) return `unknown node ${id}`;
  if (node.depth + 1 > caps.maxDepth) return `node ${id} is at depth ${node.depth}: its children would exceed maxDepth ${caps.maxDepth}`;
  if (n > caps.maxChildren) return `${n} children exceed maxChildren ${caps.maxChildren}`;
  return undefined;
}

/** The node `id`, or undefined (own keys only: an id is model text). */
export const nodeOf = (t: Tree, id: string): Node | undefined => (Object.hasOwn(t.nodes, id) ? t.nodes[id] : undefined);
/** TREE-5: the package `slug` of `parent`'s recorded split, to start as a child node; else the reason it cannot start (the parent
 *  is unknown or not split, the slug is not in the split or started already). */
export function startable(t: Tree, parent: string, slug: string): SplitChild | string {
  const p = nodeOf(t, parent);
  if (!p) return `unknown node ${parent}`;
  if (p.state !== "split" || !p.split) return `node ${parent} is ${p.state}, not split: split it first`;
  if (p.pendingPlanReview) return `the plan review of ${parent} is pending: start its children after the verdict`;
  const c = p.split.children.find((x) => x.slug === slug);
  if (!c) return `the split of ${parent} has no child ${slug}`;
  if (p.started.includes(slug)) return `${parent}.${slug} is started already`;
  return structuredClone(c);
}
/** The level-0 node above `id` (itself at level 0); undefined for an unknown node. */
export function rootOf(t: Tree, id: string): Node | undefined {
  let n = nodeOf(t, id);
  for (let i = 0; n?.parent !== undefined && i < 64; i++) n = nodeOf(t, n.parent);
  return n;
}
/** TREE-11: the `node` line of `n` after a state change (`outcome`: its new state, `started` for `active`). `tier`: the session's
 *  drawn tier (`sessionTier(arms)`, SIZE-3; review lf56 m10), `inert` for an inert estimate (no budget). */
export const nodeLine = (n: Node, tier: string): Omit<NodeLogInput, "now"> => ({
  node: n.id, ...(n.parent !== undefined && { parent: n.parent }), depth: n.depth, kind: n.kind, fanout: n.split?.children.length ?? 0,
  outcome: n.state === "active" ? "started" : n.state, tier: n.estimate.kind === "inert" ? "inert" : tier, profile: n.profile,
});
/** A node still open: not merged, blocked or abandoned. */
export const isOpen = (n: Node): boolean => n.state === "active" || n.state === "split";
/** The node of a branch (a node's branch is unique: `<prefix><id>`). */
export const nodeOfBranch = (t: Tree, branch: string): Node | undefined => Object.values(t.nodes).find((n) => n.branch === branch);
/** PRO-6: an open node started in `profile` exists (its merge keeps that profile's gate after a switch). */
export const openIn = (t: Tree, profile: RoutingProfile): boolean => Object.values(t.nodes).some((n) => isOpen(n) && n.profile === profile);
/** The ids of `n`'s started children not merged yet (D65: while there is one, `n` does not merge). */
export const openChildren = (n: Pick<Node, "id" | "started" | "merged">): string[] =>
  n.started.filter((s) => !n.merged.includes(s)).map((s) => `${n.id}.${s}`);
/** TREE-7 f: the branches of the open parents, nodes with a started child not merged yet; the git guard protects them as main. */
export const openParents = (t: Tree): string[] =>
  Object.values(t.nodes).filter((n) => openChildren(n).length > 0).map((n) => n.branch);
/** TREE-6, TREE-14: a package node's contract, the child of its parent's split it was started from; undefined for a root and a
 *  node started without `child`. design-split-dir-globs: a record's entries are read as the subtree a `dir/` entry denotes, so a
 *  record committed before that rule still merges; the tree keeps the record verbatim and this returns a fresh object. */
export function contractOf(t: Tree, n: Pick<Node, "id" | "parent">): SplitChild | undefined {
  const p = n.parent === undefined ? undefined : nodeOf(t, n.parent);
  const c = p?.split?.children.find((x) => x.slug === slugOf(n));
  return c === undefined ? undefined
    : { ...c, files: c.files.map(subtreeGlob), ...(c.forbidden !== undefined && { forbidden: c.forbidden.map(subtreeGlob) }) };
}
/** TREE-7 a: the parent node of the node whose branch is `branch`; undefined for a root or a nodeless branch. */
export function parentOf(t: Tree, branch: string): Node | undefined {
  const n = nodeOfBranch(t, branch);
  return n?.parent === undefined ? undefined : nodeOf(t, n.parent);
}

/** LF17.T2 (D131): the request a node belongs to, its root (level 0) ancestor's id; an id not in the tree is its own request (a root
 *  being started). The unit of E6, E7 and E9. */
export function requestOf(t: Tree, id: string): string {
  let n = nodeOf(t, id);
  while (n?.parent !== undefined && nodeOf(t, n.parent)) n = nodeOf(t, n.parent);
  return n?.id ?? id;
}

/** LF17.T2 (D131): a node's unit arms as `id=level` lines: E6, E7, E9 of its request (`<sid>:<root>`), E8 of the node and E10 of its
 *  package (both `<sid>:<node>`). `armsFor(kind, unit)` is the snapshot's (`ArmStore.armsFor`); no session arms. Pure. */
export function unitArmLines(t: Tree, sid: string, node: string, armsFor: (kind: FactorUnit, unit: string) => string[]): string[] {
  return [...armsFor("request", `${sid}:${requestOf(t, node)}`), ...armsFor("node", `${sid}:${node}`), ...armsFor("package", `${sid}:${node}`)].sort();
}
