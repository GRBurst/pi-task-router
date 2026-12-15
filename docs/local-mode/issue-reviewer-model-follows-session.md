# The reviewer's model is a session-start snapshot; it should follow the session, and a command should be able to change it

Status: **partly built 2026-12-15**, on branch `feat/force-reviewer` (from `a3539db`, not yet merged to `main`). §3 b is built: `/force reviewer <member> [effort] [next[:N] | session]` overrides the reviewer for the session or for the next N review runs — member names only, counted per run at its first started attempt — for the five review roles that submit a verdict (`merge`, `delta`, `plan-review`, `spot`, `integration`) and not for `plan-author`, `corrective`, `steer`, `fit`, the fixer or routed spawns; it sits above the budget ladder on the legacy gate (never charged against `overseer.budget`) and above the class→tier→`localFirst.reviewers` map and the quota downgrade on the local-first gate, below the class selection, so it changes who reviews and never whether. It has its own session entry (`task-router/force-reviewer`), its own `force` lines (`target`, `member`) and the `review` lines' `forced`, `forceSource`, `routedModel`, `routedEffort` (`docs/outcome-log.md`, the ° note; no `v` bump), and `docs/task-router.md` plus the `docs-force-reviewer` module-eval case pin it.

A follow-on landed on branch `fix/approval-member-rank` (from `b0a8448`, commit `de7a18d`, not yet merged to `main`): the
approval of an overridden review now says who reviewed (owner, 2026-12-15). The `task-router/approval` entry of a review that
ran under the override records the member and the model that ran beside the class's reviewer, and that approval is ranked by
the family of the model — the part of the id after the `/` names it, D127's one rule (`familyOf`, `core/strategy/reviewer.ts`)
— and carries no strength when the id names none, so a merge that asks for a strength does not reuse it while one that asks
for none still does; `rebuild` reads the member, the model and the ranking back after a restart. The run reports that it ran
under the override (`RunResult.forced`, `core/local/overseer.ts:92`: the override's source and the routed pick it replaced),
which is the only signal that separates it from the other ways the member is replaced — a quota downgrade, a budget fallback,
the legacy gate's ladder — none of which change the entry, and the quota fallback still records no member. The class's own
reviewer stays on the entry beside them, and the legacy gate's entry, which records no reviewer at all, is untouched.

§3 a — the reviewer derived from the session's model or profile, through the live settings rather than the `session_start` snapshot — was refused by the owner on 2026-12-15, and with it the plan's out-of-scope list: live settings, a settings key, the status line, completions, `mergeGate.fixerMember`. What stands: the reviewer is still a snapshot (§1), so the operator's original scene — a frontier reviewer running out of credits mid-session, or a session that switches model — is met only by the command override, which the session has to ask for; `overseer.member` and `fallbackMember` stay the default and the fallback, and the issue is not closed.

One limitation of the same class stands, on purpose: the quota downgrade (`core/local/overseer.ts:459`, `dropped`) replaces the
member the way an override does and still leaves the class's strength on the approval, so a change reviewed by a weaker member
after a downgrade is reused at the strength the class asked for. It is not fixed here — it is outside the owner's 2026-12-15
decision, which reached the override only — and closing it means ranking approvals beyond the override, which changes the
no-override path: a downgrade's approval would rank lower and be reviewed again, a qwen reroute's would rank at the cloud
reviewer's family, and a legacy-gate entry would gain a strength.

An operator's cloud reviewers ran out of credits. Three merge attempts of one
branch failed — opus (16.8 min), opus (29.6 s), sonnet (10.2 s), the last
reported `review-unavailable` — and the reviewer's model could not be changed
for the session that was running, though the lever exists in the settings. Two
changes are asked for: pick the reviewer's model from the session's live
context instead of a snapshot taken at `session_start`, and let a command
override it for a session or for the next spawn.

## 1. What happens today

Settings are read once, in the guarded body pi runs at `session_start`, and the
object is captured for the session
(`packages/task-router/index.ts:14`):

```ts
const { settings, problems } = loadSettingsReport(join(agentDir, "task-router", "settings.json"));
install(p as unknown as PiLike, { agentDir, settings, problems, servingFetch: … });
```

The reviewer's member is read from that capture when a review runs
(`core/local/overseer.ts:190-196`):

```ts
const room = !capped || (b.opusUsed < s.overseer.budget && …);
if (room) return { member: s.overseer.member, effort: s.overseer.effort };
return role === "steer" ? "skip" : { member: s.overseer.fallbackMember, effort: s.overseer.fallbackEffort, fallback: "budget" };
```

So `overseer.member`, `overseer.fallbackMember` and `mergeGate.fixerMember` are
real levers — an operator pointed all three at a local member — but editing the
settings file mid-session changes nothing for the running session; the next one
reads it. A session that starts while the frontier reviewer has no credits left
cannot review at all, and nothing in the session reports that the choice came
from a snapshot (`docs/task-router.md:1089` the budget, `:1489` the member).

## 2. The command that exists does not cover it

`/force` overrides the model for spawns — for the session or for the next N —
and wins over everything else (`docs/task-router.md:135`,
`core/forceinstall.ts:91`):

```
usage: /force <model> [effort] [next[:N] | session] | /force off | /force
```

Line 22 of the same file rules the reviewer out:

```ts
const NOT_FORCED = "overseer reviews are not forced (they use overseer.*)";
```

and the settings' own `force.model` is resolved once at session start
(`core/forceinstall.ts:139-150`), so even the part that works is a snapshot.

## 3. What is asked

**(a) The reviewer's model from the session, not from a snapshot.** Resolve the
reviewer when a review runs, through the live settings rather than the captured
object, and default it from the session's context: the model the main session is
on, or at least the profile in force. A session running on a local model would
then review locally, and a session that switches model with `/model` would
follow. `overseer.member` stays the fallback when nothing in the session says
otherwise.

**(b) A command that overrides the model for a session or the next spawn.**
Either extend `/force` to the reviewer (`/force reviewer <member> [effort]`) or
add a command of its own; it should say whether the override lasts for the
session or for the next spawn, and it should be recorded — the review events in
the outcome log already carry the member they ran on
(`docs/outcome-log.md`).

## 4. What it would touch

`core/local/overseer.ts` (`pickMember` and the budget loop), `core/forceinstall.ts`
(`NOT_FORCED`, the command's parse), wherever the captured settings are read (a
live getter instead of the snapshot), `docs/task-router.md` (the overseer budget
and the `/force` sections), and a check with a negative case in
`checks/module-eval/cases/` — every assertion's message starts with
`pi-task-router:` (this repository's rules).

## 5. Open questions

- Derived from the main model or from the profile? They are not the same thing:
  a card's tier can place a child above or below the session's model.
- What should happen when the session's model is the one without credits — the
  case that started this? A derived default would review on the model that
  cannot run.
- Does the override cover `mergeGate.fixerMember` and local-first's reviewer
  classes (`docs/task-router.md:482-540`), or only the legacy `overseer.member`?
- Is a derived default recorded as such? A new field in a review event is a
  change of the outcome log's schema, which this repository owns
  (`docs/outcome-log.md`).

## 6. Not this issue

Keying the reviewer on the branch's author kinds — a `mechanical` diff reviewed
locally, an `implement` diff by the frontier model — is a different question:
`issue-reviewer-per-profile.md`. This one is about *when* the reviewer's model is
chosen and *who* can change it.
