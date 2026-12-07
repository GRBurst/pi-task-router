// Local-first plan LF12.T5–T8 (spec LOC-5; design §5.7 "Context"): the context values are E14's (children's soft hint E14c, the
// main's E14m, its fold point E14f, the uncached breaker E14b); each hint is one `<router-hint>` and one `hint` line, never a block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { block } from "../core/local/hints.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { FACTORS } from "../core/strategy/arms.ts";
import { kTokens } from "../core/strategy/limits.ts";
import { card, harness } from "./harness.ts";
import { rig } from "./pkg-rig.ts";

const K = 1024;
// a package child's text (rv-lf12 N8): it has no task card to hand off with and its fold is the main's to name; it wraps up
const SOFT64 = "Context is above 64k tokens. Wrap this package up: commit what passes and report what is left to the main.";
const SOFT32 = "Context is above 32k tokens. Wrap this package up: commit what passes and report what is left to the main.";
/** One factor forced to its second level (weights [0, 1]). */
const second = (id: string) => ({ experiments: { cloudOnlyShare: 0, factors: { [id]: { enabled: true, weights: [0, 1] } } } });

test("LOC-5 context(arms): the values of E14c, E14m, E14f, E14b; absent = the settings' (64k, 96k, 200k, 64k)", () => {
  const s = localFirst(defaults());
  assert.deepEqual(s.context({}), { childSoft: 64 * K, mainSoft: 96 * K, mainFold: 200 * K, uncached: 64 * K });
  assert.deepEqual(s.context({ E14c: "64k", E14m: "96k", E14f: "200k", E14b: "64k" }), s.context({}), "the first levels are the defaults");
  assert.deepEqual(s.context({ E14c: "32k" }), { ...s.context({}), childSoft: 32 * K });
  assert.deepEqual(s.context({ E14m: "64k" }), { ...s.context({}), mainSoft: 64 * K });
  assert.deepEqual(s.context({ E14f: "150k" }), { ...s.context({}), mainFold: 150 * K });
  assert.deepEqual(s.context({ E14b: "32k" }), { ...s.context({}), uncached: 32 * K });
  // a level that is no `<n>k` leaves the value; the settings' values are the base
  assert.deepEqual(s.context({ E14c: "many" }), s.context({}));
  const own = defaults();
  own.localFirst.context = { childSoftTokens: 50_000, mainSoftTokens: 60_000, mainFoldTokens: 120_000, uncachedBreakerTokens: 40_000 };
  assert.deepEqual(localFirst(own).context({}), { childSoft: 50_000, mainSoft: 60_000, mainFold: 120_000, uncached: 40_000 });
  assert.deepEqual([kTokens("64k"), kTokens("200k"), kTokens("unbounded"), kTokens(undefined), kTokens("0k")], [65536, 204800, undefined, undefined, 0]);
});

/** A package child `p1` that exists for the actor (listed, its `spawn` event emitted); `at(n)` sets its context and ends a turn. */
async function child(raw: Record<string, unknown> = {}, task = card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never)) {
  const s = await rig(raw);
  const r = await s.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "go", task } as never);
  assert.equal(r.ok, true, JSON.stringify(r));
  const at = (tokens: number | undefined): void => {
    const a = s.h.a.agents.find((x) => x.name === "p1");
    if (a && tokens === undefined) delete a.contextTokens; else if (a) a.contextTokens = tokens;
    s.h.a.emit({ type: "turn", name: "p1", ts: 0 });
  };
  const hints = () => s.h.a.sent.filter((m) => m.to === "p1").map((m) => m.text);
  const lines = () => s.h.lines().filter((l) => l.event === "hint").map((l) => [l.taskId, l.trip, l.stage, l.count]);
  return { ...s, at, hints, lines };
}

test("LOC-5 child soft: a package child's context past E14c (64k) → one context hint; again only after it fell below", async () => {
  const c = await child();
  c.at(undefined);
  c.at(64 * K);
  assert.deepEqual(c.hints(), [], "at the value: no hint");
  c.at(64 * K + 1);
  assert.deepEqual(c.hints(), [block("context-soft", 1, SOFT64)]);
  assert.deepEqual(c.h.a.sent.map((m) => [m.to, m.from]), [["p1", "router"]], "to the child alone, as the router");
  assert.deepEqual(c.lines(), [["p1", "context-soft", "hint", 1]]);
  c.at(90 * K);
  c.at(70 * K);
  assert.equal(c.hints().length, 1, "once: it stays disarmed above the value");
  c.at(30 * K); // a fold
  c.at(65 * K);
  assert.deepEqual(c.hints(), [block("context-soft", 1, SOFT64), block("context-soft", 2, SOFT64)], "armed again after it fell below");
  assert.deepEqual(c.lines(), [["p1", "context-soft", "hint", 1], ["p1", "context-soft", "hint", 2]]);
});

test("LOC-5 child soft: E14c = 32k → the hint at 32k, its text says 32k", async () => {
  const c = await child(second("E14c"));
  c.at(32 * K);
  assert.deepEqual(c.hints(), []);
  c.at(33 * K);
  assert.deepEqual(c.hints(), [block("context-soft", 1, SOFT32)]);
});

test("LOC-5 child soft: no hint for a child outside a package, with hints off, or for a legacy-mode value (hints.contextSoftTokens, 32000)", async () => {
  const kind = await child({}, card({ kind: "scout", files: ["src/a.ts"] }));
  kind.at(200 * K);
  assert.deepEqual(kind.hints(), [], "a child placed by its kind is not a package child");
  const off = await child({ hints: { enabled: "off" } });
  off.at(200 * K);
  assert.deepEqual(off.hints(), []);
  const own = await child({ hints: { contextSoftTokens: 8000 } });
  own.at(40 * K);
  assert.deepEqual(own.hints(), [], "the legacy setting is not the child's value");
  own.at(65 * K);
  assert.equal(own.hints().length, 1);
});

test("LOC-5 child soft: a kill forgets the child; a re-spawn of the name starts armed", async () => {
  const c = await child();
  c.at(70 * K);
  assert.equal(c.hints().length, 1);
  assert.deepEqual(await c.h.a.api.kill!(["p1"]), ["p1"]);
  c.at(80 * K); // the killed child is no agent: nothing to read, nothing sent
  assert.equal(c.hints().length, 1);
  const again = await c.h.a.api.spawn!({ name: "p1", systemPrompt: "sys", message: "go", task: card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never) } as never);
  assert.equal(again.ok, true);
  c.at(80 * K);
  assert.deepEqual(c.hints().map((t) => t.slice(0, 33)), [block("context-soft", 1, "").slice(0, 33), block("context-soft", 1, "").slice(0, 33)], "n restarts at 1");
});

// LF12.T6–T8: the main's hints. The main's soft hint is E14m's (96k) in a local-first session; a cloud-first one keeps
// `hints.contextSoftTokens`. LF19.T1 (local mode retired, D59; superseded by RET-1 a): `mode: "local"` is a local-first session
// (at API 3; below it XR-2 keeps the session cloud-first, so the cases below that run it at API 2 are cloud-first ones).
const MAIN_SOFT96 = "Context is above 96k tokens. Finish the package in hand; the router names the point to fold.";
const MAIN_SOFT64 = "Context is above 64k tokens. Finish the package in hand; the router names the point to fold.";
const soft = (n: number, text: string) => block("context-soft", n, text);

test("LOC-5 main soft: a local-first main's hint comes at 96k, not at hints.contextSoftTokens (32000)", async () => {
  const s = await rig();
  s.usage.tokens = 40_000;
  assert.deepEqual(s.pair(), [], "40k: past the legacy 32000, below 96k");
  s.usage.tokens = 96 * K;
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [], "at the value");
  s.usage.tokens = 96 * K + 1;
  assert.deepEqual(s.pair("read", { path: "c.ts" }), [soft(1, MAIN_SOFT96)]);
  assert.deepEqual(s.pair("read", { path: "d.ts" }), [], "once");
  assert.deepEqual(s.hints(), [["context-soft", "hint", 1]]);
  s.usage.tokens = 20_000; // a fold
  for (const f of ["e", "f", "g", "h", "i", "j"]) s.pair("read", { path: `${f}.ts` }); // past the hint engine's cooldown (5 calls)
  s.usage.tokens = 97 * K;
  assert.deepEqual(s.pair("read", { path: "f.ts" }), [soft(2, MAIN_SOFT96)], "armed again after a fold (the engine counts the trip: n = 2)");
});

test("LOC-5 main soft: E14m = 64k moves the value; `mode: \"local\"` is local-first's 96k, not hints.contextSoftTokens", async () => {
  const s = await rig(second("E14m"));
  s.usage.tokens = 64 * K + 1;
  assert.deepEqual(s.pair(), [soft(1, MAIN_SOFT64)]);
  // LF19.T1: `mode: "local"` (at API 3) is a local-first session: E14m's default value and text, not the legacy 32000
  const h = harness({ policyApi: 3, settings: { mode: "local" } as never, extra: { argv: ["--model"] } });
  const usage = { tokens: 1000, percent: 10 };
  const ctx = { sessionManager: { getSessionId: () => "s-legacy" }, cwd: "/work", getContextUsage: () => usage, hasUI: true, ui: { setStatus: () => {}, notify: () => {} } };
  h.f.fire("session_start", {}, ctx);
  usage.tokens = 40_000;
  const fire = (id: string) => {
    h.f.fire("tool_call", { toolName: "read", toolCallId: id, input: { path: id } }, ctx);
    return h.f.fire("tool_result", { toolName: "read", toolCallId: id, input: { path: id }, content: [{ type: "text", text: "ok" }], isError: false }, ctx).find((x) => x !== undefined) as
      { content: { text: string }[] } | undefined;
  };
  assert.equal(fire("a"), undefined, "40k: past the legacy 32000, below 96k");
  usage.tokens = 96 * K + 1;
  assert.equal(fire("b")!.content[1]!.text, soft(1, MAIN_SOFT96));
});

// LF12.T7 (LOC-5 c, X39): the main's fold hint, a hint only (the router depends on no folding extension): never inside a package
// (a node active, its child working), once at a package boundary (a node merged) while the context is above the soft value, and
// once at E14f (200k) regardless. Its own trip, `context-fold`.
const FOLD_BOUNDARY = "A package just merged and the context is above 96k tokens: fold finished work now, before the next package starts.";
const FOLD_LIMIT = "The context is above 200k tokens: fold finished work now, even inside a package.";
const fold = (n: number, text: string) => block("context-fold", n, text);
/** Calls enough to pass the hint engine's cooldown between two soft hints. */
const idle = (s: Awaited<ReturnType<typeof rig>>) => { for (let i = 0; i < 6; i++) s.pair("read", { path: `idle${i}.ts` }); };
const merged = (s: Awaited<ReturnType<typeof rig>>, node = "auth.form") => assert.equal(s.h.router.tree.apply({ op: "state", node, state: "merged" }), undefined);

test("LOC-5 fold: above the soft value inside a package → no fold hint; at a package boundary → one; again only after a fold", async () => {
  const s = await rig();
  s.usage.tokens = 100 * K;
  assert.deepEqual(s.pair(), [soft(1, MAIN_SOFT96)], "the soft hint only");
  for (let i = 0; i < 8; i++) assert.deepEqual(s.pair("read", { path: `x${i}.ts` }), [], `inside the package, call ${i}: no fold hint`);
  merged(s);
  assert.deepEqual(s.pair("bash", { command: "true" }), [fold(1, FOLD_BOUNDARY)], "the boundary: one fold hint on the next result");
  assert.deepEqual(s.pair(), [], "once");
  assert.deepEqual(s.hints(), [["context-soft", "hint", 1], ["context-fold", "hint", 1]]);
  merged(s, "auth");
  assert.deepEqual(s.pair("read", { path: "y.ts" }), [], "another boundary while still above the value: the hint was given for this stretch");
  // the main folds (below the soft value), grows again, and the next boundary hints again
  s.usage.tokens = 30 * K;
  idle(s);
  s.usage.tokens = 100 * K;
  s.pair("read", { path: "z.ts" });
  assert.deepEqual(s.hints().at(-1), ["context-soft", "hint", 2]);
  assert.deepEqual(s.hints().filter((h) => h[0] === "context-fold").length, 1);
});

test("LOC-5 fold: a merge while a sibling package's child is working is no boundary; with the sibling idle it is (rv-lf12 M1)", async () => {
  const run = async (state: "running" | "idle") => {
    const s = await rig({}, { second: true });
    for (const [name, files, node] of [["p1", ["src/form/a.ts"], "auth.form"], ["p2", ["src/list/a.ts"], "auth.list"]] as const) {
      const r = await s.h.a.api.spawn!({ name, systemPrompt: "sys", message: "go", task: card({ kind: "implement", files: [...files], package: node } as never) } as never);
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    s.h.a.agents.find((a) => a.name === "p1")!.state = "running";
    s.h.a.agents.find((a) => a.name === "p2")!.state = state;
    s.usage.tokens = 100 * K;
    assert.deepEqual(s.pair(), [soft(1, MAIN_SOFT96)]);
    merged(s); // auth.form merges; its child p1 is still listed as running
    return s;
  };
  const busy = await run("running");
  assert.deepEqual(busy.pair("bash", { command: "true" }), [], "the sibling's child works: folding now would hold its local queue behind a re-prefill");
  assert.deepEqual(busy.hints(), [["context-soft", "hint", 1]]);
  merged(busy, "auth.list"); // the last package merges: nothing is working any more
  assert.deepEqual(busy.pair("read", { path: "z.ts" }), [fold(1, FOLD_BOUNDARY)], "the next merge with nothing working is a boundary");
  const calm = await run("idle");
  assert.deepEqual(calm.pair("bash", { command: "true" }), [fold(1, FOLD_BOUNDARY)], "a sibling that is not running does not hold the boundary");
});

test("LOC-5 fold: a boundary with a small context hints nothing, and is not remembered", async () => {
  const s = await rig();
  s.usage.tokens = 50 * K;
  merged(s);
  assert.deepEqual(s.pair(), [], "50k at a boundary: nothing to fold");
  s.usage.tokens = 100 * K;
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [soft(1, MAIN_SOFT96)], "the old boundary is gone: only the soft hint");
  s.usage.tokens = 96 * K;
  merged(s, "auth");
  assert.deepEqual(s.pair("read", { path: "c.ts" }), [], "exactly the soft value is not above it");
  s.usage.tokens = 100 * K;
  assert.deepEqual(s.pair("read", { path: "d.ts" }), [], "the boundary was spent at that reading (rv-lf12 M7): a later one, perhaps inside the next package, hints nothing");
});

test("LOC-5 fold: at E14f (200k) a fold hint comes regardless of the boundary; 199 999 does not", async () => {
  const s = await rig();
  s.usage.tokens = 100 * K;
  s.pair();
  idle(s);
  s.usage.tokens = 200 * K - 1;
  assert.deepEqual(s.pair("read", { path: "a.ts" }), []);
  s.usage.tokens = 200 * K;
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [fold(1, FOLD_LIMIT)]);
  assert.deepEqual(s.pair("read", { path: "c.ts" }), [], "once");
  // a boundary hint is a separate hint from the limit's: the boundary one given earlier does not spend the limit's
  const t = await rig();
  t.usage.tokens = 100 * K;
  merged(t);
  assert.deepEqual(t.pair(), [soft(1, MAIN_SOFT96), fold(1, FOLD_BOUNDARY)]);
  t.usage.tokens = 210 * K;
  assert.deepEqual(t.pair("read", { path: "d.ts" }), [fold(2, FOLD_LIMIT)]);
});

test("LOC-5 fold: E14f = 150k moves the limit (150k = 153600 tokens)", async () => {
  const s = await rig(second("E14f"));
  s.usage.tokens = 153_599;
  s.pair();
  assert.deepEqual(s.hints().filter((h) => h[0] === "context-fold"), []);
  s.usage.tokens = 153_600;
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [fold(1, "The context is above 150k tokens: fold finished work now, even inside a package.")]);
});

test("LOC-5 fold: no fold hint in a cloud-first session (`mode: \"local\"` below API 3 stays one, XR-2)", async () => {
  for (const settings of [{ mode: "local" }, {}]) {
    const h = harness({ settings: settings as never });
    const usage = { tokens: 300 * K, percent: 90 };
    const ctx = { sessionManager: { getSessionId: () => "s-x" }, cwd: "/work", getContextUsage: () => usage, hasUI: true, ui: { setStatus: () => {}, notify: () => {} } };
    h.f.fire("session_start", {}, ctx);
    for (const id of ["a", "b"]) {
      h.f.fire("tool_call", { toolName: "read", toolCallId: id, input: { path: id } }, ctx);
      h.f.fire("tool_result", { toolName: "read", toolCallId: id, input: { path: id }, content: [{ type: "text", text: "ok" }], isError: false }, ctx);
    }
    assert.deepEqual(h.lines().filter((l) => l.event === "hint" && l.trip === "context-fold"), [], JSON.stringify(settings));
  }
});

test("LOC-5 fold: a resumed session's merged nodes are no boundary", async () => {
  const s = await rig();
  merged(s);
  s.ctx.sessionManager = { getSessionId: () => "s-main", getBranch: () => s.h.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data })) };
  s.h.f.fire("session_start", { reason: "resume" }, s.ctx);
  assert.equal(Object.values(s.h.router.tree.tree().nodes).filter((n) => n.state === "merged").length, 1, "the tree was replayed");
  s.usage.tokens = 100 * K;
  assert.deepEqual(s.pair(), [soft(1, MAIN_SOFT96)], "only the soft hint");
  merged(s, "auth");
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [fold(1, FOLD_BOUNDARY)], "a new merge is one");
});

// LF12.T8 (LOC-5 d, D72, X34): the uncached breaker. A request's uncached input = `input + cacheWrite` of its usage. X34: pi's usage
// for llama.cpp has `input` = the prompt tokens the server had to evaluate (the meter's local lines: `input` = `promptN`, `cacheRead`
// = `cacheN`, `cacheWrite` 0), so the sum needs no correction. The main has no ladder: past E14b (64k) it gets a hint on its next tool
// result; a child's trip enters the ladder (LF8.T7, blocked here until that merge). Its own trip, `uncached`.
const LOCAL = { provider: "llama", model: "qwen3.8" };
const ended = (s: Awaited<ReturnType<typeof rig>>, usage: Record<string, number>, msg: Record<string, unknown> = {}) =>
  s.h.f.fire("message_end", { message: { role: "assistant", ...LOCAL, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 10, ...usage }, ...msg } }, s.ctx);
const UNCACHED = (read: string, limit: string) =>
  `That request read ${read} uncached input tokens (the limit is ${limit}): the local server prefilled it again, which takes minutes. Keep early context unchanged; fold only where the router names the point.`;

test("LOC-5 uncached (main): a local request with input + cacheWrite ≥ E14b (64k) → one hint on the next tool result; cacheRead does not count", async () => {
  const s = await rig();
  s.ctx.model = { provider: "llama", id: "qwen3.8" };
  ended(s, { input: 65_535 });
  assert.deepEqual(s.pair(), [], "just below");
  ended(s, { input: 65_536 });
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [block("uncached", 1, UNCACHED("64k", "64k"))], "at the value");
  assert.deepEqual(s.pair("read", { path: "c.ts" }), [], "delivered once");
  ended(s, { input: 100, cacheRead: 65_000 }); // the cache works again: the next breach is a new stretch
  ended(s, { input: 100, cacheWrite: 70_000 });
  assert.deepEqual(s.pair("read", { path: "d.ts" }), [block("uncached", 2, UNCACHED("70k", "64k"))], "cacheWrite counts");
  ended(s, { input: 100, cacheRead: 200_000 });
  assert.deepEqual(s.pair("read", { path: "e.ts" }), [], "a big cache read is no re-prefill");
  assert.deepEqual(s.hints(), [["uncached", "hint", 1], ["uncached", "hint", 2]]);
});

test("LOC-5 uncached (main): one hint per stretch; the session's first request, a fold's re-prefill and the first request after another model are no breach (rv-lf12 M3)", async () => {
  const s = await rig();
  ended(s, { input: 80_000 }); // the first request after session_start: a resumed session prefills all of it
  assert.deepEqual(s.pair(), [], "the first request is no breach");
  ended(s, { input: 85_000 });
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [block("uncached", 1, UNCACHED("85k", "64k"))], "a breach after that is one");
  ended(s, { input: 90_000 });
  ended(s, { input: 95_000 });
  assert.deepEqual(s.pair("read", { path: "c.ts" }), [], "the stretch goes on (the cache is thrashed): the hint was given");
  ended(s, { input: 100, cacheRead: 95_000 }); // the cache is back: a new stretch
  ended(s, { input: 100_000 });
  assert.deepEqual(s.pair("read", { path: "d.ts" }), [block("uncached", 2, UNCACHED("100k", "64k"))], "armed again after a cached request");
  // a fold the router asked for: the context drops, the next request prefills what is left (70k, over the limit): no hint
  ended(s, { input: 100, cacheRead: 150_000 });
  ended(s, { input: 70_000 });
  assert.deepEqual(s.pair("read", { path: "e.ts" }), [], "the prompt is smaller than the last one: a fold's re-prefill, not a thrash; no 'do not fold' after 'fold now'");
  // the main ran on another model: its next local request prefills, whatever the cache did
  ended(s, { input: 100, cacheRead: 70_000 });
  ended(s, { input: 1_000, cacheRead: 100 }, { provider: "anthropic", model: "claude-sonnet-5-5" });
  ended(s, { input: 90_000 });
  assert.deepEqual(s.pair("read", { path: "f.ts" }), [], "the first local request after a cloud one");
  ended(s, { input: 95_000 });
  assert.deepEqual(s.pair("read", { path: "g.ts" }), [block("uncached", 3, UNCACHED("95k", "64k"))], "and the next one is a breach again");
  assert.deepEqual(s.hints(), [["uncached", "hint", 1], ["uncached", "hint", 2], ["uncached", "hint", 3]]);
});

test("LOC-5 uncached (main): a session_start (a resume) forgets the stretch: its first request is no breach", async () => {
  const s = await rig();
  ended(s, { input: 100 });
  ended(s, { input: 70_000 });
  assert.equal(s.pair().length, 1);
  s.h.f.fire("session_start", { reason: "resume" }, s.ctx);
  ended(s, { input: 90_000 });
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [], "the resumed session's first request");
  ended(s, { input: 95_000 });
  assert.deepEqual(s.pair("read", { path: "c.ts" }), [block("uncached", 2, UNCACHED("95k", "64k"))]);
});

test("LOC-5 uncached (main): E14b = 32k moves the value; a cloud model, a user message and a cloud-first session give none", async () => {
  const s = await rig(second("E14b"));
  ended(s, { input: 32 * K - 1 });
  assert.deepEqual(s.pair(), []);
  ended(s, { input: 32 * K });
  assert.deepEqual(s.pair("read", { path: "b.ts" }), [block("uncached", 1, UNCACHED("32k", "32k"))]);
  const t = await rig();
  ended(t, { input: 90_000, cacheWrite: 90_000 }, { provider: "anthropic", model: "claude-sonnet-5-5" });
  t.h.f.fire("message_end", { message: { role: "user", usage: { input: 90_000 } } }, t.ctx);
  assert.deepEqual(t.pair(), [], "a cloud main, a user message");
  const h = harness({ settings: { mode: "local" } as never });
  const ctx = { sessionManager: { getSessionId: () => "s-legacy" }, cwd: "/work", getContextUsage: () => ({ tokens: 1000, percent: 1 }), hasUI: true, ui: { setStatus: () => {}, notify: () => {} } };
  h.f.fire("session_start", {}, ctx);
  h.f.fire("message_end", { message: { role: "assistant", ...LOCAL, usage: { input: 90_000, cacheRead: 0, cacheWrite: 0, output: 1 } } }, ctx);
  h.f.fire("tool_call", { toolName: "read", toolCallId: "a", input: { path: "a" } }, ctx);
  const out = h.f.fire("tool_result", { toolName: "read", toolCallId: "a", input: { path: "a" }, content: [{ type: "text", text: "ok" }], isError: false }, ctx).find((x) => x !== undefined);
  assert.equal(out, undefined, "`mode: \"local\"` below API 3 is cloud-first (XR-2): the breaker is local-first's");
});

// LF19.T1 (local mode retired, D59; superseded by RET-1 a): `mode: "local"` starts local-first, so it gets the hook (it had none, NR-7)
test("LOC-5 uncached (main): `mode: \"local\"` starts local-first and registers the message_end hooks, once each", async () => {
  const h = harness({ apiExt: true, policyApi: 3, settings: { mode: "local" } as never, extra: { argv: ["--model"] } });
  const ctx = { sessionManager: { getSessionId: () => "s-legacy" }, cwd: "/work", getContextUsage: () => ({ tokens: 1000, percent: 1 }), hasUI: true, ui: { setStatus: () => {}, notify: () => {} } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  assert.equal(h.f.hookNames().filter((n) => n === "message_end").length, 2, "one of the uncached hint, one of the local queue's main hold");
});

test("LOC-5 uncached (main): a session that starts cloud-first and switches to local-first gets the hook at the switch, once", async () => {
  const h = harness({ apiExt: true, policyApi: 3, settings: { localFirst: { experimental: true } } as never });
  const ctx = { sessionManager: { getSessionId: () => "s-sw" }, cwd: "/work", getContextUsage: () => ({ tokens: 1000, percent: 1 }), hasUI: true, ui: { setStatus: () => {}, notify: () => {} } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  const count = () => h.f.hookNames().filter((n) => n === "message_end").length;
  assert.equal(count(), 0, "cloud-first default: no hook (PRO-7)");
  await h.f.commands.get("profile")!.handler("local-first", ctx);
  await h.f.commands.get("profile")!.handler("cloud-first", ctx);
  await h.f.commands.get("profile")!.handler("local-first", ctx);
  assert.equal(count(), 2, "one of the uncached hint, one of the local queue's main hold: each once across switches");
  h.f.fire("message_end", { message: { role: "assistant", ...LOCAL, usage: { input: 100, cacheRead: 0, cacheWrite: 0, output: 1 } } }, ctx); // the first request: skipped
  h.f.fire("message_end", { message: { role: "assistant", ...LOCAL, usage: { input: 70_000, cacheRead: 0, cacheWrite: 0, output: 1 } } }, ctx);
  h.f.fire("tool_call", { toolName: "read", toolCallId: "a", input: { path: "a" } }, ctx);
  const out = h.f.fire("tool_result", { toolName: "read", toolCallId: "a", input: { path: "a" }, content: [{ type: "text", text: "ok" }], isError: false }, ctx).find((x) => x !== undefined) as { content: { text: string }[] };
  assert.equal(out.content[1]!.text, block("uncached", 1, UNCACHED("70k", "64k")));
});

// LF12.T8's child half (after LF8.T7/T8): a package child's uncached breaker reads E14b, as the main's hint does
test("LOC-5 uncached (child): E14b = 32k → a package child's request of 33k uncached tokens trips the breaker (ladder); 31k does not", async () => {
  const c = await child(second("E14b"));
  const trips = () => c.lines().filter((l) => l[1] === "uncached");
  const ladder = () => c.h.lines().filter((l) => l.event === "ladder").map((l) => [l.node, l.reason, l.trip]);
  c.h.a.emit({ type: "usage", name: "p1", requestId: "r1", input: 31 * K - 1000, cacheRead: 0, cacheWrite: 1000, output: 10 } as never);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(trips(), []);
  c.h.a.emit({ type: "usage", name: "p1", requestId: "r2", input: 32 * K, cacheRead: 9e5, cacheWrite: K, output: 10 } as never);
  for (let i = 0; i < 100 && ladder().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(trips(), [["p1", "uncached", "hint", 33 * K]]);
  assert.deepEqual(ladder(), [["auth.form", "breaker", "uncached"]]);
});

// LF18.T2 (spec §2.8 E14c, E14m, E14f, E14b; LOC-5): the registry's second level of each E14 factor changes exactly its own value and
// no other; its first level is the settings' default; the four together change all four.
test("E14: each factor's second level changes exactly its value", () => {
  const s = localFirst(defaults()), field = { E14c: "childSoft", E14m: "mainSoft", E14f: "mainFold", E14b: "uncached" } as const;
  const base = s.context({});
  for (const id of ["E14c", "E14m", "E14f", "E14b"] as const) {
    const [first, second] = FACTORS[id].levels as readonly [string, string];
    assert.deepEqual(s.context({ [id]: first }), base, `${id}=${first} is the default`);
    const got = s.context({ [id]: second }), changed = (Object.keys(base) as (keyof typeof base)[]).filter((k) => got[k] !== base[k]);
    assert.deepEqual(changed, [field[id]], `${id}=${second} changes ${field[id]} alone`);
    assert.equal(got[field[id]], kTokens(second));
  }
  assert.deepEqual(s.context({ E14c: "32k", E14m: "64k", E14f: "150k", E14b: "32k" }), { childSoft: 32 * K, mainSoft: 64 * K, mainFold: 150 * K, uncached: 32 * K });
});
