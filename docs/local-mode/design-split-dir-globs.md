# Design: a split contract's directory entry means the directory and its subtree

Status: proposed 2026-12-13; the owner picked approach C. Resolves asks 1 and 3 of
`issue-split-record-dir-globs.md`; ask 2 (a re-record path) is met by the read side and stays a note.

## Intent and why

A split child's contract (`files`, `forbidden`) is matched against *file paths* by the merge gate, but a
record may list a *directory*: `checks/module-eval/`. `globMatch` (`core/glob.ts:2`) compiles a trailing
slash to `^checks/module-eval/$`, which matches only that literal string and never a file below it. The
split's own validation (`validateSplit` → `insideGlobs`, `core/local/split.ts:26,63`) compares entry
strings, so the same record passes at split time and detonates at merge time
(`core/local/merge.ts:625`), when no op can revise the record (spec TREE-4, TREE-14; S37).

## Goals

1. A contract entry that names a directory means that directory and everything below it, at the split and
   at the gate.
2. Split validation and the merge gate read a contract entry with the same semantics.
3. A record written before the change still merges: a session's tree is replayed from its entries, and the
   operator cannot be asked to re-split a node that is already split.

## Non-goals

- **No new tree op** to revise a committed split record. The read side makes a stranded record mergeable;
  the exported JSON of an old record keeps its literal `dir/`, which is cosmetic (the exports are
  record-keeping, `D85`).
- **A bare directory name stays a literal path.** `checks/module-eval` without the slash is
  indistinguishable from a file of that name in the record; the router does not stat the work tree at
  split time, and a guess (no extension, no wildcard) would refuse real files such as `Makefile`.
- **Validation does not decide which files a child will change.** That stays the gate's business;
  TREE-14 remains the backstop.
- **`globMatch` keeps its semantics** for everything that is not a contract entry: risk globs, inert
  globs, the policy's path rules and `publicApiGlobs` all call it (`core/verify.ts:41`,
  `core/local/merge.ts:763,919`, `core/local/planflow.ts:441`, `core/importance.ts:17`).

## Constraints

- `globMatch` compiles `**/`→`(?:.*/)?`, `**`→`.*`, `*`→`[^/]*`, `?`→`[^/]`; `dir/**` therefore
  compiles to `^dir/.*$`, which is the subtree. (An earlier revision of this line listed a `*/`→`(?:.*/)?`
  rule that `core/glob.ts` does not have.)
- The tree is a pure fold of tree ops (`core/local/tree.ts` header) and the `docs/plans/split/*.json`
  files are exports of it: a fix in a recorded JSON does not reach the gate (verified in the issue).
  The fix therefore lives in the code path — the write of a record and the read of one.
- `contractOf` (`core/local/tree.ts:180`) is the single read of a node's contract; it feeds the gate, the
  child brief (`core/local/package.ts:110`), the ladder and the corrective diff checks
  (`ladderdrive.ts:122,167,210`, `corrective.ts:88`, `install.ts:203`).
- Tests: `packages/task-router/test/` runs under `node --test --experimental-strip-types test/*.test.ts`;
  `checks/typecheck` runs `tsc --noEmit --strict` over every `.ts` file of the package. Tests first: the
  failing check names the case before the change exists.

## Approaches

| | Approach | Trade-off |
| --- | --- | --- |
| A | Normalize on write only (`normalizeSplit`) | The export becomes unambiguous, but records already written — a resumed session, the stranded `golden-module` tree — stay unmergeable, and validation still probes with the old semantics |
| B | Tolerant read only (`contractOf`, `insideGlobs`) | Old and new records both work, nothing is rewritten; the committed JSON keeps the ambiguous entry |
| **C** | **Both, through one helper** | Write: the record says what the gate matched. Read: pre-change records merge and validation agrees with the gate. Two application points, one definition |
| D | Make `globMatch` itself directory-aware | One-line diff, but it silently widens every other caller listed under non-goals |

**Chosen: C.** It answers asks 1 and 3 with one definition, and it retires ask 2's urgency: a record that
is already wrong merges without a new op. A and B each leave half the failure in place; D trades a
targeted fix for a change of semantics in five unrelated matchers.

## The design

1. **One definition** in `core/glob.ts`: an entry that ends in `/` denotes the subtree, `entry + "**"`;
   anything else is returned unchanged. Idempotent, so applying it twice is the same as once, and entries
   that already end in `**` are untouched.
2. **Write** — `normalizeSplit` (`core/local/split.ts:86`) maps a child's `files` and `forbidden` through
   it, so the committed `docs/plans/split/<node>.json` holds `checks/module-eval/**`.
3. **Read** — `contractOf` returns the child's record with both lists mapped through it, as a fresh object
   (the tree stays verbatim). Every consumer sees the subtree: the gate's scope check, the child's brief,
   the ladder and the corrective checks.
4. **Validation** — `insideGlobs` maps the contract's entries through it before probing, so a child entry
   `checks/module-eval/x.ts` is inside a parent contract of `checks/module-eval/`, and a child that names
   the directory itself is inside a parent contract of `checks/module-eval/**`. The entry probed is mapped
   too, as the review of the first commit found: a child naming `src/form/` against a contract of
   `src/form/*` was accepted as the literal directory (where `[^/]*` matches empty) and refused as the
   subtree it denotes. Both sides now read the same way, so validation cannot accept a child that reaches
   deeper than its parent's contract.
5. **A forbidden directory forbids the subtree**: `dir/` in `forbidden` currently forbids nothing and
   after the change forbids everything below it, which is what the entry reads as.

## What is left to the builder

- The helper's name and its exact placement (the design asks for one definition in `core/glob.ts`).
- Whether `contractOf` normalizes directly or a narrow `contractEntries()` sits beside it; normalizing in
  `contractOf` is the design's preference, provided no caller compares the returned record by identity.
- Which tests carry it: `test/lf-split.test.ts` for validation and normalization, and the merge-side rig
  (`test/merge-rig.ts`, `test/local-merge-refuse.test.ts`) for the gate reading a record written with a
  trailing slash. Each assertion needs a negative case, per the repository's rule.