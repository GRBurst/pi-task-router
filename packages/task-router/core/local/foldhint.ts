// The main's fold hint (local-first spec LOC-5 c, E14f; design §5.7 "Context"; plan LF12.T7, X39): a fold rewrites the local prefix
// (minutes of prefill), so a local-first main is told to fold only where it costs least: at a package boundary (a node just merged)
// while its context is above the soft value (E14m), or at E14f (200k) wherever it is. A hint only: the router depends on no folding
// extension. Each reason hints once per stretch: both are armed again once the context fell below the soft value (a fold happened).
// Pure; the context values are the strategy's (`context(arms)`).
export type FoldState = { boundary: boolean; boundaryArmed: boolean; limitArmed: boolean };
export const EMPTY_FOLD: FoldState = { boundary: false, boundaryArmed: true, limitArmed: true };
export type FoldWhy = "boundary" | "limit";

/** One reading of the main's context `tokens` (undefined = unknown: nothing changes). `boundary` on `s` = a node merged since the
 *  last reading; it is spent at the first known reading: it hints iff the context is above `mainSoft` and the boundary reason is armed. */
export function contextFold(s: FoldState, tokens: number | undefined, v: { mainSoft: number; mainFold: number }): { state: FoldState; fire?: FoldWhy } {
  if (typeof tokens !== "number") return { state: s };
  if (tokens < v.mainSoft) return { state: { boundary: false, boundaryArmed: true, limitArmed: true } };
  // the limit first: past E14f the main folds wherever it is
  if (tokens >= v.mainFold && s.limitArmed) return { state: { ...s, boundary: false, limitArmed: false } , fire: "limit" };
  if (s.boundary && tokens > v.mainSoft && s.boundaryArmed) return { state: { ...s, boundary: false, boundaryArmed: false }, fire: "boundary" };
  return { state: s.boundary && tokens > v.mainSoft ? { ...s, boundary: false } : s };
}
