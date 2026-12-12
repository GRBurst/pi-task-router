// `/force`'s picker (spec §5, §6, §7): the models are the registry of the last session_start, the grammar is §6's `off` or
// `<model> [effort] [next[:N] | session]`, and a whole argument prefix is rebuilt into `value` while `label` stays one token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EFFORTS } from "../core/members.ts";
import { harness } from "./harness.ts";

const SONNET = "anthropic/claude-sonnet-5-5", HAIKU = "anthropic/claude-haiku-5-5";
/** A ctx of the shape the shell's session_start reads: the registry of `models`, no branch, a notify spy. */
const ctxOf = (models: unknown) => ({ hasUI: true, modelRegistry: { find: () => undefined, getAvailable: () => models },
  ui: { notify: () => {} }, sessionManager: { getBranch: () => [] } });
/** What pi's picker consumes (spec §2.2). */
type Item = { value: string; label: string; description?: string };
/** fake-pi's `Command` type predates the hook, and the fake sits outside this package's contract, so the test reads the
 *  hook through its own accessor rather than widening the shared fake. */
const picker = (c: unknown) =>
  (c as { getArgumentCompletions?: (prefix: string) => Item[] | null } | undefined)?.getArgumentCompletions;

/** The registered `/force` completer, after a session_start that saw `models` (a string skips the start: §5 before it). */
function completer(models: unknown, started = true) {
  const h = harness();
  const c = h.f.commands.get("force");
  assert.ok(picker(c), "pi-task-router: /force is registered with a completer");
  if (started) h.f.fire("session_start", {}, ctxOf(models));
  return (prefix: string) => picker(c)!(prefix);
}
/** The inserted values of a result, `null` kept as `null` (§4.5). */
const values = (items: { value: string }[] | null) => items?.map((i) => i.value) ?? null;
/** Behind a committed model: the optional effort slot and, since it may be skipped, the optional tail (§4.4). */
const behind = (head: string) => [...EFFORTS, "next", "session"].map((s) => `${head} ${s}`);
const started = completer([SONNET, HAIKU]);

test("§5: the picker offers the session_start registry, and only `off` before one", () => {
  assert.deepEqual(values(started("")), ["off", SONNET, HAIKU],
    "pi-task-router: §4.4 offers the one non-optional slot of the sequence, after the `off` literal");
  assert.deepEqual(values(completer([], false)("")), ["off"],
    "pi-task-router: §5 before session_start the model list is empty, so nothing but `off` completes");
  assert.deepEqual(values(completer(undefined)("")), ["off"],
    "pi-task-router: a host without getAvailable lists no model and stays loadable");
});

test("§7.2: matching is case-insensitive and `contains`, so a fragment finds the model", () => {
  assert.deepEqual(values(started("SONNET")), [SONNET]);
  assert.deepEqual(values(started("haiku")), [HAIKU]);
  assert.equal(started("nosuchmodel"), null, "pi-task-router: an unknown partial is null, never an empty list");
});

test("§2.3 1 and §7.4: a whole prefix goes into the value, and the label stays the one option", () => {
  const items = started(`${SONNET} `) ?? [];
  assert.deepEqual(items.map((i) => i.value), behind(SONNET),
    "pi-task-router: pi replaces the whole argument prefix, so the committed model must be part of the value");
  assert.deepEqual(items.map((i) => i.label), [...EFFORTS, "next", "session"],
    "pi-task-router: the label is the option, not the line");
  assert.equal(items[0].description, undefined, "pi-task-router: only the options that name one carry a description");
});

test("§7.5: a trailing space moves the picker from the model slot to the effort slot", () => {
  assert.deepEqual(values(started(SONNET)), [SONNET]);
  assert.deepEqual(values(started(`${SONNET} `)), behind(SONNET));
  assert.deepEqual(values(started(`${SONNET} xh`)), [`${SONNET} xhigh`]);
});

test("§7.6 and §7.7: an optional slot is skipped, and a prefix that leaves nothing is null", () => {
  assert.deepEqual(started("sonnet s"), [{ value: "sonnet session", label: "session" }],
    "pi-task-router: no effort starts with s, so only the tail's session is offered");
  // Review F2: this is the *model* slot doing the work. It accepts any token but `off`, so `next:3` fills it and the two
  // optional slots behind it are reachable. The tail's own accepts cannot change a result: the tail is the last step, so
  // by the time it sees a committed token nothing is left to offer.
  assert.deepEqual(values(started("next:3 ")), behind("next:3"),
    "pi-task-router: any token but `off` fills the model slot, so the effort and the tail behind it are both reachable");
  for (const p of ["off ", `${SONNET} high session `, "zzz high session "]) {
    assert.equal(started(p), null, `pi-task-router: "${p}" leaves no slot to fill`);
  }
});

test("§4.2: a registry entry missing its provider or id is dropped, not offered as undefined/undefined", () => {
  assert.deepEqual(values(completer([{ provider: "anthropic", id: SONNET.split("/")[1] }, { provider: "" , id: "x" }, { id: "x" }, null, ""])("")),
    ["off", SONNET]);
});

// Review F3, recorded as intended rather than fixed: §2.3 1 makes the value the whole committed prefix plus the option,
// so a token typed in the wrong case survives into the value even though parseForce's isEffort is case-sensitive. The
// picker cannot rewrite what the user typed; the handler answers such a line with its usage.
test("§2.3 1: the picker keeps a committed token exactly as it was typed", () => {
  const v = values(started("sonnet HIGH ")) ?? [];
  assert.ok(v.some((x) => x.startsWith("sonnet HIGH ")),
    "pi-task-router: the committed token stays in the value, so the offered line is the user's own text plus the option");
});

// Review F1: the error message names the first AVAILABLE models, the picker must offer all of them.
test("§5: the picker offers every registry entry past the tenth, which the usage message still caps", () => {
  const many = Array.from({ length: 13 }, (_, i) => `p/model-${i}`);
  const f = completer(many);
  assert.deepEqual(values(f("model-11")), ["p/model-11"],
    "pi-task-router: entry 12 is past AVAILABLE = 10, so a capped snapshot would offer nothing here");
  assert.equal(values(f(""))?.length, 1 + many.length,
    "pi-task-router: `off` plus all thirteen models, not ten");
});

// Spec §7.8: a dynamic provider that throws degrades to no options, it does not break the command or the picker.
test("§7.8: a registry that throws leaves the picker with `off` only", () => {
  const h = harness();
  const c = h.f.commands.get("force");
  h.f.fire("session_start", {}, { hasUI: true, modelRegistry: { find: () => undefined, getAvailable: () => { throw new Error("no registry"); } },
    ui: { notify: () => {} }, sessionManager: { getBranch: () => [] } });
  const f = (prefix: string) => picker(c)!(prefix);
  assert.deepEqual(values(f("")), ["off"], "pi-task-router: a throwing getAvailable lists no model and stays loadable");
  assert.equal(f("sonnet"), null, "pi-task-router: with no model the partial matches nothing, so null rather than an empty list");
});
