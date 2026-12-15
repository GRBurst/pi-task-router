// Local mode L2.T4 (design §3.6.1, §3.6.2, §2.5; AC-F3, AC-F4, AC-N3): the `/force` command, its session entries, the
// settings force at session_start, and the force in the status line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FORCE_TYPE, REVIEWER_TYPE } from "../core/force.ts";
import { ARMS_TYPE } from "../core/armstore.ts";
import { enabled } from "../core/members.ts";
import { defaults } from "../core/settings.ts";
import { statusText } from "../core/local/mode.ts";
import { installForce } from "../core/forceinstall.ts";
import type { RouterSettings } from "../core/types.ts";
import { fakePi } from "./fake-pi.ts";
import { harness } from "./harness.ts";

type H = ReturnType<typeof harness>;
const SONNET = "anthropic/claude-sonnet-5-5";
const KNOWN = ["anthropic/claude-haiku-5-5", SONNET, "anthropic/claude-opus-5-5", "llama/qwen3.8", "other/model",
  ...Array.from({ length: 12 }, (_, i) => `extra/m${i}`)];
const USAGE = "usage: /force <model> [effort] [next[:N] | session] | /force off | /force"
  + " | /force reviewer <member> [effort] [next[:N] | session] | /force reviewer off";
const NOT_FORCED = "overseer reviews are not forced (they use overseer.*, or /force reviewer)";
const HAIKU = "anthropic/claude-haiku-5-5";
/** A main ctx: a model registry over KNOWN, notify/status spies, the branch = the fake pi's appended entries. */
function ctxOf(h: H, o: { model?: { provider: string; id: string }; registry?: boolean } = {}) {
  const notes: [string, string][] = [], status: [string, string | undefined][] = [];
  const ctx = {
    hasUI: true, ...(o.model ? { model: o.model } : {}),
    ...(o.registry === false ? {} : { modelRegistry: {
      find: (p: string, id: string) => (KNOWN.includes(`${p}/${id}`) ? { provider: p, id } : undefined),
      getAvailable: () => KNOWN.map((k) => ({ provider: k.split("/")[0], id: k.slice(k.indexOf("/") + 1) })),
    } }),
    ui: { notify: (m: string, l: string) => void notes.push([m, l]), setStatus: (k: string, v: string | undefined) => void status.push([k, v]) },
    sessionManager: { getSessionId: () => "s-main", getBranch: () => h.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data })) },
  };
  return { ctx, notes, status };
}
const force = async (h: H, args: string, ctx: unknown): Promise<void> => {
  const c = h.f.commands.get("force");
  assert.ok(c, "no /force command");
  await c.handler(args, ctx);
};
const forceLines = (h: H) => h.lines().filter((l) => l.event === "force");
const show = async (h: H, c: ReturnType<typeof ctxOf>): Promise<string> => {
  const before = c.notes.length;
  await force(h, "", c.ctx);
  assert.equal(c.notes.length, before + 1);
  assert.equal(c.notes.at(-1)![1], "info");
  return c.notes.at(-1)![0];
};
const start = (s: Partial<RouterSettings> = {}) => {
  const h = harness({ settings: s });
  const c = ctxOf(h);
  h.f.fire("session_start", {}, c.ctx);
  return { h, c };
};

// LF19.T1 (local mode retired, D59; superseded by PRO-2): the legacy "local" part is gone; a local session's status starts
// "local-first" (the shell), whatever its main model.
test("statusText: the force part", () => {
  assert.equal(statusText({ force: "force a/b high" }), "force a/b high");
  assert.equal(statusText({ force: undefined }), undefined);
});

test("AC-F3: /force nosuch/model leaves the state unchanged, one error notification, one force rejected line", async () => {
  const { h, c } = start();
  await force(h, "nosuch/model", c.ctx);
  assert.deepEqual(c.notes, [[`task-router: /force: unknown model nosuch/model; available: ${KNOWN.slice(0, 10).join(", ")}`, "error"]]);
  assert.deepEqual(forceLines(h).map((l) => [l.action, l.source, l.model, l.reason]), [["rejected", "command", "nosuch/model", "unknown-model"]]);
  assert.deepEqual(h.f.entries.filter((e) => e.type !== ARMS_TYPE), []); // no other entry: the arms snapshot (RND-5) aside
  assert.equal(await show(h, c), "task-router: no force; routing decides");
  // a set force survives a rejected one
  await force(h, "sonnet", c.ctx);
  await force(h, "haiku/nope", c.ctx);
  assert.equal(c.notes.at(-1)![1], "error");
  assert.equal(await show(h, c), `task-router: force ${SONNET} (command)`);
  // no registry: every provider/id is unknown, with an empty list
  const d = start();
  const bare = ctxOf(d.h, { registry: false });
  await force(d.h, "other/model", bare.ctx);
  assert.deepEqual(bare.notes, [["task-router: /force: unknown model other/model; available: (none listed)", "error"]]);
});

test("usage: a malformed /force is a warning and a force rejected usage line; nothing is stored", async () => {
  const { h, c } = start();
  await force(h, "sonnet bogus", c.ctx);
  assert.deepEqual(c.notes, [[USAGE, "warning"]]);
  assert.deepEqual(forceLines(h).map((l) => [l.action, l.source, l.reason, "model" in l]), [["rejected", "command", "usage", false]]);
  assert.deepEqual(h.f.entries.filter((e) => e.type !== ARMS_TYPE), []);
});

test("set/show/off: entries, notifications, force lines and the status line in default mode", async () => {
  const { h, c } = start();
  assert.deepEqual(c.status, []); // default mode, no force: the status line is never touched
  await force(h, "sonnet high next:2", c.ctx);
  assert.deepEqual(h.f.entries.filter((e) => e.type !== ARMS_TYPE), [{ type: FORCE_TYPE, data: { model: SONNET, thinkingLevel: "high", scope: "next", remaining: 2, source: "command" } }]);
  assert.deepEqual(c.notes.at(-1), [`task-router: force ${SONNET} high for the next 2 spawns; ${NOT_FORCED}`, "info"]);
  assert.deepEqual(c.status.at(-1), ["task-router", `force ${SONNET} high (2 left)`]);
  assert.equal(await show(h, c), `task-router: force ${SONNET} high (2 left) (command)`);
  await force(h, "other/model max next", c.ctx);
  assert.deepEqual(c.notes.at(-1), [`task-router: force other/model max for the next spawn; ${NOT_FORCED}`, "info"]);
  await force(h, "opus session", c.ctx);
  assert.deepEqual(h.f.entries.at(-1), { type: FORCE_TYPE, data: { model: "anthropic/claude-opus-5-5", scope: "session", source: "command" } });
  assert.deepEqual(c.notes.at(-1), [`task-router: force anthropic/claude-opus-5-5 for the session; ${NOT_FORCED}`, "info"]);
  assert.deepEqual(c.status.at(-1), ["task-router", "force anthropic/claude-opus-5-5"]);
  await force(h, "off", c.ctx);
  assert.deepEqual(h.f.entries.at(-1), { type: FORCE_TYPE, data: { cleared: true } });
  assert.deepEqual(c.notes.at(-1), ["task-router: force cleared", "info"]);
  assert.deepEqual(c.status.at(-1), ["task-router", undefined]);
  assert.equal(await show(h, c), "task-router: no force; routing decides");
  assert.deepEqual(forceLines(h).map((l) => [l.action, l.source, l.model, l.effort]), [
    ["set", "command", SONNET, "high"], ["set", "command", "other/model", "max"], ["set", "command", "anthropic/claude-opus-5-5", undefined],
    ["clear", "command", undefined, undefined],
  ]);
});

test("set/show/off: in a local session the status line keeps local-first and adds the force", async () => {
  const h = harness({ policyApi: 3, settings: { mode: "local" }, extra: { argv: ["--model"] } });
  const c = ctxOf(h, { model: { provider: "llama", id: "qwen3.8" } });
  h.f.fire("session_start", {}, c.ctx);
  assert.deepEqual(c.status, [["task-router", "local-first"]]);
  await force(h, "sonnet high", c.ctx);
  assert.deepEqual(c.status.at(-1), ["task-router", `local-first · force ${SONNET} high`]);
  h.f.fire("model_select", { model: { provider: "anthropic", id: "claude-opus-5-5" } }, c.ctx);
  assert.deepEqual(c.status.at(-1), ["task-router", `local-first · force ${SONNET} high`]);
  await force(h, "off", c.ctx);
  assert.deepEqual(c.status.at(-1), ["task-router", "local-first"]);
});

test("rebuild: a second install on the same branch restores the command force at session_start", async () => {
  const { h, c } = start();
  await force(h, "sonnet high next:3", c.ctx);
  const g = harness();
  g.f.entries.push(...h.f.entries);
  const d = ctxOf(g);
  g.f.fire("session_start", {}, d.ctx);
  assert.equal(await show(g, d), `task-router: force ${SONNET} high (3 left) (command)`);
  assert.deepEqual(d.status, [["task-router", `force ${SONNET} high (3 left)`]]);
  await force(g, "off", d.ctx);
  const k = harness();
  k.f.entries.push(...g.f.entries);
  const e = ctxOf(k);
  k.f.fire("session_start", {}, e.ctx);
  assert.equal(await show(k, e), "task-router: no force; routing decides");
});

test("AC-F4 settings unresolvable: one notification at session_start naming it, a force rejected settings line, the force inactive", async () => {
  const { h, c } = start({ force: { model: "nosuch/x", thinkingLevel: "" } });
  assert.equal(c.notes.length, 1);
  assert.equal(c.notes[0][1], "warning");
  assert.ok(c.notes[0][0].includes("force.model: unknown model nosuch/x; the settings force is inactive"), c.notes[0][0]);
  assert.deepEqual(forceLines(h).map((l) => [l.action, l.source, l.model, l.reason]), [["rejected", "settings", "nosuch/x", "unknown-model"]]);
  h.f.fire("session_start", {}, c.ctx); // once per process
  assert.equal(c.notes.length, 1);
  assert.equal(forceLines(h).length, 1);
  assert.equal(await show(h, c), "task-router: no force; routing decides");
  assert.deepEqual(c.status, []);
});

test("settings force: a resolvable one is active from session_start; /force off clears only the command force", async () => {
  const { h, c } = start({ force: { model: "sonnet", thinkingLevel: "high" } });
  assert.deepEqual(c.notes, []);
  assert.deepEqual(c.status, [["task-router", `force ${SONNET} high`]]);
  assert.equal(await show(h, c), `task-router: force ${SONNET} high (settings)`);
  await force(h, "opus next", c.ctx);
  assert.equal(await show(h, c), "task-router: force anthropic/claude-opus-5-5 (1 left) (command)");
  await force(h, "off", c.ctx);
  assert.deepEqual(c.notes.at(-1), [`task-router: force cleared; the settings force ${SONNET} high applies`, "info"]);
  assert.deepEqual(c.status.at(-1), ["task-router", `force ${SONNET} high`]);
  const p = start({ force: { model: "other/model", thinkingLevel: "" } }); // provider/id through the registry
  assert.equal(await show(p.h, p.c), "task-router: force other/model (settings)");
});

test("/force reviewer: own entry, force line, show names both, /force off leaves it, /force reviewer off clears it", async () => {
  const off = "pi-task-router: /force off does not clear the reviewer override";
  const stays = "force reviewer haiku high (2 left) stays (`/force reviewer off` clears it)";
  const { h, c } = start();
  const lines = () => forceLines(h).map((l) => [l.action, l.source, l.model, l.effort, l.target, l.member]);
  const reviewerEntries = () => h.f.entries.filter((e) => e.type === REVIEWER_TYPE);

  await force(h, "reviewer haiku high next:2", c.ctx);
  assert.deepEqual(c.notes, [["task-router: force reviewer haiku high for the next 2 reviews", "info"]],
    "pi-task-router: /force reviewer haiku high next:2 says what it set");
  assert.ok(!c.notes.at(-1)![0].includes(NOT_FORCED), "pi-task-router: the override's own answer never carries the spawn force's caveat");
  assert.deepEqual(h.f.entries.filter((e) => e.type !== ARMS_TYPE),
    [{ type: REVIEWER_TYPE, data: { member: "haiku", thinkingLevel: "high", scope: "next", remaining: 2, source: "command" } }],
    "pi-task-router: the override is its own entry, not a FORCE_TYPE one");
  assert.deepEqual(lines(), [["set", "command", HAIKU, "high", "reviewer", "haiku"]],
    "pi-task-router: the reviewer force line names the member and its model");
  assert.deepEqual(c.status, [], "pi-task-router: the reviewer override is not in the status line");
  assert.equal(await show(h, c), `task-router: no force; routing decides; ${stays}`, "pi-task-router: /force names the override");

  await force(h, "sonnet high", c.ctx);
  assert.deepEqual(c.notes.at(-1), [`task-router: force ${SONNET} high for the session; ${NOT_FORCED}`, "info"],
    "pi-task-router: a force for spawns does not mention the override in its own answer");
  assert.equal(await show(h, c), `task-router: force ${SONNET} high (command); ${stays}`, "pi-task-router: /force shows both records");

  await force(h, "off", c.ctx);
  assert.deepEqual(h.f.entries.at(-1), { type: FORCE_TYPE, data: { cleared: true } }, off);
  assert.deepEqual(reviewerEntries(), [{ type: REVIEWER_TYPE, data: { member: "haiku", thinkingLevel: "high", scope: "next", remaining: 2, source: "command" } }], off);
  assert.deepEqual(c.notes.at(-1), [`task-router: force cleared; ${stays}`, "info"], off);
  assert.equal(await show(h, c), `task-router: no force; routing decides; ${stays}`, off);

  await force(h, "reviewer off", c.ctx);
  assert.deepEqual(c.notes.at(-1), ["task-router: force reviewer cleared", "info"], "pi-task-router: /force reviewer off clears the override");
  assert.deepEqual(h.f.entries.at(-1), { type: REVIEWER_TYPE, data: { cleared: true } }, "pi-task-router: /force reviewer off writes its own cleared entry");
  assert.equal(await show(h, c), "task-router: no force; routing decides", "pi-task-router: once cleared, /force shows no override");
  assert.deepEqual(lines(), [
    ["set", "command", HAIKU, "high", "reviewer", "haiku"], ["set", "command", SONNET, "high", undefined, undefined],
    ["clear", "command", undefined, undefined, undefined, undefined], ["clear", "command", undefined, undefined, "reviewer", undefined],
  ], "pi-task-router: four force lines, the last two clearing one record each");

  // A force for spawns writes no reviewer entry and its line carries no `target` or `member`.
  const p = start();
  await force(p.h, "sonnet", p.c.ctx);
  assert.deepEqual(p.h.f.entries.filter((e) => e.type !== ARMS_TYPE),
    [{ type: FORCE_TYPE, data: { model: SONNET, scope: "session", source: "command" } }],
    "pi-task-router: a plain /force writes no REVIEWER_TYPE entry");
  const plain = forceLines(p.h)[0];
  assert.ok(!("target" in plain) && !("member" in plain), "pi-task-router: a force for spawns carries neither target nor member");
  assert.equal(await show(p.h, p.c), `task-router: force ${SONNET} (command)`, "pi-task-router: with no override, /force shows only the force");
  // A session-scoped override is named without a countdown.
  const q = start();
  await force(q.h, "reviewer haiku", q.c.ctx);
  assert.deepEqual(q.c.notes, [["task-router: force reviewer haiku for the session", "info"]],
    "pi-task-router: a session override says the session");
  assert.equal(await show(q.h, q.c), "task-router: no force; routing decides; force reviewer haiku stays (`/force reviewer off` clears it)",
    "pi-task-router: a session override is shown without a count");
});

test("/force reviewer refuses an unknown or blank member and keeps the previous one", async () => {
  const msg = "pi-task-router: /force reviewer accepts member names only";
  const members = enabled(defaults().models).map((m) => m.name).join(", ");
  const { h, c } = start();
  const lines = () => forceLines(h).map((l) => [l.action, l.source, l.target, l.member, l.reason]);
  const reviewerEntries = () => h.f.entries.filter((e) => e.type === REVIEWER_TYPE);
  const haiku = { type: REVIEWER_TYPE, data: { member: "haiku", scope: "session", source: "command" } };

  await force(h, "reviewer haiku", c.ctx);
  assert.deepEqual(reviewerEntries(), [haiku], "pi-task-router: an enabled member name is the override");

  for (const bad of ["anthropic/claude-haiku-5-5", "qwen-cloud", "nosuch", "haiku/extra"]) {
    const before = c.notes.length, entries = reviewerEntries().length;
    await force(h, `reviewer ${bad}`, c.ctx);
    assert.deepEqual(c.notes.slice(before), [[`task-router: /force reviewer: unknown member ${bad}; members: ${members}`, "error"]], msg);
    assert.deepEqual(lines().at(-1), ["rejected", "command", "reviewer", bad, "unknown-model"], msg);
    assert.equal(reviewerEntries().length, entries, msg); // nothing stored
    assert.equal(await show(h, c), `task-router: no force; routing decides; force reviewer haiku stays (\`/force reviewer off\` clears it)`, msg);
  }
  // A force for spawns still takes a provider/id: the two records resolve their reference differently.
  await force(h, "other/model", c.ctx);
  assert.deepEqual(lines().at(-1), ["set", "command", undefined, undefined, undefined], "pi-task-router: /force keeps its provider/id reference");
  assert.equal(await show(h, c), `task-router: force other/model (command); force reviewer haiku stays (\`/force reviewer off\` clears it)`, msg);
});

test("rebuild: a second install restores the reviewer override; a member blank by then is a problem, inactive", async () => {
  const msg = "pi-task-router: a restored reviewer override needs an enabled member";
  const stays = "force reviewer sonnet xhigh (3 left) stays (`/force reviewer off` clears it)";
  const OPUS2 = "anthropic/claude-opus-5-5";
  const { h, c } = start();
  await force(h, "reviewer sonnet xhigh next:3", c.ctx);
  await force(h, "opus", c.ctx);
  const g = harness();
  g.f.entries.push(...h.f.entries);
  const d = ctxOf(g);
  g.f.fire("session_start", {}, d.ctx);
  assert.equal(await show(g, d), `task-router: force ${OPUS2} (command); ${stays}`, msg);
  assert.deepEqual(d.status, [["task-router", `force ${OPUS2}`]], msg); // the override is not in the status line
  await force(g, "reviewer off", d.ctx);
  assert.deepEqual(g.f.entries.filter((e) => e.type === REVIEWER_TYPE).at(-1), { type: REVIEWER_TYPE, data: { cleared: true } }, msg);
  const k = harness(); // the cleared entry restores as no override, and the force for spawns with it
  k.f.entries.push(...g.f.entries);
  const e = ctxOf(k);
  k.f.fire("session_start", {}, e.ctx);
  assert.equal(await show(k, e), `task-router: force ${OPUS2} (command)`, msg);

  // A member blank by then cannot carry a review: the settings name it, and the override stays inactive.
  const src = start();
  await force(src.h, "reviewer haiku next", src.c.ctx);
  const b = harness({ settings: { models: { haiku: { ...defaults().models.haiku, model: "" } } } });
  b.f.entries.push(...src.h.f.entries);
  const x = ctxOf(b);
  b.f.fire("session_start", {}, x.ctx);
  assert.deepEqual(x.notes, [["task-router settings: force reviewer: unknown member haiku; the reviewer override is inactive", "warning"]], msg);
  assert.equal(await show(b, x), "task-router: no force; routing decides", msg);
  assert.deepEqual(b.f.entries.filter((e) => e.type === REVIEWER_TYPE),
    [{ type: REVIEWER_TYPE, data: { member: "haiku", scope: "next", remaining: 1, source: "command" } }],
    "pi-task-router: an inactive override is left on the branch, not rewritten");
});

// Q5: the reviewer override's countdown is *stored*, not only counted. A use appends the entry it consumed (as the spawn force's
// `used` stores its next one), so a restart rebuilds what is left of it instead of the record it already spent.
test("reviewerUsed: a spent use is stored on the branch, so a restart rebuilds what is left", async () => {
  const msg = "pi-task-router: the reviewer override's countdown is stored, not only counted";
  /** A second install over the first one's entries: the branch a restart would read. */
  const restarted = (entries: { type: string; data: unknown }[]) => {
    const problems: string[] = [];
    const g = installForce(fakePi().pi, { settings: defaults(), log, onChange: () => {} });
    g.start({ sessionManager: { getBranch: () => entries.map((e) => ({ type: "custom", customType: e.type, data: e.data })) } }, problems);
    return { reviewer: g.port.reviewer?.(), problems };
  };
  const lines: [string, string | undefined][] = [];
  const log = { force: (i: { action: string; target?: string }) => void lines.push([i.action, i.target]) };
  const install = (args: string) => {
    const pi = fakePi();
    const f = installForce(pi.pi, { settings: defaults(), log, onChange: () => {} });
    lines.length = 0;
    void pi.commands.get("force")!.handler(args, { ui: { notify: () => {} } });
    return { f, entries: pi.entries };
  };

  // next:2, one review: the entry on the branch counts down, and a restart shows the review it has left
  const two = install("reviewer haiku next:2");
  assert.deepEqual(two.f.port.reviewer?.(), { member: "haiku", source: "command", remaining: 2 }, msg);
  two.f.port.reviewerUsed?.(two.f.port.reviewer?.()!);
  assert.deepEqual(two.entries.at(-1), { type: REVIEWER_TYPE, data: { member: "haiku", scope: "next", remaining: 1, source: "command" } }, msg);
  assert.deepEqual(restarted(two.entries), { reviewer: { member: "haiku", source: "command", remaining: 1 }, problems: [] }, msg);
  assert.deepEqual(lines, [["set", "reviewer"], ["used", "reviewer"]], `${msg}: nothing expires yet`);

  // next:1, one review: the entry is cleared on the branch, and a restart has no override to bring back
  const one = install("reviewer haiku next");
  one.f.port.reviewerUsed?.(one.f.port.reviewer?.()!);
  assert.deepEqual(one.entries.at(-1), { type: REVIEWER_TYPE, data: { cleared: true } }, msg);
  assert.deepEqual(restarted(one.entries), { reviewer: undefined, problems: [] }, `${msg}: the spent override does not come back`);
  assert.deepEqual(lines, [["set", "reviewer"], ["used", "reviewer"], ["expired", "reviewer"]], msg);
  assert.equal(one.f.port.reviewer?.(), undefined, msg);

  // negative: a session override has no countdown, so a use stores nothing and the override stays
  const ses = install("reviewer haiku");
  ses.f.port.reviewerUsed?.(ses.f.port.reviewer?.()!);
  assert.deepEqual(ses.entries, [{ type: REVIEWER_TYPE, data: { member: "haiku", scope: "session", source: "command" } }], `${msg}: a session override is not rewritten`);
  assert.deepEqual(ses.f.port.reviewer?.(), { member: "haiku", source: "command" }, msg);
  assert.deepEqual(lines, [["set", "reviewer"], ["used", "reviewer"]], msg);
});

// N5: the usage and the command description name the reviewer override, so `/force` alone leads to it.
test("the /force usage and its command description name the reviewer subcommand", async () => {
  const msg = "pi-task-router: /force usage names the reviewer subcommand";
  const { h, c } = start();
  assert.ok(USAGE.includes("/force reviewer <member> [effort] [next[:N] | session]"), msg);
  assert.ok(USAGE.includes("/force reviewer off"), msg);
  const description = h.f.commands.get("force")!.description!;
  assert.ok(description.includes("/force reviewer <member> [effort] [next[:N] | session]"), `${msg}: the description`);
  assert.ok(description.includes("/force reviewer off"), `${msg}: the description's off`);
  // negative: the reviewer's slot is a member, never a model, and the usage for spawns alone is no longer what is printed
  assert.ok(!USAGE.includes("/force reviewer <model>"), `${msg}: the slot is a member`);
  assert.notEqual(USAGE, "usage: /force <model> [effort] [next[:N] | session] | /force off | /force", msg);
  // a bare `reviewer` is a usage error: the text a user sees is the one that names the subcommand
  const before = c.notes.length;
  await force(h, "reviewer", c.ctx);
  assert.deepEqual(c.notes.slice(before), [[USAGE, "warning"]], msg);
});

// N7: the countdown is spent on the override the run pinned before its ladder, not on whatever is live when it charges: a
// review that runs while the user replaces the override does not spend the new one.
test("reviewerUsed: the run's pinned override counts down, not the one live by then", async () => {
  const msg = "pi-task-router: the spend uses the override the run pinned";
  const lines: [string, string | undefined, string | undefined][] = [];
  const log = { force: (i: { action: string; target?: string; member?: string }) => void lines.push([i.action, i.target, i.member]) };
  const pi = fakePi();
  const f = installForce(pi.pi, { settings: defaults(), log, onChange: () => {} });
  const set = (args: string): void => { void pi.commands.get("force")!.handler(args, { ui: { notify: () => {} } }); };
  lines.length = 0;
  set("reviewer haiku next:1");
  const pinned = f.port.reviewer?.(); // the run reads the override once, before its ladder
  assert.deepEqual(pinned, { member: "haiku", source: "command", remaining: 1 }, msg);
  set("reviewer sonnet next:1"); // … and the user replaces it while that run reviews
  f.port.reviewerUsed?.(pinned!);
  assert.deepEqual(lines, [["set", "reviewer", "haiku"], ["set", "reviewer", "sonnet"], ["used", "reviewer", "haiku"]],
    `${msg}: the line names the member that ran, nothing expires`);
  assert.deepEqual(pi.entries.filter((e) => e.type === REVIEWER_TYPE), [
    { type: REVIEWER_TYPE, data: { member: "haiku", scope: "next", remaining: 1, source: "command" } },
    { type: REVIEWER_TYPE, data: { member: "sonnet", scope: "next", remaining: 1, source: "command" } },
  ], `${msg}: the override that is gone keeps its countdown, the live one is untouched`);
  assert.deepEqual(f.port.reviewer?.(), { member: "sonnet", source: "command", remaining: 1 }, msg);
  // negative: with the override still live, the pinned one is the one spent — next:1 expires and clears
  const q = fakePi();
  const g = installForce(q.pi, { settings: defaults(), log, onChange: () => {} });
  lines.length = 0;
  void q.commands.get("force")!.handler("reviewer haiku next", { ui: { notify: () => {} } });
  g.port.reviewerUsed?.(g.port.reviewer?.()!);
  assert.deepEqual(lines.map((l) => [l[0], l[2]]), [["set", "haiku"], ["used", "haiku"], ["expired", "haiku"]], msg);
  assert.equal(g.port.reviewer?.(), undefined, msg);
});

test("routing off: /force says that no spawn is forced", async () => {
  const { h, c } = start({ routing: false });
  await force(h, "sonnet", c.ctx);
  assert.deepEqual(c.notes.at(-1), [`task-router: force ${SONNET} for the session; ${NOT_FORCED}; routing is off, so no spawn is forced`, "info"]);
  assert.equal(await show(h, c), `task-router: force ${SONNET} (command); routing is off, so no spawn is forced`);
});
