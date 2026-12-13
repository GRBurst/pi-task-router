# Issue: worktrees default to a sibling of the repository, not inside it

Status: open — a default nobody chose, and one the operator asked to change. `core/settings.ts:126`:

```ts
worktrees: { enabled: "auto", root: "../{repo}.worktrees", branchPrefix: "lm/", removeAfterMerge: true }
```

`core/local/worktree.ts:22-23` builds the path as
`join(resolve(repo, root.replaceAll("{repo}", basename(repo))), branch.replaceAll("/", "--"))`, so
work for `~/projects/nix/pi-task-router` lands in `~/projects/nix/pi-task-router.worktrees/<branch>`
— *next to* the repository, not in it. `~/.pi/agent/task-router/settings.json` exists but has no
`worktrees` key, so this default applies silently; nothing reports which setting produced the path.

## 1. Why it is a reasonable default

A checkout nested inside the repository is visible to every source filter that walks the repository:
a nix build, a `git add -A`, a repo-wide grep, a package tarball. A sibling is invisible to all of
them without any ignore rule. That is the whole argument for `../{repo}.worktrees`, and it is a good
one.

## 2. What it costs

1. **Repo-wide tooling at the parent folder descends into duplicate checkouts.** A session whose cwd
   is the parent of several repositories greps, globs and counts the same files once per worktree,
   and hits the per-call output limits on the duplicates.
2. **The ignore rules everyone writes are dead.** `.worktrees/` in a repository's `.gitignore` and
   in `.git/info/exclude` can never match, because the directory is outside the repository. They read
   as if the project expected nested worktrees and quietly do nothing.
3. **The project convention and the tool disagree.** A project whose `AGENTS.md` says "worktrees
   should be local inside the repo under `<repo>/.worktrees` and gitignored" gets the opposite, and
   an agent following its own instructions writes ignore rules that never fire.
4. **A sandbox profile scoped to one repository denies the sibling.** Permission systems that allow
   reads and writes under the repo path refuse `<repo>.worktrees/...` as a separate root, so the
   harness has to be told about a directory that the repository itself never mentions.

## 3. Remedy

1. **Make the default configurable and visible.** Set
   `worktrees.root` to `.worktrees` in `~/.pi/agent/task-router/settings.json` for operators who want
   the repository-local layout, and print the resolved worktree root when a branch starts, so the
   choice is not invisible.
2. **Then clean up the ignore rules** that the sibling layout made dead, or leave them as harmless
   documentation of intent — but not both silently.
3. **Move existing worktrees with `git worktree move <old> <new>`, never `mv`.** A worktree carries
   an absolute path in two places: its own `.git` file and the main repository's
   `worktrees/<name>/gitdir`. `mv` desynchronises them; `git worktree move` fixes both. The gate is
   unaffected either way — it discovers worktrees through `git worktree list --porcelain`
   (`core/local/git.ts:141-150`) — but a moved-by-hand worktree is broken for everything else.
4. **Note the interaction with `removeAfterMerge: true`.** Merged children are deleted, so only
   unmerged worktrees need moving; moving a tree whose branch is mid-merge is the risky case.
## 4. What the operator chose, and the precondition it creates

`worktrees.root` is now set to `.worktrees`, so worktrees land in `<repo>/.worktrees/<branch>` and
costs 1-4 above stop applying. That choice creates a precondition the sibling layout never had:

> **Every repository the router branches in must carry `.worktrees/` in its *tracked* `.gitignore`.**

A nested worktree directory is untracked, so it makes `git status --porcelain` non-empty in the main
checkout, and the gate refuses any merge while that checkout is dirty (`dirty()` at
`core/local/git.ts:236-238`; refusals at `merge.ts:429`, `merge.ts:566`, `planflow.ts:120`,
`planflow.ts:387`). The failure surfaces as a merge refusal with no hint that a directory the
repository never mentions is the cause.

Two things worth recording about meeting it:

1. **A global ignore file is not a substitute.** `core.excludesFile` is a per-machine setting; an
   operator who already keeps hand-written rules in `~/.config/git/ignore` cannot have that file
   managed for them, and a rule in `.git/info/exclude` is invisible to a clone, to CI and to anyone
   else who checks the repository out. The rule belongs in the tracked `.gitignore`.
2. **`git check-ignore` is the wrong probe where an exclude rule already exists.** Where
   `.git/info/exclude` covers `.worktrees`, a `git check-ignore -q .worktrees/probe` check passes at
   the base as well as at the tip, so it cannot show red and the change looks vacuous. Grep the
   tracked file instead: `grep -qx '.worktrees/' .gitignore`.

Coverage at the time of writing: `.worktrees/` tracked in agent-skills, ai-sandbox, ai-usage,
nix-terminal, pi-economics, pi-private, pi-quota-wait, pi-setup, pi-task-router and
pi-terminal-status; outstanding in oci-nix, whose main checkout carries an unrelated uncommitted
edit and therefore cannot take a merge until it is committed or stashed.
