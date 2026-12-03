// The main's uncached hint (local-first spec LOC-5 d, E14b; plan LF12.T8, rv-lf12 M3): a local request that read at least E14b
// uncached tokens means the server prefilled a prompt again (minutes), which is only worth a hint when the main caused it by
// changing early context or when the cache is thrashed. One hint per stretch of such requests (re-armed by a request below the
// value: the cache works again), and no hint for a prefill nobody did wrong: the session's first request (a resume prefills all of
// it), the request after a fold (the prompt is smaller than the last one's) and the first local request after one on another model.
// Pure; the value is the strategy's (`context(arms).uncached`).
export type UncachedState = { armed: boolean; skip: boolean; prompt: number | undefined };
/** A session's start: armed, and the first request is expected to prefill. */
export const EMPTY_UNCACHED: UncachedState = { armed: true, skip: true, prompt: undefined };

/** The main ran a request on a model that is not local: its next local request prefills. */
export const awayFromLocal = (s: UncachedState): UncachedState => ({ ...s, skip: true, prompt: undefined });

/** One finished local request: `read` = its uncached input tokens, `prompt` = all the input tokens (cached or not). */
export function uncachedHint(s: UncachedState, req: { read: number; prompt: number }, limit: number): { state: UncachedState; fire: boolean } {
  const dropped = s.prompt !== undefined && req.prompt < s.prompt;
  const next = (armed: boolean): UncachedState => ({ armed, skip: false, prompt: req.prompt });
  if (req.read < limit) return { state: next(true), fire: false };
  if (s.skip || dropped) return { state: next(s.armed), fire: false };
  return { state: next(false), fire: s.armed };
}
