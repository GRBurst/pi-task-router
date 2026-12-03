// Local-first plan LF13 (spec LOC-7; design §5.7 "Lean local children", E18): a package child's brief and tool set. `lean`: the
// contract lines stay in the brief, the tools are at most 12, the repository's context files are not loaded (LF13.T1); the
// placement spreads it when E18 draws `lean`, and only at API 3 (LF13.T2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { lean, LEAN_TOOLS } from "../core/strategy/brief.ts";
import { packageBrief } from "../core/local/package.ts";
import type { Node, SplitChild } from "../core/local/tree.ts";
import { seeded } from "./rand.ts";
import { rig, type Placed } from "./pkg-rig.ts";
import { accepted, card } from "./harness.ts";
import { api3Preview } from "../core/local/api3.ts";

/** E18 forced: every package child draws `lean` (weights [0, 1]). */
const LEAN = { experiments: { cloudOnlyShare: 0, factors: { E18: { enabled: true, weights: [0, 1] } } } };

const WORDS = ["login", "form", "db", "docs", "api", "cache", "ui", "auth", "mail", "queue"];
/** A random package contract: the split child's fields (TREE-6) and the do-or-split and budget lines as the placement gives them. */
function contract(rnd: (n: number) => number): { n: Node; c: SplitChild; maxChildren: number | undefined; budgets: string | undefined } {
  const w = (k: number) => Array.from({ length: k }, () => WORDS[rnd(WORDS.length)]!).join(" ");
  const files = Array.from({ length: 1 + rnd(3) }, () => `src/${WORDS[rnd(WORDS.length)]}/**`);
  const c: SplitChild = { slug: `p${rnd(99)}`, goal: w(2 + rnd(5)), files, estimate: { lines: rnd(400), kind: (["code", "plan", "inert"] as const)[rnd(3)]! },
    check: `npm test -- ${w(1)}`, ...(rnd(2) === 0 && { forbidden: [`src/${WORDS[rnd(WORDS.length)]}/**`] }) };
  const n = { id: `auth.${c.slug}`, depth: 1 } as Node;
  return { n, c, maxChildren: rnd(2) === 0 ? undefined : 1 + rnd(5), budgets: rnd(2) === 0 ? undefined : `Budgets: package ≤ ${rnd(900)} changed lines; split ≤ ${rnd(9)} lines.` };
}

test("brief", () => {
  const rnd = seeded(47);
  for (let i = 0; i < 200; i++) {
    const { n, c, maxChildren, budgets } = contract(rnd);
    const full = packageBrief(n, c, maxChildren, budgets);
    const l = lean(full);
    const lines = l.systemPrompt.split("\n");
    for (const line of full.split("\n")) assert.ok(lines.includes(line), `contract line in lean: ${line}\n---\n${l.systemPrompt}`);
    assert.ok(l.tools.length <= 12, `lean tools ≤ 12: ${l.tools.length}`);
    assert.deepEqual(new Set(l.tools).size, l.tools.length, "no tool twice");
    assert.equal(l.contextFiles, false, "no context files");
    assert.deepEqual(l.tools, [...LEAN_TOOLS]);
  }
});

test("LOC-7", async () => {
  // E18 = lean: systemPrompt, tools and contextFiles in the policy result; the contract lines in the system prompt
  const lean1 = await rig(LEAN);
  const p = (await lean1.pkg("p1")) as Placed & Record<string, unknown>;
  assert.equal(p.contextFiles, false, "lean: no context files");
  assert.ok(Array.isArray(p.tools) && (p.tools as string[]).length > 0 && (p.tools as string[]).length <= 12, "lean: ≤ 12 tools");
  assert.equal(typeof p.systemPrompt, "string", "lean: a system prompt");
  for (const l of ["Package auth.form: your contract.", "- goal: build the login form", "- files: src/form/**",
    "- budget: 60 changed lines (code)", "- check: npm test -- form", "- forbidden: none"]) assert.ok((p.systemPrompt as string).split("\n").includes(l), l);
  assert.equal(p.briefAppend!.includes("- goal: build the login form"), false, "the contract is not sent twice");
  // full = today: none of the three
  const full = (await (await rig()).pkg("p1")) as Placed & Record<string, unknown>;
  assert.deepEqual([full.systemPrompt, full.tools, full.contextFiles], [undefined, undefined, undefined], "full: none of the three");
  assert.ok(full.briefAppend!.split("\n").includes("- goal: build the login form"), "full: the contract in briefAppend");
  // API 2 (the degraded preview): full, with the XR-2 notice
  const old = await rig(LEAN, { policyApi: 2 });
  const q = (await old.pkg("p1")) as Placed & Record<string, unknown>;
  assert.deepEqual([q.systemPrompt, q.tools, q.contextFiles], [undefined, undefined, undefined], "API 2: full");
  assert.ok(old.notes.includes(api3Preview(2)), `the XR-2 notice: ${old.notes.join(" | ")}`);
});

/** The placed spawn of a package card of `kind` (`t2`: its triggers); the result's policy keys as a record. */
type Keys = Placed & Record<string, unknown>;
const spawnCard = async (r: Awaited<ReturnType<typeof rig>>, name: string, kind: string, extra: Record<string, unknown> = {}): Promise<Keys> =>
  accepted(await r.h.a.spawn({ name, task: card({ kind, files: ["src/form/a.ts"], package: "auth.form", ...extra } as never) } as never)) as Keys;

test("LOC-7 m1: a read-only card stays read-only under lean (tools intersect toolsFor's list)", async () => {
  const r = await rig(LEAN);
  const p = await spawnCard(r, "ro", "scout");
  assert.deepEqual(p.tools, ["read", "bash", "grep", "find", "ls", "context_map", "context_peek"]);
  assert.equal(p.contextFiles, false, "still lean");
});

test("LOC-7 m2a: a t2 cloud package child takes lean too", async () => {
  const r = await rig(LEAN);
  const p = await spawnCard(r, "t2", "implement", { t2: ["security"] });
  assert.notEqual(p.model, "llama/qwen3.8", "cloud route");
  assert.equal(p.contextFiles, false);
  assert.ok((p.systemPrompt as string).split("\n").includes("- goal: build the login form"), "the contract in the system prompt");
  assert.equal(p.briefAppend!.includes("- goal: build the login form"), false, "not twice");
});

test("LOC-7 m2b: under lean a file-restricted card keeps its write guard outside card.files", async () => {
  const r = await rig(LEAN);
  const p = await spawnCard(r, "g", "plan");
  assert.ok(p.tools!.includes("write") && p.tools!.includes("edit"), "read-only+files: writers listed");
  assert.equal(typeof p.toolGuard, "function", "a toolGuard is present");
  assert.equal(await p.toolGuard!("write", { path: "src/form/a.ts" }), undefined, "a card file is allowed");
  assert.match(String(await p.toolGuard!("write", { path: "src/other/b.ts" })), /limited to the files of your task card/);
});

test("LOC-7 m2d: E18 absent: the tools are toolsFor's list and no lean key is set", async () => {
  const r = await rig();
  const p = await spawnCard(r, "f", "scout");
  assert.deepEqual(p.tools, ["read", "grep", "find", "ls", "bash", "web_search", "web_fetch", "context_fold", "context_map", "context_peek", "context_search"]);
  assert.deepEqual([p.systemPrompt, p.contextFiles], [undefined, undefined]);
  assert.ok(p.briefAppend!.split("\n").includes("- goal: build the login form"), "the contract stays in briefAppend");
});

// LF15.T1 (rv-lf13 M1, option b): a package child's spawn line carries its child arms, from the same draw as its placement.
const spawnArms = (r: Awaited<ReturnType<typeof rig>>, name: string): string[] | undefined => {
  r.h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 }); // the actor's event: the line is written on it
  const l = r.h.lines().find((x) => x.event === "spawn" && x.taskId === name) as { arms?: string[] } | undefined;
  assert.ok(l, `a spawn line of ${name}`);
  return l.arms;
};

test("spawn line: a package child's line carries E18 (local and t2 cloud), none when E18 is off", async () => {
  const r = await rig(LEAN);
  const local = await spawnCard(r, "loc", "implement");
  assert.equal(local.model, "llama/qwen3.8", "the local start member");
  assert.deepEqual(spawnArms(r, "loc"), ["E18=lean"]);
  const t2 = await spawnCard(r, "cloud", "implement", { t2: ["security"] });
  assert.notEqual(t2.model, "llama/qwen3.8", "cloud route");
  assert.deepEqual(spawnArms(r, "cloud"), ["E18=lean"]);
  // E18 enabled, drawn full: the arm names the draw, the brief stays full
  const full = await rig({ experiments: { cloudOnlyShare: 0, factors: { E18: { enabled: true, weights: [1, 0] } } } });
  await spawnCard(full, "f", "implement");
  assert.deepEqual(spawnArms(full, "f"), ["E18=full"]);
  // E18 off: no E18= on the line (the session is armed, so the line has an `arms` list, empty)
  const off = await rig();
  await spawnCard(off, "o", "implement");
  assert.deepEqual((spawnArms(off, "o") ?? []).filter((a) => a.startsWith("E18=")), []);
});
