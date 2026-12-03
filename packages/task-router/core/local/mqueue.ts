// The merge queue's lock (local-first spec MQ-1 a; design §5.2, §12.14; plan S45, D70): one in-process async lock per target
// branch, held inside `request_merge`'s execute (local-first) from the rebase to the ff-only merge. Waiters are granted in the
// order they asked; a release hands the lock to the next waiter at once (no gap another acquire could take); a waiter whose
// signal aborts leaves the queue and is never granted. A holder's abort does not release: its execute releases in a `finally`
// after its steps. The persisted waiters (MQ-4) and the `mqueue` lines are LF11.T2–T3. No I/O.

export type Release = () => void;
export type Acquired = { ok: true; release: Release } | { ok: false; reason: "aborted" };
export interface MergeQueue {
  /** The lock of `target` for the node `node`: at once when free, else after the earlier waiters' releases. */
  acquire(target: string, node: string, signal?: AbortSignal): Promise<Acquired>;
  /** Each held target's holder and waiters (nodes, in order); a free target is absent. */
  snapshot(): Record<string, { holder: string; waiters: string[] }>;
}

type Waiter = { node: string; grant: () => void };
type Lock = { holder: string; waiters: Waiter[] };

export function createMergeQueue(): MergeQueue {
  const locks = new Map<string, Lock>();
  /** The release of `target` by its current holding: once; the next waiter holds before it returns. */
  const releaser = (target: string): Release => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const lock = locks.get(target)!, next = lock.waiters.shift();
      if (next) { lock.holder = next.node; next.grant(); } else locks.delete(target);
    };
  };
  return {
    acquire(target, node, signal) {
      if (signal?.aborted) return Promise.resolve({ ok: false, reason: "aborted" });
      const lock = locks.get(target);
      if (!lock) { locks.set(target, { holder: node, waiters: [] }); return Promise.resolve({ ok: true, release: releaser(target) }); }
      return new Promise<Acquired>((resolve) => {
        const onAbort = () => {
          const at = lock.waiters.indexOf(w);
          if (at < 0) return; // granted already: a holder's abort does not release
          lock.waiters.splice(at, 1);
          resolve({ ok: false, reason: "aborted" });
        };
        const w: Waiter = { node, grant: () => { signal?.removeEventListener("abort", onAbort); resolve({ ok: true, release: releaser(target) }); } };
        lock.waiters.push(w);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    snapshot: () => Object.fromEntries([...locks].map(([t, l]) => [t, { holder: l.holder, waiters: l.waiters.map((w) => w.node) }])),
  };
}
