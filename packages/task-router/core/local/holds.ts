// The local queue's holds (local-first spec LOC-6 b, c, XR-3; plan S51, D69): the pure queue (`lqueue.ts`) driven by the requests
// of the sessions on the local stream: the main on a local model (pi's `before_provider_request`, LF10.T5) and the hooked local
// children and qwen reviews (the API 3 `beforeRequest`, LF10.T6). A request granted the stream at once returns at once; one that
// waits resolves when it is granted, when its signal aborts (it leaves the queue: `aborted`, or `timeout` when the actor's hook
// timeout aborted it, and the request proceeds) or when the caller's own bound passes (`timeout`: the main's `mainHoldSec`, D115).
// A request's end (a child's `usage` of the same requestId; the main's assistant `message_end`) starts the holder's affinity; a
// kill, pause or error of a child releases at once. Each wait writes one `lqueue` line, its waiter's and holder's roles.
import type { ApiEvent, RequestInfo } from "../api.ts";
import type { LQueueInput, LQueueOutcome, LQueueRole } from "../outcome.ts";
import { EMPTY_LQUEUE, type LQueue, type LQueueEvent, lqueueStep } from "./lqueue.ts";
import { MAX_TIMER_MS } from "./settings.ts";

export interface HoldsDeps {
  now(): number;
  /** The timers (the affinity's deadline, the main's bound): the shell's injected sleep. */
  sleep(ms: number): Promise<void>;
  affinityMs(): number;
  /** Whether a request on `model` joins the queue: the queue is on and the model a local member's. */
  queued(model: string): boolean;
  roleOf(sid: string): LQueueRole;
  log(i: Omit<LQueueInput, "now">): void;
}
/** How a hold ended for its request: `held` = it holds the stream (at once or after a wait); else it left without it. */
export type HoldResult = "held" | "aborted" | "timeout";
type Wait = { readonly since: number; done(r: HoldResult): void };

export type Holds = ReturnType<typeof createHolds>;
export function createHolds(d: HoldsDeps) {
  let q: LQueue = EMPTY_LQUEUE;
  const waits = new Map<string, Wait[]>();
  /** A child's granted request, by requestId: its `usage` ends it. */
  const open = new Map<string, string>();
  /** A session's role, taken at its first request: a ticket forgotten at its kill still logs as `review` in the kill's lines. */
  const roles = new Map<string, LQueueRole>();
  /** rv-lf18m minor 1: the sessions whose request left the queue by the hook timeout (REV-6's slot timeout), until their kill or re-spawn. */
  const expired = new Set<string>();
  const role = (sid: string): LQueueRole => roles.get(sid) ?? d.roleOf(sid);
  const line = (sid: string, holder: string | undefined, waitedMs: number, outcome: LQueueOutcome): void =>
    d.log({ name: sid, waiter: role(sid), ...(holder === undefined ? {} : { holder: role(holder) }), waitedMs, outcome });
  const step = (e: LQueueEvent): void => {
    let prev = q.holder?.sid;
    const s = lqueueStep(q, e, d.now(), d.affinityMs());
    q = s.queue;
    for (const g of s.granted) {
      const ws = waits.get(g.sid);
      waits.delete(g.sid);
      if (ws?.length) { line(g.sid, prev, g.waitedMs, "granted"); for (const w of ws) w.done("held"); }
      prev = g.sid;
    }
    // capped at node's largest timer (a longer one fires after 1 ms); an early or capped wake re-arms (`lqueueStep`, rv-lf10 M1)
    if (s.timer !== undefined) void d.sleep(Math.min(MAX_TIMER_MS, Math.max(0, s.timer - d.now()))).then(() => step({ type: "timer" }));
  };
  /** One wait leaves (its signal, its bound); the session leaves the queue with its last wait. */
  const leave = (sid: string, w: Wait, r: "aborted" | "timeout"): void => {
    const ws = waits.get(sid);
    if (!ws?.includes(w)) return;
    const rest = ws.filter((x) => x !== w);
    if (rest.length) waits.set(sid, rest);
    else waits.delete(sid);
    line(sid, q.holder?.sid, d.now() - w.since, r);
    if (r === "timeout") expired.add(sid);
    w.done(r);
    if (!rest.length) step({ type: "kill", sid });
  };
  /** S51: waits until `sid` holds the stream, its signal aborts, or `boundMs` passes. */
  const hold = (sid: string, signal?: AbortSignal, boundMs?: number): Promise<HoldResult> => {
    if (signal?.aborted) {
      if (signal.reason === "timeout") expired.add(sid);
      return Promise.resolve(signal.reason === "timeout" ? "timeout" : "aborted");
    }
    if (!roles.has(sid)) roles.set(sid, d.roleOf(sid));
    step({ type: "acquire", sid });
    if (q.holder?.sid === sid) return Promise.resolve("held");
    return new Promise<HoldResult>((resolve) => {
      const onAbort = (): void => leave(sid, w, signal?.reason === "timeout" ? "timeout" : "aborted");
      const w: Wait = { since: d.now(), done: (r) => { signal?.removeEventListener("abort", onAbort); resolve(r); } };
      waits.set(sid, [...(waits.get(sid) ?? []), w]);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (boundMs !== undefined) void d.sleep(boundMs).then(() => leave(sid, w, "timeout"));
    });
  };
  /** A session's turn stopped (kill, pause, error): its waits leave (`aborted`), its hold hands over at once. */
  const drop = (sid: string): void => {
    for (const w of waits.get(sid) ?? []) leave(sid, w, "aborted");
    for (const [id, s] of open) if (s === sid) open.delete(id);
    step({ type: "kill", sid });
  };
  return {
    hold,
    /** rv-lf18 M1: `sid` has a request waiting in the queue now (not granted, not left). */
    queued: (sid: string): boolean => waits.has(sid),
    /** rv-lf18m minor 1: a request of `sid` left the queue by the actor's hook timeout (not an Esc, a kill or a grant): the slot timeout. */
    timedOut: (sid: string): boolean => expired.has(sid),
    /** The request of `sid` ended (the main's `message_end`): its affinity starts. */
    end: (sid: string): void => step({ type: "end", sid }),
    drop,
    /** The API 3 hook of a local placement (D114): it decides per request from `info.model`; the payload is never changed. */
    beforeRequest: async (payload: unknown, info: RequestInfo): Promise<unknown> => {
      if (!d.queued(info.model)) return payload;
      if ((await hold(info.name, info.signal)) === "held") open.set(info.requestId, info.name);
      return payload;
    },
    onEvent: (e: ApiEvent): void => {
      if (e.type === "usage") {
        const sid = open.get(e.requestId);
        if (sid === undefined) return;
        open.delete(e.requestId);
        step({ type: "end", sid });
      } else if (e.type === "kill" || e.type === "error") drop(e.name);
      else if (e.type === "pause") for (const n of e.names) drop(n);
      // rv-lf10 n1: the actor may reuse a name (a re-spawn) for another role; a kill forgets it after its lines, a spawn anyway
      if (e.type === "kill" || e.type === "spawn") { roles.delete(e.name); expired.delete(e.name); }
    },
  };
}

type OnPi = { on(name: string, h: (e: any, ctx: any) => unknown): void };
/** LF10.T5 (LOC-6 b, X45): the main's requests. pi awaits `before_provider_request`, so the main on a local model waits there;
 *  `boundMs` (`mainHoldSec`) bounds the wait, signal or not, and `ctx.signal` (Esc) ends it sooner (D115: G17 never saw Esc abort
 *  it, and an unbounded main could hang); the payload is never changed. Its assistant `message_end` ends its request, an aborted
 *  one (Esc) without affinity (`agent_end` too, a missed end's backstop; an end of a main that holds nothing is ignored). Returns
 *  `attach`: it registers the handlers once (a cloud-first session has none until it turns local-first, PRO-7). */
export function mainHold(pi: OnPi, h: Holds, o: { on(ctx: any): boolean; queued(model: string): boolean; boundMs(): number }): () => void {
  let attached = false;
  return () => {
    if (attached) return;
    attached = true;
    pi.on("before_provider_request", async (_e, ctx) => {
      const m = ctx?.model;
      if (!o.on(ctx) || typeof m?.provider !== "string" || typeof m?.id !== "string" || !o.queued(`${m.provider}/${m.id}`)) return undefined;
      const signal: AbortSignal | undefined = typeof ctx?.signal?.addEventListener === "function" ? ctx.signal : undefined;
      await h.hold("main", signal, o.boundMs());
      return undefined;
    });
    // rv-lf10 m2 (LOC-6): an aborted request (Esc) releases without affinity
    pi.on("message_end", (e) => {
      if (e?.message?.role === "assistant") { if (e.message.stopReason === "aborted") h.drop("main"); else h.end("main"); }
    });
    pi.on("agent_end", () => { h.end("main"); });
  };
}
