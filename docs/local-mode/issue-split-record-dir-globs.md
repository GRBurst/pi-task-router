# Issue: split records with directory globs are unmergeable — and unrevisable in-session

Context: the local-main rename work (December 2026), `golden-module` grouping of the
`local-main-qwen4-r2` tree. A completed, check-green child could not be merged, and no
exposed tool can fix the cause.

## What happened

The `local-main-qwen4-r2.golden-module` node was split into two children (`golden`,
`module`). Their `files` contracts listed directories with trailing slashes:
`checks/router-golden/`, `checks/module-eval/`, `packages/task-router/test/golden/`.

- Split validation accepted them: a child's directory entry matched the parent's own
  directory entry string-for-string (the directory string matches its own strict regex).
- The merge gate then refused the completed `golden` child branch (scope): *"the node
  changes files outside its package contract: checks/router-golden/generate.ts,
  checks/router-golden/golden.txt"* — while the child's own record check was green.

## Mechanism

- `globMatch` (core/glob.ts:2) compiles globs to anchored strict regexes: `**`→`.*`,
  `*/`→`(?:.*/)?`, `*`→`[^/]*`. A trailing-slash entry like `checks/router-golden/`
  becomes `^checks/router-golden/$` — it matches only the literal directory string, never
  a file below it. There is no directory-entry semantics.
- The merge gate's scope check (core/local/merge.ts:620-626) requires every changed path
  (minus split plan files) to match `pkg.files` and no `pkg.forbidden` glob. `pkg` is the
  node's record in its parent's split, read from the in-memory tree
  (`contractOf(p.tree.tree(), pkgNode)`).
- The tree is a "pure fold of tree ops" replayed from the session's `task-router/tree`
  entries (tree.ts header). The `docs/plans/split/*.json` files are record-keeping
  exports: editing or committing corrected globs there does not reach the gate. Verified
  empirically: the refusal persisted after committing the source-side fix.
- No op revises a split record. TreeOps (tree.ts:35-42): add / state / split / contact /
  ladder / fit / batch / batch-review / mqfix / rebase. `split` is refused on an
  already-split node (tree.ts:79) except router-internal review amendment. No
  revise or abandon is exposed to a session.
- Consequence: a split committed with directory-glob contracts is permanently
  unmergeable for any file below those directories, for the lifetime of the session.

## Blast radius (this tree)

- `golden` (D1): work complete, record check green; merge refused (scope).
- `module` (D2): same defect (`checks/module-eval/`), before it even started.
- `golden-module`→r2: r2's record for `golden-module` carries the same three directory
  globs. Its grouping check also requires
  `! grep -n "qwen-local" modules/task-router.nix checks/module-eval/cases/task-router.nix`
  — and the case files are unreachable under any contract (both the module child and
  golden-module use directory globs for `checks/module-eval/`), so the grouping cannot
  pass its own check even with minimal children.
- r2→main: r2's own check greps the same files; and a node with a started child that is
  not merged yet is blocked by it (merge.ts:551-560), so the stranded `golden-module`
  blocks the whole tree from landing.

## Workarounds considered — all fail

1. **Rename/move changed files into covered paths.** A rename's deletion side and
   addition side both appear as changed paths; neither matches a broken directory glob.
   The only file-matching contract entries are the exact ones
   (`packages/task-router/test/golden.test.ts`, `modules/task-router.nix`).
2. **Shrink a child to exact-covered files.** `golden` could merge with a
   golden.test.ts-only diff, but the grouping still cannot: its check requires the
   case files to be qwen-local-free (above), and they are unreachable.
3. **Leave `module` unstarted.** Does not help the grouping check; and `golden-module`
   itself is a started-unmerged child of r2, which blocks r2→main regardless
   (merge.ts:551-560).
4. **Rebuild the remaining work as a new node.** r2→main stays blocked by the stranded
   child; no abandon op is exposed to clear it.
5. **Hand-editing session tree state.** Outside sanctioned tooling; fragile. Not done.

## Asks

1. **Normalize directory globs at split time.** When accepting a split record, rewrite
   entries ending in `/` to `entry + "**"` (or make the scope check treat a
   trailing-slash entry as that directory and its subtree). One place: splittool
   validation or the gate's contract read.
2. **A re-record path for committed splits.** An op or documented procedure to correct
   an in-session split record — the json exports exist for exactly this bookkeeping.
3. **Align split validation with merge scope.** Validation should check child entries
   the way the gate will match them (against file paths), not string-match directory
   entries against each other. The current asymmetry lets a broken contract through at
   split time and detonates it at merge time, when nothing can be done about it.