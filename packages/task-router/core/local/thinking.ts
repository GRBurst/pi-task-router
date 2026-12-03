// The per-request thinking budget of a package child on a local model (local-first spec LOC-3; design §5.7 "Thinking" and
// "Verification without live tests"; plan LF12, S46). llama-server takes `thinking_budget_tokens` from the request body from build
// b10964 on, and applies it only when the chat template yields a thinking end tag (a specialised template ignores it silently):
// the router sends the field only to a server whose `/props` say both. The server's facts come from `serving.ts` (the injected
// `fetch`, NR-5).
import type { ServingFacts } from "./serving.ts";

/** The first llama-server build that reads the budget from the request (b10964, b29c606; design §5.7). */
export const BUDGET_BUILD = 10964;

/** LOC-3 a: the build is at least `BUDGET_BUILD` and the chat template has a thinking end tag; anything the server did not say,
 *  or `"unknown"` (no injected `fetch`), is unsupported. */
export const budgetSupported = (f: ServingFacts | "unknown" | undefined): boolean =>
  f !== undefined && f !== "unknown" && typeof f.build === "number" && f.build >= BUDGET_BUILD && f.templateEndTag !== undefined;
