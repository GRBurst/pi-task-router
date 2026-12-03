// Local-first plan LF12 (spec LOC-2, LOC-3; design §5.7 "Thinking"): a package child's thinking level is E12's, its per-request
// thinking budget E13's. LF12.T1: the effort (the placement; the main stays at xhigh, the members table unchanged).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServing, type ServingFetch } from "../core/local/serving.ts";
import { BUDGET_BUILD, BUDGET_UNSUPPORTED, BUDGET_UNVERIFIED, budgetSupported, createThinking, withBudget } from "../core/local/thinking.ts";
import { budgetField } from "../core/facts.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { accepted, card, harness } from "./harness.ts";
import { rig, type Placed } from "./pkg-rig.ts";

/** E12 forced: every package child draws `medium` (weights [0, 1]); E13 per `e13`. */
const medium = (e13?: number[]) => ({ experiments: { cloudOnlyShare: 0, factors: { E12: { enabled: true, weights: [0, 1] },
  ...(e13 && { E13: { enabled: true, weights: e13 } }) } } });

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

test("LOC-2 a node's stored medium is honoured only while E12 draws medium for it: a node saved before LF12 runs xhigh (rv-lf12 M6)", async () => {
  const node = (s: Awaited<ReturnType<typeof rig>>) => s.h.router.tree.tree().nodes["auth.form"] as { effort: string };
  const old = await rig(); // E12 off
  node(old).effort = "medium"; // what every node carried before LF12 (dead data: the placement forced xhigh)
  assert.equal((await old.pkg("p1")).thinkingLevel, "xhigh", "no E12: the old node's medium is no draw");
  const drawn = await rig(medium());
  assert.equal((await drawn.pkg("p1")).thinkingLevel, "medium", "E12 draws medium: the stored medium stands");
  node(drawn).effort = "xhigh"; // the ladder's retry (LOC-4) raised it
  assert.equal((await drawn.pkg("p2")).thinkingLevel, "xhigh", "a raised node stays xhigh whatever the draw");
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

test("LOC-3 payload: the budget leaves room for the answer like pi's: min(budget, max_tokens − 1024), no field when that is 0 (rv-lf12 M2)", async () => {
  const x = thinking(GOOD), p = { model: "qwen3.8", stream: true };
  assert.deepEqual(await x.t.rewrite({ ...p, max_tokens: 20000 }, QWEN, 32768), { ...p, max_tokens: 20000, thinking_budget_tokens: 18976 });
  assert.deepEqual(await x.t.rewrite({ ...p, max_tokens: 20000 }, QWEN, 16384), { ...p, max_tokens: 20000, thinking_budget_tokens: 16384 }, "room enough: as asked");
  assert.deepEqual(await x.t.rewrite({ ...p, max_tokens: 17408 }, QWEN, 16384), { ...p, max_tokens: 17408, thinking_budget_tokens: 16384 }, "exactly budget + 1024");
  assert.deepEqual(await x.t.rewrite({ ...p, max_completion_tokens: 8192 }, QWEN, 16384), { ...p, max_completion_tokens: 8192, thinking_budget_tokens: 7168 }, "max_completion_tokens when there is no max_tokens");
  assert.deepEqual(await x.t.rewrite({ ...p, max_tokens: 4096, max_completion_tokens: 8192 }, QWEN, 16384), { ...p, max_tokens: 4096, max_completion_tokens: 8192, thinking_budget_tokens: 3072 }, "max_tokens first");
  for (const m of [1024, 1000, 1, 0]) assert.deepEqual(await x.t.rewrite({ ...p, max_tokens: m }, QWEN, 16384), { ...p, max_tokens: m }, `max_tokens ${m}: no room for a budget, none sent`);
  assert.deepEqual(await x.t.rewrite({ ...p, max_tokens: "x" }, QWEN, 16384), { ...p, max_tokens: "x", thinking_budget_tokens: 16384 }, "a ceiling that is no number is none");
  assert.deepEqual(x.notes, [], "a clamp tells nothing");
  assert.deepEqual(withBudget({ max_tokens: 20000 }, "thinking_budget", 32768), { max_tokens: 20000, thinking_budget: 18976 });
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
  for (const props of [{ build_info: "b10963-0000000", chat_template: TEMPLATE }, { build_info: "b10964-b29c606", chat_template: "{{ messages }}" }]) {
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

test("LOC-3 payload: a budget that was not applied is reported to the caller; a server that could not be read says so (rv-lf12 M4)", async () => {
  const run = async (props: unknown, payload: unknown = { a: 1 }, budget: number | undefined = 16384, local = true) => {
    const x = thinking(props, undefined, local), skips: string[] = [];
    await x.t.rewrite(payload, QWEN, budget, (why) => skips.push(why));
    return { skips, notes: x.notes };
  };
  assert.deepEqual(await run(GOOD), { skips: [], notes: [] }, "applied");
  assert.deepEqual(await run({ build_info: "b10963-0000000", chat_template: TEMPLATE }), { skips: ["unsupported"], notes: [BUDGET_UNSUPPORTED] }, "an old build");
  assert.deepEqual(await run({ build_info: "b10964-b29c606", chat_template: "{{ messages }}" }), { skips: ["unsupported"], notes: [BUDGET_UNSUPPORTED] }, "no end tag");
  assert.deepEqual(await run(undefined), { skips: ["unverified"], notes: [BUDGET_UNVERIFIED] }, "/props not served: could not verify, not 'does not support'");
  assert.ok(BUDGET_UNVERIFIED.startsWith("task-router: budget-unsupported: could not verify"), BUDGET_UNVERIFIED);
  assert.deepEqual(await run(GOOD, { max_tokens: 1000 }), { skips: ["no-room"], notes: [] }, "no room for the answer: reported, no note");
  assert.deepEqual(await run(GOOD, { a: 1 }, undefined), { skips: [], notes: [] }, "unbounded: nothing was asked");
  assert.deepEqual(await run({ build_info: "b1", chat_template: "" }, { a: 1 }, 16384, false), { skips: [], notes: [] }, "a model that is not local: nothing was asked");
  // each kind of note once per session
  const x = thinking(undefined);
  await x.t.rewrite({ a: 1 }, QWEN, 16384);
  await x.t.rewrite({ a: 1 }, QWEN, 16384);
  assert.deepEqual(x.notes, [BUDGET_UNVERIFIED]);
});

// LF12.T4 (LOC-3 c; plan S51, XR PS-1): the shell's request hook of a package child at medium: wait for the local stream (LF10.T6),
// then set the budget. A real package node over real git, the actor's fake at API 3, a fake server behind the injected `servingFetch`.
const SERVER = { models: { "qwen-local": { health: URL0, slots: 4 } } };
const E13 = (level: "unbounded" | "16k" | "32k") => medium([+(level === "unbounded"), +(level === "16k"), +(level === "32k")]);
const request = (h: Awaited<ReturnType<typeof rig>>["h"], name: string, p: Placed, payload: unknown, model?: string) =>
  h.a.request(name, p, payload, model === undefined ? {} : { model });
const tick = () => new Promise((r) => setImmediate(r));
/** The `hint` lines of an unapplied budget: [child, trip, stage, count]. */
const budgetLines = (s: Awaited<ReturnType<typeof rig>>) => s.h.lines().filter((l) => l.event === "hint" && l.trip === "budget-unsupported").map((l) => [l.taskId, l.trip, l.stage, l.count]);

test("LOC-3 a medium child's every request carries its E13 budget; unbounded, an xhigh child and a cloud-retuned child carry none", async () => {
  for (const [level, tokens] of [["16k", 16384], ["32k", 32768]] as const) {
    const s = await rig({ ...SERVER, ...E13(level) }, { servingFetch: served(GOOD) });
    const p1 = await s.pkg("p1");
    assert.equal(p1.thinkingLevel, "medium");
    for (const n of [1, 2, 3]) {
      const r = await request(s.h, "p1", p1, { n });
      assert.deepEqual(r.payload, { n, thinking_budget_tokens: tokens }, `${level}: request ${n}`);
      s.h.a.usage("p1", r.requestId);
    }
    assert.deepEqual(s.notes, []);
  }
  const un = await rig({ ...SERVER, ...E13("unbounded") }, { servingFetch: served(GOOD) });
  assert.deepEqual((await request(un.h, "p1", await un.pkg("p1"), { n: 1 })).payload, { n: 1 }, "unbounded: no field");
  const x = await rig({ ...SERVER, experiments: { cloudOnlyShare: 0, factors: { E13: { enabled: true, weights: [0, 1, 0] } } } }, { servingFetch: served(GOOD) });
  const px = await x.pkg("p1");
  assert.equal(px.thinkingLevel, "xhigh");
  assert.deepEqual((await request(x.h, "p1", px, { n: 1 })).payload, { n: 1 }, "an xhigh child: no field, whatever E13 is");
  const m = await rig({ ...SERVER, ...E13("16k") }, { servingFetch: served(GOOD) });
  const pm = await m.pkg("p1");
  assert.deepEqual((await request(m.h, "p1", pm, { n: 1 }, "anthropic/claude-sonnet-5")).payload, { n: 1 }, "retuned to the cloud: none");
  assert.deepEqual(m.notes, [], "and no note");
});

test("LOC-3 the field is the registry's compat field; an unsupported server or no injected fetch → no field, one note", async () => {
  const reg = { find: (p: string, id: string) => (p === "llama" && id === "qwen3.8" ? { reasoning: true, compat: { thinkingTokenBudgetField: "thinking_budget" } } : undefined) };
  const s = await rig({ ...SERVER, ...E13("16k") }, { servingFetch: served(GOOD), registry: reg });
  const r = await request(s.h, "p1", await s.pkg("p1"), { n: 1 });
  assert.deepEqual(r.payload, { n: 1, thinking_budget: 16384 });
  for (const [why, fetch] of [["an old build", served({ build_info: "b10963-0000000", chat_template: TEMPLATE })], ["no thinking end tag", served({ build_info: "b10964-b29c606", chat_template: "x" })],
    ["no injected fetch (NR-5)", undefined]] as const) {
    const u = await rig({ ...SERVER, ...E13("16k") }, { servingFetch: fetch });
    const p = await u.pkg("p1");
    for (const n of [1, 2]) {
      const q = await request(u.h, "p1", p, { n });
      assert.deepEqual(q.payload, { n }, `${why}: unchanged`);
      u.h.a.usage("p1", q.requestId);
    }
    assert.deepEqual(u.notes, [why === "no injected fetch (NR-5)" ? BUDGET_UNVERIFIED : BUDGET_UNSUPPORTED], `${why}: one note`);
    assert.deepEqual(budgetLines(u), [["p1", "budget-unsupported", "hint", 1]], `${why}: one outcome line for the child, not one per request`);
  }
  assert.deepEqual(budgetLines(s), [], "a child whose budget went out has no line");
});

test("LOC-3 a child's unapplied budget is on the outcome log once per child: each of two children has its line (rv-lf12 M4)", async () => {
  const s = await rig({ ...SERVER, ...E13("16k") }, { servingFetch: served({ build_info: "b10963-0000000", chat_template: TEMPLATE }) });
  const p1 = await s.pkg("p1"), p2 = await s.pkg("p2");
  for (const [name, p] of [["p1", p1], ["p2", p2], ["p1", p1]] as const) s.h.a.usage(name, (await request(s.h, name, p, { n: 1 })).requestId);
  assert.deepEqual(budgetLines(s), [["p1", "budget-unsupported", "hint", 1], ["p2", "budget-unsupported", "hint", 1]]);
  assert.deepEqual(s.notes, [BUDGET_UNSUPPORTED], "the note stays one per session");
});

test("LOC-3 at API 2 (the degraded preview) there is no request hook: a medium child with a budget has its outcome line at the spawn (rv-lf12 M4)", async () => {
  const s = await rig({ ...SERVER, ...E13("16k") }, { servingFetch: served(GOOD), policyApi: 2 });
  const p1 = await s.pkg("p1");
  assert.equal(p1.thinkingLevel, "medium");
  assert.equal(p1.beforeRequest, undefined, "API 2: no hook");
  assert.deepEqual(budgetLines(s), [["p1", "budget-unsupported", "hint", 1]]);
  const un = await rig({ ...SERVER, ...E13("unbounded") }, { servingFetch: served(GOOD), policyApi: 2 });
  await un.pkg("p1");
  assert.deepEqual(budgetLines(un), [], "unbounded: no budget was asked for");
});

test("LOC-3 the hook composes with the queue: wait first, then rewrite; an aborted hold returns the payload unchanged (S51)", async () => {
  const s = await rig({ ...SERVER, ...E13("16k") }, { servingFetch: served(GOOD) });
  const p1 = await s.pkg("p1"), p2 = await s.pkg("p2");
  const first = await request(s.h, "p1", p1, { n: 1 });
  assert.deepEqual(first.payload, { n: 1, thinking_budget_tokens: 16384 }, "a free stream: at once");
  const second = request(s.h, "p2", p2, { n: 2 });
  await tick();
  assert.deepEqual(s.h.a.held(), ["r2"], "p2 waits while p1 holds the stream");
  s.h.a.usage("p1", first.requestId);
  assert.deepEqual((await second).payload, { n: 2, thinking_budget_tokens: 16384 }, "granted, then rewritten");
  // a hold that leaves without the stream (kill, pause, Esc, the actor's timeout) answers the payload as it came
  const third = request(s.h, "p1", p1, { n: 3 });
  await tick();
  const ac = new AbortController(), p = { n: 4 };
  const held = p2.beforeRequest!(p, { name: "p3", model: QWEN, requestId: "rx", signal: ac.signal });
  await tick();
  ac.abort("aborted");
  assert.equal(await held, p, "unchanged: the same object");
  s.h.a.usage("p2", (await second).requestId);
  await third;
});
