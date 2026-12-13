// Slash-command autocompletion, the grammar helper (spec §3, §4): tokenizing (§4.1), safe option resolution (§4.2),
// matching (§4.3), formatting (§4.5). Synchronous, pure, and null rather than an empty list (§2.3.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createArgumentCompleter } from "../core/completions.ts";
import type { CompletionOption } from "../core/completions.ts";

const MODELS = ["anthropic/claude-sonnet-5-5", "anthropic/claude-haiku-5-5"];
/** §7.8: a provider handing back whatever it likes; only the entries of §4.2 survive. */
const source = (xs: unknown) => (() => xs) as () => readonly (string | CompletionOption)[];
/** A completer answers null rather than an empty list (§2.3.4), so reading its values needs an unwrap. */
const values = (items: readonly { value: string }[] | null): string[] => (items ?? []).map((i) => i.value);
const MESSY: unknown[] = [7, null, { value: "  " }, { label: "no value" }, "alpha", { value: "beta", label: "Beta" }, "gamma"];
const one = createArgumentCompleter({
  kind: "oneOf", branches: [{ kind: "literal", value: "cancel", description: "Cancel the wait" }, { kind: "enum", values: ["alpha"] }],
});

test("§7.1: an empty and a whitespace-only prefix offer every option of the node, in declaration order", () => {
  const c = createArgumentCompleter({ kind: "oneOf", branches: [{ kind: "literal", value: "cancel" }, { kind: "enum", values: ["alpha", "beta"] }] });
  assert.deepEqual(c(""), [{ value: "cancel", label: "cancel" }, { value: "alpha", label: "alpha" }, { value: "beta", label: "beta" }]);
  assert.deepEqual(c("   "), c(""));
});

test("§7.2: the partial matches case-insensitively, by prefix unless the node says contains", () => {
  const prefix = createArgumentCompleter({ kind: "enum", values: MODELS });
  assert.deepEqual(values(prefix("ANTHROPI")), MODELS);
  assert.equal(prefix("sonnet"), null, "pi-task-router: prefix mode does not match a model name from its middle");
  const contains = createArgumentCompleter({ kind: "enum", values: MODELS, matchMode: "contains" });
  assert.deepEqual(values(contains("Sonnet")), [MODELS[0]]);
  const literal = createArgumentCompleter({ kind: "literal", value: "cancel", matchMode: "contains" });
  assert.deepEqual(literal("ANC"), [{ value: "cancel", label: "cancel" }]);
  assert.equal(literal("off"), null);
});

test("§7.2: the provider's order is kept, never alphabetical", () => {
  const c = createArgumentCompleter({ kind: "enum", values: ["amber", "zeta", "alpha"] });
  assert.deepEqual(values(c("")), ["amber", "zeta", "alpha"]);
  assert.deepEqual(values(c("a")), ["amber", "alpha"]);
});

test("§7.3: nothing matching gives null, never an empty list, and a filled slot gives nothing", () => {
  for (const p of ["zzz", "cancel ", "cancel extra", "alpha x", "alpha zzz"]) {
    assert.equal(one(p), null, `pi-task-router: "${p}" offers nothing, so null rather than an empty list`);
  }
});

test("§7.8: an empty provider, a provider with nothing to hand back and a throwing provider all give null", () => {
  assert.equal(createArgumentCompleter({ kind: "enum", values: source([]) })(""), null);
  assert.equal(createArgumentCompleter({ kind: "enum", values: source(undefined) })(""), null);
  const boom = createArgumentCompleter({ kind: "enum", values: () => { throw new Error("no registry before session_start"); } });
  assert.equal(boom(""), null);
});

test("§7.8: entries without a usable value are dropped, the rest kept in provider order", () => {
  assert.deepEqual(createArgumentCompleter({ kind: "enum", values: source(MESSY) })(""), [
    { value: "alpha", label: "alpha" }, { value: "beta", label: "Beta" }, { value: "gamma", label: "gamma" },
  ]);
});

test("§4.5: duplicates across branches collapse to the first, and a description travels with the item", () => {
  const c = createArgumentCompleter({
    kind: "oneOf", branches: [
      { kind: "enum", values: ["beta", "alpha"] }, { kind: "enum", values: ["alpha", { value: "beta", label: "Beta" }] },
      { kind: "literal", value: "cancel", description: "Cancel the wait" },
    ],
  });
  assert.deepEqual(c(""), [
    { value: "beta", label: "beta" }, { value: "alpha", label: "alpha" },
    { value: "cancel", label: "cancel", description: "Cancel the wait" },
  ]);
});