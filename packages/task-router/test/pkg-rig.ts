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

/** `second`: the split has a sibling package `auth.list`, started too; `policyApi`: the actor's level (default 3). */
const LIST = { slug: "list", goal: "build the login list", files: ["src/list/**"], estimate: { lines: 60, kind: "code" }, check: "npm test -- list" };
export async function rig(raw: Record<string, unknown> = {}, o: { servingFetch?: unknown; registry?: unknown; second?: boolean; policyApi?: number } = {}) {
  const r = tempRepo();
  const git = createGit(gitRunner("git", r.env));
  const full = { experiments: { cloudOnlyShare: 0 }, profile: "local-first", localFirst: { experimental: true, spotCheckShare: 0 }, ...raw }; // no random spot-checks (tree-rig LF)
  const notes: string[] = [], usage = { tokens: 1000, percent: 10 };
  const h = harness({ apiExt: true, policyApi: o.policyApi ?? 3, extra: { git, settings: parseSettings(full, "9.9.9").settings, argv: ["--model"],
    ...(o.servingFetch !== undefined && { servingFetch: o.servingFetch }) } as never });
  provideSkills(h, ["tdd-implementation-planner", "code-reviewer"]);
  const ctx: Record<string, unknown> = { hasUI: true, cwd: r.dir, getContextUsage: () => usage, ui: { notify: (t: string) => notes.push(t), setStatus: () => {} }, ...(o.registry !== undefined && { modelRegistry: o.registry }),
    sessionManager: { getSessionId: () => "s-main", getBranch: () => [] } };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  const call = async (tool: string, params: Record<string, unknown>) => (await h.f.callTool(tool, params, ctx)) as { isError?: boolean; content: { text: string }[] };
  const plan = o.second ? { ...PLAN, children: [...PLAN.children, LIST] } : PLAN;
  for (const [t, p] of [["start_branch", ROOT], ["split", plan], ["start_branch", { parent: "auth", child: "form" }],
    ...(o.second ? [["start_branch", { parent: "auth", child: "list" }] as const] : [])] as const) {
    const x = await call(t, p as never);
    assert.equal(x.isError, undefined, x.content[0]!.text);
  }
  /** A package child of `auth.form`, as the main spawns it; its `spawn` event is emitted (the actor's), so it is a listed agent. */
  const pkg = async (name: string) => {
    const p = accepted(await h.a.spawn({ name, task: card({ kind: "implement", files: ["src/form/a.ts"], package: "auth.form" } as never) } as never)) as Placed;
    return p;
  };
  /** The main session's tool call and its result (pi fires both; the hints annotate the result): the result's extra content blocks. */
  let n = 0;
  const pair = (toolName = "read", input: unknown = { path: "a.ts" }): string[] => {
    const id = `tc${++n}`;
    h.f.fire("tool_call", { toolName, toolCallId: id, input }, ctx);
    const out = h.f.fire("tool_result", { toolName, toolCallId: id, input, content: [{ type: "text", text: "ok" }], isError: false }, ctx).find((x) => x !== undefined) as
      { content: { type: string; text: string }[] } | undefined;
    return (out?.content ?? []).slice(1).map((c) => c.text);
  };
  const hints = () => h.lines().filter((l) => l.event === "hint" && l.taskId === "main").map((l) => [l.trip, l.stage, l.count]);
  return { h, r, ctx, notes, call, pkg, usage, pair, hints };
}
