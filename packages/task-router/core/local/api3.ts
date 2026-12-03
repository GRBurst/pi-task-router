// The actor's spawn policy API level and what local-first needs of it (local-first spec §2.6, XR-2, D88; plan LF7.T2).
// API 3 (pi-setup's request-hooks patch) gives a child's provider requests to the policy's hooks; below it local-first is refused
// (the session stays cloud-first) unless `localFirst.experimental`, which runs it as a degraded preview without the hooks.
import type { PolicyResult, SubagentsApiV1 } from "../api.ts";
import type { SessionProfile } from "../profile.ts";
import type { RouterSettings } from "../types.ts";
import { hasSpawnApi } from "./overseer.ts";

export type ApiLevel = 1 | 2 | 3;
/** `policyApi` ≥ 3 → 3; absent (or malformed) → 2 with the spawn API (`spawn`, `kill`), else 1 (§2.6: told apart by today's checks). */
export const api3Of = (a: SubagentsApiV1 | undefined): { level: ApiLevel } => ({
  level: typeof a?.policyApi === "number" && a.policyApi >= 3 ? 3 : a && hasSpawnApi(a) ? 2 : 1,
});

export const api3Refusal = (level: ApiLevel): string =>
  `task-router: profile local-first needs the actor's spawn policy API 3 (found API ${level}); the session stays cloud-first `
  + "(localFirst.experimental allows a degraded preview)";
export const api3Preview = (level: ApiLevel): string =>
  `task-router: local-first on the actor's spawn policy API ${level} is a degraded preview: no child gating, budgets, breakers from `
  + "results or contextFiles";

/** XR-2: local-first below API 3 → cloud-first with the refusal, or under `localFirst.experimental` local-first with the preview's
 *  notice; any other profile, or API 3, stands without a notice. */
export function requireApi3(profile: SessionProfile, s: RouterSettings, level: ApiLevel): { profile: SessionProfile; notice?: string } {
  if (profile !== "local-first" || level === 3) return { profile };
  return s.localFirst.experimental ? { profile, notice: api3Preview(level) } : { profile: "cloud-first", notice: api3Refusal(level) };
}

type Hooks = Pick<Extract<PolicyResult, { model: string }>, "beforeRequest" | "hookTimeoutMs">;
/** API 3: the request hooks of a local-first spawn. `beforeRequest`: the local queue's (LF10.T6, `holds.ts`), else the payload
 *  passed through; the payload rewrite (LF12) composes with it; the actor's timeout is `localQueue.hookTimeoutSec`. */
export const requestHooks = (s: RouterSettings, beforeRequest: NonNullable<Hooks["beforeRequest"]> = async (payload) => payload): Hooks => ({
  beforeRequest,
  hookTimeoutMs: s.localFirst.localQueue.hookTimeoutSec * 1000,
});
