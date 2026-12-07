// The local components' switches (design §2.1): the per-component toggles, read against the session's profile (RET-1 f: the
// legacy `mode` reads are retired, LF19).
import type { RouterSettings } from "../types.ts";

export const LOCAL_COMPONENTS = ["hints", "worktrees", "mergeGate", "plans"] as const;
export type LocalComponent = (typeof LOCAL_COMPONENTS)[number];
/** "on" anywhere, "auto" in a local session only (design §2.1): `local` = the session's profile is not cloud-first (PRO-7). */
export const componentOn = (s: RouterSettings, c: LocalComponent, local: boolean): boolean =>
  s[c].enabled === "on" || (s[c].enabled === "auto" && local);
/** The status line `task-router` (design §2.5, OQ12): an active force's description (`force`, design §3.6.3, plan Q4).
 *  undefined = leave the status line alone (no force, no hint). `hint`: the trip of the last hint until the next progress
 *  (design §3.1.2 "a status entry", plan Q5). RET-1 a (LF19.T1, D59): the legacy local mode's "local" part is retired; a
 *  local-first session's "local-first" comes first (shell). CON-11 (RET-1 d): no Opus budget part (a local session has no cap). */
export function statusText(x: { force?: string; hint?: string }): string | undefined {
  const parts: string[] = [];
  if (x.force) parts.push(x.force);
  if (x.hint) parts.push(`hint ${x.hint}`);
  return parts.length ? parts.join(" · ") : undefined;
}

/** The components whose prompt lines and tools are present (design §2.3, plan S25). */
export type Active = { worktrees: boolean; mergeGate: boolean; plans: boolean };
/** Plan D40: `worktrees` and `mergeGate` by their switches (`mergeGate` does not need `worktrees`); `plans` needs both. */
export const activeSet = (s: RouterSettings, local: boolean): Active => {
  const worktrees = componentOn(s, "worktrees", local), mergeGate = componentOn(s, "mergeGate", local);
  return { worktrees, mergeGate, plans: componentOn(s, "plans", local) && worktrees && mergeGate };
};
