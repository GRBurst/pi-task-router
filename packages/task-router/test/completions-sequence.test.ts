// §3 and §4.4: the `sequence` node — steps walked over the committed tokens, optional ones backtracked over — and
// `accepts`, which replaces §4.4's default token acceptance on a `literal` or an `enum`. The §6 `/force` grammar,
// built here over a fixture model list and the repo's real EFFORTS, is the end-to-end case (§7.4, §7.5, §7.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createArgumentCompleter } from "../core/completions.ts";
import { EFFORTS } from "../core/members.ts";

const MODELS = ["anthropic/claude-sonnet-5-5", "anthropic/claude-haiku-5-5"];
/** §6: `off`, or a model (`contains`, its `accepts` left to the caller) with an optional effort and an optional
 *  `next`/`session` tail. Without `accepts` the model slot keeps §4.4's default, so a test can compare the two. */
const force = (modelAccepts?: (token: string) => boolean) => createArgumentCompleter({
  kind: "oneOf", branches: [
    { kind: "literal", value: "off" },
    { kind: "sequence", steps: [
      { node: { kind: "enum", values: MODELS, matchMode: "contains", ...(modelAccepts !== undefined ? { accepts: modelAccepts } : {}) } },
      { node: { kind: "enum", values: EFFORTS }, optional: true },
      { node: { kind: "oneOf", branches: [{ kind: "literal", value: "next", accepts: (t: string) => /^next(:\d+)?$/i.test(t) }, { kind: "literal", value: "session" }] }, optional: true },
    ] },
  ],
});
const f = force(() => true);
/** §4.4: behind the model the optional effort is offered, and so is the slot behind it (the effort may be skipped). */
const SLOTS = [...EFFORTS, "next", "session"];
const after = (head: string) => SLOTS.map((s) => `${head} ${s}`);
/** The inserted values of a result, `null` kept as `null` (§4.5). */
const values = (items: { value: string }[] | null): string[] | null => items?.map((i) => i.value) ?? null;

test("§7.4: an option behind a committed token carries the tokens in its value and stays concise in its label", () => {
  const items = f("anthropic/claude-sonnet-5-5 ") ?? [];
  assert.deepEqual(items.map((i) => i.value), after("anthropic/claude-sonnet-5-5"),
    "pi-task-router: the value keeps the committed model in front of the effort");
  assert.deepEqual(items.map((i) => i.label), SLOTS,
    "pi-task-router: the label is the one option, not the whole line");
});

test("§7.5: a trailing space moves the cursor from the model slot to the effort slot", () => {
  assert.deepEqual(values(f("anthropic/claude-sonnet-5-5")), ["anthropic/claude-sonnet-5-5"],
    "pi-task-router: without the space the model slot is still the one at hand");
  assert.deepEqual(values(f("anthropic/claude-sonnet-5-5 ")), after("anthropic/claude-sonnet-5-5"));
});

test("§7.6: the optional effort slot is skipped, so a partial tail reaches the slot behind it", () => {
  assert.deepEqual(f("sonnet s"), [{ value: "sonnet session", label: "session" }],
    "pi-task-router: no effort starts with s, so only the tail's session is offered");
});

test("§6: an empty prefix offers off and the models, the one non-optional slot", () => {
  assert.deepEqual(values(f("")), ["off", ...MODELS],
    "pi-task-router: the model slot is required, so the optional slots behind it are not reachable from an empty prefix");
});

test("§6: off is a leaf, and a committed prefix that exhausts the grammar offers nothing", () => {
  assert.deepEqual(f("off"), [{ value: "off", label: "off" }]);
  for (const p of ["off zzz", "off session ", "anthropic/claude-sonnet-5-5 high session ", "zzz"]) {
    assert.equal(f(p), null, `pi-task-router: "${p}" leaves no slot to fill, so null rather than an empty list`);
  }
});

test("§4.4: accepts replaces the default, so a token no option holds still fills the slot", () => {
  assert.deepEqual(values(f("zzz ")), after("zzz"));
  assert.deepEqual(values(force()("anthropic/claude-haiku-5-5 ")), after("anthropic/claude-haiku-5-5"),
    "pi-task-router: the default accepts a token equal to a resolved option");
  assert.equal(force()("zzz "), null, "pi-task-router: without accepts the default rejects a token no resolved option holds");
});

// §6 puts the `next`/`session` tail last, where accepting its token exhausts the sequence either way; a slot behind
// it is what makes that acceptance observable.
test("§4.4: a literal's accepts takes next:3, which the default equality would reject", () => {
  const tail = (accepts: boolean) => createArgumentCompleter({
    kind: "sequence", steps: [
      { node: { kind: "literal", value: "next", ...(accepts ? { accepts: (t: string) => /^next(:\d+)?$/i.test(t) } : {}) } },
      { node: { kind: "enum", values: EFFORTS } },
    ],
  });
  assert.deepEqual(values(tail(true)("next:3 ")), EFFORTS.map((e) => `next:3 ${e}`));
  assert.equal(tail(false)("next:3 "), null, "pi-task-router: a step that rejects the committed token blocks the slots behind it");
});

// The review F3 gap: §6 puts every optional step last, so two paths of the §4.4 walk are invisible there — skipping an
// optional step over a committed token, and a oneOf step's own acceptance. Both need a slot behind them to show.
test("§4.4: an optional step is skipped over a committed token, and a oneOf step accepts what a branch accepts", () => {
  const skip = createArgumentCompleter({ kind: "sequence", steps: [
    { node: { kind: "literal", value: "x" }, optional: true },
    { node: { kind: "enum", values: EFFORTS } },
    { node: { kind: "enum", values: MODELS } },
  ] });
  assert.deepEqual(values(skip("high ")), MODELS.map((m) => `high ${m}`),
    "pi-task-router: no effort is x, so the optional step is skipped and the effort slot takes the committed token");

  const tail = createArgumentCompleter({ kind: "sequence", steps: [
    { node: { kind: "enum", values: EFFORTS } },
    { node: { kind: "oneOf", branches: [{ kind: "literal", value: "next", accepts: (t: string) => /^next(:\d+)?$/i.test(t) }, { kind: "literal", value: "session" }] } },
    { node: { kind: "enum", values: MODELS } },
  ] });
  assert.deepEqual(values(tail("high next:3 ")), MODELS.map((m) => `high next:3 ${m}`),
    "pi-task-router: the oneOf step takes next:3 through its branch's accepts, leaving the slot behind it");
  assert.equal(tail("high zzz "), null, "pi-task-router: a token no branch accepts blocks the slot behind it");
});