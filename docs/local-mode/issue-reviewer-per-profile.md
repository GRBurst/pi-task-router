# A reviewer per profile: placement follows the card's kind, the review follows one member

Status: **closed, not built**, 2026-12-15. The ask stays recorded as asked, and §6 is corrected in place:
the "cheaper step" it named does not exist, because the legacy gate has no class at all — which is what §3 of
this issue already said and §6 contradicted. Nothing is built for this issue. See §6.

The router places a child by its card's kind — every lever of `BUILTIN_PROFILES`
(`packages/task-router/core/settings.ts:20`) is per kind, and a consumer's
`profiles.<kind>` overrides one leaf of it without restating the rest
(`core/settings.ts:297`, `core/types.ts:105`) — and then reviews every diff with
one member. An operator whose cloud reviewers ran out of credits asked whether
the reviewer could be defined per profile as well: a `mechanical` child's diff
reviewed locally, an `implement` child's by the frontier model. This issue
records what exists today, what a profile key would need, and why the cost
argument for it is weaker than it looks.

## 1. What was asked for

One reviewer model per router profile, the way the member already is
(`profiles.mechanical.member` names the local model for the `mechanical` kind).

## 2. What exists today

- **Placement is per kind.** `BUILTIN_PROFILES` gives each kind a level, tools,
  skills, a report and a placement; `settings.profiles.<kind>` overrides any leaf
  of it (`core/settings.ts:297`).
- **The review is not.** One overseer serves every review. Its first attempt runs
  on `overseer.member` (`"opus"`) at `overseer.effort`, and once
  `overseer.budget` (15 spawns on that member per session branch) is spent, on
  `overseer.fallbackMember` (`"sonnet"`) at `overseer.fallbackEffort`
  (`core/local/overseer.ts:187-195`; the keys and their defaults,
  `docs/task-router.md:1489`). Every spawn on `overseer.member` counts against
  that budget (`docs/task-router.md:1089`). The kind of the child that wrote the
  diff plays no part: a docs-only `mechanical` diff and a core `implement` diff
  are reviewed by the same member.
- **A second selector exists, and it is not the author's.** The local-first
  overseer picks its reviewer from the *change*: a class (`inert`, `small`,
  `standard`, `elevated`, from the diff's size, the risk globs and the policy
  file — `docs/task-router.md:482-540`) names a reviewer tier, and
  `localFirst.reviewers` maps the tier to a member
  (`core/local/overseer.ts:145-149`, `:199`). E17 substitutes the `qwen` member
  in the two cheap strata only. So the router already answers "how much review
  does this diff need" — keyed on risk, not on provenance.

## 3. What a `profiles.<kind>.reviewer` would need

- A key on `Profile`, read where the overseer picks its member
  (`core/local/overseer.ts:187-195`), which today takes no argument but the role
  and the budget. The branch's author kinds are not in the overseer's inputs:
  the outcome log records `spawn.kind` per child and the merge line its branch
  (`docs/outcome-log.md`), so the lookup is possible, but it is a new read of the
  log at merge time.
- A rule for a mixed branch — commits of several kinds are one diff. Strongest
  kind? First? The kind of the last commit?
- Budget accounting: `overseer.budget` counts spawns on *one* member. Per-profile
  members need either a budget per member or a shared one that the fallback
  ladder no longer crosses.
- The same key in the legacy gate, or the two gates diverge: the class system
  above belongs to the local-first overseer, and the legacy gate has no class at
  all (its review lines carry no `class` key).
- Its own check with a negative case, and the settings' kind table in
  `docs/task-router.md`; the module option is free-form, so no assertion there.

## 4. What the evidence says about the cost argument

`docs/research/autonomous-code-review-economics.md` found no controlled
evaluation of a multi-turn local model against a single-pass frontier review on
pull-request defect detection, and concluded that the decision is governed by
expected defect risk and false-positive triage cost rather than API price: on a
bounded ~150-line diff a cached single-pass frontier review costs about a tenth
of a dollar, while 0.20 extra false positives per pull request at a $10 triage
cost erase the whole saving; on a high-risk change the fee is under 0.05 % of
the expected risk. A reviewer chosen by the *author's* profile is keyed on the
one signal that report does not treat as risk: a `mechanical` card can still
touch a risk glob, which is why the classes and the policy file exist.

## 5. What is undecided

1. Is the driver the price of review, or the price of *missed* review? The first
   is a budget question the settings already answer (`overseer.member`,
   `overseer.budget`); the second is what the classes are for.
2. If review should follow the work, does it follow the author (this issue) or
   the diff (the classes)? The repo already implements the second, in one of its
   two gates.
3. If it follows the author, what is "the author" of a branch?

## 6. What would settle it

A profile key is the smaller change and the weaker signal.

**The cheaper step this section used to name is not the cheaper step.** It read
that the way to cheap work with cheap review is to bring the class system to the
legacy gate, "where the reviewer is already chosen by the diff's size, its risk
globs and the policy file". The merge gate does not choose unless the session is
local-first. `pickMember`'s first branch (`core/local/overseer.ts:192`) is the
only reader of a class-derived reviewer, and the `choice` the merge gate hands
`overseer.run` (`core/local/merge.ts:955`) is assigned only under its `if (lf)`: at
`:715-716` for a leaf merge, at `:939` inside `reviewBatch`, with
`lf = self?.profile === "local-first"` at `:566`. Four other contacts pass a
`choice` of their own, and all four are local-first machinery: the plan review
(`core/local/planreview.ts:109`, its reviewer from `planReviewer` at `:34`), the
corrective contact (`core/local/corrective.ts:97`, derived at `:90`), the fit
check (`core/local/fit.ts:114`) and the spot-check (`core/local/spot.ts:65`).
None of them is the merge gate. So that gate runs the budget ladder —
`overseer.member`, then `overseer.fallbackMember` — and the second rung exists
only where the session cap applies, since `pickMember`'s `room` is `!capped || …`
(`core/local/overseer.ts:193`) while the shell installs `capped: () => !local()`
(`core/local/install.ts:147`, CON-11, over `local` at `:126`): in a local session
the budget never binds, nothing is charged, and a plain branch merged there always
runs on `overseer.member`. That is what §3's fourth bullet already said, and §6
contradicted it. Bringing the classes to the merge gate is a new build, not a move
of an existing one.

**The path with no choice at all is also not rare.** A plan unit stays a plain
branch (`core/local/branchtool.ts:88-93`), a branch made by hand has no node, and
a cloud-first session has no local-first node; each of those reaches
`overseer.member` with no class and no `localFirst.reviewers` in the picture.
Other contacts sit outside the class system and are not reviews either:
`CONTACT_KIND` (`core/local/overseer.ts:143-144`) classes a `plan-author` contact
as a `worker` and a `steer` as a `corrective`, and a merge with no node never
reaches the class system at all, `lf` being false at `:566`.

**Closed for now (2026-12-15, owner).** Neither shape is built. `overseer.member`
and `overseer.budget` stay the answer to what review costs, and the classes stay
the answer to what review needs, in one of the two gates. The shape worth building
if this is reopened is the corrected one — the class system carried to the legacy
gate, with `overseer.member` as the floor for whatever the class does not cover —
and even that only once a merge log shows which selector predicts a caught
defect. A `profiles.<kind>.reviewer` stays the shape to build only if the author
turns out to carry information the class does not, which §4's evidence says is
the wrong signal to key on.
