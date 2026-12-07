// Quota readings (local-first spec Q-1 a; design §5.6; plan S43, D73): the router reads the provider's rate-limit headers itself.
// Anthropic's unified headers `anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}` (utilization a fraction, reset in Unix
// seconds; quota-wait design §3 F2) give one reading per window; every other provider is unknown (no reading). A window needs
// both values as plain non-negative decimals; a malformed or missing one drops that window only (unless a claim derives it). A window's status `rejected`
// (quota-wait's primary exhaustion signal, its design §5.4) reads as utilization at least 1, with or without the utilization
// header (a rounded 0.99 is exhausted too; review rv-lfb3 M3); its reset is still needed. A rejection that names its window by the
// `representative-claim` but shows no reading of it is read as exhausted (r081, `parseQuota`). The parser is pure (the clock only dates
// a `retry-after`, and is an argument); the state (LF9.T3,
// Q-1 b) keeps the readings of the main's `after_provider_response` and the children's `afterResponse` behind its ports (the
// clock, the log): no I/O.
import type { QuotaInput } from "./outcome.ts";
import { modelProvider, type QuotaView, type QuotaWindow } from "./strategy/types.ts";

/** `scope` (D127): a model family's own weekly window (`opus`), always window 7d; absent: the unified window. */
export interface QuotaReading { window: QuotaWindow; utilization: number; resetAt: string; scope?: string }

const WINDOWS: readonly QuotaWindow[] = ["5h", "7d"];
/** rv-lf9 m4: the one provider key of the readings, quota-wait's waits and the contact gate: pi's provider id, a model's prefix
 *  (a member's own `provider`, its failover group, is none). */
export const quotaProvider = (model: string): string => modelProvider(model);
/** A quota-wait wait holds `model` (`provider/id`): one of its provider, and a wait with a `scope` (a per-model window, such as one
 *  model family's weekly limit) only its own model (rv-lf9 nit). */
export const holds = (w: { provider: string; model: string; scope?: string }, model: string): boolean =>
  w.provider === quotaProvider(model) && (w.scope === undefined || w.model === model.slice(model.indexOf("/") + 1));
const PREFIX = "anthropic-ratelimit-unified-";
/** A plain non-negative decimal (no sign, exponent, hex, blanks or empty string), else undefined. */
const decimal = (x: string | undefined): number | undefined => (x !== undefined && /^\d+(\.\d+)?$/.test(x) ? Number(x) : undefined);
const iso = (ms: number): string | undefined => { const d = new Date(ms); return Number.isNaN(d.getTime()) ? undefined : d.toISOString(); };

/** D127: the family a rejection's `representative-claim` names (`seven_day_opus` → `opus`), as quota-wait's adapter reads it. */
const claimed = (raw: string | undefined): string | undefined => {
  const family = raw?.toLowerCase().startsWith("seven_day_") ? raw.slice("seven_day_".length).toLowerCase() : "";
  return family === "" ? undefined : family;
};

/** r081: the reset a rejection that names its window gives: the unified `reset` header, else `retry-after` (delta seconds or an HTTP date, from `now`). */
const rejectionReset = (h: ReadonlyMap<string, string>, now: number): string | undefined => {
  const unified = decimal(h.get(`${PREFIX}reset`));
  if (unified !== undefined) return iso(unified * 1000);
  const after = h.get("retry-after")?.trim(), secs = decimal(after);
  return secs !== undefined ? (secs > 0 ? iso(now + secs * 1000) : undefined) : after !== undefined && /^[A-Za-z]{3},/.test(after) && Date.parse(after) > now ? iso(Date.parse(after)) : undefined;
};

/** The provider's readings from one response's headers (names compared case-insensitively): the unified windows, then (D127, r081)
 *  what a rejection's `representative-claim` names but no window shows exhausted: `five_hour` / `seven_day` read that unified window at 1
 *  (its own reset when it has one, else `rejectionReset`), `seven_day_<family>` one scoped reading (its reset: `rejectionReset`). A
 *  `retry-after` with no claim (a per-minute limit, an overload) is transient and derives none, and so does one that is not in the future
 *  (`0`, a past date: it would be a reading never live, and still write a threshold line). `now` (ms) only dates a `retry-after`.
 *  Two differences from quota-wait's adapter (its `core/adapters/anthropic.ts`), on purpose: (a) the adapter derives a claimed window
 *  only when no window is exhausted, the router checks the claimed window alone (7d at 1 with a `five_hour` claim and no 5h reading
 *  gives a 5h reading too, and its threshold line); (b) the router also reads an HTTP-date `retry-after`. */
export function parseQuota(provider: string, headers: Readonly<Record<string, string>>, now: number): QuotaReading[] {
  if (provider !== "anthropic") return [];
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const unified = WINDOWS.flatMap((window): QuotaReading[] => {
    const read = decimal(h.get(`${PREFIX}${window}-utilization`)), reset = decimal(h.get(`${PREFIX}${window}-reset`));
    const rejected = h.get(`${PREFIX}${window}-status`)?.toLowerCase() === "rejected";
    const utilization = rejected ? Math.max(read ?? 0, 1) : read;
    const resetAt = reset === undefined ? undefined : iso(reset * 1000);
    return utilization === undefined || resetAt === undefined ? [] : [{ window, utilization, resetAt }];
  });
  if (h.get(`${PREFIX}status`)?.toLowerCase() !== "rejected") return unified;
  const claim = h.get(`${PREFIX}representative-claim`)?.toLowerCase(), derived = rejectionReset(h, now);
  const window: QuotaWindow | undefined = claim === "five_hour" ? "5h" : claim === "seven_day" ? "7d" : undefined;
  if (window !== undefined) {
    const own = unified.find((r) => r.window === window);
    if (own !== undefined && own.utilization >= 1) return unified;
    const ownReset = decimal(h.get(`${PREFIX}${window}-reset`)), resetAt = own?.resetAt ?? (ownReset === undefined ? undefined : iso(ownReset * 1000)) ?? derived;
    if (resetAt === undefined) return unified;
    const exhausted: QuotaReading = { window, utilization: 1, resetAt };
    return own === undefined ? [...unified, exhausted] : unified.map((r) => (r === own ? exhausted : r));
  }
  const scope = unified.some((r) => r.utilization >= 1) ? undefined : claimed(claim);
  return scope === undefined || derived === undefined ? unified : [...unified, { window: "7d", scope, utilization: 1, resetAt: derived }];
}

// ── quota-wait v1 (LF9.T4, spec Q-2; plan D121, QW-1) ──

// The consumed contract: a subset of quota-wait's published v1 (its `docs/events.md`, `core/events.ts`), the fields the router reads;
// a field it does not know is ignored. The router watches the whole process, so it reads the registry's `subscribe` (every
// session's events, a child's too) and never also the session bus (the main's events would count twice).
export type QuotaWaitWindow = "5h" | "7d";
type QwBase = { v: 1; ts: string; sessionId: string; provider: string; model: string };
export type QuotaWaitEvent =
  | (QwBase & { type: "start"; waitId: string; window: QuotaWaitWindow; scope?: string; resetAt: string; wakeAt: string })
  | (QwBase & { type: "end"; waitId: string; window: QuotaWaitWindow; scope?: string; resetAt: string; waitedMs: number;
    outcome: "resumed" | "cancelled"; reason?: string })
  | (QwBase & { type: "skip"; reason: string; window?: QuotaWaitWindow; scope?: string; resetAt?: string });
export type ActiveWaitV1 = { waitId: string; sessionId: string; provider: string; model: string; window: QuotaWaitWindow; scope?: string;
  resetAt: string; wakeAt: string; since: string };
/** `globalThis.__quotaWait_v1`: present only while quota-wait is on, from its own `session_start` (load order is not fixed). */
export interface QuotaWaitRegistryV1 {
  readonly version: 1;
  waits(): readonly ActiveWaitV1[];
  subscribe(fn: (e: QuotaWaitEvent) => void): () => void;
}
/** The registry if it is quota-wait's v1, else undefined. */
export const registryV1 = (x: unknown): QuotaWaitRegistryV1 | undefined => {
  const r = x as Partial<QuotaWaitRegistryV1> | null | undefined;
  return typeof r === "object" && r !== null && r.version === 1 && typeof r.waits === "function" && typeof r.subscribe === "function"
    ? r as QuotaWaitRegistryV1 : undefined;
};
/** The notice of a session without quota-wait v1 (Q-2): absent, or another version. */
export const quotaWaitNotice = (found: unknown, l: { maxCloud: number; q5hOpenEnded: number }): string => {
  const why = found === undefined ? "quota-wait is not installed or off" : `quota-wait's registry has version ${String((found as { version?: unknown }).version)}, the router reads 1`;
  return `task-router: ${why}; the quota fallback is on (at most ${l.maxCloud} cloud contacts at a time, no open-ended contact at q5h `
    + `${Math.round(l.q5hOpenEnded * 100)} % or more, an exhausted window makes a review wait, except one model's weekly window, which drops a standard review of that model a tier; a standard review also drops to a tier on another provider whose window is free)`;
};
const isWindow = (x: unknown): x is QuotaWindow => x === "5h" || x === "7d";

// ── the state (LF9.T3, T4; spec Q-1 b, Q-2; D122) ──

/** What the state writes: the `quota` line without its time (the shell adds the main session's id). */
export type QuotaLog = { quota(i: Omit<QuotaInput, "now">): void };
/** `threshold`: the level a reading crosses (`quotaFallback.q5hOpenEnded`); `on`: the session writes quota lines (local-first);
 *  `registry`: quota-wait's (default `globalThis.__quotaWait_v1`); `nameOf`: a session id's name ("main", a child's), else undefined;
 *  `main`: the instance runs in the main session (rv-lf9 m3: only it reads quota-wait; absent: yes). */
export type QuotaDeps = { now(): number; threshold(): number; on(): boolean; log: QuotaLog; registry?(): unknown;
  nameOf?(sessionId: string): string | undefined; main?(): boolean };

/** One state per provider and window: the last reading each session's responses gave (the main's `after_provider_response`, a
 *  child's `afterResponse`). A reading at or above the threshold after one below it (or none, or an expired one) writes one
 *  `threshold` line naming the session whose response carried it. `util` holds a window's reading until its `resetAt` (S43).
 *  quota-wait (D121) is looked for at each `detect` and view until found; its events are `quota` lines (`source: quota-wait`). */
export function createQuota(d: QuotaDeps) {
  const readings = new Map<string, QuotaReading>(), above = new Set<string>();
  /** D127: per provider, the live scoped readings by family; they write no threshold line (the line's `window` is the unified one's). */
  const scopedAt = new Map<string, Map<string, QuotaReading>>();
  const live = (r: QuotaReading): boolean => Date.parse(r.resetAt) > d.now();
  const raw = (): unknown => (d.registry ? d.registry() : (globalThis as { __quotaWait_v1?: unknown }).__quotaWait_v1);
  let reg: QuotaWaitRegistryV1 | undefined, off: (() => void) | undefined;
  /** rv-lf9 m2: set by `close` (session_shutdown), cleared by `open` (the next session start): no subscription in between. */
  let closed = false;
  /** One quota-wait event: its line, the session named when known (else its id); a malformed one is dropped. */
  /** REV-9 b (LF9.T8): who awaits quota-wait's next `end` event. */
  /** One promise for every waiter (rv-lf9 nit: no resolver per poll), replaced at each `end`. */
  let ends: { p: Promise<void>; res(): void } | undefined;
  const ended = (): void => { const e = ends; ends = undefined; e?.res(); };
  const seen = (e: unknown): void => {
    try {
      const x = e as Partial<Record<string, unknown>> | null;
      if (x?.type === "end") ended();
      if (!x || !["start", "end", "skip"].includes(x.type as string) || typeof x.provider !== "string" || typeof x.sessionId !== "string" || !d.on()) return;
      d.log.quota({ name: d.nameOf?.(x.sessionId) ?? x.sessionId, provider: x.provider, ...(isWindow(x.window) && { window: x.window }),
        source: "quota-wait", kind: x.type as "start" | "end" | "skip", ...(x.type === "end" && typeof x.waitedMs === "number" && { waitedMs: x.waitedMs }),
        ...(typeof x.resetAt === "string" && { resetAt: x.resetAt }) });
    } catch { /* an observer: never throws into quota-wait */ }
  };
  /** quota-wait v1 now (subscribed once per registry), else undefined. */
  const detect = (): QuotaWaitRegistryV1 | undefined => {
    const r = closed || d.main?.() === false ? undefined : registryV1(raw());
    if (r !== reg) {
      off?.();
      off = undefined;
      reg = r;
      if (r) { try { off = r.subscribe(seen); } catch { off = undefined; } }
    }
    return reg;
  };
  /** The active waits (empty without quota-wait, or when `waits()` throws). */
  const waits = (): readonly ActiveWaitV1[] => { const r = detect(); try { return r?.waits() ?? []; } catch { return []; } };
  function scoped(provider: string): Map<string, number> {
    return new Map([...scopedAt.get(provider) ?? []].flatMap(([scope, r]) => live(r) ? [[scope, r.utilization] as const] : []));
  }
  function util(provider: string): Map<QuotaWindow, number> {
    return new Map(WINDOWS.flatMap((w) => { const r = readings.get(`${provider} ${w}`); return r !== undefined && live(r) ? [[w, r.utilization] as const] : []; }));
  }
  return {
    /** The headers of one response of session `name` ("main" or a child's name) on `provider`. */
    read(name: string, provider: string, headers: Readonly<Record<string, string>>): void {
      for (const r of parseQuota(provider, headers, d.now())) {
        if (r.scope !== undefined) {
          if (!scopedAt.has(provider)) scopedAt.set(provider, new Map());
          scopedAt.get(provider)!.set(r.scope, r);
          continue;
        }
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
    /** Looks for quota-wait v1 (Q-2, D121): true when found (the fallback is off). */
    detect: (): boolean => detect() !== undefined,
    /** What the process registry holds now (the notice names another version). */
    found: raw,
    waits,
    /** S43's view for a contact on `provider`: its live readings, its active waits, whether quota-wait is there (`cloudInFlight`:
     *  the contact gate's count, LF9.T7). */
    view: (provider: string): QuotaView => ({
      active: waits().filter((w) => w.provider === provider && isWindow(w.window)).map((w) => ({ provider: w.provider, window: w.window, resetAt: w.resetAt })),
      util: util(provider), scoped: scoped(provider), cloudInFlight: 0, quotaWait: reg !== undefined }),
    /** REV-9 b (LF9.T8): resolves at quota-wait's next `end` event (any session's wait). */
    nextEnd: (): Promise<void> => {
      if (!ends) { let res!: () => void; const p = new Promise<void>((r) => { res = r; }); ends = { p, res }; }
      return ends.p;
    },
    /** Q-3 (LF9.T5): session `sessionId` has an active wait (it is not stuck). */
    waiting: (sessionId: string): boolean => waits().some((w) => w.sessionId === sessionId),
    /** Unsubscribes for good (session_shutdown): nothing subscribes again before `open`; who awaits the next `end` is released. */
    close(): void { closed = true; off?.(); off = undefined; reg = undefined; ended(); },
    /** A session starts (rv-lf9 m2): `detect` may subscribe again. */
    open(): void { closed = false; },
  };
}
export type Quota = ReturnType<typeof createQuota>;
