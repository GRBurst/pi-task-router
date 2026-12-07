// In-memory stand-in for globalThis.__subagentsApi_v1 (core/api.ts): records retune/send, lets tests emit engine events.
// `ext` (local mode L4.T7, opt-in): the spawn-api patch's `spawn`/`kill` (spawnPolicyApi 2) as well.
// `policyApi` (local-first LF7.T2, opt-in): the request-hooks patch's API 3 (pi-setup spec §2.6): `request` runs a child's provider
// request through its policy's hooks (a requestId, an AbortController per held call, the timeout), `usage`/`toolResult` emit.
import type { AgentInfo, ApiEvent, PolicyResult, SpawnArgs, SpawnPolicy, SpawnResult, SubagentsApiV1 } from "../core/api.ts";

export type ApiSpawn = { args: SpawnArgs; opts?: { by?: string; quiet?: boolean }; result: SpawnResult; policy?: PolicyResult };
/** One provider request of a child (§2.6): `sent` (the hook resolved, or none), or the hook's `timeout`/`error` (sent with the payload
 *  unchanged) or `aborted` (not sent); `payload` is the one sent, or the unchanged one. */
export type ApiRequest = { name: string; requestId: string; outcome: "sent" | "timeout" | "error" | "aborted"; payload: unknown };
/** The actor's `hookTimeout` (pi-setup's request-hooks patch): ≤ 0 or not finite → its default; capped at node's largest timer. */
const hookTimeout = (ms: number | undefined): number =>
  typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? Math.min(ms, 2_147_483_647) : 600_000;

export function fakeApi(o: { ext?: boolean; policyApi?: number } = {}) {
  let policy: SpawnPolicy | undefined;
  const listeners: Array<(e: ApiEvent) => void> = [];
  const retunes: Array<{ name: string; model?: string; thinkingLevel?: string }> = [];
  const sent: Array<{ to: string; text: string; from?: string }> = [];
  const agents: AgentInfo[] = [];
  const apiSpawns: ApiSpawn[] = [];
  const killed: string[] = [];
  /** `retune` awaits `gate` when a test sets it (a slow retune), then throws `fail` when set (T3.7).
   *  `spawnGate`: `api.spawn` awaits it before running the policy; `spawnFail`: `api.spawn` resolves `{ok: false}` with it.
   *  `hookTimeoutMs`: replaces a policy's `hookTimeoutMs` in `request` (a test waits milliseconds, not minutes).
   *  `timer`: the hook timeout's timer (default `setTimeout`); a test that drives a virtual clock passes its own (the harness's `virtualHookTimer`). */
  const control: { gate?: Promise<void>; fail?: Error; spawnGate?: Promise<void>; spawnFail?: string; hookTimeoutMs?: number;
    timer?: (ms: number, fn: () => void) => () => void } = {};
  const requests: ApiRequest[] = [];
  const holds = new Map<string, AbortController>();
  let requestSeq = 0;
  const emit = (e: ApiEvent) => { for (const l of [...listeners]) l(e); };
  const caller = { name: "main", sessionId: "s-main", model: "anthropic/claude-opus-5-5", thinkingLevel: "high" as const, cwd: "/work" };
  const api: SubagentsApiV1 = {
    version: 1,
    ...(o.policyApi !== undefined && { policyApi: o.policyApi }),
    registerSpawnPolicy(fn) {
      if (policy) throw new Error("a spawn policy is already registered");
      policy = fn;
      return () => { if (policy === fn) policy = undefined; };
    },
    subscribe(l) { listeners.push(l); return () => { listeners.splice(listeners.indexOf(l), 1); }; },
    async retune(name, t) {
      await control.gate;
      if (control.fail) throw control.fail;
      retunes.push({ name, ...t });
    },
    async send(to, text, from) { sent.push({ to, text, from }); },
    list: () => agents,
    ...(o.ext && {
      async spawn(args: SpawnArgs, opts?: { by?: string; quiet?: boolean }): Promise<SpawnResult> {
        await control.spawnGate;
        const by = opts?.by ?? "main";
        // The spawner reserves the name before it asks the policy (spawner.ts): a duplicate never reaches the policy.
        if (agents.some((a) => a.name === args.name)) {
          const result: SpawnResult = { ok: false, reason: `agent "${args.name}" already exists` };
          apiSpawns.push({ args, opts, result });
          return result;
        }
        const p = policy ? await policy(args, { ...caller, name: by }) : { model: args.model ?? caller.model, thinkingLevel: args.thinkingLevel ?? caller.thinkingLevel };
        const result: SpawnResult = control.spawnFail !== undefined ? { ok: false, reason: control.spawnFail }
          : "reject" in p ? { ok: false, reason: p.reject }
          : { ok: true, name: args.name, sessionId: `s-${args.name}` };
        apiSpawns.push({ args, opts, result, policy: p });
        if (result.ok && !("reject" in p)) {
          agents.push({ name: args.name, parent: by, sessionId: result.sessionId, model: p.model, thinkingLevel: p.thinkingLevel, state: "idle", policyMeta: p.meta });
          emit({ type: "spawn", name: args.name, by, parent: by, childSessionId: result.sessionId, ts: 0 });
        }
        return result;
      },
      async kill(names: string[]): Promise<string[]> {
        const gone = names.filter((n) => agents.some((a) => a.name === n));
        for (const n of gone) {
          killed.push(n);
          agents.splice(agents.findIndex((a) => a.name === n), 1);
          emit({ type: "kill", name: n, ts: 0 });
        }
        return gone;
      },
    }),
  };
  /** §2.6: the hook is awaited, but not past an abort of its signal (`abort`) or the timeout; a throwing hook → the payload unchanged. */
  const request = async (name: string, p: PolicyResult, payload: unknown,
    r: { status?: number; headers?: Record<string, string>; model?: string } = {}): Promise<ApiRequest> => {
    const requestId = `r${++requestSeq}`, hooks: Partial<Extract<PolicyResult, { model: string }>> = "reject" in p ? {} : p, model = r.model ?? ("reject" in p ? "" : p.model);
    let out: ApiRequest = { name, requestId, outcome: "sent", payload };
    if (hooks.beforeRequest) {
      const ac = new AbortController(), t0 = Date.now();
      holds.set(requestId, ac);
      const after = control.timer ?? ((ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
      const cancel = after(hookTimeout(control.hookTimeoutMs ?? hooks.hookTimeoutMs), () => ac.abort("timeout"));
      const stopped = new Promise<"timeout" | "aborted">((res) =>
        ac.signal.addEventListener("abort", () => res(ac.signal.reason === "timeout" ? "timeout" : "aborted"), { once: true }));
      const call = (async () => hooks.beforeRequest!(payload, { name, model, requestId, signal: ac.signal }))()
        .then((x) => ({ ok: true as const, x }), () => ({ ok: false as const }));
      const won = await Promise.race([call, stopped]);
      cancel();
      holds.delete(requestId);
      const outcome = typeof won === "string" ? won : won.ok ? "sent" : "error";
      out = { name, requestId, outcome, payload: typeof won !== "string" && won.ok && won.x !== undefined ? won.x : payload };
      if (outcome !== "sent") emit({ type: "hook", name, requestId, outcome, waitedMs: Date.now() - t0 });
    }
    requests.push(out);
    if (out.outcome !== "aborted") hooks.afterResponse?.({ name, requestId, status: r.status ?? 200, headers: r.headers ?? {} });
    return out;
  };
  return {
    api, retunes, sent, agents, control, apiSpawns, killed, emit, requests, request,
    /** The requestIds of the calls held in a hook now. */
    held: (): string[] => [...holds.keys()],
    /** Esc, kill, pause or shutdown (§2.6): aborts the held call `requestId`, or every held call. */
    abort: (requestId?: string): void => { for (const [id, ac] of [...holds]) if (requestId === undefined || id === requestId) ac.abort("aborted"); },
    usage: (name: string, requestId: string, u: Partial<Record<"input" | "cacheRead" | "cacheWrite" | "output", number>> = {}): void =>
      emit({ type: "usage", name, requestId, input: u.input ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, output: u.output ?? 0 }),
    toolResult: (name: string, requestId: string, t: { toolName: string; isError?: boolean; command?: string; path?: string }): void =>
      emit({ type: "tool_result", name, requestId, toolName: t.toolName, isError: t.isError ?? false,
        ...(t.command !== undefined && { command: t.command }), ...(t.path !== undefined && { path: t.path }) }),
    /** Run the registered policy like the spawner would. */
    spawn: (args: Partial<Parameters<SpawnPolicy>[0]> & { name: string }, c: Partial<typeof caller> & { policyMeta?: unknown } = {}) =>
      policy!({ systemPrompt: "sys", message: "do it", ...args }, { ...caller, ...c }),
    hasPolicy: () => policy !== undefined,
  };
}
