// qf (router 0.9.0): one slot pool per server (spec SP-1..SP-7). Members with the same `health` URL share one count of
// slots (the smallest `slots` among them); `memberState` and `ticketRoom` judge a member by its pool. P-ID: without a shared
// server, a stray or a forced ticket on a member's model, both give exactly 0.8.1's answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentInfo, Caller } from "../core/api.ts";
import type { Health } from "../core/health.ts";
import { createTickets } from "../core/local/overseer.ts";
import type { Ticket } from "../core/local/overseer.ts";
import { enabled } from "../core/members.ts";
import type { Named } from "../core/members.ts";
import { createPolicy, memberState, PENDING_MS, resolveLeg } from "../core/policy.ts";
import type { Child, ChildBase, PolicyDeps } from "../core/policy.ts";
import { parseSettings } from "../core/settings.ts";
import type { RouterSettings } from "../core/types.ts";

const raw = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
/** router-golden's EMPTY_SLOT (checks/router-golden/generate.ts), copied: importing the generator would run it. */
const EMPTY_SLOT = {
  models: {
    "qwen-local": { model: "local/qwen", health: "http://local.invalid:11545" },
    "qwen-cloud": { model: "" },
    haiku: { model: "api/haiku" },
    sonnet: { model: "api/sonnet" },
    opus: { model: "api/opus" },
  },
};
/** The owner's 0.8.1 settings (neutral host) and router-golden's three (L1). */
const SETTINGS: [string, RouterSettings][] = ([["owner", raw("owner-0.8.json")], ["defaults", {}], ["empty-slot", EMPTY_SLOT], ["today", raw("today-config.json")]] as [string, unknown][])
  .map(([n, r]) => [n, parseSettings(structuredClone(r)).settings]);

const NOW = 1_000_000;
const UP: Health = { up: true, busy: false };
const CALLER: Caller = { name: "main", sessionId: "s-main", model: "x/main", thinkingLevel: "high", cwd: "/" };
const hex = () => { let n = 0; return () => (n++).toString(16).padStart(32, "0"); };

/** A rig: routed children, at most one held ticket, an API listing exactly those (no strays) unless `extra` adds agents. */
type TicketState = "none" | "pending" | "running" | "forced";
type State = { counts: Record<string, number>; listed: "running" | "idle"; reserved: "past" | "future"; ticket: TicketState; ticketMember?: string;
  ticketModel?: string; extra?: Partial<AgentInfo>[] };
function rig(s: RouterSettings, st: State, over: Partial<PolicyDeps> = {}) {
  const children = new Map<string, Child>(), listed = new Map<string, string>(), agents: AgentInfo[] = [];
  const list = (name: string, state: string, model: string) => { listed.set(name, state); agents.push({ name, state, model } as AgentInfo); };
  for (const [member, n] of Object.entries(st.counts)) for (let i = 0; i < n; i++) {
    const name = `${member}#${i}`, model = s.models[member].model;
    children.set(name, { member, model, reservedUntil: st.reserved === "future" ? NOW + PENDING_MS : NOW - 1 } as Child);
    list(name, st.listed, model);
  }
  const tickets = createTickets(hex());
  if (st.ticket !== "none") {
    const tm = st.ticketMember!, forced = st.ticket === "forced", model = st.ticketModel ?? (forced ? "x/elsewhere" : s.models[tm].model);
    const t = { role: "merge", reviewId: "rv-1", member: tm, model, effort: "high", cwd: "/", childTools: [],
      ...(forced && { forced: { source: "command", routedModel: s.models[tm].model, routedEffort: "high" } }) } as Ticket;
    tickets.take(tickets.issue(t), "held-1", "s-main", st.ticket === "running" ? NOW - 2 * PENDING_MS : NOW);
    list("held-1", st.ticket === "running" ? "running" : "idle", model);
  }
  for (const a of st.extra ?? []) list(a.name!, a.state!, a.model!);
  const d = {
    settings: s, api: () => ({ list: () => agents }), children, tickets, blocks: new Map(), counter: { today: () => 0, bump() {} },
    probe: async () => UP, now: () => NOW, sleep: async () => {}, attempts: new Map(), skills: () => undefined, rng: () => 0, home: "/",
    fs: {}, ...over,
  } as unknown as PolicyDeps;
  return { d, listed, tickets, agents };
}
/** A ticket spawn of `member` through the policy (its `ticketRoom`): the refusal's text, or "ok". */
async function ticketSpawn(d: PolicyDeps, member: string, model = d.settings.models[member].model): Promise<string> {
  const id = d.tickets!.issue({ role: "merge", reviewId: "rv-2", member, model, effort: "high", cwd: "/", childTools: [] } as Ticket);
  const r = await createPolicy(d)({ name: "probe-1", systemPrompt: "", message: "", task: { ticket: id } }, CALLER);
  return "reject" in r ? r.reject : "ok";
}

// ---- 0.8.1 rule (policy.ts `load`, `memberState`, `ticketRoom` at d6cc0e5), copied as the P-ID reference ----
function load081(d: PolicyDeps, member: string, listed: Map<string, string>, now: number, except?: string): number {
  const routed = [...d.children].filter(([n, c]) => c.member === member && (listed.get(n) === "running" || c.reservedUntil > now)).length;
  const tickets = (d.tickets?.held() ?? []).filter(([n, t]) => n !== except && t.member === member && !t.forced &&
    (listed.get(n) === "running" || (t.takenAt ?? -Infinity) + PENDING_MS > now)).length;
  return routed + tickets;
}
function state081(d: PolicyDeps, m: Named, listed: Map<string, string>, now: number, h?: Health) {
  const blocked = (d.blocks.get(m.name) ?? 0) > now;
  const capped = m.dailyCap !== undefined && d.counter.today(m.name) >= m.dailyCap;
  const up = (m.health === undefined || h?.up === true) && !blocked && !capped;
  const running = load081(d, m.name, listed, now);
  return { name: m.name, cost: m.cost, up, free: up && (m.slots === undefined || running < m.slots) && !(h?.busy ?? false) };
}
function room081(d: PolicyDeps, member: string, name: string, listed: Map<string, string>): string {
  const m = d.settings.models[member];
  return m.slots !== undefined && load081(d, member, listed, NOW, name) >= m.slots ? `task-router: ${member} has no free slot (${m.slots})` : "ok";
}

/** Every distribution of 0..2 children over the members. */
function* counts(names: string[], i = 0, acc: Record<string, number> = {}): Generator<Record<string, number>> {
  if (i === names.length) { yield { ...acc }; return; }
  for (const n of [0, 1, 2]) yield* counts(names, i + 1, { ...acc, [names[i]]: n });
}
function* states(names: string[]): Generator<State> {
  for (const c of counts(names)) for (const listed of ["running", "idle"] as const) for (const reserved of ["past", "future"] as const) {
    yield { counts: c, listed, reserved, ticket: "none" };
    for (const ticket of ["pending", "running", "forced"] as const) for (const tm of names) yield { counts: c, listed, reserved, ticket, ticketMember: tm };
  }
}

test("P-ID: one member per server, no stray, no forced ticket on a member's model → memberState and ticketRoom as in 0.8.1", async () => {
  for (const [fx, s] of SETTINGS) {
    const ms = enabled(s.models), names = ms.map((m) => m.name);
    let n = 0;
    for (const st of states(names)) {
      const { d, listed, agents } = rig(s, st);
      for (const m of ms) {
        const h = m.health ? UP : undefined;
        assert.deepEqual(memberState(d, m, listed, NOW, h, agents), state081(d, m, listed, NOW, h), `${fx} ${m.name} ${JSON.stringify(st)}`);
      }
      for (const m of ms) {
        const r = rig(s, st);
        const want = room081(r.d, m.name, "probe-1", r.listed);
        assert.equal(await ticketSpawn(r.d, m.name), want, `${fx} ticket on ${m.name} ${JSON.stringify(st)}`);
      }
      n++;
    }
    assert.ok(n > 1000, `${fx}: ${n} states`);
  }
});

// ---- the pool (SP-2, SP-3, P-pool) ----
const H = "http://e.invalid:11545";
const FAST = { model: "local/fast", tier: "qwen", route: "local", abilities: { write: 0, read: 0 }, efforts: ["high", "xhigh"],
  contextWindow: 262144, cost: 0, order: 1, slots: 1, health: H };
/** The owner fixture plus a fast member; `fast` overrides its fields (another URL, no health), `models` adds more. */
const withFast = (fast: Record<string, unknown> = {}, models: Record<string, unknown> = {}): RouterSettings =>
  parseSettings({ ...raw("owner-0.8.json"), models: { ...raw("owner-0.8.json").models, "qwen-fast": { ...FAST, ...fast }, ...models } }).settings;
const stateOf = (s: RouterSettings, st: State, member: string) => {
  const { d, listed, agents } = rig(s, st);
  return memberState(d, { ...s.models[member], name: member }, listed, NOW, s.models[member].health ? UP : undefined, agents);
};
const ONE: Pick<State, "listed" | "reserved" | "ticket"> = { listed: "running", reserved: "past", ticket: "none" };

test("P-pool: deep and fast on one server (slots 1): a child on either makes both not free; another URL or no health → per member", () => {
  const s = withFast();
  assert.equal(stateOf(s, { ...ONE, counts: {} }, "qwen-local").free, true);
  assert.equal(stateOf(s, { ...ONE, counts: { "qwen-fast": 1 } }, "qwen-local").free, false, "a fast child holds the server");
  assert.equal(stateOf(s, { ...ONE, counts: { "qwen-local": 1 } }, "qwen-fast").free, false, "a deep child holds the server");
  assert.equal(stateOf(s, { ...ONE, listed: "idle", counts: { "qwen-fast": 1 } }, "qwen-local").free, true, "an idle, unreserved child holds none");
  assert.equal(stateOf(s, { ...ONE, listed: "idle", reserved: "future", counts: { "qwen-fast": 1 } }, "qwen-local").free, false, "a reservation holds it");
  const other = withFast({ health: "http://f.invalid:11545" });
  assert.equal(stateOf(other, { ...ONE, counts: { "qwen-fast": 1 } }, "qwen-local").free, true, "another server");
  const bare = withFast({ health: undefined }, { "qwen-cloud": { model: "cloud/q" } });
  assert.equal(stateOf(bare, { ...ONE, counts: { "qwen-fast": 1 } }, "qwen-cloud").free, true, "no health: the member alone");
  assert.equal(stateOf(bare, { ...ONE, counts: { "qwen-cloud": 2 } }, "qwen-fast").free, true);
  assert.equal(stateOf(bare, { ...ONE, counts: { "qwen-cloud": 2 } }, "qwen-cloud").free, false);
  const two = withFast({ slots: 2 }, { "qwen-local": { model: "local/deep", health: `${H}/`, slots: 2 } });
  assert.equal(stateOf(two, { ...ONE, counts: { "qwen-fast": 1 } }, "qwen-local").free, true, "slots 2: one of two taken");
  assert.equal(stateOf(two, { ...ONE, counts: { "qwen-fast": 1, "qwen-local": 1 } }, "qwen-fast").free, false, "both taken");
});

// ---- ticketRoom by pool (SP-3, SP-4) ----
test("ticket: a qwen review ticket on deep is refused while a fast child (or ticket) holds the shared server; free again when it ends", async () => {
  const s = withFast();
  assert.notEqual(await ticketSpawn(rig(s, { ...ONE, counts: { "qwen-fast": 1 } }).d, "qwen-local"), "ok");
  assert.notEqual(await ticketSpawn(rig(s, { ...ONE, counts: {}, ticket: "pending", ticketMember: "qwen-fast" }).d, "qwen-local"), "ok");
  assert.equal(await ticketSpawn(rig(s, { ...ONE, listed: "idle", counts: { "qwen-fast": 1 } }).d, "qwen-local"), "ok");
  assert.equal(await ticketSpawn(rig(withFast({ health: "http://f.invalid:11545" }), { ...ONE, counts: { "qwen-fast": 1 } }).d, "qwen-local"), "ok");
});

test("ticketRoom text: a shared pool names its capacity, the others in (cost, order, name) and the server; a singleton keeps 0.8.1's text", async () => {
  const s = withFast();
  assert.equal(await ticketSpawn(rig(s, { ...ONE, counts: { "qwen-fast": 1 } }).d, "qwen-local"),
    `task-router: qwen-local has no free slot (1, shared with qwen-fast on ${H})`);
  const three = withFast({}, { "qwen-mid": { ...FAST, model: "local/mid", order: 2, slots: 3, health: `${H}/` } });
  assert.equal(await ticketSpawn(rig(three, { ...ONE, counts: { "qwen-local": 1 } }).d, "qwen-mid"),
    `task-router: qwen-mid has no free slot (1, shared with qwen-local, qwen-fast on ${H})`);
  const owner = parseSettings(raw("owner-0.8.json")).settings;
  assert.equal(await ticketSpawn(rig(owner, { ...ONE, counts: { "qwen-local": 1 } }).d, "qwen-local"), "task-router: qwen-local has no free slot (1)");
});

// ---- strays (SP-3, H1 b): agents listed `running` that the router neither routed nor ticketed (restored after /reload,
// unrouted), on a pool member's model; the main session is listed by the actor too and never counts ----
test("stray: a running agent unknown to the router on a pool model holds the server; idle, cloud, main or known ones do not", () => {
  const s = withFast(), owner = parseSettings(raw("owner-0.8.json")).settings;
  const r1 = (state: string, model = "local/deep", name = "r1") => ({ ...ONE, counts: {}, extra: [{ name, state, model } as Partial<AgentInfo>] });
  assert.equal(stateOf(s, r1("running"), "qwen-fast").free, false, "a restored deep child holds the shared server");
  assert.equal(stateOf(owner, r1("running"), "qwen-local").free, false, "a singleton pool with slots counts it too");
  assert.equal(stateOf(s, r1("idle"), "qwen-fast").free, true, "an idle stray holds nothing");
  assert.equal(stateOf(s, r1("paused"), "qwen-local").free, true, "a paused stray holds nothing");
  assert.equal(stateOf(s, r1("running", "anthropic/claude-sonnet-5-5"), "qwen-local").free, true, "a stray on a cloud model");
  assert.equal(stateOf(owner, r1("running", "local/deep", "main"), "qwen-local").free, true, "the main session is no stray");
  const two = withFast({ slots: 2 }, { "qwen-local": { model: "local/deep", health: H, slots: 2 } });
  assert.equal(stateOf(two, { ...ONE, counts: { "qwen-local": 1 } }, "qwen-fast").free, true, "a known child counts once");
  assert.equal(stateOf(two, { ...ONE, counts: {}, ticket: "running", ticketMember: "qwen-local" }, "qwen-fast").free, true, "a held ticket counts once");
  assert.equal(stateOf(two, { ...r1("running"), counts: { "qwen-fast": 1 } }, "qwen-local").free, false, "a child and a stray fill two slots");
});

test("stray: a ticket spawn on the server is refused while a stray runs there", async () => {
  const s = withFast();
  const st = { ...ONE, counts: {}, extra: [{ name: "r1", state: "running", model: "local/fast" } as Partial<AgentInfo>] };
  assert.equal(await ticketSpawn(rig(s, st).d, "qwen-local"), `task-router: qwen-local has no free slot (1, shared with qwen-fast on ${H})`);
});

// ---- forced tickets (SP-3, SP-6, H1 c): a forced ticket holds the pool of its model; its own admission is unchanged ----
const forcedTicket = (st: Pick<State, "listed" | "reserved">, member: string, model: string): State =>
  ({ ...st, counts: {}, ticket: "forced", ticketMember: member, ticketModel: model });
test("forced ticket: a ticket forced onto a pool member's model holds the server; onto a non-member model nothing; its own spawn is admitted", async () => {
  const s = withFast(), owner = parseSettings(raw("owner-0.8.json")).settings;
  assert.equal(stateOf(s, forcedTicket(ONE, "sonnet", "local/fast"), "qwen-local").free, false, "forced onto fast: deep is not free");
  assert.equal(stateOf(s, forcedTicket(ONE, "sonnet", "local/fast"), "qwen-fast").free, false);
  assert.equal(stateOf(owner, forcedTicket(ONE, "sonnet", "local/deep"), "qwen-local").free, false, "a singleton pool too");
  assert.equal(stateOf(s, forcedTicket(ONE, "qwen-local", "x/elsewhere"), "qwen-local").free, true, "forced off its member: holds nothing");
  assert.equal(stateOf(s, forcedTicket(ONE, "sonnet", "anthropic/claude-sonnet-5-5"), "qwen-local").free, true);
  // its own spawn: admitted at once (a force is the owner's intent), even while the server is full
  const { d } = rig(s, { ...ONE, counts: { "qwen-local": 1 } });
  const id = d.tickets!.issue({ role: "fixer", reviewId: "rv-3", member: "sonnet", model: "local/fast", effort: "high", cwd: "/", childTools: [],
    forced: { source: "command", routedModel: "anthropic/claude-sonnet-5-5", routedEffort: "high" } } as Ticket);
  const r = await createPolicy(d)({ name: "fixer-1", systemPrompt: "", message: "", task: { ticket: id } }, CALLER);
  assert.ok(!("reject" in r), JSON.stringify(r));
  assert.equal((r as { model: string }).model, "local/fast");
});

// ---- pools from the base table (SP-2, L11): E0's cloud view blanks the local members, which must not split their server ----
test("cloud view: in an E0 cloud-only session a /force onto fast waits while a deep review ticket runs, and fails after queueMaxSec", async () => {
  const s = withFast();
  const spawnForced = async (ticket: boolean) => {
    let t = NOW;
    const st: State = ticket ? { ...ONE, listed: "running", counts: {}, ticket: "running", ticketMember: "qwen-local" } : { ...ONE, counts: {} };
    const { d } = rig(s, st, {
      cloudOnly: () => true, now: () => t, sleep: async (ms: number) => { t += ms; },
      force: { active: () => ({ model: "local/fast", thinkingLevel: "high", source: "command" }), used() {} },
      fs: { exists: (p: string) => p.startsWith("/work/src/"), size: () => 1000, isDir: (p: string) => p === "/work" || p.startsWith("/work/src") },
      shadow: new Map(), attempts: new Map(),
    } as Partial<PolicyDeps>);
    const task = { kind: "implement", files: ["src/a.ts"], check: "npm test", acceptance: ["tests pass"],
      t0: { bounded: true, specified: true, verifiable: true, lowRisk: true, small: true, linear: true }, t2: [] };
    const r = await createPolicy(d)({ name: "c1", systemPrompt: "", message: "", task }, { ...CALLER, cwd: "/work" });
    return { r, waited: t - NOW };
  };
  const free = await spawnForced(false);
  assert.equal((free.r as { model?: string }).model, "local/fast", JSON.stringify(free.r));
  assert.equal(free.waited, 0);
  const held = await spawnForced(true);
  assert.ok("reject" in held.r && /no free slot after 30 s/.test(held.r.reject), JSON.stringify(held.r));
  assert.ok(held.waited >= 30_000, `waited ${held.waited} ms`);
});

// rv-qf-t9 L1: a one-member pool in E0's cloud view is drawn from the base table too: its blanked member keeps its model there,
// so strays and forced tickets on that model still hold the server.
test("cloud view: a review ticket on a blanked one-member pool is refused while a stray or a forced ticket runs on its model", async () => {
  const owner = parseSettings(raw("owner-0.8.json")).settings, cloudOnly = () => true;
  const stray = { ...ONE, counts: {}, extra: [{ name: "r1", state: "running", model: "local/deep" } as Partial<AgentInfo>] };
  assert.equal(await ticketSpawn(rig(owner, stray, { cloudOnly }).d, "qwen-local", "local/deep"), "task-router: qwen-local has no free slot (1)");
  assert.equal(await ticketSpawn(rig(owner, forcedTicket(ONE, "sonnet", "local/deep"), { cloudOnly }).d, "qwen-local", "local/deep"),
    "task-router: qwen-local has no free slot (1)");
  assert.equal(await ticketSpawn(rig(owner, { ...ONE, counts: {} }, { cloudOnly }).d, "qwen-local", "local/deep"), "ok");
});

// rv-qf-t9 L3: one listing per synchronous step: the selection and a ticket's room read `api.list()` once and count from that
// snapshot (states, models, strays), never once more per candidate.
test("one listing: resolveLeg and ticketRoom read api.list() once per step, whatever the number of candidates", async () => {
  const s = withFast();
  const counted = (d: PolicyDeps) => {
    const api = d.api()!, n = { calls: 0 };
    return { n, d: { ...d, api: () => ({ ...api, list: () => { n.calls++; return api.list(); } }) } as PolicyDeps };
  };
  const sel = counted(rig(s, { ...ONE, counts: { haiku: 1 } }).d);
  const cands = enabled(s.models).filter((m) => m.abilities.write >= 0);
  assert.ok(cands.length >= 4);
  const r = await resolveLeg(sel.d, { name: "x", cands, planned: cands[0], step: 0, pinned: false, failover: [], entry: { parent: "p", parentSession: "s" } as ChildBase });
  assert.ok(r.ok);
  assert.equal(sel.n.calls, 1, "the selection's step");
  const room = counted(rig(s, { ...ONE, counts: { "qwen-fast": 1 } }).d);
  assert.notEqual(await ticketSpawn(room.d, "qwen-local"), "ok");
  assert.equal(room.n.calls, 1, "the ticket's room");
});

// rv-qf-t9 L2: a listed `running` agent counts where it runs now, by its listed model, known or not: a child moved by
// `set_subagent_model` holds its new server's slot and no longer its old member's. While its reservation (or a ticket's pending
// time) runs, its record counts too: a spawning child is listed on no model yet, a router move retunes after its reservation.
test("moved: a known child counts by its listed model (its new server, once), its record only while reserved", () => {
  const s = withFast({}, { sonnet: { slots: 1 } }), two = withFast({ slots: 2 }, { "qwen-local": { model: "local/deep", health: H, slots: 2 } });
  const at = (set: RouterSettings, st: State, retuned: Record<string, string>, member: string) => {
    const { d, listed, agents } = rig(set, st);
    for (const a of agents) if (retuned[a.name]) a.model = retuned[a.name];
    return memberState(d, { ...set.models[member], name: member }, listed, NOW, set.models[member].health ? UP : undefined, agents).free;
  };
  const onSonnet = { ...ONE, counts: { sonnet: 1 } };
  assert.equal(at(s, onSonnet, { "sonnet#0": "local/fast" }, "qwen-local"), false, "moved onto fast: holds the server");
  assert.equal(at(s, onSonnet, { "sonnet#0": "local/fast" }, "sonnet"), true, "and no longer its old member's slot");
  assert.equal(at(s, onSonnet, {}, "sonnet"), false, "not moved: its member's slot");
  assert.equal(at(s, onSonnet, { "sonnet#0": "x/elsewhere" }, "sonnet"), false, "listed on no member's model: its record counts");
  assert.equal(at(s, { ...onSonnet, listed: "idle" }, { "sonnet#0": "local/fast" }, "qwen-local"), true, "idle: nothing");
  assert.equal(at(two, { ...ONE, counts: { "qwen-local": 1 } }, { "qwen-local#0": "local/fast" }, "qwen-fast"), true, "within its pool: once");
  assert.equal(at(two, { ...ONE, counts: { "qwen-local": 1, "qwen-fast": 1 } }, { "qwen-local#0": "local/fast" }, "qwen-fast"), false);
  // reserved: a spawning child (listed on no model yet) and a router move in flight (retuned after) hold their record's slot
  const owner = parseSettings(raw("owner-0.8.json")).settings;
  assert.equal(at(owner, { ...ONE, reserved: "future", counts: { "qwen-local": 1 } }, { "qwen-local#0": "(spawning)" }, "qwen-local"), false);
  const inFlight = { ...ONE, reserved: "future" as const, counts: { "qwen-fast": 1 } };
  assert.equal(at(s, inFlight, { "qwen-fast#0": "anthropic/claude-sonnet-5-5" }, "qwen-local"), false, "the move's target");
  assert.equal(at(s, inFlight, { "qwen-fast#0": "anthropic/claude-sonnet-5-5" }, "sonnet"), false, "where it still runs");
  // a ticket child retuned onto the server holds it too
  const ticket = { ...ONE, counts: {}, ticket: "running" as const, ticketMember: "sonnet" };
  assert.equal(at(s, ticket, { "held-1": "local/deep" }, "qwen-fast"), false);
  assert.equal(at(s, ticket, { "held-1": "local/deep" }, "sonnet"), true);
});
