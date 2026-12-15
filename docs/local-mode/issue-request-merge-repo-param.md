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
   (`packages/task-router/core/local/merge.ts:960`) is commented "Design §3.4.1, verbatim" and
   `additionalProperties: false`, so a new property is not an addition to the code but an edit to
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
4. **The outcome log does not carry a repository on a merge.** The `merge` event's fields are `taskId`,
   `outcome`, `commit`, `nLines`, `nFiles`, `reviewId` (`docs/outcome-log.md`); `gatebypass` carries
   `repo`, `mqueue` carries `target` and `branch`, `merge` carries neither. A merge of a branch in a
   repository other than the caller's is a line that cannot say which repository it merged. That schema
   is owned here and copied by pi-economics (`core/contract.ts`, proved by its `log-contract` check),
   so adding a field is a change of both repositories and follows the versioning rule in
   `docs/outcome-log.md`.

Item 4 is the reason this is an issue and not a task: the parameter is small, and the question it opens
— what a merge line says about a repository the session did not open — is a design decision with a
consumer outside this repository.

## 4. What to decide before building it

1. Does a `merge` line gain a `repo` field, and is that a version change of the log schema (pi-economics
   bumps its input to read it)?
2. Is `repo` a path, a repository name, or a worktree path? A path invites the same cwd coupling this
   issue is about; a name needs a rule for what it is matched against.
3. Does naming a repository that has no record for the branch create one (a `handmade` record, as
   `core/local/branches.ts` already knows how to keep), or is it accepted for that call alone?
4. What does `request_merge` answer when `repo` names a repository the session never opened — a refusal
   reason, or the existing `error (git)`?

Until then the fallback stands: be in the repository, or record the branch.