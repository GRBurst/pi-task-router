// The local-first work-tree rig (LF4): a harness in a local-first session over a real temporary repository, `start_branch`
// as a call, the tree ops written and the `node` lines.
import { createGit, gitRunner } from "../core/local/git.ts";
import { TREE_TYPE } from "../core/local/treestore.ts";
import { harness } from "./harness.ts";
import { tempRepo } from "./git-repo.ts";

/** A local-first session; no spot-checks (CON-8: their draw is by random review ids, so a sampled one would add review lines and
 *  spawns at random; `lf-spotcheck` sets its share). */
export const LF = { profile: "local-first", localFirst: { experimental: true, spotCheckShare: 0 } };
export type Reply = { content: { text: string }[]; details: Record<string, any>; isError?: boolean };

/** `stored(dir)`: the session's entries before its start (the repository's directory given). */
export function treeRig(settings: Record<string, unknown> = LF, stored: (dir: string) => { type: string; data: unknown }[] = () => [],
  /** `apiExt`: the actor with the spawn API (reviews run); `extra`: more of the shell's deps (settings parsed for a later release). */
  o: { apiExt?: boolean; extra?: Record<string, unknown>; policyApi?: number } = {}) {
  const r = tempRepo();
  const git = createGit(gitRunner("git", r.env));
  const h = harness({ settings: settings as never, ...(o.apiExt !== undefined && { apiExt: o.apiExt }), ...(o.policyApi !== undefined && { policyApi: o.policyApi }), extra: { git, ...o.extra } as never });
  const branch = stored(r.dir).map((e) => ({ type: "custom", customType: e.type, data: e.data }));
  const ctx = { sessionManager: { getSessionId: () => "s-main", getBranch: () => branch }, cwd: r.dir };
  h.f.fire("session_start", { reason: "startup" }, ctx);
  const call = async (tool: string, params: Record<string, unknown>) => (await h.f.callTool(tool, params, ctx)) as Reply;
  const start = (params: Record<string, unknown>) => call("start_branch", params);
  const ops = () => h.f.entries.filter((e) => e.type === TREE_TYPE).map((e) => e.data as Record<string, any>);
  const nodes = () => h.lines().filter((l) => l.event === "node");
  return { r, git, h, ctx, call, start, ops, nodes };
}
