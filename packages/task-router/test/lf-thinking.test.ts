// Local-first plan LF12 (spec LOC-2, LOC-3; design §5.7 "Thinking"): a package child's thinking level is E12's, its per-request
// thinking budget E13's. LF12.T1: the effort (the placement; the main stays at xhigh, the members table unchanged).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PolicyResult } from "../core/api.ts";
import { createGit, gitRunner } from "../core/local/git.ts";
import { createServing, type ServingFetch } from "../core/local/serving.ts";
import { BUDGET_BUILD, BUDGET_UNSUPPORTED, budgetSupported, createThinking, withBudget } from "../core/local/thinking.ts";
import { budgetField } from "../core/facts.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { accepted, card, harness, provideSkills } from "./harness.ts";
import { tempRepo } from "./git-repo.ts";

type Placed = Extract<PolicyResult, { model: string }>;
const ROOT = { slug: "auth", goal: "add a login", check: "true", estimate: { kind: "plan", lines: 0 } };
const PLAN = { summary: "one package", children: [
  { slug: "form", goal: "build the login form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "npm test -- form" }] };
/** E12 forced: every package child draws `medium` (weights [0, 1]); E13 per `e13`. */
const medium = (e13?: number[]) => ({ experiments: { cloudOnlyShare: 0, factors: { E12: { enabled: true, weights: [0, 1] },
  ...(e13 && { E13: { enabled: true, weights: e13 } }) } } });

/** A local-first session at API 3 over a real repository, with a package node `auth.form` started under a split of `auth`. */
async function rig(raw: Record<string, unknown> = {}, o: { servingFetch?: unknown; registry?: unknown } = {}) {
  const r = tempRepo();
  const git = createGit(gitRunner("git", r.env));
  const full = { experiments: { cloudOnlyShare: 0 }, profile: "local-first", localFirst: { experimental: true }, ...raw };
  const notes: string[] = [];
  const h = harness({ apiExt: true, policyApi: 3, extra: { git, settings: parseSettings(full, "9.9.9").settings, argv: ["--model"],
    ...(o.servingFetch !== undefined && { servingFetch: o.servingFetch }) } as never });
  provideSkills(h, ["tdd-implementation-planner", "code-reviewer"]);
  const ctx = { hasUI: true, cwd: r.dir, ui: { notify: (t: string) => notes.push(t), setStatus: () => {} }, ...(o.registry !== undefined && { modelRegistry: o.registry }),
    sessionManager: { getSessionId: () => "s-main", getBranch: () => [] } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  const call = async (tool: string, params: Record<string, unknown>) => (await h.f.callTool(tool, params, ctx)) as { isError?: boolean; content: { text: string }[] };
  for (const [t, p] of [["start_branch", ROOT], ["split", PLAN], ["start_branch", { parent: "auth", child: "form" }]] as const) {
    const x = await call(t, p as never);
    assert.equal(x.isError, undefined, x.content[0]!.text);
  }
  const pkg = async (name: string) => accepted(await h.a.spawn({ name, task: card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never) } as never)) as Placed;
  return { h, r, ctx, notes, call, pkg };
}

test("LOC-2 child(arms): E12 sets the effort; absent or xhigh → xhigh; the budget only within medium", () => {
  const s = localFirst(defaults());
  assert.equal(s.child({ E12: "medium" }).effort, "medium");
  assert.equal(s.child({}).effort, "xhigh");
  assert.equal(s.child({ E12: "xhigh" }).effort, "xhigh");
  assert.equal(s.child({ E12: "medium" }).budget, undefined, "E13 absent = unbounded");
  assert.equal(s.child({ E12: "medium", E13: "unbounded" }).budget, undefined);
  assert.equal(s.child({ E12: "medium", E13: "16k" }).budget, 16384);
  assert.equal(s.child({ E12: "medium", E13: "32k" }).budget, 32768);
  assert.equal(s.child({ E13: "16k" }).budget, undefined, "an xhigh child has no budget");
  assert.equal(s.child({ E12: "xhigh", E13: "16k" }).budget, undefined);
  assert.equal(s.child({}).brief, "full");
});

test("LOC-2 a package child runs at E12's level; the default members table is unchanged (D71)", async () => {
  const on = await rig(medium());
  assert.equal((await on.pkg("p1")).thinkingLevel, "medium", "E12 = medium");
  assert.equal(on.h.router.tree.tree().nodes["auth.form"]!.effort, "medium", "the node carries the draw");
  const off = await rig();
  assert.equal((await off.pkg("p1")).thinkingLevel, "xhigh", "E12 off: xhigh");
  assert.equal(off.h.router.tree.tree().nodes["auth.form"]!.effort, "xhigh");
  assert.deepEqual(defaults().models["qwen-local"]!.efforts, ["xhigh"], "D71: no `medium` in the member");
});

test("LOC-2 the main stays at xhigh with E12 on; a kind-placed child (no package) is not E12's", async () => {
  const START = { provider: "llama", id: "qwen3.8" };
  const h = harness({ apiExt: true, policyApi: 3, extra: { settings: parseSettings({ ...medium(), profile: "local-first", localFirst: { experimental: true } }, "9.9.9").settings,
    argv: ["node", "pi"] } as never });
  (h.f.pi as Record<string, unknown>).setModel = async () => true;
  const ctx = { hasUI: true, model: { provider: "anthropic", id: "claude-sonnet" }, ui: { notify: () => {}, setStatus: () => {} },
    modelRegistry: { find: (p: string, id: string) => (p === START.provider && id === START.id ? { ...START } : undefined) },
    sessionManager: { getSessionId: () => "s-1", getBranch: () => [{ type: "model_change", provider: "anthropic", modelId: "claude-sonnet" }] } };
  await Promise.all(h.f.fire("session_start", { reason: "startup" }, ctx));
  assert.deepEqual(h.f.thinking.sets, ["xhigh"], "the main: xhigh, once, at the start");
  const scout = accepted(await h.a.spawn({ name: "k1", task: card({ kind: "scout", files: ["src/a.ts"] }) } as never)) as Placed;
  assert.equal(scout.thinkingLevel, "xhigh", "a child placed by its kind: today's level");
});

// LF12.T2 (LOC-3 a): the per-request budget is sent only to a verified build: llama-server b10964 or later, whose chat template has a
// thinking end tag (design §5.7: the field is applied only then; specialised templates ignore it silently).
const URL0 = "http://localhost:8080";
const TEMPLATE = "{%- if m.reasoning %}<think>\n{{ m.reasoning }}\n</think>\n{%- endif %}";
/** What `createServing` reads of a server answering `/props` with `props` (a string body is no JSON). */
const served = (props: unknown, health = 200): ServingFetch => async (url) => {
  const path = url.slice(URL0.length);
  if (path === "/props") return { status: props === undefined ? 404 : 200, json: async () => (typeof props === "string" ? JSON.parse(props) : props) };
  return { status: path === "/health" ? health : 404, json: async () => ({}) };
};
const supported = async (props: unknown, health = 200): Promise<boolean> => budgetSupported(await createServing({ fetch: served(props, health), url: URL0 }).facts());

test("LOC-3 supported: build 10964 and a thinking end tag → true; an older build, no end tag, or unknown → false", async () => {
  assert.equal(BUDGET_BUILD, 10964);
  assert.equal(await supported({ build_info: "b10964-b29c606", chat_template: TEMPLATE }), true, "the verified build");
  assert.equal(await supported({ build_info: "b11200-abcdef0", chat_template: TEMPLATE }), true, "a later build");
  assert.equal(await supported({ build_info: "b10963-0000000", chat_template: TEMPLATE }), false, "one build before");
  assert.equal(await supported({ build_info: "b10964-b29c606", chat_template: "{{ messages }}" }), false, "no thinking end tag (a specialised template)");
  assert.equal(await supported({ build_info: "b10964-b29c606" }), false, "no template in /props");
  assert.equal(await supported({ chat_template: TEMPLATE }), false, "no build");
  assert.equal(await supported({ build_info: "unknown", chat_template: TEMPLATE }), false, "a build without its number");
  assert.equal(await supported(undefined), false, "/props not served (404)");
  assert.equal(await supported("not json"), false, "a malformed body");
  assert.equal(budgetSupported("unknown"), false, "no injected fetch: nothing read (NR-5)");
  assert.equal(budgetSupported(undefined), false);
});

// LF12.T3 (LOC-3 b; plan S46, X36): the payload carries the model's budget field = the E13 budget iff the build is verified; the
// field is `compat.thinkingTokenBudgetField` of the model in pi's registry, else llama.cpp's `thinking_budget_tokens`.
const GOOD = { build_info: "b10964-b29c606", chat_template: TEMPLATE };
const registryWith = (compat?: Record<string, unknown>) => ({ find: (p: string, id: string) => (p === "llama" && id === "qwen3.8" ? { reasoning: true, ...(compat && { compat }) } : undefined) });
/** A rewrite over a server answering `props`. */
function thinking(props: unknown, compat?: Record<string, unknown>, local = true) {
  const notes: string[] = [], serving = createServing({ fetch: served(props), url: URL0 }), registry = registryWith(compat);
  const t = createThinking({ local: () => local, facts: () => serving.facts(), field: (m) => budgetField(registry, m), note: (x) => notes.push(x) });
  return { t, notes, reset: () => { serving.reset(); t.reset(); } };
}
const QWEN = "llama/qwen3.8";

test("LOC-3 payload: 16k sets thinking_budget_tokens: 16384 on a verified build; the other fields stay; the payload given is not changed", async () => {
  const x = thinking(GOOD), p = { model: "qwen3.8", messages: [{ role: "user", content: "hi" }], stream: true };
  assert.deepEqual(await x.t.rewrite(p, QWEN, 16384), { ...p, thinking_budget_tokens: 16384 });
  assert.deepEqual(await x.t.rewrite(p, QWEN, 32768), { ...p, thinking_budget_tokens: 32768 });
  assert.deepEqual(p, { model: "qwen3.8", messages: [{ role: "user", content: "hi" }], stream: true }, "a copy is returned");
  // pi sends the field itself when the model's compat names one: the E13 budget replaces it
  assert.deepEqual(await x.t.rewrite({ ...p, thinking_budget_tokens: 8192 }, QWEN, 16384), { ...p, thinking_budget_tokens: 16384 });
  assert.deepEqual(x.notes, []);
  assert.deepEqual(withBudget({ a: 1 }, "thinking_budget", 5), { a: 1, thinking_budget: 5 });
  // not an object (never what pi sends): untouched
  for (const q of [null, undefined, "x", 3, [1]]) assert.equal(withBudget(q, "thinking_budget_tokens", 5), q);
});

test("LOC-3 payload: the field is the registry's compat.thinkingTokenBudgetField, else thinking_budget_tokens (X36)", async () => {
  const reg = (compat?: Record<string, unknown>) => budgetField(registryWith(compat), QWEN);
  assert.equal(reg(), "thinking_budget_tokens", "no compat: llama.cpp's");
  assert.equal(reg({}), "thinking_budget_tokens");
  assert.equal(reg({ thinkingTokenBudgetField: "thinking_budget" }), "thinking_budget");
  assert.equal(reg({ thinkingTokenBudgetField: "thinking_token_budget" }), "thinking_token_budget");
  assert.equal(reg({ thinkingTokenBudgetField: "my_field" }), "thinking_budget_tokens", "a value pi does not know: the default");
  assert.equal(reg({ thinkingTokenBudgetField: 3 }), "thinking_budget_tokens");
  assert.equal(budgetField(registryWith(), "llama/other"), "thinking_budget_tokens", "the model missing in the registry");
  assert.equal(budgetField(undefined, QWEN), "thinking_budget_tokens", "no registry");
  assert.equal(budgetField({ find: () => { throw new Error("not loaded"); } }, QWEN), "thinking_budget_tokens", "a registry that throws");
  const x = thinking(GOOD, { thinkingTokenBudgetField: "thinking_budget" });
  assert.deepEqual(await x.t.rewrite({ a: 1 }, QWEN, 16384), { a: 1, thinking_budget: 16384 });
});

test("LOC-3 payload: unbounded (no budget) → the payload unchanged; a non-local model → unchanged, no note", async () => {
  const x = thinking(GOOD), p = { a: 1 };
  assert.equal(await x.t.rewrite(p, QWEN, undefined), p);
  assert.deepEqual(x.notes, []);
  const cloud = thinking(GOOD, undefined, false);
  assert.equal(await cloud.t.rewrite(p, "anthropic/claude-sonnet-5", 16384), p, "a hooked child retuned to the cloud");
  assert.deepEqual(cloud.notes, [], "and no note");
});

test("LOC-3 payload: an unsupported server → the payload unchanged and one budget-unsupported note per session", async () => {
  for (const props of [{ build_info: "b10963-0000000", chat_template: TEMPLATE }, { build_info: "b10964-b29c606", chat_template: "{{ messages }}" }, undefined]) {
    const x = thinking(props), p = { a: 1 };
    assert.equal(await x.t.rewrite(p, QWEN, 16384), p);
    assert.equal(await x.t.rewrite(p, QWEN, 32768), p);
    assert.deepEqual(x.notes, [BUDGET_UNSUPPORTED], "once");
    assert.ok(BUDGET_UNSUPPORTED.startsWith("task-router: budget-unsupported:"), BUDGET_UNSUPPORTED);
    x.reset(); // a new session
    await x.t.rewrite(p, QWEN, 16384);
    assert.deepEqual(x.notes, [BUDGET_UNSUPPORTED, BUDGET_UNSUPPORTED], "once per session");
  }
});
