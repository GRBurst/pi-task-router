# Issue: `request_merge` cannot name the repository when the branch has no record

Status: open — a follow-up to `issue-merge-gate-branch-activation.md` §5.1. That issue names two
options for the repository a merge resolves: resolve `branch` against the branch records before falling
back to `git.root(cwd)`, or let the caller name the repository. The first is the smaller change and
carries the reported failure; this one is the second, and it is deferred because it changes a schema
the design record holds verbatim and an event schema this repository owns.

## 1. What the record lookup leaves open

With `branch` resolved against the branch records (`core/local/branches.ts`: one record per
`(repository, branch)`, holding `repo` and `worktree`), a merge of a recorded branch finds its
repository wherever the caller's working directory is. The fallback is still `git.root(cwd)`, and it is
still the only source of the repository for a branch the router never recorded:

- a worktree made by hand — `git worktree add .worktrees/<slug> -b fix/<slug> main`, the route a
  session takes when `start_branch` cannot run (see `issue-worktree-root-default.md` §5);
- a branch created outside the router altogether, which the gate admits as `handmade`
  (`core/local/branches.ts`: counted, never active, never cleaned up);
- a session that never called `start_branch` and merges a checkout it is standing in.

For those, a session whose working directory is a folder of repositories still cannot say which one it
means, and the gate still answers `error (git)` when the directory is not a repository at all
(`issue-merge-gate-branch-activation.md` §7 reproduces exactly this). The record lookup closes the
recorded case; the unrecorded case needs the caller to be in the right directory.

## 2. What a `repo` parameter would buy

`request_merge({ branch, repo })` would let the caller name the repository for a branch the router has
no record of, and would make the folder-of-repositories case a one-argument fix instead of a
`cd`. It would also let the gate refuse a branch that names a repository the session never opened,
rather than discovering it through the working directory.

## 3. Why it is not a one-line change

1. **The schema is a quotation.** `REQUEST_MERGE_SCHEMA`
   (`packages/task-router/core/local/merge.ts:961`, the comment "Design §3.4.1, verbatim" on the line
   above it) is `additionalProperties: false`, so a new property is not an addition to the code but an edit to
   `docs/local-mode/design.md:604` ("Tool `request_merge` (main session only)") with it. The tool test
   pins the quotation (`packages/task-router/test/local-merge-tool.test.ts:19`) and changes with it.
2. **The parameter is documented in two places.** `docs/task-router.md:1167` states what the tool takes
   ("It takes `branch` (default: the active worktree's branch) and `summary` …"), and the module-eval
   cases read the documentation; a parameter that only the code knows is a drift the repo's own rules
   exist to prevent.
3. **Every assertion needs a negative case** in `checks/module-eval/cases/` (repo rule), so the change
   carries a check per behaviour: `repo` accepted, `repo` naming a repository with no such branch
   refused, `repo` naming a repository the session never opened refused, and the interaction with the
   branch records when both name a repository and disagree.
4. **The log already names the repository of a merge — as an output, not an input.** A v2 `merged` line
   carries `base`, `target`, `repo` and `repoId` (`docs/outcome-log.md:209`: `repo` the repository's
   directory name, never a path; `repoId` the first 12 hex of its root commit, stable across clones and
   renames, so a revert is found by `repoId` and `commit`), written from what git said. A caller-supplied
   `repo` would put a name the gate never verified into that position, or oblige it to check the name
   against the branch records and `git worktree list` first — which is the record lookup of §1, already
   doing the work. And a refused or error line (`reason: git`, from a working directory that is not a
   repository) carries no repository at all, because the gate never got one: that is the gap a parameter
   would close, and it is a gap in the log rather than in the tool.

Item 4 is the reason this is an issue and not a task: the parameter is small, and what a line would then
say about a repository the session did not open is a design decision with a consumer outside this
repository — pi-economics copies the schema (`core/contract.ts`, proved by its `log-contract` check).

## 4. What to decide before building it

1. Does a refused or error `merge` line carry the repository it was about (today it carries none, since
   the gate never resolved one), and if so is that a version change of the log schema — pi-economics
   bumps its input to read it?
2. Is `repo` a path, a repository name, or a worktree path? A path invites the same cwd coupling this
   issue is about; a name needs a rule for what it is matched against.
3. Does naming a repository that has no record for the branch create one (a `handmade` record, as
   `core/local/branches.ts` already knows how to keep), or is it accepted for that call alone?
4. What does `request_merge` answer when `repo` names a repository the session never opened — a refusal
   reason, or the existing `error (git)`?
5. Does the ambiguity refusal — several repositories holding a live record of the branch, refused with every one named
   (`core/local/merge.ts`: `ambiguous`) — get its own reason code (`repo-ambiguous`?) at the next schema bump? Today it
   answers `no-worktree`, this step's reason, because `REASONS` (`core/local/merge.ts`) and the `merge.reason` enum of
   `docs/outcome-log.md` move together and a reader counting `no-worktree` would read the ambiguity as a missing worktree.

## 5. A limit of the record lookup: a record whose worktree is gone

The lookup counts a record as a holder while its state is live (`LIVE`, `core/local/branches.ts`), and
`refreshAbandoned` — which marks a record `abandoned` when git no longer lists its worktree — runs only
at `session_start` (`core/local/install.ts:308`). A worktree removed by hand mid-session therefore leaves
a record `active`, and the same slug started in another repository is then refused as ambiguous although
the stale record's repository cannot merge it. The refusal names both repositories, so it is visible, and
a restart clears it; it never merges the wrong one.

Two ways out, neither taken: drop live records whose worktree git does not list when two or more remain
(a read-only check in the lookup, one git call per ambiguous name), or run `refreshAbandoned` there and
re-filter (it writes, and a lookup that abandons records is a surprise). Which one, and whether the limit
deserves a reason code of its own (question 5), is the owner's.

Until then the fallback stands: be in the repository, or record the branch.
