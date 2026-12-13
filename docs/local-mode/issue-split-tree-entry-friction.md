# Issue: entering a split tree — circular budget-gate advice, unverifiable goal truncation, an opaque review verdict

Status: open. Met 2026-12-13 opening the split for the local-main qwen4 change (request node
`local-main-qwen4`, four children). Quotes are from the tool responses and from
`packages/task-router/core/local/`. Companions: `issue-merge-gate-branch-activation.md` (landing
the tree) and `issue-worktree-root-default.md` (the sibling worktree default — still observed:
this node's worktree landed in `../pi-task-router.worktrees/` again).

## 1. The package-budget gate and `split` give circular advice

`start_branch` with an estimate above the package budget (150 changed lines, tier standard)
refuses with:

> size: the estimate of 800 changed lines is above the package budget of 150 changed lines (tier
> standard); split it: call split with at most 5 children, then start each with
> start_branch({parent, child}).

But `split` without an active node refuses with:

> no active node: start the request node with start_branch, or give node

Neither message mentions the way through: start the request node with an estimate inside the
budget (e.g. `{lines: 0, kind: "inert"}`), then split, then start the children. The first refusal's
advice ("call split") is impossible until the second refusal's advice ("start_branch") has been
carried out in a form the first refusal never sanctioned — the operator has to guess that the
request node itself is not what the budget governs. The worked path (inert request node → split →
children) is nowhere in the error texts.

Suggestion: the budget refusal should name the escape ("start the request node with an in-budget
estimate, e.g. kind inert, then call split"), or `split` should accept a not-yet-started node when
given the repo/node context.

## 2. `split` field limits are validated inconsistently; a long `goal` comes back unverifiable

A `split` call whose `summary` exceeds 400 characters fails validation (`expected at most 400
characters`) and nothing is committed. A child `goal` of similar over-length produced no error:
the validation echo came back with goals ending mid-token (one with a trailing ellipsis, at around
300 characters), and from the response alone it is indistinguishable whether the stored goal was
truncated or only the echo was clipped — the failed call committed nothing to check against. A
truncated goal silently loses the file scope and command text a child is supposed to honour, on a
field that is the child's whole brief.

Suggestion: validate `goal` like `summary` (hard error above its limit), or document the limit in
the tool schema so callers compose within it; never clip a contract field without saying so.

## 3. The successful `split` response carries an unexplained review verdict

The split that committed (`docs/plans/split/local-main-qwen4.json`) returned
`"review":{"verdict":"invalid","reasons":[]}`. Nothing in the response says what that verdict
refers to, whether child starts are gated, or what would clear it. The source shows the machinery:
`tree.ts:80` sets `pendingPlanReview` only when the split op carries `review: true`; `tree.ts:148`
then refuses child starts with "the plan review of <node> is pending: start its children after the
verdict"; `tree.ts:85` clears it on a contact of kind `plan-review`, issued through the overseer
(`planreview.ts:107`, verdict `submit_plan_review`, `planreview.ts:65`; an invalid verdict is
re-asked once, `planreview.ts:27`). An operator reading only the response cannot tell whether the
gate is set, which of these paths applies, or that a refusal would only surface at the first child
start.

Suggestion: the split response should carry the gate state and the clearing path (e.g.
`planReview: "pending" | "not required"` and, when pending, how a verdict reaches the node).

## 4. What worked, for the record

- `start_branch` with `{lines: 0, kind: "inert"}` created the request node (branch
  `lm/local-main-qwen4`, worktree in the sibling `pi-task-router.worktrees/`), and `split` then
  committed the plan and listed the four children.
- A bash command that would have committed the same doc straight onto `main` was refused whole,
  pre-execution, with "merging into main goes through request_merge" — correct as a gate, but the
  refusal names neither the branch nor the way out (a docs branch plus the gate), so the operator
  learns it one failed command at a time.
- The tool's own guidance (`start_branch({parent, child})` for split children) matches
  §2.2's corrected form of the companion issue: `start_branch({parent: <node>, slug: <child>,
  repo, goal, check})` starts or re-activates a child.