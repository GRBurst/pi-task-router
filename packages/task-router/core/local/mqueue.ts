// The merge queue's lock (local-first spec MQ-1 a; design §5.2, §12.14; plan S45, D70): one in-process async lock per target
// branch, held inside `request_merge`'s execute (local-first) from the rebase to the ff-only merge. Waiters are granted in the
// order they asked; a release hands the lock to the next waiter at once (no gap another acquire could take); a waiter whose
// signal aborts leaves the queue and is never granted. A holder's abort does not release: its execute releases in a `finally`
// after its steps.
// MQ-4 (LF11.T2, spec §2.2, D118): every change is one `task-router/mqueue` entry `{v: 1, target, child, op, at}`; `restore`
// replays a branch's entries: a lock whose holder wrote no `release` is released (and reported, for its `mqueue` line); the
// waiters come back in order as dormant reservations: never granted, never blocking; a node that asks again takes its place,
// ahead of later live waiters. The `mqueue` lines are the caller's. No I/O but `append`.

export const MQUEUE_TYPE = "task-router/mqueue";
export type MQueueOp = "enqueue" | "acquire" | "release" | "leave";
const OPS: readonly string[] = ["enqueue", "acquire", "release", "leave"] satisfies MQueueOp[];
export type Release = () => void;
export type Acquired = { ok: true; release: Release } | { ok: false; reason: "aborted" };
/** A lock held when the session ended (MQ-4): released at the restore; `waitMs` its holder's wait from its enqueue to its acquire. */
export type Stale = { target: string; node: string; waitMs: number };
export interface MergeQueue {
  /** The lock of `target` for the node `node`: at once when free, else after the earlier (live) waiters' releases. */
  acquire(target: string, node: string, signal?: AbortSignal): Promise<Acquired>;
  /** Each target's holder, live waiters and dormant reservations (nodes, in order); a target with none of them is absent. */
  snapshot(): Record<string, { holder?: string; waiters: string[]; dormant?: string[] }>;
  /** Replaces the queue by the replay of `branch`'s entries (D118): the stale holders, released; a reservation of a node `live`
   *  denies leaves (one `leave` entry). */
  restore(branch: readonly unknown[], live?: (node: string) => boolean): Stale[];
}

/** A waiter; without `grant` a dormant reservation (restored, its node not asking yet). */
type Waiter = { node: string; grant?: () => void };
type Lock = { holder?: string; waiters: Waiter[] };
export type MergeQueueDeps = { append?(customType: string, data: unknown): void; now?(): number };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
type Entry = { target: string; child: string; op: MQueueOp; at: number };
const entryOf = (e: unknown): Entry | undefined => {
  if (!isObj(e) || e.customType !== MQUEUE_TYPE || !isObj(e.data)) return undefined;
  const d = e.data;
  return d.v === 1 && typeof d.target === "string" && typeof d.child === "string" && typeof d.op === "string" && OPS.includes(d.op)
    && typeof d.at === "number" ? { target: d.target, child: d.child, op: d.op as MQueueOp, at: d.at } : undefined;
};

export function createMergeQueue(deps: MergeQueueDeps = {}): MergeQueue {
  const locks = new Map<string, Lock>();
  const now = deps.now ?? Date.now;
  const record = (target: string, child: string, op: MQueueOp): void => { deps.append?.(MQUEUE_TYPE, { v: 1, target, child, op, at: now() }); };
  const tidy = (target: string, lock: Lock): void => { if (lock.holder === undefined && lock.waiters.length === 0 && locks.get(target) === lock) locks.delete(target); };
  /** The release of `target` by its current holding of `lock`: once; the next live waiter holds before it returns. A holding a
   *  restore replaced (rv-lf11 N1: the restore released it) releases nothing. */
  const releaser = (target: string, lock: Lock): Release => {
    let done = false;
    return () => {
      if (done || locks.get(target) !== lock) return;
      done = true;
      const at = lock.waiters.findIndex((w) => w.grant), next = at < 0 ? undefined : lock.waiters.splice(at, 1)[0]!;
      record(target, lock.holder!, "release");
      lock.holder = next?.node;
      if (next) { record(target, next.node, "acquire"); next.grant!(); } else tidy(target, lock);
    };
  };
  return {
    acquire(target, node, signal) {
      if (signal?.aborted) return Promise.resolve({ ok: false, reason: "aborted" });
      const lock = locks.get(target) ?? { waiters: [] };
      locks.set(target, lock);
      const mine = lock.waiters.findIndex((w) => w.node === node && !w.grant); // a restored reservation (D118)
      if (lock.holder === undefined) {
        if (mine >= 0) lock.waiters.splice(mine, 1);
        lock.holder = node;
        record(target, node, "acquire");
        return Promise.resolve({ ok: true, release: releaser(target, lock) });
      }
      return new Promise<Acquired>((resolve) => {
        const onAbort = () => {
          const at = lock.waiters.indexOf(w);
          if (at < 0) return; // granted already: a holder's abort does not release
          lock.waiters.splice(at, 1);
          record(target, node, "leave");
          tidy(target, lock);
          resolve({ ok: false, reason: "aborted" });
        };
        const w: Waiter = { node, grant: () => { signal?.removeEventListener("abort", onAbort); resolve({ ok: true, release: releaser(target, lock) }); } };
        if (mine >= 0) lock.waiters[mine] = w; else lock.waiters.push(w);
        record(target, node, "enqueue");
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    snapshot: () => Object.fromEntries([...locks].map(([t, l]) => {
      const dormant = l.waiters.filter((w) => !w.grant).map((w) => w.node);
      return [t, { ...(l.holder !== undefined && { holder: l.holder }), waiters: l.waiters.filter((w) => w.grant).map((w) => w.node),
        ...(dormant.length > 0 && { dormant }) }];
    })),
    restore(branch, live = () => true) {
      type Replayed = { holder?: string; held: number; waiters: Array<{ node: string; at: number }> };
      const seen = new Map<string, Replayed>();
      for (const e of branch.map(entryOf)) {
        if (!e) continue;
        const l = seen.get(e.target) ?? { held: 0, waiters: [] };
        seen.set(e.target, l);
        const at = l.waiters.findIndex((w) => w.node === e.child);
        if (e.op === "enqueue") { if (at < 0 && l.holder !== e.child) l.waiters.push({ node: e.child, at: e.at }); }
        else if (e.op === "acquire") { l.holder = e.child; l.held = at < 0 ? 0 : Math.max(0, e.at - l.waiters.splice(at, 1)[0]!.at); }
        else if (e.op === "release") { if (l.holder === e.child) l.holder = undefined; }
        else if (at >= 0) l.waiters.splice(at, 1);
      }
      locks.clear();
      const stale: Stale[] = [];
      for (const [target, l] of seen) if (l.holder !== undefined) { stale.push({ target, node: l.holder, waitMs: l.held }); record(target, l.holder, "release"); }
      for (const [target, l] of seen) {
        const kept = l.waiters.filter((w) => live(w.node) || (record(target, w.node, "leave"), false));
        if (kept.length) locks.set(target, { waiters: kept.map((w) => ({ node: w.node })) });
      }
      return stale;
    },
  };
}
