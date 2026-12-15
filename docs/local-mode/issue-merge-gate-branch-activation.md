# Issue: landing a split tree from a session that spans several repositories

Status: **partly fixed 2026-12-15**, `main` at abe1233. §2.1, §5.1 and §7's second line are done:
`request_merge` resolves a named branch's repository against the branch records, refuses a name that
more than one repository holds with every holder named instead of picking one, and names the repository
in the merged detail. One correction the review forced: only a *live* record counts — a merge leaves its
record at `merged`, and a settled one would make every other repository's same-named branch ambiguous
for good. §5.2 is met for a *named* branch only; with `branch` omitted the answer is still the
newest-put record (`branches.ts`: `active: () => latest(["active"])`), so §7's third line stands. §2.2
–§2.4, §5.3–§5.5 and §6 stand. The `repo` parameter deferred from §5.1, and the limit the live-record
rule leaves — a worktree removed by hand mid-session keeps its record `active` until the next
`session_start` — are recorded in `issue-request-merge-repo-param.md`.

Two claims below were wrong when first written and are corrected in place
(§2.2, §5.3) after the route that works was found (§8); the rest stands. Triggered by applying a
per-repository specification to a folder of repositories: three repositories were changed, two
merged through the gate on the first try, and `pi-task-router`'s split tree took four merge
attempts, one scope refusal and two review passes to land. Everything below quotes the router's own
source under `packages/task-router/core/local/`.

## 1. Summary

A session whose cwd is a *folder of repositories* rather than one repository can start and finish
work in several repositories, but only one repository's branches can ever reach `main` from it, and
which one is decided by an implementation detail (which branch record was put last) rather than by
the operator. The failure surfaces only at merge time, after the work is done and tested.

## 2. The problems

### 2.1 `request_merge` is cwd-bound, but only on one of its two paths

`merge.ts:505-511`:

```ts
const active = p.branches.active() ?? p.branches.latest(["fixer", "blocked"]);
if (typeof input.branch === "string" && input.branch !== "") { repo = await git.root(cwd); branch = input.branch…; }
else if (active) { repo = active.repo; branch = active.branch; }
```

With `branch` given, the repository is `git.root(cwd)` (`git.ts:127-131`, `git rev-parse
--git-common-dir`), so from a non-repo cwd the call fails with `status: error (git)` /
`<cwd> is not in a git repository`. With `branch` omitted the repository comes from the active
branch record and works fine.

The tool schema exposes only `{branch, summary}` (`merge.ts:960-968`, `additionalProperties:
false`), so there is no way to name the repository on the path that needs it. **The one parameter
that looks most useful is the one that breaks outside a repository.**

Activating a worktree does not help: re-running `start_branch` for an existing branch re-puts the
record, but the cwd is unchanged, and the `branch` path still resolves the repository from it.

### 2.2 A started package child cannot be re-activated by the documented form *(corrected)*

The `{parent, child}` form is refused once the slug is in the node's `started` list (`tree.ts:151`
`is started already`), and only `startBranch` puts a record (`worktree.ts:164,175`).

**The correction:** the other form *does* re-activate an existing child.
`start_branch({parent: <node>, slug: <child>, repo, goal, check})` is accepted —
`branchtool.ts:105-108` allows "its start **or its re-activation**" — it re-reads the worktree path
from git and re-puts the record, so a following bare `request_merge()` resolves `active.repo`. The
`check` argument is ignored for a split child; the split's own check runs. So the window is not
closed for good, it is just undiscoverable: the error message for the refused form says nothing
about the form that works.

### 2.3 The red run makes a whole-suite branch check vacuous

`merge.ts:705-708`:

```ts
const orthogonal = g.extraChecks.length > 0 || red === "failed";
if (choice.orthogonal && !orthogonal) return done("refused", "check",
  `an elevated change (…) needs an orthogonal check: ${why}`, commit);
```

The red run (`merge.ts:672`) re-runs the branch's registered check *at the target*. A check such as
`node --test test/*.test.ts` passes at the target too, because the repository's pre-existing tests
still pass there, so `red === "passed"` and an `elevated`/`coupled` change is refused for want of an
orthogonal check.

The refusal is correct — the check genuinely proves nothing — but the natural check for a repository
*is* its whole suite, so the operator has to know to register the new test file instead. This cost
one round trip on the first repository before the cause was found in the source.

### 2.4 A cumulative branch diff is measured against the package contract

`merge.ts:611` takes `st = git.numstat(repo, target.sha, commit)` and `merge.ts:624-626` refuses any
file outside the node's contract. `targetOf` (`merge.ts:517`, TREE-7 a) makes a package child's
target its *parent node's branch*, so the intended measurement is the child's own work.

That only holds if the children merge into the node **in order**. With three children stacked on one
node and none merged, the last child's diff is `main...child3`, which carries children 1 and 2's
files — files its own contract forbids:

```
status: refused (scope)
the node changes files outside its package contract (tr-autocomplete.tr-command-grammars):
packages/task-router/core/completions.ts, test/completions-sequence.test.ts, test/completions.test.ts, test/fake-pi.ts
```

## 3. Routes tried from the non-repo session

| Attempt | Result |
| --- | --- |
| `request_merge({branch})` | `error (git)` — cwd is not a repository (§2.1) |
| `request_merge()` bare | resolves to whichever record was put last, not the one wanted (§5.2) |
| `start_branch({parent, child})` again | `tr-autocomplete.tr-command-grammars is started already` (`tree.ts:151`) |
| `split` the node again | `node tr-autocomplete is split: only an active node splits` (`splittool.ts:233`) |
| `plan_request` for a fresh tree | `error (git)` — cwd-bound like `request_merge` (§2.1) |
| `start_branch` with a plain slug | `the estimate of 250 changed lines is above the package budget of 150` |
| `git merge --ff-only` in the node's worktree | `merging into lm/tr-autocomplete goes through request_merge` (`gitcmd.ts:474`; the guard covers main *and* open parent branches, `install.ts:375`) |
| `start_branch({parent, slug, repo, …})` | **works** — re-activates the child (§2.2, §8) |

The tree was stranded for most of the session on the strength of the first seven rows, although the
eighth was always available.

## 4. Instruction improvements

For agents driving the router across several repositories:

1. **Merge each package child the moment its suite is green.** Not at the end of the session. The
   record that `request_merge` resolves is the newest one, and a later `start_branch` in another
   repository takes it over.
2. **Register a check that is red at the target.** Name the new test file, not the repository's
   whole suite (§2.3).
3. **Prefer a session whose cwd is the repository.** A session spanning a folder of repositories can
   only land one of them without the re-activation dance (§2.1, §8). If the work spans repositories,
   run one session per repository.
4. **Declare every file a package touches in its contract, including test doubles.** A test fake had
   to grow the new hook field, and no child declared it; the scope refusal was right, and a contract
   cannot be widened once the split is made (§8).
5. **Merge the children in order.** Stacking child *n+1* on child *n* without merging *n* first makes
   the later diffs cumulative (§2.4).
6. **Do not let the router's own bookkeeping ride into a branch.** Split records and handover notes
   under `docs/plans/split/` land in the child's diff, and the leak check rejects a tracked file
   containing an absolute home path — which is what a handover note naturally contains (§8).

## 5. Product improvements

1. **Let `request_merge` name the repository** (`repo` or `worktree`), or resolve `branch` against
   the branch records before falling back to `git.root(cwd)`. The record already knows the repository
   and the worktree; the `branch` parameter simply does not consult it. This alone would have made
   the whole session straightforward.
2. **Report the ambiguity instead of guessing.** When `branch` is omitted and several repositories
   hold active records, the answer names whichever was put last. Here that silently merged a
   different repository while the caller meant `pi-task-router`; the returned summary text is not
   checked against the diff either.
3. **Accept the documented re-activation form.** `{parent, child}` is the form the split vocabulary
   suggests and it is refused (`tree.ts:151`), while `{parent, slug}` silently does the right thing.
   Either accept both or make the refusal name the other one. *(Corrects the earlier suggestion to
   "re-activate an already-started child": that already works.)*
4. **Name the fix in a scope refusal.** The message lists the offending files but not that they came
   from unmerged siblings, nor that the remedy is to merge the siblings first.
5. **Consider measuring scope against the child's own base** rather than the target when the child's
   branch is stacked, so a late child is not judged on its predecessors' files.

## 6. Follow-up: make the review agent visible

The gate's review runs as an internal step; an operator watching a merge sees `status: merged` and
nothing else — not what the reviewer was asked, what it read, or how it reasoned. The author wants to
*see* the review agent.

Follow-up: spawn the review agent through the **actor-subagents** extension (in `pi-setup`) so the
reviewer is a visible actor in the roster rather than a silent sub-step, and its verdict is
observable while the merge is in flight. Related: `request_merge` is itself invisible until the gate
is on — it is registered by the router (`install.ts:438`, gated on `install.ts:131`), its definition
sets no `exposure` (`merge.ts:972-987`), so it takes pi's default `direct` and is only declared while
active.

## 7. Reproduction

```
# a session whose cwd is a folder of git repositories
cd ~/projects/nix                       # not a git repository
start_branch({repo: "~/projects/nix/pi-task-router", …})   # works: repo is a parameter
request_merge({branch: "lm/some-branch", summary: "…"})    # error (git): cwd is not a repository
request_merge({summary: "…"})                             # merges whatever record was put last
```

## 8. What worked, and what it still cost

The route that lands a stacked tree from a non-repo session, repeated per child in order:

```
start_branch({parent: "<node>", slug: "<child>", repo: "<absolute repo path>", goal, check})  # re-activate
request_merge({summary: "…"})                                                                # bare: repo from the record
```

With that route all three children merged into the node and the node's tree became landable. What it
still cost, in order:

1. **Package 1** merged on the first attempt.
2. **Package 2** was refused by the review: an absolute home path in a handover note under
   `docs/plans/split/` (the leak check, `checks/leak/default.nix:34`, scans every tracked file), and
   the split's own bookkeeping JSON in the same diff. Both had to be `git rm`'d. The review also
   found that two code paths (the optional-step skip, a branch's `accepts`) were unobservable
   because the grammar put every optional step last, and asked for tests with a slot *behind* each.
3. **Package 3** was refused on scope for one file: the test fake had grown the new hook field and
   the child's contract did not name it. The contract cannot be widened after the split
   (`splittool.ts`), so the hook had to be read through a local accessor in the test files instead.
   The review then found two blocking defects in the code itself (a cap applied before filtering,
   and tests handing `unknown` to a typed helper) and two non-blocking ones.
4. **A node-level fix waited on the tree.** The strict typecheck (`checks/typecheck/default.nix`,
   `tsc --noEmit --strict` over every `.ts` file of the package) failed on package 1's test file —
   four `TS2531` errors, calling `.map()` on a completer result typed `… | null`. Only package 3's
   merge could have carried that file, and its contract forbade it, so the fix had to be a node
   commit made after the children were in. A node has no merge route of its own while it still has
   unmerged children.
## 9. A check that can never pass looks exactly like a fix that did not work

Eleven repositories needed one tracked ignore rule each, `.worktrees/`. For the last one the check
was written as

```sh
grep -qx '/result*' .gitignore && grep -qx '.worktrees/' .gitignore
```

`grep -x` is a basic regular expression, so `*` is a quantifier on the preceding `t`: the pattern
matches the line `/result` and not the line `/result*`, which is what the file contains. The check
exited 1 in the branch as well as at the base.

The gate cannot tell that apart from a fix that did not land. It reported `refused (check)` and
spawned a corrective agent, which — doing exactly what a corrective agent is for — edited the file
to make the broken check pass, splitting the operator's single `/result*` rule into `/result` and
`/result-*`. The diagnosis was right and the change was wrong: the code was never broken, the test
was. Nothing in the refusal said which of the two it was.

Three things follow:

1. **Write pattern checks with `-F`.** `grep -qxF '/result*' .gitignore` is the version that means
   what it says. The same trap catches `?`, `[`, `+` and `\`.
2. **Run the check in the branch before registering it.** One `sh -c` in the worktree would have
   shown the exit 1 immediately, and a check that is green at the base is worthless anyway (§2.3).
3. **A corrective agent needs the check's own verdict, not just its exit code.** When a check fails
   in both the base and the branch, that is evidence about the check. Telling the agent so would
   have kept it out of the file.
