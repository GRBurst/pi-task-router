// The local queue, its pure core (local-first spec LOC-6 a; design §5.7; plan S44, D69): at most one session holds the local
// stream (the main on a local model, a local child, a qwen review). `acquire`: a free stream, or the holder's own, is granted at
// once; anyone else waits, first come first served. `end` (the holder's request ended) keeps the stream for the holder until
// `affinityMs` after it (its cache stays warm); the holder's `acquire` before then keeps it, else the deadline (`timer`) hands it
// to the first waiter, or frees it. `kill` (also an error or an abort) of the holder hands over at once, no affinity; of a waiter,
// takes it out of the queue. The caller arms a timer at `timer` and turns grants into resolved holds and `lqueue` lines (LF10.T5,
// T6). An event after a passed deadline sees the hand-over first, so a late timer never extends the affinity. Pure: no I/O.

/** The holder: since when it holds; `lastEnd`: its last request's end, while it holds no request (idle, in its affinity). */
export interface Hold { readonly sid: string; readonly since: number; readonly lastEnd?: number }
export interface Waiter { readonly sid: string; readonly since: number }
export interface LQueue { readonly holder?: Hold; readonly waiters: readonly Waiter[] }
export type LQueueEvent = { type: "acquire"; sid: string } | { type: "end"; sid: string } | { type: "timer" } | { type: "kill"; sid: string };
/** A session granted the stream, and how long it waited (0: at once). */
export interface Grant { readonly sid: string; readonly waitedMs: number }
/** `timer`: the time at which the caller sends `timer` (the holder's affinity deadline). */
export interface LQueueStep { queue: LQueue; granted: Grant[]; timer?: number }

export const EMPTY_LQUEUE: LQueue = { waiters: [] };

/** The stream to the first waiter, or free. */
function handOver(q: LQueue, now: number, granted: Grant[]): LQueue {
  const [next, ...rest] = q.waiters;
  if (!next) return { waiters: [] };
  granted.push({ sid: next.sid, waitedMs: now - next.since });
  return { holder: { sid: next.sid, since: now }, waiters: rest };
}

export function lqueueStep(q0: LQueue, e: LQueueEvent, now: number, affinityMs: number): LQueueStep {
  const granted: Grant[] = [];
  // a killed waiter leaves before a passed deadline hands over: it is never granted
  let q = e.type === "kill" ? { ...q0, waiters: q0.waiters.filter((w) => w.sid !== e.sid) } : q0;
  const h = q.holder;
  if (h?.lastEnd !== undefined && now >= h.lastEnd + affinityMs) q = handOver(q, now, granted);
  const holder = q.holder;
  switch (e.type) {
    case "acquire": {
      if (!holder) { granted.push({ sid: e.sid, waitedMs: 0 }); return { queue: { holder: { sid: e.sid, since: now }, waiters: q.waiters }, granted }; }
      // S44: the holder's own acquire is always granted, idle in its affinity or with a request in flight (a missed `end`
      // never stalls it, review rv-lfb3 I1); it clears `lastEnd`: the affinity starts again at its next end
      if (holder.sid === e.sid) {
        granted.push({ sid: e.sid, waitedMs: 0 });
        return { queue: { holder: { sid: holder.sid, since: holder.since }, waiters: q.waiters }, granted };
      }
      if (q.waiters.some((w) => w.sid === e.sid)) return { queue: q, granted };
      return { queue: { ...q, waiters: [...q.waiters, { sid: e.sid, since: now }] }, granted };
    }
    case "end": {
      if (holder?.sid !== e.sid || holder.lastEnd !== undefined) return { queue: q, granted };
      if (affinityMs <= 0) return { queue: handOver(q, now, granted), granted };
      return { queue: { ...q, holder: { ...holder, lastEnd: now } }, granted, timer: now + affinityMs };
    }
    // rv-lf10 M1: a timer before the deadline (node's timers may wake early) arms it again; a passed one handed over above
    case "timer": return holder?.lastEnd !== undefined ? { queue: q, granted, timer: holder.lastEnd + affinityMs } : { queue: q, granted };
    case "kill": {
      return { queue: holder?.sid === e.sid ? handOver(q, now, granted) : q, granted };
    }
    default: { const _: never = e; return _; }
  }
}
