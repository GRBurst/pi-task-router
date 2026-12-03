// A local-first session at API 3 over a real temporary repository, with the package node `auth.form` started under a split of
// `auth` (LF12: thinking and context tests). `raw`: settings over the local-first defaults, parsed for a release that has every
// factor; `servingFetch`, `registry`: the shell's LOC-3 ports.
import assert from "node:assert/strict";
import type { PolicyResult } from "../core/api.ts";
import { createGit, gitRunner } from "../core/local/git.ts";
import { parseSettings } from "../core/settings.ts";
import { accepted, card, harness, provideSkills } from "./harness.ts";
import { tempRepo } from "./git-repo.ts";

export type Placed = Extract<PolicyResult, { model: string }>;
export const ROOT = { slug: "auth", goal: "add a login", check: "true", estimate: { kind: "plan", lines: 0 } };
export const PLAN = { summary: "one package", children: [
  { slug: "form", goal: "build the login form", files: ["src/form/**"], estimate: { lines: 60, kind: "code" }, check: "npm test -- form" }] };

export async function rig(raw: Record<string, unknown> = {}, o: { servingFetch?: unknown; registry?: unknown } = {}) {
  const r = tempRepo();
  const git = createGit(gitRunner("git", r.env));
  const full = { experiments: { cloudOnlyShare: 0 }, profile: "local-first", localFirst: { experimental: true }, ...raw };
  const notes: string[] = [];
  const h = harness({ apiExt: true, policyApi: 3, extra: { git, settings: parseSettings(full, "9.9.9").settings, argv: ["--model"],
    ...(o.servingFetch !== undefined && { servingFetch: o.servingFetch }) } as never });
  provideSkills(h, ["tdd-implementation-planner", "code-reviewer"]);
  const ctx = { hasUI: true, cwd: r.dir, ui: { notify: (t: string) => notes.push(t), setStatus: () => {} }, ...(o.registry !== undefined && { modelRegistry: o.registry }),
    sessionManager: { getSessionId: () => "s-main", getBranch: () => [] } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  const call = async (tool: string, params: Record<string, unknown>) => (await h.f.callTool(tool, params, ctx)) as { isError?: boolean; content: { text: string }[] };
  for (const [t, p] of [["start_branch", ROOT], ["split", PLAN], ["start_branch", { parent: "auth", child: "form" }]] as const) {
    const x = await call(t, p as never);
    assert.equal(x.isError, undefined, x.content[0]!.text);
  }
  /** A package child of `auth.form`, as the main spawns it; its `spawn` event is emitted (the actor's), so it is a listed agent. */
  const pkg = async (name: string) => {
    const p = accepted(await h.a.spawn({ name, task: card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never) } as never)) as Placed;
    return p;
  };
  return { h, r, ctx, notes, call, pkg };
}
