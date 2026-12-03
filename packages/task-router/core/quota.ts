// Quota readings (local-first spec Q-1 a; design §5.6; plan S43, D73): the router reads the provider's rate-limit headers itself.
// Anthropic's unified headers `anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}` (utilization a fraction, reset in Unix
// seconds; quota-wait design §3 F2) give one reading per window; every other provider is unknown (no reading). A window needs
// both values as plain non-negative decimals; a malformed or missing one drops that window only. A window's status `rejected`
// (quota-wait's primary exhaustion signal, its design §5.4) reads as utilization at least 1, with or without the utilization
// header (a rounded 0.99 is exhausted too; review rv-lfb3 M3); its reset is still needed. The parser is pure; the state (LF9.T3,
// Q-1 b) keeps the readings of the main's `after_provider_response` and the children's `afterResponse` behind its ports (the
// clock, the log): no I/O.
import type { QuotaInput } from "./outcome.ts";
import type { QuotaView, QuotaWindow } from "./strategy/types.ts";

export interface QuotaReading { window: QuotaWindow; utilization: number; resetAt: string }

const WINDOWS: readonly QuotaWindow[] = ["5h", "7d"];
const PREFIX = "anthropic-ratelimit-unified-";
/** A plain non-negative decimal (no sign, exponent, hex, blanks or empty string), else undefined. */
const decimal = (x: string | undefined): number | undefined => (x !== undefined && /^\d+(\.\d+)?$/.test(x) ? Number(x) : undefined);
const iso = (ms: number): string | undefined => { const d = new Date(ms); return Number.isNaN(d.getTime()) ? undefined : d.toISOString(); };

/** The provider's readings from one response's headers (names compared case-insensitively). */
export function parseQuota(provider: string, headers: Readonly<Record<string, string>>): QuotaReading[] {
  if (provider !== "anthropic") return [];
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return WINDOWS.flatMap((window) => {
    const read = decimal(h.get(`${PREFIX}${window}-utilization`)), reset = decimal(h.get(`${PREFIX}${window}-reset`));
    const rejected = h.get(`${PREFIX}${window}-status`)?.toLowerCase() === "rejected";
    const utilization = rejected ? Math.max(read ?? 0, 1) : read;
    const resetAt = reset === undefined ? undefined : iso(reset * 1000);
    return utilization === undefined || resetAt === undefined ? [] : [{ window, utilization, resetAt }];
  });
}

// ── the state (LF9.T3, spec Q-1 b; D122) ──

/** What the state writes: the `quota` line without its time (the shell adds the main session's id). */
export type QuotaLog = { quota(i: Omit<QuotaInput, "now">): void };
/** `threshold`: the level a reading crosses (`quotaFallback.q5hOpenEnded`); `on`: the session writes quota lines (local-first). */
export type QuotaDeps = { now(): number; threshold(): number; on(): boolean; log: QuotaLog };

/** One state per provider and window: the last reading each session's responses gave (the main's `after_provider_response`, a
 *  child's `afterResponse`). A reading at or above the threshold after one below it (or none, or an expired one) writes one
 *  `threshold` line naming the session whose response carried it. `util` holds a window's reading until its `resetAt` (S43). */
export function createQuota(d: QuotaDeps) {
  const readings = new Map<string, QuotaReading>(), above = new Set<string>();
  const live = (r: QuotaReading): boolean => Date.parse(r.resetAt) > d.now();
  return {
    /** The headers of one response of session `name` ("main" or a child's name) on `provider`. */
    read(name: string, provider: string, headers: Readonly<Record<string, string>>): void {
      for (const r of parseQuota(provider, headers)) {
        const key = `${provider} ${r.window}`, prev = readings.get(key);
        if (prev !== undefined && !live(prev)) above.delete(key);
        readings.set(key, r);
        if (r.utilization < d.threshold()) { above.delete(key); continue; }
        if (above.has(key)) continue;
        above.add(key);
        if (d.on()) d.log.quota({ name, provider, window: r.window, source: "headers", kind: "threshold", utilization: r.utilization, resetAt: r.resetAt });
      }
    },
    /** The provider's live readings by window (S43's `util`). */
    util,
    /** S43's view for a contact on `provider`. */
    view: (provider: string): QuotaView => ({ active: [], util: util(provider), cloudInFlight: 0, quotaWait: false }),
  };
  function util(provider: string): Map<QuotaWindow, number> {
    return new Map(WINDOWS.flatMap((w) => { const r = readings.get(`${provider} ${w}`); return r !== undefined && live(r) ? [[w, r.utilization] as const] : []; }));
  }
}
export type Quota = ReturnType<typeof createQuota>;
