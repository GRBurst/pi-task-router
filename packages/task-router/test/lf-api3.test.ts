// Local-first plan LF7.T2 (spec §2.6, XR-2, D88): the actor's spawn policy API level, local-first below API 3 (refused, or the
// degraded preview under `localFirst.experimental`), the request hooks a local-first spawn gets at API 3, and the fake actor's
// API 3 (request ids, a held hook's abort, timeout and error per §2.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ApiEvent, PolicyResult, RequestInfo } from "../core/api.ts";
import { api3Of, requireApi3 } from "../core/local/api3.ts";
import { parseSettings } from "../core/settings.ts";
import { fakeApi } from "./fake-api.ts";
import { accepted, card, harness, provideSkills } from "./harness.ts";

type Placed = Extract<PolicyResult, { model: string }>;
const QWEN = "llama/qwen3.8";
const XP = { profile: "local-first", localFirst: { experimental: true } } as const;
const REFUSED = (level: number) => `task-router: profile local-first needs the actor's spawn policy API 3 (found API ${level}); the session `
  + "stays cloud-first (localFirst.experimental allows a degraded preview)";
const PREVIEW = (level: number) => `task-router: local-first on the actor's spawn policy API ${level} is a degraded preview: no child `
  + "gating, budgets, breakers from results or contextFiles";

test("XR-2 api3Of", () => {
  assert.deepEqual(api3Of(undefined), { level: 1 });
  assert.deepEqual(api3Of(fakeApi().api), { level: 1 }, "no spawn/kill, no policyApi: API 1");
  assert.deepEqual(api3Of(fakeApi({ ext: true }).api), { level: 2 }, "spawn/kill, no policyApi: API 2");
  assert.deepEqual(api3Of(fakeApi({ ext: true, policyApi: 2 }).api), { level: 2 });
  assert.deepEqual(api3Of(fakeApi({ ext: true, policyApi: 3 }).api), { level: 3 });
  assert.deepEqual(api3Of(fakeApi({ ext: true, policyApi: 4 }).api), { level: 3 }, "a later API keeps API 3");
  assert.deepEqual(api3Of({ ...fakeApi({ ext: true }).api, policyApi: "3" } as never), { level: 2 }, "a malformed policyApi counts as absent");
});

test("XR-2 requireApi3", () => {
  const s = (experimental: boolean) => parseSettings({ localFirst: { experimental } }).settings;
  for (const level of [1, 2] as const) {
    assert.deepEqual(requireApi3("local-first", s(false), level), { profile: "cloud-first", notice: REFUSED(level) });
    assert.deepEqual(requireApi3("local-first", s(true), level), { profile: "local-first", notice: PREVIEW(level) });
  }
  assert.deepEqual(requireApi3("local-first", s(false), 3), { profile: "local-first" });
  // LF19.T1 (RET-1 a): no legacy "local-mode" profile any more
  assert.deepEqual(requireApi3("cloud-first", s(false), 1), { profile: "cloud-first" });
});

/** A main session with a UI on an actor at `policyApi` (undefined: API 2; 1: no spawn API), `raw` settings parsed for `version`. */
function session(raw: Record<string, unknown>, policyApi?: number, version = "0.4.0") {
  // `--model`: the user chose the main model, so a local-first start sets none (PRO-4) and tells nothing about it
  const h = harness({ apiExt: policyApi !== 1, policyApi: policyApi === 1 ? undefined : policyApi,
    extra: { settings: parseSettings({ experiments: { cloudOnlyShare: 0 }, ...raw }, version).settings, argv: ["--model"] } as never });
  const notes: [string, string][] = [];
  const c = { hasUI: true, ui: { notify: (t: string, l: string) => void notes.push([t, l]), setStatus: () => {} },
    sessionManager: { getSessionId: () => "s-x", getBranch: () => h.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data })) } };
  h.f.fire("session_start", { reason: "startup" }, c);
  const profile = (to: string) => h.f.commands.get("profile")!.handler(to, c);
  const scout = async (name: string) => accepted(await h.a.spawn({ name, task: card({ kind: "scout" }) } as never)) as Placed;
  return { h, notes, profile, scout };
}

test("XR-2", async () => {
  // below API 3 without the flag (PRO-9's gate is gone at every version, LF12.T10): refused, one notice, the session stays cloud-first, no entry
  const r = session({ profile: "local-first" });
  assert.deepEqual([r.notes, r.h.router.profile.current()], [[[REFUSED(2), "warning"]], "cloud-first"]);
  assert.deepEqual(r.h.f.entries.filter((e) => e.type === "task-router/profile"), []);
  assert.deepEqual(r.h.lines().filter((l) => l.event === "session").map((l) => l.profile), [], "a cloud-first session at share 0 writes no session line");
  // review rv-lf7 M2: `/profile local-first` at API 2 without the flag: the actor's refusal alone (the shell's gate composition, once PRO-9
  // no longer answers first), no entry, no `profile` line
  const m = session({});
  await m.profile("local-first");
  assert.deepEqual([m.notes, m.h.router.profile.current()], [[[REFUSED(2), "warning"]], "cloud-first"]);
  assert.deepEqual(m.h.f.entries.filter((e) => e.type === "task-router/profile"), []);
  assert.deepEqual(m.h.lines().filter((l) => l.event === "profile" || l.event === "session"), []);
  // the degraded preview: one notice, local-first, spawns placed, no request hooks
  const d = session(XP);
  assert.deepEqual([d.notes, d.h.router.profile.current()], [[[PREVIEW(2), "warning"]], "local-first"]);
  const p = await d.scout("k1");
  assert.equal(p.model, QWEN);
  assert.deepEqual([p.beforeRequest, p.hookTimeoutMs, p.afterResponse], [undefined, undefined, undefined]);
  // one notice per process: a switch back and forth tells nothing new
  d.profile("cloud-first");
  d.profile("local-first");
  assert.deepEqual(d.notes.filter(([t]) => t === PREVIEW(2)).length, 1);
  // a cloud-first start switched to local-first below API 3: the switch gets the preview's notice once
  const c = session({ localFirst: { experimental: true } }, 1);
  assert.deepEqual(c.notes, []);
  c.profile("local-first");
  assert.deepEqual([c.notes, c.h.router.profile.current()], [[[PREVIEW(1), "warning"]], "local-first"]);
  // cloud-first below API 3: no notice
  assert.deepEqual(session({}).notes, []);
});

test("XR-2 API 3: a local-first spawn gets the request hooks with hookTimeoutMs", async () => {
  const s = session(XP, 3);
  assert.deepEqual([s.notes, s.h.router.profile.current()], [[], "local-first"]);
  const p = await s.scout("k1");
  assert.equal(p.model, QWEN);
  assert.equal(typeof p.beforeRequest, "function");
  assert.equal(p.hookTimeoutMs, 600_000, "localQueue.hookTimeoutSec 600 → 600 000 ms");
  // the hook passes the payload through (its content comes with the queue and the payload rewrite)
  const sent = await s.h.a.request("k1", p, { messages: ["hi"] });
  assert.deepEqual(sent, { name: "k1", requestId: "r1", outcome: "sent", payload: { messages: ["hi"] } });
  // the timeout follows the settings
  const t = session({ ...XP, localFirst: { ...XP.localFirst, localQueue: { hookTimeoutSec: 5 } } }, 3);
  assert.equal((await t.scout("k1")).hookTimeoutMs, 5000);
  // D114 (PS-1 Q8): only a local placement gets the hooks (the actor stops cache warming for a hooked child; a local model is never
  // warmed), whatever the role: a cloud-placed spawn gets none; the router's own children (an overseer's review, a fixer) get them
  // on a local member (D69: qwen reviews join the local queue) and none on the cloud
  const none = (r: Placed, what: string) => assert.deepEqual([r.model !== QWEN || what, r.beforeRequest, r.hookTimeoutMs], [true, undefined, undefined], what);
  provideSkills(s.h, ["tdd-implementation-planner", "code-reviewer"]);
  const review = accepted(await s.h.a.spawn({ name: "k2", task: card({ kind: "review" }) } as never)) as Placed;
  assert.notEqual(review.model, QWEN);
  none(review, "a cloud kind");
  const t2 = accepted(await s.h.a.spawn({ name: "k3", task: card({ kind: "scout", t2: ["security"] }) } as never)) as Placed;
  none(t2, "a t2 card");
  for (const [role, model] of [["merge", "anthropic/claude-opus-5-5"], ["fixer", QWEN]] as const) {
    const o = session(XP, 3); // a fresh session: its local member has a free slot
    const id = o.h.router.tickets.issue({ role, reviewId: "rv", member: model === QWEN ? "qwen-local" : "opus", model, effort: "high", cwd: "/work", childTools: [] });
    const r = accepted(await o.h.a.spawn({ name: `t-${role}`, task: { ticket: id } } as never)) as Placed;
    assert.equal(r.model, model, role);
    assert.deepEqual([typeof r.beforeRequest, r.hookTimeoutMs], model === QWEN ? ["function", 600_000] : ["undefined", undefined], role);
  }
  // cloud-first at API 3: no hooks
  const cf = session({}, 3);
  const c = await cf.scout("k1");
  assert.deepEqual([c.beforeRequest, c.hookTimeoutMs], [undefined, undefined]);
});

test("XR-2 API 3 without the flag: local-first runs, its spawns placed with the hooks (LF12.T10)", async () => {
  const s = session({ profile: "local-first" }, 3);
  assert.deepEqual([s.notes, s.h.router.profile.current()], [[], "local-first"]);
  const p = await s.scout("k1");
  assert.equal(p.model, QWEN);
  assert.deepEqual([typeof p.beforeRequest, p.hookTimeoutMs], ["function", 600_000]);
  const c = session({}, 3);
  await c.profile("local-first");
  assert.deepEqual([c.notes, c.h.router.profile.current()], [[], "local-first"], "/profile at API 3 without the flag switches");
});

test("XR-2 fake API 3: held calls end per §2.6", async () => {
  const f = fakeApi({ ext: true, policyApi: 3 });
  const events: ApiEvent[] = [];
  f.api.subscribe((e) => events.push(e));
  const infos: Omit<RequestInfo, "signal">[] = [], responses: unknown[] = [];
  const held: PolicyResult = {
    model: "m/x", thinkingLevel: "high",
    beforeRequest: (payload, info) => { infos.push({ name: info.name, model: info.model, requestId: info.requestId }); return new Promise(() => {}); },
    afterResponse: (r) => void responses.push(r),
  };
  // an abort (Esc, kill, pause): the held call's promise settles at once, the payload unchanged, not sent; one `hook` event
  const a = f.request("c", held, { p: 1 });
  assert.deepEqual(f.held(), ["r1"]);
  f.abort("r1");
  assert.deepEqual(await a, { name: "c", requestId: "r1", outcome: "aborted", payload: { p: 1 } });
  assert.deepEqual(f.held(), []);
  // the timeout knob: the request proceeds with the payload unchanged; afterResponse carries its requestId
  f.control.hookTimeoutMs = 5;
  assert.deepEqual(await f.request("c", held, { p: 2 }, { status: 429, headers: { h: "1" } }), { name: "c", requestId: "r2", outcome: "timeout", payload: { p: 2 } });
  f.control.hookTimeoutMs = undefined;
  // a throwing hook: proceeds unchanged; a resolved one: its payload is sent (undefined keeps the payload)
  const throws: PolicyResult = { model: "m/x", thinkingLevel: "high", beforeRequest: () => { throw new Error("boom"); } };
  assert.deepEqual(await f.request("c", throws, { p: 3 }), { name: "c", requestId: "r3", outcome: "error", payload: { p: 3 } });
  const rewrites: PolicyResult = { model: "m/x", thinkingLevel: "high", beforeRequest: async (x) => ({ ...(x as object), q: 1 }) };
  assert.deepEqual(await f.request("c", rewrites, { p: 4 }), { name: "c", requestId: "r4", outcome: "sent", payload: { p: 4, q: 1 } });
  const keeps: PolicyResult = { model: "m/x", thinkingLevel: "high", beforeRequest: async () => undefined };
  assert.deepEqual(await f.request("c", keeps, { p: 5 }), { name: "c", requestId: "r5", outcome: "sent", payload: { p: 5 } });
  // no hook: nothing held, sent as given
  assert.deepEqual(await f.request("c", { model: "m/x", thinkingLevel: "high" }, { p: 6 }), { name: "c", requestId: "r6", outcome: "sent", payload: { p: 6 } });
  assert.deepEqual(infos, [{ name: "c", model: "m/x", requestId: "r1" }, { name: "c", model: "m/x", requestId: "r2" }]);
  assert.deepEqual(responses, [{ name: "c", requestId: "r2", status: 429, headers: { h: "1" } }]);
  // the API-3 events: hook outcomes, and the usage and tool_result emitters
  f.usage("c", "r2", { input: 10, output: 2 });
  f.toolResult("c", "r2", { toolName: "bash", command: "ls" });
  assert.deepEqual(events.map((e) => (e.type === "hook" ? { ...e, waitedMs: typeof e.waitedMs } : e)), [
    { type: "hook", name: "c", requestId: "r1", outcome: "aborted", waitedMs: "number" },
    { type: "hook", name: "c", requestId: "r2", outcome: "timeout", waitedMs: "number" },
    { type: "hook", name: "c", requestId: "r3", outcome: "error", waitedMs: "number" },
    { type: "usage", name: "c", requestId: "r2", input: 10, cacheRead: 0, cacheWrite: 0, output: 2 },
    { type: "tool_result", name: "c", requestId: "r2", toolName: "bash", isError: false, command: "ls" },
  ]);
});

test("XR-2 fake API 3: the timeout as the actor reads it (LF7 review M1)", async () => {
  // ≤ 0 → 600 000 ms; above node's largest timer → capped there (node would fire a longer one after 1 ms): still held a moment later
  const f = fakeApi({ ext: true, policyApi: 3 });
  const held: PolicyResult = { model: "m/x", thinkingLevel: "high", beforeRequest: () => new Promise(() => {}) };
  for (const hookTimeoutMs of [0, -1, 2 ** 31 + 5]) {
    const p = f.request("c", { ...(held as object), hookTimeoutMs } as PolicyResult, { p: 0 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f.held().length, 1, String(hookTimeoutMs));
    f.abort();
    assert.equal((await p).outcome, "aborted", String(hookTimeoutMs));
  }
});
