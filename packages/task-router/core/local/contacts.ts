// Contact counters (local-first spec CON-2, design §5.5; plan LF8.T2): every contact the router has with the cloud on a node's
// behalf (a review round, a plan review, an integration review, a corrective, a hand-off, a spot-check, a fit) is counted on the
// node through one tree op `contact` (a `task-router/tree` entry: the count survives a resume, S36) and written as one `contact`
// line. The counter is a view over the tree store and the log: it holds no state of its own.
import type { ContactInput, QuotaOutcome } from "../outcome.ts";
import { inFamily, type ContactAsk, type ContactKind, type QuotaDecision, type QuotaView, type QuotaWindow } from "../strategy/types.ts";
import type { TreeStore } from "./treestore.ts";

/** A contact as its caller knows it; the log adds the time and the main session's id. `commit`: the commit a review contact
 *  judged (CON-1), carried by the tree op into `node.reviewed`, never on the line. */
export type ContactRecord = Omit<ContactInput, "now" | "sessionId"> & { commit?: string };
/** `arms`: the unit's own arms on the line (an E11 entry's: LF18.T1), with the session's. */
export type ContactLog = { contact(i: Omit<ContactInput, "now">, arms?: readonly string[]): void };
export type Contacts = {
  /** Counts the contact on its node and writes its line; on a node the tree does not hold, neither (the problem is returned). */
  record(c: ContactRecord, arms?: readonly string[]): string | undefined;
  /** The node's contacts of `kind` so far (0: none, or no such node). */
  count(node: string, kind: ContactKind): number;
};

export function createContacts(tree: Pick<TreeStore, "tree" | "apply">, log: ContactLog): Contacts {
  return {
    record(c, arms) {
      const { commit, ...line } = c;
      const problem = tree.apply({ op: "contact", node: c.node, kind: c.kind, ...(commit !== undefined && { commit }) });
      if (problem === undefined) log.contact(line, arms);
      return problem;
    },
    count: (node, kind) => (Object.hasOwn(tree.tree().nodes, node) ? tree.tree().nodes[node]!.contacts[kind] ?? 0 : 0),
  };
}

// ── the quota fallback at a contact's start (local-first spec Q-4 b; plan S43, LF9.T7, D123, D124) ──

/** What the gate needs: whether it is on (a local-first session), the quota state's view of a provider (its `cloudInFlight` is
 *  the gate's own count), the strategy's rule, the `quota` line and the clock's sleep. */
export type GatePorts = {
  on(): boolean; view(provider: string): QuotaView; rule(q: QuotaView, ask: ContactAsk, peers: (provider: string) => QuotaView): QuotaDecision; sleep(ms: number): Promise<void>;
  log(i: { name: string; provider: string; outcome: QuotaOutcome; window?: QuotaWindow; utilization?: number }): void;
};
/** How a contact may start: `go`, `downgrade` (`tier` tiers down, ≥ 1: D127), `deny`, `aborted` (Esc while it waited); `leave` at its end. */
export type Admission = { decision: "go" | "downgrade" | "deny" | "aborted"; tier?: number; leave(): void };
/** `name`: the contact's line id (a review attempt's review id, a hand-off's name); `hold`: it counts in flight until `leave`
 *  (D124: a hand-off does not, its life is open-ended); `canDrop`: a tier below exists (else a `downgrade` is a `go`, no line).
 *  `provider`: the first tier's (`ask.models[0]`'s) provider, whose view `q` is; the quota line's `deciding` reads that view (D128). */
export type GateAsk = { name: string; provider: string; ask: ContactAsk; hold: boolean; canDrop: boolean; signal?: AbortSignal };
export type ContactGate = { enter(x: GateAsk): Promise<Admission>; inFlight(): number };
/** An elevated review's `wait` re-checks the view this often (D123). */
export const QUOTA_RECHECK_MS = 60_000;

/** The reading that decided (D123, D127): the 5h window for `deny`; for `wait` and `downgrade` the exhausted unified window, else the
 *  exhausted scoped one of the reviewer's own family (the first exhausted one when the ask names no model) as window 7d; none for `queue`. */
const deciding = (o: QuotaOutcome, q: QuotaView, ask: ContactAsk): { window?: QuotaWindow; utilization?: number } => {
  if (o === "queue") return {};
  const own = ask.models?.[0];
  const gone = [...q.scoped].find(([family, u]) => u >= 1 && (own === undefined || inFamily(own, family)))?.[1];
  const at: [QuotaWindow, number | undefined] | undefined = o === "deny" ? ["5h", q.util.get("5h")]
    : [...q.util].find(([, u]) => u >= 1) ?? ["7d", gone];
  return at?.[1] === undefined ? {} : { window: at[0], utilization: at[1] };
};
/** `p`, or the abort of `signal`, whichever comes first. */
const until = (p: Promise<unknown>, signal?: AbortSignal): Promise<unknown> => {
  if (!signal) return p;
  let stop = (): void => undefined;
  const abort = new Promise<void>((res) => { stop = res; signal.addEventListener("abort", stop, { once: true }); });
  return Promise.race([p, abort]).finally(() => signal.removeEventListener("abort", stop));
};
const NOTHING = (): void => undefined;


/** S43 at a cloud contact's start: `queue` waits in one ordered queue (first come first served, rv-lf9 M3), `wait` re-checks every
 *  `QUOTA_RECHECK_MS`, `deny` and `downgrade` return; one `quota` line per contact and outcome the rule does not let go. Off: `go`.
 *  The rule sees the waiters ahead of a contact as in flight (an arrival queues behind them); a freed slot wakes the queue's head
 *  only, and a waiter that leaves the queue without a slot (admitted, `wait`, Esc) wakes the next. */
export function createContactGate(p: GatePorts): ContactGate {
  let inFlight = 0;
  const queue: { wake(): void }[] = [];
  /** D127, D128: how many tiers a `downgrade` steps: the first tier below the reviewer that the rule lets go (one bound by its own view
   *  makes the rule downgrade again, from there). The rule saw a lower tier it does not bind, so the probe ends. */
  const stepsDown = (q: QuotaView, ask: ContactAsk, peers: (provider: string) => QuotaView): number => {
    const models = ask.models ?? [];
    let n = 1;
    while (n < models.length - 1 && p.rule(q, { ...ask, models: models.slice(n) }, peers) !== "go") n++;
    return n;
  };
  const head = (): void => queue[0]?.wake();
  return {
    inFlight: () => inFlight,
    async enter(x) {
      const told = new Set<QuotaOutcome>();
      const tell = (o: QuotaOutcome, q: QuotaView): void => {
        if (!told.has(o)) { told.add(o); p.log({ name: x.name, provider: x.provider, outcome: o, ...deciding(o, q, x.ask) }); }
      };
      const me = { wake: NOTHING };
      const out = (): void => { const i = queue.indexOf(me); if (i >= 0) { queue.splice(i, 1); if (i === 0) head(); } };
      for (;;) {
        if (x.signal?.aborted) { out(); return { decision: "aborted", leave: NOTHING }; }
        if (!p.on()) { out(); return { decision: "go", leave: NOTHING }; }
        const at = queue.indexOf(me), q: QuotaView = { ...p.view(x.provider), cloudInFlight: inFlight + (at >= 0 ? at : queue.length) };
        let d = p.rule(q, x.ask, p.view);
        if (d === "queue") {
          tell(d, q);
          const woken = new Promise<void>((res) => { me.wake = res; });
          if (at < 0) queue.push(me);
          await until(woken, x.signal);
          continue;
        }
        out();
        if (d === "wait") { tell(d, q); await until(p.sleep(QUOTA_RECHECK_MS), x.signal); continue; }
        if (d === "deny") { tell(d, q); return { decision: d, leave: NOTHING }; }
        if (d === "downgrade" && !x.canDrop) d = "go";
        if (d === "downgrade") tell(d, q);
        const tier = d === "downgrade" ? stepsDown(q, x.ask, p.view) : undefined;
        if (!x.hold) return { decision: d, ...(tier !== undefined && { tier }), leave: NOTHING };
        inFlight += 1;
        let left = false;
        return { decision: d, ...(tier !== undefined && { tier }), leave: () => { if (!left) { left = true; inFlight -= 1; head(); } } };
      }
    },
  };
}
