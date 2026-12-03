// Model facts (local-first spec LOC-1; design §5.7 "Serving", C4; K 6.10; plan LF10.T1): a model's context window, `maxTokens`,
// reasoning and thinking levels come from pi's model registry (`<agentDir>/models.json` is the only model list); a member's own
// copy (`contextWindow`, `efforts`) is the fallback only when the registry lacks the model. Members keep the routing facts
// (abilities, cost, order, slots, health URL). Pure: the registry is a port (pi's `ctx.modelRegistry`).
import { EFFORTS } from "./members.ts";
import type { Member, ThinkingLevel } from "./types.ts";

/** What the router reads of a model in pi's registry (pi's `Model`), nothing else; unchecked, so each field is validated. */
export type RegistryModel = { contextWindow?: unknown; maxTokens?: unknown; reasoning?: unknown; thinkingLevelMap?: Record<string, unknown>;
  compat?: Record<string, unknown> };
/** pi's `ctx.modelRegistry` (`find(provider, id)`); it may throw before it is loaded. */
export type RegistryLike = { find(provider: string, id: string): RegistryModel | undefined };
/** `source`: where the facts came from; `maxTokens` only from the registry (a member has no copy of it). */
export type ModelFacts = { source: "registry" | "member"; contextWindow: number; maxTokens?: number; reasoning: boolean; levels: ThinkingLevel[] };

const positive = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

/** pi's `getSupportedThinkingLevels` (pi 1.4): no reasoning → `off`; else every level the map does not hide (`null`), `xhigh` and
 *  `max` only when the map gives them a string (opt-in; pi's models.md, review rv-lf10 n4). */
const levelsOf = (m: RegistryModel): ThinkingLevel[] => {
  if (m.reasoning !== true) return ["off"];
  const map = m.thinkingLevelMap ?? {};
  return EFFORTS.filter((l) => map[l] !== null && (l !== "xhigh" && l !== "max" || typeof map[l] === "string"));
};

/** The registry's model for a reference `provider/id` (split at its first slash, as pi's `--model`), or none. */
const lookup = (registry: RegistryLike | undefined, ref: string): RegistryModel | undefined => {
  const cut = ref.indexOf("/");
  if (!registry || cut <= 0) return undefined;
  try {
    const m = registry.find(ref.slice(0, cut), ref.slice(cut + 1));
    return m && typeof m === "object" ? m : undefined;
  } catch { return undefined; }
};

/** LOC-1: the registry's facts for the member's model; a field the registry gives no usable value for keeps the member's; the
 *  model missing (or no registry) → the member copy, its `efforts` as the levels. */
export function modelFacts(registry: RegistryLike | undefined, m: Pick<Member, "model" | "contextWindow" | "efforts">): ModelFacts {
  const r = lookup(registry, m.model);
  if (!r) return { source: "member", contextWindow: m.contextWindow, reasoning: m.efforts.some((e) => e !== "off"), levels: [...m.efforts] };
  return { source: "registry", contextWindow: positive(r.contextWindow) ? r.contextWindow : m.contextWindow,
    ...(positive(r.maxTokens) ? { maxTokens: r.maxTokens } : {}), reasoning: r.reasoning === true, levels: levelsOf(r) };
}

/** The request field a model's reasoning budget goes in (LOC-3, X36): pi's `compat.thinkingTokenBudgetField` (pi's
 *  models-configuration docs: `thinking_token_budget` vLLM, `thinking_budget` Qwen, DashScope, SGLang, `thinking_budget_tokens`
 *  llama.cpp); a model without it, a value pi does not know, or no registry: llama.cpp's, the default (K 6.12). */
export const BUDGET_FIELDS = ["thinking_token_budget", "thinking_budget", "thinking_budget_tokens"] as const;
export const DEFAULT_BUDGET_FIELD = "thinking_budget_tokens";
export function budgetField(registry: RegistryLike | undefined, ref: string): string {
  const f = lookup(registry, ref)?.compat?.thinkingTokenBudgetField;
  return BUDGET_FIELDS.find((x) => x === f) ?? DEFAULT_BUDGET_FIELD;
}
