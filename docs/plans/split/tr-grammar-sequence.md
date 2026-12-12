# tr-grammar-sequence: handover

## State of the worktree

- `packages/task-router/core/completions.ts` (committed at `23773e1` and before) evaluates `literal`, `enum` and
  `oneOf` only: `tokenize` (§4.1), `options` (§4.2), `matches` (§4.3), `candidates(node, committed, partial)` (§4.4)
  and `createArgumentCompleter` (§4.5). Erasable TS, no wiring, imported by nothing yet.
- `packages/task-router/test/completions-sequence.test.ts` is committed here at `7c30d29`, red: 7 tests. It was
  written by the previous attempt at this node and left uncommitted; it is the deliverable's test half, so a child
  implements to it rather than rewriting it.
- Baseline, `cd packages/task-router && node --test --experimental-strip-types test/*.test.ts` (node 24.22.3,
  ~95 s): **1655 tests, 1648 pass, 7 fail** — the 7 failures are exactly the new file's tests. Nothing else in the
  package is red, so a green run of the two completions files plus that baseline is the whole proof.

The 7 red tests fail with `TypeError` inside `candidates` (`sequence` has no case, so the function returns
`undefined` and `createArgumentCompleter` iterates it), not with a wrong value. That is the expected red.

## What the child implements (spec §4.4, read the spec only if this is unclear)

Spec: `/home/pallon/projects/nix/.sdd/per_repo_slash_command_autocompletion_specification.md` §4.4 (read-only,
outside the worktree). Budget for this node: ~45 changed lines in `core/completions.ts`.

1. **`sequence` in `GrammarNode`**: `{ kind: "sequence"; steps: readonly { node: GrammarNode; optional?: boolean }[] }`.
2. **The walk** in `candidates`, `i` from 0, `remaining = committed`:
   - `i >= steps.length` → `[]`.
   - `remaining.length === 0` → the candidates of `steps[i].node` **at the cursor**, i.e. `candidates(steps[i].node, [], partial)`
     (the committed tokens are behind the cursor; a `literal`/`enum` returns `[]` once `committed` is non-empty, so the
     slot at the cursor is always evaluated with an empty list). When `steps[i].optional`, also walk on at `i + 1`
     with `remaining = []` — that is how a partial reaches the slot behind an unfilled optional slot.
   - `remaining.length > 0` → when the step **accepts** `remaining[0]`, walk on at `i + 1` with
     `remaining.slice(1)`; and when `steps[i].optional`, also walk on at `i + 1` with `remaining` unchanged (skip the
     optional slot).
   - Walk-on means the same function over `steps.slice(i + 1)`, so the nested-optional order is: this slot's candidates
     first, then whatever lies behind it.
3. **`accepts?: (token: string) => boolean`** on the `literal` and `enum` node types, read only by a parent walk:
   a step accepts a token when
   - `literal`: `accepts ? accepts(token) : token.toLowerCase() === node.value.toLowerCase()`;
   - `enum`: `accepts ? accepts(token) : options(node.values).some((o) => o.value.toLowerCase() === token.toLowerCase())`;
   - `oneOf`: some branch accepts it (§4.4 gives no rule for a composite; without this, a `oneOf` step could never be
     filled and every slot behind it would be unreachable);
   - `sequence`/`repeat`: no token acceptance is defined (§4.4 covers `literal` and `enum`); answer `false` and say so
     in a comment.
   `accepts` replaces the default entirely — it is not a filter on top of it (the test `force()("zzz ")` proves both
   directions).

`repeat` stays out of scope: it belongs to a later node.

## Why the tests read as they do

- `force(...)` is §6's `/force` grammar over a fixture model list and the repo's real `EFFORTS`
  (`core/members.ts`: `off minimal low medium high xhigh max`), the model slot `contains` with `accepts: () => true`,
  an optional effort slot, an optional `next`/`session` tail whose `next` literal takes `next:3` through `accepts`.
- §7.4 whole-prefix values: `"anthropic/claude-sonnet-5-5 "` offers `EFFORTS` with `value` = `"anthropic/claude-sonnet-5-5 <effort>"`
  and `label` = the effort alone. This only works with `sequence`, which is why the helper's own §7.4 case could not
  cover a non-empty committed prefix.
- §7.5 the trailing space: without it the model slot is still at the cursor, with it the effort slot is.
- §7.6 `"sonnet s"` → `[{ value: "sonnet session", label: "session" }]`: `accepts: () => true` fills the model slot
  with `sonnet`, no effort starts with `s`, so only the tail's `session` survives.
- The empty prefix offers `off`, both models, `EFFORTS` minus `off`, `next`, `session`: the optional slots are all
  collected (§4.4) and §4.5's first-seen-wins folds the second `off` into the `off` literal.
- A committed prefix that exhausts the grammar (`"off x"`, `"off session "`, `"... high session "`, `"zzz"`) is `null`,
  never `[]`.

## Constraints

- Files: `packages/task-router/core/completions.ts` (the only file to change) and
  `packages/task-router/test/completions-sequence.test.ts` (read; change an expectation only if it contradicts §4.4,
  and say so in the report).
- Forbidden: `core/forceinstall.ts`, `core/shell.ts`, `core/profile.ts`, `core/outcome.ts`. Nothing imports
  `core/completions.ts` yet, so no wiring belongs here (the sibling `tr-command-grammars` wires `/force` and
  `/profile` to it).
- Comments cite the spec section as the file's existing comments do (`§4.4`). No `hasInfix`/regex-match concerns: this
  is TypeScript, not a Nix check.
- Commit with `git -c commit.gpgsign=false commit`; `git config` is refused in the sandbox.