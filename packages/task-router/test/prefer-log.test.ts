// qf (router 0.9.0) MP-6: a routed spawn line names the kind's preferred member (`preferred`, a string) iff the plan's preference
// applied (MP-5): the worker leg's candidates hold it and no model was chosen. No ticket, forced or explicit spawn line carries it,
// and a forced spawn drops the MP-5 reason too (M5). The settings are not logged, so the name makes the line self-describing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accepted, card, harness } from "./harness.ts";
import { OWNER_FAST, REASON } from "./fast.ts";

type Line = Record<string, any>;
const KNOWN = ["anthropic/claude-haiku-5-5", "anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5", "local/deep", "local/fast"];
/** A cloud-first main session over `settings` (a model registry for `/force`). */
function setup(settings: object = OWNER_FAST) {
  const h = harness({ settings: settings as never });
  const ctx = {
    hasUI: true, ui: { notify: () => undefined, setStatus: () => undefined },
    modelRegistry: { find: (p: string, id: string) => (KNOWN.includes(`${p}/${id}`) ? { provider: p, id } : undefined), getAvailable: () => [] },
    sessionManager: { getSessionId: () => "s-main", getBranch: () => h.f.entries.map((e) => ({ type: "custom", customType: e.type, data: e.data })) },
  };
  h.f.fire("session_start", {}, ctx);
  return { h, force: async (args: string) => { await h.f.commands.get("force")!.handler(args, ctx); } };
}
/** Spawn `task` as `name` (with `extra` arguments), then the actor's spawn event: the answer and the spawn line. */
async function spawn(h: ReturnType<typeof harness>, name: string, task: object, extra: Record<string, unknown> = {}) {
  const r = accepted(await h.a.spawn({ name, task, ...extra })) as { model: string };
  h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
  h.clock.t += 61_000; // the slot's reservation ends; nothing is listed
  return { r, line: h.lines().find((l: Line) => l.event === "spawn" && l.taskId === name)! as Line };
}
const mechanical = (t0: object = {}) => card({ kind: "mechanical", t0: { ...card().t0, ...t0 } });
const memberReasons = (l: Line) => (l.reasons as string[]).filter((r) => r.startsWith("member: "));

test("MP-6: the spawn line carries preferred: \"qwen-fast\" when the preference applied (clean and draft)", async () => {
  const { h } = setup();
  const clean = await spawn(h, "m1", mechanical());
  assert.equal(clean.r.model, "local/fast");
  assert.deepEqual([clean.line.preferred, clean.line.workerMember], ["qwen-fast", "qwen-fast"]);
  assert.ok(clean.line.reasons.includes(REASON), JSON.stringify(clean.line.reasons));
  const draft = await spawn(h, "m2", mechanical({ small: false }));
  assert.deepEqual([draft.line.draft, draft.line.preferred], [true, "qwen-fast"]);
});

test("MP-6: no preferred without a preference, when the worker leg lacks it, on a ticket, forced or explicit spawn", async () => {
  // no preference: 0.8.1's line
  const none = setup({ ...OWNER_FAST, profiles: {} });
  const plain = await spawn(none.h, "n1", mechanical());
  assert.equal(plain.line.preferred, undefined);
  assert.deepEqual(memberReasons(plain.line), []);
  const { h, force } = setup();
  // P ∉ cands: two t0 misses lift the card to level 1, where fast is no candidate
  const up = await spawn(h, "u1", mechanical({ small: false, linear: false }));
  assert.equal(up.line.preferred, undefined);
  assert.deepEqual(memberReasons(up.line), []);
  // another kind
  const impl = await spawn(h, "i1", card());
  assert.equal(impl.line.preferred, undefined);
  // an explicit model: the caller chose (M5)
  const expl = await spawn(h, "x1", mechanical(), { model: "local/deep" });
  assert.equal(expl.r.model, "local/deep");
  assert.equal(expl.line.preferred, undefined);
  assert.deepEqual(memberReasons(expl.line), []);
  // a ticket spawn: the router's own child
  const id = h.router.tickets.issue({ role: "merge", reviewId: "rv-1", member: "qwen-fast", model: "local/fast", effort: "xhigh", cwd: "/work", childTools: [] });
  const ticket = await spawn(h, "ovs-1", { ticket: id });
  assert.equal(ticket.line.preferred, undefined);
  // a forced spawn: routed for the counterfactual, but the force chose (M5): neither the field nor the reason
  await force("sonnet");
  const forced = await spawn(h, "f1", mechanical());
  assert.deepEqual([forced.r.model, forced.line.forced, forced.line.routedModel], ["anthropic/claude-sonnet-5-5", true, "local/fast"]);
  assert.equal(forced.line.preferred, undefined);
  assert.deepEqual(memberReasons(forced.line), []);
});
