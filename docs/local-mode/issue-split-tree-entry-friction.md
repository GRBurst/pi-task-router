# Issue: entering a split tree — circular budget-gate advice, mismatched text limits, an opaque review verdict

Status: **§1 and §3 fixed 2026-12-15** on branch `split-entry-friction`, landing through the merge gate; **§2 stands** — the
owner is deciding the 400 vs 300 character limits, and its echo half (§2.1) is pi's, not this repository's. §1: a `start_branch`
refusal whose estimate the call gave now names the way through — start the node with an estimate of kind `plan`, then split, then
the children. That is every start but one: a package of a recorded split takes its estimate from the plan and the call may not
give one, so it keeps the old text (review F2: the predicate is `pkg === undefined`, not "no `parent`" — a slug that is no
package of its parent's split takes its estimate from the call too, and kept the circular advice until then). The route is *not*
unconditional and the text does not promise it: a root whose E16 is `opus` still answers `split` with `ROOT_PLAN_BY_AUTHOR`,
naming `plan_request` — that refusal names its own way out, so it is not circular, and the caveat lives here rather than in the
refusal. §3: the split reply's `review` keeps `verdict` and `reasons` and adds `meaning` (what the outcome was — an `invalid` one
is the re-ask that failed, the plan standing), `state` (`"cleared"` or `"pending"`) and `childrenMayStart`. The state is read
from the tree after the review (`pendingPlanReview`, CON-12), never derived from the verdict. Of the two exceptions §3 below
names, only one is real (review F1): a contact refused for a node the ladder stopped (`tree.ts:85`, CON-7) leaves
`pendingPlanReview` set, so that reply says `"pending"` and `meaning` names the cause; a contact the store drops on a stale
instance (`planreview.ts:122`) does not — `treestore.ts` moves the tree before it appends, so that tree is already cleared, and
the live instance closed the review at its start. `submit_split`'s reply carries the same object, and its message to the main
says the gate stands and why — a stopped node's never clears, so it promises no clearing — instead of telling the main to start. Pre-existing, not from this branch: the pending-review gate covers `start_branch({parent, child})` only — `startNode` finds a package by `slug` (`branchtool.ts`) without `startable`, so a slug start is not refused during a review window; a real ladder stop sets the node `blocked` (`ladderdrive.ts`), which the start's parent-state check refuses, so only a synthetic ladder-only stop in the tests reaches it. `childrenMayStart` and the no-child-start wording cover the `child:` form; the ungated slug path stands as a follow-up. Follow-up, untouched here: `core/prompt.ts:71` still tells
the coordinator "above the budget, split it" with no way through. Met 2026-12-13 opening the split for the local-main qwen4
change (request node
`local-main-qwen4`, four children). Quotes are from the tool responses and from
`packages/task-router/core/local/`. Companions: `issue-merge-gate-branch-activation.md` (landing
the tree) and `issue-worktree-root-default.md` (the sibling worktree default — still observed:
this node's worktree landed in `../pi-task-router.worktrees/` again). The first version of this
doc carried two wrong claims (goal clipped in storage; child starts gated pending review); the
merge-gate review traced the source and corrected both — fixed in place, per the companion doc's
convention.

## 1. The package-budget gate and `split` give circular advice

`start_branch` with an estimate above the package budget (150 changed lines, tier standard)
refuses with:

> size: the estimate of 800 changed lines is above the package budget of 150 changed lines (tier
> standard); split it: call split with at most 5 children, then start each with
> start_branch({parent, child}).

But `split` without an active node refuses with:

> no active node: start the request node with start_branch, or give node

Neither message mentions the way through: start the request node with an in-budget estimate, then
split, then start the children. The SIZE-4 comment in `branchtool.ts` exempts estimates of kind
`plan` and `inert` from the budget. Of the two, `plan` is the right one for a request node that
will be split: `startNode` classifies `estimate.kind === "plan"` as node kind `plan`, and the node
kind is an input to `strategy.points` (the plan-review due). `{lines: 0, kind: "inert"}` also
passes the gate — this session used it — but classifies the node as kind `leaf` with tier `inert`,
a misclassification for a node that is about to become a tree.

Suggestion: the budget refusal should name the escape ("start the request node with a plan
estimate, then call split"), or `split` should accept a not-yet-started node when given the repo
and node context.

## 2. Text limits differ between tools; echo clipping is indistinguishable from storage truncation

Facts, verified against the source: `split` validates `summary` and a child's `goal` at the same
400-character limit (`splittool.ts:33,39`; `split.ts:13` `MAX_TEXT = 400`, applied at `:40` and
`:57`), and `normalizeSplit` copies `goal` unchanged (`split.ts:89`) — nothing is clipped in
storage. `start_branch`'s `goal` and `check` cap at 300 (`branchtool.ts:24-25`). Two frictions
remain:

1. **The argument echo clips without saying so.** A child `goal` came back ending in an ellipsis,
   indistinguishable from storage truncation — and because the call that failed had committed
   nothing, there was nothing to compare against. The clipping is not the router's: its own
   refusal reads "must be 1 to 400 characters" and its success reply carries no child goals
   (`splittool.ts:270-271` replies with `{node, commit, file, children, review}`). The clipped echo
   is pi's argument and schema validation error (`expected at most 400 characters`, followed by the
   "Received arguments" echo). Suggestion, for pi's validation: mark the clipping in the echo (e.g.
   `[echo clipped]`), or echo the value verbatim.
2. **The limits differ between the two tools that compose the same brief.** A child's `goal` is
   1–400 characters at split time and 300 at start time. An operator who composes the brief to
   the 400 limit and later passes it to `start_branch` meets a ceiling nobody mentioned.
   Suggestion: align the limits, or document both.

## 3. The split response's review verdict says nothing about what it means

The successful split (committed `docs/plans/split/local-main-qwen4.json`) returned
`"review":{"verdict":"invalid","reasons":[]}`. The source shows what that actually is: `splitNode`
waits for the review before replying (`splittool.ts:73`: `const { pending, ...v } = r.value,
{ review, amended } = await pending();`), the review's `finally` block records the plan-review
contact (`planreview.ts:117-119`), and that contact clears `pendingPlanReview` (`tree.ts:85`,
`const { pendingPlanReview: _, ...rest } = n;` — "the plan review's contact is its verdict
(CON-12): the children may start"); `tree.ts:80` sets the gate only when the split op carries
`review === true`. So a reply carrying `review` normally means: the review finished, the gate is
cleared, the plan stands, and children may start — and `verdict: "invalid"` means the verdict was
still invalid after the one re-ask (`planreview.ts:27`, `:65`). Two exceptions leave
`pendingPlanReview` set although the reply carries `review`: the contact op is refused for a node
whose ladder has stopped (`tree.ts:84`, before the gate is cleared at `:85`), and a contact the
store refuses on a stale instance is dropped silently (`planreview.ts:122`, the empty `catch`).

The complaint narrows to: none of this is in the reply. An operator holding
`{"verdict":"invalid","reasons":[]}` cannot tell whether it is a cleared or a pending state, what
`invalid` means, or whether child starts are gated — and the answers are the opposite of what the
words suggest, findable only in the source. Suggestion: the reply should carry the gate state and
the verdict's meaning (e.g. `planReview: {state: "cleared", verdict: "invalid after re-ask",
childrenMayStart: true}`).

## 4. What worked, for the record

- The route `start_branch` (request node) → `split` → children worked end to end. The escape used
  was `{lines: 0, kind: "inert"}`; per §1 a `plan` estimate is the right one for a node that will
  be split — inert classified this request node as kind `leaf` with tier `inert`.
- A bash command that would have committed a docs file straight onto `main` was refused whole,
  pre-execution, with "merging into main goes through request_merge" — correct as a gate, but the
  refusal names neither the branch nor the way out (a docs branch plus the gate), so the operator
  learns it one failed command at a time.
- The tool's own guidance (`start_branch({parent, child})` for split children) matches the
  companion issue §2.2's corrected form: `start_branch({parent: <node>, slug: <child>, repo, goal,
  check})` starts or re-activates a child.
