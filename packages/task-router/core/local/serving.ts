// Serving facts (local-first spec LOC-8, NR-5; design §5.7 "Serving", "Verification without live tests"; plan LF10.T2): what
// llama-server says of itself, wherever it runs: liveness (`/health` 200), its build number (`/props` `build_info`
// "b<build>-<commit>"), whether its chat template has a thinking end tag (`/props` `chat_template`; design §5.7: the per-request
// thinking budget applies only then, LF12) and its slots (`/slots`, one entry per slot). Read through the injected `fetch` only,
// once per path per session (`reset` at a session's start); without an injected `fetch` the facts are `unknown` and nothing is
// read (NR-5: no live network from a test). Routing's liveness stays with `health.ts` (its own probe, cached 30 s).

/** The part of `fetch` read here; a `Response` fits. */
export type ServingFetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;
/** Absent: the server did not say (down, an endpoint off, a malformed body). */
export type ServingFacts = { live: boolean; build?: number; templateEndTag?: string; slots?: number };
export type Serving = { facts(): Promise<ServingFacts | "unknown">; reset(): void };

/** The thinking end tags a template is searched for (design §5.7: qwen3.8's `<think>` template). */
export const THINK_END_TAGS = ["</think>"] as const;
type Read = { status: number; body?: unknown };

/** `url`: the server's base (a member's `health` URL); each read times out after `timeoutMs` (default 5 s); a failed read is
 *  status 0 and is not kept: the next `facts` reads it again (rv-lf12 M4: a server that was still loading, or a blip, must not decide
 *  the whole session). An answer of any status is kept. */
export function createServing(d: { fetch?: ServingFetch; url: string; timeoutMs?: number }): Serving {
  let cache = new Map<string, Promise<Read>>();
  const read = (path: string): Promise<Read> => {
    const fetch = d.fetch!;
    if (!cache.has(path)) {
      const p = (async (): Promise<Read> => {
        try {
          const r = await fetch(d.url + path, { signal: AbortSignal.timeout(d.timeoutMs ?? 5000) });
          if (r.status !== 200) return { status: r.status };
          try { return { status: 200, body: await r.json() }; } catch { return { status: 200 }; }
        } catch { return { status: 0 }; }
      })();
      cache.set(path, p);
      const mine = cache;
      void p.then((r) => { if (r.status === 0 && mine.get(path) === p) mine.delete(path); });
    }
    return cache.get(path)!;
  };
  const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {});
  return {
    async facts() {
      if (!d.fetch) return "unknown";
      const [health, props, slots] = await Promise.all([read("/health"), read("/props"), read("/slots")]);
      const p = obj(props.body), build = typeof p.build_info === "string" ? /^b(\d+)/.exec(p.build_info)?.[1] : undefined;
      const template = typeof p.chat_template === "string" ? p.chat_template : "";
      const tag = THINK_END_TAGS.find((t) => template.includes(t));
      return { live: health.status === 200, ...(build !== undefined ? { build: Number(build) } : {}), ...(tag ? { templateEndTag: tag } : {}),
        ...(Array.isArray(slots.body) ? { slots: slots.body.length } : {}) };
    },
    reset() { cache = new Map(); },
  };
}
