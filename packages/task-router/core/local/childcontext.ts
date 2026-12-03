// A package child's soft context hint (local-first spec LOC-5 a, E14c; design §5.7 "Context"; plan LF12.T5). The router is not
// loaded in children (D80) and a local-first package child has no tripwire guard, so its context is read where the actor gives it:
// `AgentInfo.contextTokens` (`api.list()`) at each `turn` event of the child. Above the value the child gets one `context-soft` hint
// (a message from the router, never a block), armed again once its context fell below the value (a fold). Observer only: it never
// throws (it runs on the actor's event path). Its own file, not `childtrips.ts`: LF8.T7 extends that one in parallel (decision lf12).
import type { SubagentsApiV1 } from "../api.ts";
import type { createOutcomeLog } from "../log.ts";
import type { HintSettings, RouterSettings } from "../types.ts";
import { block, HINT_TEXT } from "./hints.ts";
import { contextSoft } from "./tripwires.ts";

export type ChildContext = { turn(child: string): void; forget(child: string): void };
/** `limit`: the soft value now (E14c, the strategy's `context(arms).childSoft`); `on`: the hints are on and the session local-first. */
export function createChildContext(d: { hints: HintSettings; plans: RouterSettings["plans"]; api(): SubagentsApiV1 | undefined;
  log: Pick<ReturnType<typeof createOutcomeLog>, "hint">; limit(): number; on(): boolean }): ChildContext {
  const state = new Map<string, { armed: boolean; n: number }>();
  return {
    turn(child) {
      try {
        if (!d.on()) return;
        const tokens = d.api()?.list().find((a) => a.name === child)?.contextTokens;
        const h = { ...d.hints, contextSoftTokens: d.limit() }, st = state.get(child) ?? { armed: true, n: 0 };
        const r = contextSoft(st.armed, tokens, h);
        st.armed = r.armed;
        state.set(child, st);
        if (!r.fire) return;
        st.n += 1;
        void d.api()?.send(child, block("context-soft", st.n, HINT_TEXT["context-soft"](h, d.plans)), "router")?.catch?.(() => undefined);
        d.log.hint(child, "context-soft", "hint", st.n);
      } catch { /* a hint is advisory */ }
    },
    forget(child) { state.delete(child); },
  };
}
