// The per-request thinking budget of a package child on a local model (local-first spec LOC-3; design §5.7 "Thinking" and
// "Verification without live tests"; plan LF12, S46). llama-server takes `thinking_budget_tokens` from the request body from build
// b10964 on, and applies it only when the chat template yields a thinking end tag (a specialised template ignores it silently):
// the router sends the field only to a server whose `/props` say both. The server's facts come from `serving.ts` (the injected
// `fetch`, NR-5).
import type { PolicyResult, RequestInfo } from "../api.ts";
import type { ServingFacts } from "./serving.ts";

/** The request field llama-server reads the budget from (D117, X36): the server is verified as llama.cpp (build, template tag) before it is
 *  sent, so its own name is used whatever pi's `compat` says; other names (vLLM's, DashScope's) are ignored by it silently. */
export const BUDGET_FIELD = "thinking_budget_tokens";

/** The first llama-server build that reads the budget from the request (b10964, b29c606; design §5.7). */
export const BUDGET_BUILD = 10964;

/** LOC-3 a: the build is at least `BUDGET_BUILD` and the chat template has a thinking end tag; anything the server did not say,
 *  or `"unknown"` (no injected `fetch`), is unsupported. */
export const budgetSupported = (f: ServingFacts | "unknown" | undefined): boolean =>
  f !== undefined && f !== "unknown" && typeof f.build === "number" && f.build >= BUDGET_BUILD && f.templateEndTag !== undefined;

/** The server's build was not read (the `/props` read failed or said no build, or nothing was read): unverified rather than unsupported. */
const unverifiable = (f: ServingFacts | "unknown" | undefined): boolean => f === undefined || f === "unknown" || f.build === undefined;

/** The note (once per session) when a medium child's budget cannot be sent: the server's build or chat template does not support it. */
export const BUDGET_UNSUPPORTED =
  "task-router: budget-unsupported: the local server does not support a per-request thinking budget (llama.cpp b" + BUDGET_BUILD
  + " or later, with a thinking end tag in the chat template); children at medium run without one";

/** The note when the server could not be read (a failed or malformed `/props`, no injected `fetch`): the budget is not known to be
 *  unsupported, only unverified (rv-lf12 M4); it is read again at the child's next request. */
export const BUDGET_UNVERIFIED =
  "task-router: budget-unsupported: could not verify that the local server supports a per-request thinking budget (its /props could not be read); "
  + "children at medium run without one until it can";

/** S46: the payload with `field` = `n`; anything but a plain object (never what pi sends) comes back as given. The input is not changed.
 *  Like pi's own budget (`clampThinkingBudgetToAnswerRoom`), `n` leaves 1024 tokens of the payload's `max_tokens` (else
 *  `max_completion_tokens`) for the answer, or the field is left out when nothing is left (rv-lf12 M2: a budget at or above the ceiling lets
 *  the model think the whole output away). */
export const withBudget = (payload: unknown, field: string, n: number): unknown => {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const p = payload as Record<string, unknown>;
  const ceiling = [p.max_tokens, p.max_completion_tokens].find((x): x is number => typeof x === "number");
  const room = ceiling === undefined ? n : Math.min(n, Math.max(0, ceiling - ANSWER_TOKENS));
  return room > 0 ? { ...p, [field]: room } : payload;
};
/** The tokens pi keeps for the answer under a thinking budget (`MIN_ANSWER_TOKENS`). */
const ANSWER_TOKENS = 1024;

/** What a rewrite reads: whether the model is a local member's, its server's facts (`serving.ts`), and where the note goes. */
export type ThinkingDeps = {
  local(model: string): boolean;
  facts(model: string): Promise<ServingFacts | "unknown">;
  note(text: string): void;
};
/** Why a budget that was asked for did not go out: the server's build or template cannot take it, its facts could not be read, or the
 *  request leaves no room for an answer under it. */
export type Skipped = "unsupported" | "unverified" | "no-room";
/** LOC-3 b: `rewrite(payload, model, budget, skipped?)` sets the budget field iff there is a budget (E13 `16k`/`32k`; none = `unbounded`
 *  or an xhigh child) and `model` is local and its server is verified (`budgetSupported`); otherwise the payload as given, `skipped`
 *  says why (each time: the caller's record, rv-lf12 M4) and the note comes once per session and kind (`reset`: the session's start).
 *  Total on its inputs: a facts failure counts as unverified. */
export function createThinking(d: ThinkingDeps) {
  const told = new Set<Skipped>();
  return {
    async rewrite(payload: unknown, model: string, budget: number | undefined, skipped?: (why: Skipped) => void): Promise<unknown> {
      if (budget === undefined || !d.local(model)) return payload;
      let facts: ServingFacts | "unknown";
      try { facts = await d.facts(model); } catch { facts = "unknown"; }
      if (!budgetSupported(facts)) {
        const why = unverifiable(facts) ? "unverified" : "unsupported";
        if (!told.has(why)) { told.add(why); d.note(why === "unverified" ? BUDGET_UNVERIFIED : BUDGET_UNSUPPORTED); }
        skipped?.(why);
        return payload;
      }
      const out = withBudget(payload, BUDGET_FIELD, budget);
      if (out === payload) skipped?.("no-room");
      return out;
    },
    reset(): void { told.clear(); },
  };
}

type Hook = NonNullable<Extract<PolicyResult, { model: string }>["beforeRequest"]>;
/** LOC-3 c (plan LF12.T4, S51): `hold` first (the local queue), then `rewrite` the payload it let through; a hold that ended without
 *  the stream (its `signal` aborted: kill, pause, Esc, the actor's timeout) answers the payload as it came. */
export const afterHold = (hold: Hook, rewrite: (payload: unknown, info: RequestInfo) => Promise<unknown>): Hook =>
  async (payload, info) => {
    const held = await hold(payload, info);
    return info.signal.aborted ? held : rewrite(held, info);
  };
