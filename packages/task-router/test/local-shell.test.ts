// Local mode L1.T6 (design §2.4, §2.5, LD3, AC-R4, OQ12): no delegation nudge in local mode; the status line says "local".
// LF19.T1 (local mode retired, D59; superseded by PRO-2): `mode: "local"` is a local-first session, whose status line says
// "local-first" whatever the main model; statusText keeps the force and the hint.
import { test } from "node:test";
import assert from "node:assert/strict";
import { statusText } from "../core/local/mode.ts";
import { harness } from "./harness.ts";

const MAIN = { sessionManager: { getSessionId: () => "s-main" } };
const turn = (tools: string[]) => ({ message: { stopReason: "toolUse" }, toolResults: tools.map((toolName) => ({ toolName })) });
const nudges = (h: ReturnType<typeof harness>) => h.f.sent.filter((s) => s.msg.customType === "task-router/delegation-nudge");
const LOCAL = { provider: "llama", id: "qwen3.8" };
const SONNET = { provider: "anthropic", id: "claude-sonnet-5-5" };
/** A main ctx with a status spy and a model. */
const withStatus = (model?: { provider: string; id: string }) => {
  const calls: [string, string | undefined][] = [];
  return { calls, ctx: { ...MAIN, hasUI: true, ...(model ? { model } : {}), ui: { setStatus: (k: string, v: string | undefined) => void calls.push([k, v]), notify: () => undefined } } };
};

test("AC-R4: local mode, 20 inline edits (one per turn, then 20 in one turn) → no delegation nudge", () => {
  const h = harness({ policyApi: 3, settings: { mode: "local" } });
  h.f.fire("session_start", {}, MAIN);
  for (let i = 0; i < 20; i++) h.f.fire("turn_end", turn(["edit"]), MAIN);
  h.f.fire("turn_end", turn(Array(20).fill("edit")), MAIN);
  assert.deepEqual(nudges(h), []);
  const d = harness(); // contrast: default mode nudges on the same calls
  d.f.fire("session_start", {}, MAIN);
  for (let i = 0; i < 20; i++) d.f.fire("turn_end", turn(["edit"]), MAIN);
  assert.ok(nudges(d).length > 0);
});

test("statusText: nothing without a force or a hint; the force, then the hint", () => {
  const cases: [Parameters<typeof statusText>[0], string | undefined][] = [
    [{}, undefined],
    [{ force: "force a/b" }, "force a/b"],
    [{ hint: "churn" }, "hint churn"],
    [{ force: "force a/b", hint: "churn" }, "force a/b · hint churn"],
  ];
  for (const [x, want] of cases) assert.equal(statusText(x), want, JSON.stringify(x));
});

// rv-lf19 n1: the line names no main model since LF19.T1, so a local session registers no model_select hook either.
test("status: a local session sets task-router to local-first, whatever its main model, also after a model_select (no hook)", () => {
  const h = harness({ policyApi: 3, settings: { mode: "local" } });
  const a = withStatus(LOCAL);
  h.f.fire("session_start", {}, a.ctx);
  assert.deepEqual(a.calls.at(-1), ["task-router", "local-first"]);
  const g = harness({ policyApi: 3, settings: { mode: "local" } });
  const b = withStatus(SONNET);
  g.f.fire("session_start", {}, b.ctx);
  assert.deepEqual(b.calls.at(-1), ["task-router", "local-first"]);
  g.f.fire("model_select", { model: LOCAL, previousModel: SONNET, source: "set" }, b.ctx);
  assert.deepEqual(b.calls.at(-1), ["task-router", "local-first"]);
  g.f.fire("model_select", { model: SONNET, previousModel: LOCAL, source: "cycle" }, b.ctx);
  assert.deepEqual(b.calls.at(-1), ["task-router", "local-first"]);
  assert.ok(!g.f.hookNames().includes("model_select"), "no model_select hook");
});

test("status: default mode never touches the status line and registers no model_select hook", () => {
  const h = harness();
  const a = withStatus(SONNET);
  h.f.fire("session_start", {}, a.ctx);
  h.f.fire("model_select", { model: LOCAL, previousModel: SONNET, source: "set" }, a.ctx);
  assert.deepEqual(a.calls, []);
  assert.ok(!h.f.hookNames().includes("model_select"));
});

test("status: a session without ui or model does not throw", () => {
  const h = harness({ policyApi: 3, settings: { mode: "local" } });
  h.f.fire("session_start", {}, undefined);
  h.f.fire("session_start", {}, {});
  h.f.fire("model_select", {}, {});
  h.f.fire("model_select", undefined, undefined);
});
