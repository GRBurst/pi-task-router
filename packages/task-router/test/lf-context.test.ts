// Local-first plan LF12.T5–T8 (spec LOC-5; design §5.7 "Context"): the context values are E14's (children's soft hint E14c, the
// main's E14m, its fold point E14f, the uncached breaker E14b); each hint is one `<router-hint>` and one `hint` line, never a block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { block } from "../core/local/hints.ts";
import { defaults, parseSettings } from "../core/settings.ts";
import { localFirst } from "../core/strategy/local-first.ts";
import { kTokens } from "../core/strategy/limits.ts";
import { card, harness } from "./harness.ts";
import { rig } from "./pkg-rig.ts";

const K = 1024;
const SOFT64 = "Context is above 64k tokens. Fold finished work or hand off with a task card.";
const SOFT32 = "Context is above 32k tokens. Fold finished work or hand off with a task card.";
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

// LF12.T6–T8: the main's hints. The main's soft hint is E14m's (96k) in a local-first session; the legacy local mode keeps
// `hints.contextSoftTokens`.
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

test("LOC-5 main soft: E14m = 64k moves the value; legacy local mode keeps hints.contextSoftTokens", async () => {
  const s = await rig(second("E14m"));
  s.usage.tokens = 64 * K + 1;
  assert.deepEqual(s.pair(), [soft(1, MAIN_SOFT64)]);
  // legacy local mode: its own value and text (NR-7)
  const h = harness({ settings: { mode: "local" } as never });
  const usage = { tokens: 1000, percent: 10 };
  const ctx = { sessionManager: { getSessionId: () => "s-legacy" }, cwd: "/work", getContextUsage: () => usage, hasUI: true, ui: { setStatus: () => {}, notify: () => {} } };
  h.f.fire("session_start", {}, ctx);
  usage.tokens = 40_000;
  const fire = (id: string) => {
    h.f.fire("tool_call", { toolName: "read", toolCallId: id, input: { path: id } }, ctx);
    return h.f.fire("tool_result", { toolName: "read", toolCallId: id, input: { path: id }, content: [{ type: "text", text: "ok" }], isError: false }, ctx).find((x) => x !== undefined) as
      { content: { text: string }[] } | undefined;
  };
  assert.equal(fire("a")!.content[1]!.text, soft(1, "Context is above 32k tokens. Fold finished work or hand off with a task card."), "legacy: 32000, the legacy text");
});
