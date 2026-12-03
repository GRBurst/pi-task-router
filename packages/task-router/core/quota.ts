// Quota readings (local-first spec Q-1 a; design §5.6; plan S43, D73): the router reads the provider's rate-limit headers itself.
// Anthropic's unified headers `anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}` (utilization a fraction, reset in Unix
// seconds; quota-wait design §3 F2) give one reading per window; every other provider is unknown (no reading). A window needs
// both values as plain non-negative decimals; a malformed or missing one drops that window only. A window's status `rejected`
// (quota-wait's primary exhaustion signal, its design §5.4) reads as utilization at least 1, with or without the utilization
// header (a rounded 0.99 is exhausted too; review rv-lfb3 M3); its reset is still needed. The readers (the main's
// `after_provider_response`, the children's `afterResponse`) are LF9.T3. Pure: no I/O.
import type { QuotaWindow } from "./strategy/types.ts";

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
