// Local-first plan LF10.T1 (spec LOC-1; design §5.7 "Serving", C4; K 6.10): a model's context window, `maxTokens`, reasoning and
// thinking levels come from pi's registry; a member's own copy is the fallback only when the registry lacks the model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelFacts, type RegistryLike, type RegistryModel } from "../core/facts.ts";
import type { Member } from "../core/types.ts";

/** The member copy (the router's settings): its values differ from the registry's, so the source is visible. */
const QWEN_MEMBER: Member = { model: "llama/qwen3.8", tier: "qwen", route: "local", abilities: { write: 1, read: 1 }, efforts: ["xhigh"],
  contextWindow: 200_000, cost: 0, slots: 1 };
/** pi's `models.json` entry (K 6.10): low/medium/xhigh mapped, minimal, high and max hidden. */
const QWEN_REGISTRY: RegistryModel = { contextWindow: 262_144, maxTokens: 131_072, reasoning: true,
  thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null } };
const registry = (models: Record<string, RegistryModel>, calls: string[] = []): RegistryLike => ({
  find: (provider, id) => { calls.push(`${provider}/${id}`); return models[`${provider}/${id}`]; },
});

test("LOC-1 the registry's facts, not the member copy", () => {
  const calls: string[] = [];
  assert.deepEqual(modelFacts(registry({ "llama/qwen3.8": QWEN_REGISTRY }, calls), QWEN_MEMBER),
    { source: "registry", contextWindow: 262_144, maxTokens: 131_072, reasoning: true, levels: ["off", "low", "medium", "xhigh"] });
  assert.deepEqual(calls, ["llama/qwen3.8"], "looked up by provider and id (the reference split at its first slash)");
  // a model id with a slash (an OpenRouter reference): the provider is the first segment
  const or: Member = { ...QWEN_MEMBER, model: "openrouter/qwen/qwen3.8:free" }, seen: string[] = [];
  assert.equal(modelFacts(registry({ "openrouter/qwen/qwen3.8:free": QWEN_REGISTRY }, seen), or).source, "registry");
  assert.deepEqual(seen, ["openrouter/qwen/qwen3.8:free"]);
});

test("LOC-1 the model missing from the registry → the member copy", () => {
  const copy = { source: "member", contextWindow: 200_000, reasoning: true, levels: ["xhigh"] };
  assert.deepEqual(modelFacts(registry({}), QWEN_MEMBER), copy);
  assert.deepEqual(modelFacts(undefined, QWEN_MEMBER), copy, "no registry (no session context yet)");
  assert.deepEqual(modelFacts({ find: () => { throw new Error("registry not loaded"); } }, QWEN_MEMBER), copy, "a throwing registry");
  assert.deepEqual(modelFacts(registry({}), { ...QWEN_MEMBER, efforts: ["off"] }).reasoning, false, "a member with effort off only");
  assert.deepEqual(modelFacts(registry({}), { ...QWEN_MEMBER, model: "noslash" }).source, "member", "a reference without a provider");
});

test("LOC-1 thinking levels as pi offers them (getSupportedThinkingLevels)", () => {
  const levels = (m: RegistryModel) => modelFacts(registry({ "llama/qwen3.8": m }), QWEN_MEMBER).levels;
  assert.deepEqual(levels({ contextWindow: 1, reasoning: false, thinkingLevelMap: { xhigh: "xhigh" } }), ["off"], "no reasoning: off only");
  assert.deepEqual(levels({ contextWindow: 1, reasoning: true }), ["off", "minimal", "low", "medium", "high"], "xhigh and max are opt-in");
  assert.deepEqual(levels({ contextWindow: 1, reasoning: true, thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" } }),
    ["minimal", "low", "medium", "high", "xhigh", "max"]);
  // rv-lf10 n4 (pi's models.md): `xhigh` and `max` are offered "only when the map gives them a string"
  assert.deepEqual(levels({ contextWindow: 1, reasoning: true, thinkingLevelMap: { xhigh: 1, max: true } }), ["off", "minimal", "low", "medium", "high"],
    "a non-string value opts in nothing");
});

test("LOC-1 a registry entry's unusable field falls back to the member's, field by field", () => {
  const f = modelFacts(registry({ "llama/qwen3.8": { contextWindow: 0, maxTokens: "big", reasoning: true } }), QWEN_MEMBER);
  assert.deepEqual(f, { source: "registry", contextWindow: 200_000, reasoning: true, levels: ["off", "minimal", "low", "medium", "high"] });
});
