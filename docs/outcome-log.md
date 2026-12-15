# The outcome log (`task-router/outcomes/YYYY-MM.jsonl`)

What the router writes about the tasks it routes: where the log lives, every
event and field, how lines join and when the version moves. This repository
owns the schema. Readers outside it: pi-economics' `pi-analyse`,
`meter-report` and guards, through their copy of the contract (`core/contract.ts`
and the examples in token-meter's `LOGS.md`), which its `log-contract` check
proves against this router. Extracted from pi-economics'
`packages/token-meter/LOGS.md` (its `task-router/outcomes` section and the
local-mode examples) at `3d0f2e1`.

## File

`<agentDir>/task-router/outcomes/YYYY-MM.jsonl`: the agent dir is `~/.pi/agent`,
or `$PI_CODING_AGENT_DIR` (the Nix module: `programs.pi.agentDir`); one file
per UTC month. The router writes it in the main session only, one line per
routing event of a delegated task. Append-only JSON Lines (one object per
line, UTF-8, `\n`), no prompt or message text, strings clipped to 256
characters; timestamps are ISO-8601 UTC.

## Versions

Every line carries `v` (integer, 1 since 2026-10-03, 2 from task-router 0.3.0,
below); readers treat an absent `v` as 0 (the lines before). The rule:

- adding an optional field: no `v` bump (the notes †, ‡, § and ° below date
  each addition);
- renaming or removing a field, or changing its type or meaning: a `v` bump.

A bump changes the contract that pi-economics' readers copy; it reaches them
when pi-economics bumps its router input.

### Version 2 (decided 2026-11-16, from task-router 0.3.0)

The local-first redesign (`docs/local-first/spec.md` §2.4) bumps `v` once,
to 2: the router no longer reads pi-economics' experiments assignments
(`__piExperimentsApi_v1`) and randomizes its own levers, so `spawn.arm` is
removed; a child joins its parent by `parentSessionId`. Nothing else in a
cloud-first line changes. The other v2 additions are optional fields, new
events and new values, which need no further bump:

- the `session` event (below), one line per `session_start` of a main
  session (none from a child) in local mode (local-first since its
  retirement, LF19), and in a cloud-first session
  while E0 runs (`experiments.cloudOnlyShare` above 0);
- from 0.5.0 (E0 v2): the `refuse` event (below), and on routed `spawn`
  lines the counterfactual (`planned`, `localUp`, `triggered`) and
  `estTokens`;
- the `lqueue` event (below), a wait in a local-first session's local
  queue;
- the `mqueue` event (below), a local-first `request_merge`'s turn in the
  merge queue, and the `merge` reasons `conflict` and `aborted-queue`;
- the `hint` trip values `context-fold` and `uncached` (below), the local-first main's fold and uncached hints, and `budget-unsupported`, a
  medium package child whose E13 thinking budget did not go out;
- from 0.5.0 (local-first contacts): the `contact` and `ladder` events
  (below), the breaker trips on `hint` lines, `split.reason: review`, and
  the `review` fields `rereview`, `sample`, `of` and `batch` written;
- from 0.5.0 (local-first quota): the `quota` event (below), the usage
  windows a local-first session sees and the quota fallback's decisions;
- the `merge` fields `base`, `target`, `repo` and `repoId`, which join a
  merge to a later revert;
- the field `arms` (string[], below), the levels of the router's own
  randomized factors that apply to a line: on every line of a local-first
  session (later releases), and in a cloud-first session on its `session`
  line only, E0's (`["E0=as-used"]` or `["E0=cloud-only"]`) while E0 (v1)
  is drawn, and from 0.5.0 on a `spawn` or `refuse` line whose E0b level
  applies (`["E0b=as-used"]` or `["E0b=cloud-only"]`, E0 v2);
- from 0.9.0: `preferred` (string, ※ below) on routed `spawn` lines, the
  member the card's kind prefers;
- the exports a reader takes its lists from instead of copying them:
  `EVENTS_V2` (the events v2 added), `ENUMS_V2` (`"<event>.<field>"` → the
  field's values; only fields v2 added, the values of the v1 fields stay in
  `TRIPS`, `ROLES`, `REASONS`, `TRIGGERS` and `FALLBACKS`, `review.fallback`),
  `ARRAY_FIELDS_V2` (the `ENUMS_V2` keys whose field is a `string[]`, such as
  `review.classBy`: each item is one of the listed values; every other key
  holds one value). Under `packages/task-router/core/`: `EVENTS_V2`,
  `ENUMS_V2`, `ARRAY_FIELDS_V2` and `FALLBACKS` in `outcome.ts`; `TRIPS` in `local/tripwires.ts`, `ROLES` in
  `local/overseer.ts`, `REASONS` in `local/merge.ts`, `TRIGGERS` in
  `local/plan.ts`, `PLAN_TYPE` in `local/plans.ts`, `BRANCH_TYPE` in
  `local/branches.ts`; and `FACTORS`
  (`strategy/arms.ts`), the factor registry: each
  factor's id, unit, levels (the first is the default) and `from` release.
  They only grow. The levels and their order that apply to a session are those
  of the `FACTORS` of the router version named on its `session` line
  (`routerVersion`); the first level is that version's default. A session's
  own levels are in its snapshot, the session entry `task-router/arms` (the
  entry shape: `docs/task-router.md`, "The snapshot"), which a release that
  moves a first level does not change. E0's `weights` in `FACTORS` are unused
  placeholders: E0 is weighted `[1 − s, s]` by its share `s` (the snapshot's
  `cloudOnlyShare`), so a reader takes E0's weights from the share, not from
  `FACTORS`. E0 is not in the entry's `arms`; its arm is the `session` line's
  (`docs/task-router.md`, "The snapshot"). E0 is the per-session design
  (v1, unit `session`), E0b the per-task-chain one (v2, unit `chain`, from
  0.5.0); both are weighted by the share, E0b's `weights` are placeholders
  too, and neither is in the entry's `arms`. An analysis reading `E0` never
  sees a v2 unit: the factor id tells the designs apart.

A reader keeps reading `v` ≤ 1 lines as before (with `arm`), and v2 lines
without it.

Consumer break (pi-economics, until its PE-1): `v: 2` on every line, spawn
lines without `arm` and the new `session` event fail a reader that expects
`v` 1, `arm` on a spawn and the v1 event set; a reader that rejects unknown
fields must also take the optional `arms` (on `session` lines from 0.3.0).

## Join keys

- **Task ↔ child session.** `spawn.sessionId` is the child's session id (the
  `sessionId` of the child's lines in pi-economics' meter log),
  `parentSessionId` the spawner's. Every other event joins the spawn by
  `taskId` (the subagent's name).
- **Arm.** `arm` on a `v` ≤ 1 spawn is a copy, at write time, of the parent
  session's arm in pi-economics' experiments assignments; v2 has no `arm`.
- **Session.** A `session` line's `taskId` is the main session's id; the
  session's spawns join it by their `parentSessionId`. Every `session_start`
  of a session writes a line (a resume or a reload repeats it, with the same
  `localMembers`, because the draw depends on the session id only): a reader
  keeps the first line per `taskId`. A session whose lines disagree on
  `localMembers` is left out of E0 (v1). Since the arm is drawn from the
  session's stored experiments settings (the session entry `task-router/arms`,
  from 0.3.0; its shape, with each factor's levels, is in `docs/task-router.md`,
  "The snapshot"), a settings change across a resume no longer changes it.
- **Arms.** `arms` lists `"<id>=<level>"`, sorted, of the factors enabled
  for the line's session and unit; an absent factor ran at its default (the
  first level of the session's `routerVersion` in `FACTORS`, see above) or was
  not enabled. A factor counts for a session
  only while it is listed; the session's `session` line carries the session's
  arms. E11's unit is a ladder entry: the `ladder` lines of
  an entry and its `contact` lines (and the `review` line of its steer or corrective ticket) carry
  its draw (`E11=…`), whatever the step, with the arms of the entry's node's own units (E6–E10, E16). E16's unit is a request: the plan author's
  `review` lines (role `plan-author`, with `branch` the root's) carry `E16=…`; while the plans component is not active it is
  neither drawn nor listed, and a request whose author was unavailable keeps `E16=opus` (the main wrote
  its root plan: the author's lines, outcome other than `approve`, say so).
  E7 has no effect on a request whose E16 is `opus` unless the author was unavailable (the author's root plan is never plan-reviewed; the main's is), though both arms stay on its lines: read E7
  on `E16=local` requests with E9 off. A shadow's line carries the shadowed review's arms, its node's unit arms (E6–E10, E16) with its E17.
- **Task chain (E0b).** E0b's unit is a task chain: the first spawn of a
  task and every re-spawn of it (`attemptOf`, followed to its first
  attempt) within one main session, `<sessionId of the main>:<root taskId>`.
  A `refuse` line names the main session in `sessionId` (it has no child). A
  `spawn` line names its spawner in `parentSessionId`: the main session for
  a spawn of the main, the calling child's session for a nested spawn,
  which reaches the main through the parent chain (`parentSessionId` → the
  `sessionId` of that child's `spawn` line, and so on); the unit uses the
  main's id either way. The unit's arm is the first line of the chain that
  carries `E0b=…`; every later router-chosen cloud-first line of a chain
  drawn cloud-only carries `E0b=cloud-only` (a forced, explicit-`model` or
  local-first re-spawn carries no arm, and the chain stays cloud-only after
  it). The router persists the root and the level, so a reload or resume
  keeps them. Accepted limit (plan D109): only `attemptOf` links a spawn to
  its chain, so a refused or failed spawn is retried under a new name with
  `attemptOf: <old name>` (`docs/task-router.md`, E0). A retry
  without it, also under the name of a refused spawn, starts no link and is
  not held cloud-only; its unit id is `<main>:<its own name>`, so under a
  reused name it hashes to the same level when triggered, and a reader keyed
  by (session, root) keeps the unit's first line's arm, the `refuse` line's
  included (intention to treat).

## Events

Common: `v` (int), `ts` (ISO), `event`, `taskId` (subagent name; `""` on `force` lines, which belong to the session,
not to a task, and on a `merge` refused before any branch was known or whose `branch` argument is no branch name; `"main"` or the child's name on `hint` and `lqueue` lines, and on `quota` lines (there also quota-wait's session id, or on a `fallback` the contact's id); the review id
on `review` lines; the node id on `node`, `split`, `contact`, `ladder` and `mqueue` lines; the branch on `merge` lines; the main branch on `gatebypass` lines; the plan's slug on `plan` lines; the session id on `session` and `profile` lines) — all required.

| event | fields (required **bold**) | meaning |
| --- | --- | --- |
| `spawn` | **`kind`**, **`workerTier`** (`qwen` \| `haiku` \| `T1` \| `T2` \| …), **`workerEffort`**, `reviewTier`, `reviewEffort`, `cardHash`, `base`, `importance`, `reasons` (string[]), `arm`* (`v` ≤ 1), **`sessionId`** (child), **`parentSessionId`**, `attemptOf`, `assigned`† (`router` \| `random`), `routeBase`† (tier), `unresolved`† (`true`), `reviewOf`†, `ability`†, `level`† (int ≥ 0), `draft`† (`true`), `workerLevel`†, `reviewLevel`† (int ≥ 0), `workerMember`†, `workerModel`†, `startEffort`†, `waitMs`† (≥ 0), `forced`‡ (`true`), `forceSource`‡ (`command` \| `settings`), `routedModel`‡, `routedEffort`‡, `ticket`§ (`merge` \| `plan-author` \| `plan-review` \| `delta` \| `steer` \| `fixer`), `planned`¤, `localUp`¤ (bool), `triggered`¤ (bool), `estTokens`¤ (int ≥ 0), `preferred`※, `arms`∥ | a routed (or unrouted) spawn; with `ticket`, the router's own child (§) |
| `refuse` | **`kind`**, **`importance`**, **`ability`**, `attemptOf`, **`sessionId`** (the main session; `""` when the main's id is unknown), **`reason`** (`no-plan` \| `no-member-up` \| `no-member-free`), `planned`¤, `localUp`¤ (bool), **`triggered`**¤ (bool), `estTokens`¤ (int ≥ 0), **`arms`**∥ | v2, from 0.5.0 (E0 v2): a spawn whose E0b level applied (a triggered cloud-first spawn of an E0 v2 session, or a re-spawn of a chain drawn cloud-only) was refused after the level applied, in either arm; written instead of a `spawn` line, so the unit stays in its arm (no child, so no worker fields and no `parentSessionId`). `reason`: `no-plan` = the plan (in a chain drawn cloud-only, on the cloud members) found no member, `no-member-up` / `no-member-free` = the selection found none up, or none free within `queueMaxSec`. Any other refused spawn writes no line |
| `session` | **`profile`** (`cloud-first` \| `local-first` \| `local-mode`), **`mainModel`**, **`startSet`** (bool), **`localMembers`** (`on` \| `off`), **`routerVersion`**, `cloudOnlyShare`⁂ (number), `arms`∥ | v2: a main session started; `taskId` is its session id; `local-mode` = `mode: "local"` before its retirement (LF19; since then `mode: "local"` is local-first and no line says `local-mode`); `mainModel` is `provider/id` (`""` when unknown); `localMembers` is E0's arm: `off` = the router routed no spawn of the session to a `route: "local"` member (a forced spawn is excluded: it may run on one, and its `spawn` line has `forced`), `on` = it may; it is absent when the session is outside E0 (routing off, no enabled cloud member in the member table, a local-first session) and in an E0 v2 session (first started under 0.5.0, ⁂); the legacy `local-mode` line says `on`; `routerVersion` is the package's version; `startSet` (from 0.4.0) = the router set the session's main model at this start (local-first's start model, `docs/task-router.md` "Routing profiles"), and `mainModel` is that model |
| `profile` | **`from`** (`cloud-first` \| `local-first` \| `local-mode`), **`to`** (`cloud-first` \| `local-first`), **`by`** (`settings` \| `command`), `arms`∥ | v2, from 0.4.0: the session's routing profile switched; `taskId` is its session id; `/profile` writes it with `by: "command"` (the profile a session starts with is on its `session` line; `settings` is enumerated, no line carries it yet) |
| `node` | `parent`, **`depth`** (int ≥ 0), **`kind`** (`leaf` \| `plan` \| `integration` \| `fix`), **`fanout`** (int ≥ 0), **`outcome`** (`started` \| `split` \| `merged` \| `blocked` \| `abandoned`), **`tier`**, `class`, **`profile`**, `sessionId`◊, `arms`∥ | v2, local-first preview: a node of the work tree (`docs/task-router.md` "The work tree") started, split or merged; `taskId` is the node id, `parent` its parent's (absent on the request node); `fanout` the children of its split; `tier` is `inert` for an inert estimate, else the session's drawn tier (as on `crossing` and `merge`) |
| `split` | **`node`**, **`reason`** (`estimate` \| `breaker` \| `check` \| `choice` \| `review`), **`children`**, **`depth`**, **`planLines`** (int ≥ 0), `sessionId`◊, `arms`∥ | v2, local-first preview: a node's split plan was committed (`split` by the main or `submit_split` by a package child: `choice`; a plan review's amendment, recommitted: `review`); `taskId` and `node` are the split node; `planLines` the rendered plan's lines; no plan text is logged |
| `crossing` | **`node`**, **`stage`** (`80` \| `100`), **`lines`**, **`budget`**, **`estimate`** (int ≥ 0), **`tier`** (`small` \| `standard` \| `large` \| `inert`), **`class`** (`inert` \| `standard` \| `elevated`), **`depth`** (int ≥ 0), **`kind`** (`code` \| `plan` \| `inert`), **`turn`**, **`call`**, **`sinceStartMs`** (int ≥ 0), `sessionId`◊, `arms`∥ | v2, local-first: a node reached a size stage (`docs/task-router.md` "Size"): 80 % or 100 % of the session tier's budget during the work, once per stage and node, or a split above `planLines` (stage `100`, `kind: plan`, `budget` = `planLines`); `taskId` and `node` are the node; `lines` its changed lines (a split's: its rendered lines), `estimate` the node's estimated lines, `kind` its estimate's kind (an `inert` or `plan` estimate has no work stages: `kind: plan` is only a split above `planLines`), `tier` the session's drawn tier; `turn` and `call` count turns and tool calls: a package child's for its node's work stages, else the main's (its own node, and every split above `planLines`, a child's `submit_split` included), `sinceStartMs` the time since the node was first measured |
| `lqueue` | **`waiter`** (`main` \| `child` \| `review`), `holder` (`main` \| `child` \| `review`), **`waitedMs`** (int ≥ 0), **`outcome`** (`granted` \| `aborted` \| `timeout`), `sessionId`◊, `arms`∥ | v2, local-first: a request waited in the local queue (`docs/task-router.md` "The local queue"), one line per wait; `taskId` is the waiting session's name (`"main"` or the child's); `waiter` and `holder` the waiting session's and the holder's role (`review`: the router's own child on a local member, other than a fixer); `outcome`: `granted` = it got the stream, `aborted` = its turn stopped (Esc, kill, pause, shutdown) and it left, `timeout` = it waited `hookTimeoutSec` (a child, a review) or `mainHoldSec` (the main, with or without an abort signal) and was sent anyway; `waitedMs` from the request to that moment; `sessionId` the main session's |
| `contact` | **`node`**, **`kind`** (`review` \| `plan-review` \| `integration` \| `corrective` \| `handoff` \| `spot` \| `fit` \| `worker`), **`shape`** (`bounded` \| `open`), **`member`**, **`model`**, **`class`** (`inert` \| `standard` \| `elevated`), **`tier`** (`small` \| `standard` \| `large` \| `inert`), **`round`** (int ≥ 1), **`durationMs`** (int ≥ 0), `reviewId`, **`outcome`** (`approve` \| `revise` \| `amend` \| `invalid` \| `timeout` \| `error` \| `done`), `sessionId`◊, `arms`∥ | v2, from 0.5.0, local-first: one contact the router made on a node's behalf (`docs/task-router.md` "Contacts"), counted on the node; `taskId` and `node` are the node it is counted on (a batch review's: the parent); `shape` `bounded` = one ticket with a fixed input, `open` = an agent working on its own (the hand-off; `worker`: a `t2` package card the main spawned, counted when its spawn is accepted); `member`/`model` the member asked (a failed review's: its last attempt's, named before its spawn: an attempt the spawn policy refused, a member at its cap or without a free slot, is an `error` contact although no model was asked; `model` is `""` for a hand-off's or a plan review's member that has no routed model in `models`; a `worker` forced (`/force`) onto a model that no member of `models` has carries `member` `""` and `model` the forced model, as its `spawn` line has no `workerMember`: key on `model`); `class` the node's change class (a plan review's: the split's), `tier` the session's drawn tier; `round` the review round (1 for a contact without rounds); `reviewId` the ticket's review id when it gave a verdict; `outcome` the verdict (`approve`, `revise`; `amend` a plan review's amendment, `revise` also a corrective's revised card), how a ticket failed (`invalid`, `timeout`, `error`), or `done` (a hand-off that ran, an accepted `worker`, a ladder steer that ran: it takes the `corrective` kind, its `ladder` line says `steer`) |
| `ladder` | **`node`**, **`step`** (`retry-xhigh` \| `split` \| `corrective` \| `handoff` \| `steer` \| `stop`), **`reason`** (`breaker` \| `check` \| `fit` \| `conflict`), `trip` (`same-test` \| `diff-apply` \| `verify` \| `turns` \| `uncached`), **`outcome`** (`started` \| `error` \| `done`), `sessionId`◊, `arms`∥ | v2, from 0.5.0, local-first: a node's escalation ladder took a step (`docs/task-router.md` "The ladder"); `taskId` and `node` are the node; `reason` why the ladder was entered (`breaker`: a breaker tripped, `trip` names it; `check`: a red gate check, the review rounds used up, a red check after the merge queue's one bounded fix or an integration review's binding revise; `conflict`: a rebase in the merge queue that conflicted again after that fix; `fit`: any entry of a fix package, the node a fit check's miss added, its `trip` kept); `outcome` `started` = the step's action started (a fresh child, a ticket, an agent), `error` = it could not run (the next step follows at once, its own line), `done` = `stop` (the node is blocked); each step at most once per node |
| `quota` | **`provider`**, `window` (`5h` \| `7d`), **`source`** (`headers` \| `quota-wait`), **`kind`** (`start` \| `end` \| `skip` \| `threshold` \| `fallback`), `utilization` (number, 1 = exhausted), `waitedMs` (int ≥ 0), `resetAt` (ISO), `outcome` (`queue` \| `deny` \| `wait` \| `downgrade`), `sessionId`◊, `arms`∥ | v2, from 0.5.0, local-first: a usage window seen (`docs/task-router.md` "Quota"). `threshold`: a reading of the main's or a child's response headers crossed `localFirst.quotaFallback.q5hOpenEnded` upward (`utilization`, `resetAt`; from 0.8.1 also a rejection whose `representative-claim` names the window while no reading of it is in the headers: `utilization` is then 1 and `resetAt` the window's own reset, the unified one, or the `retry-after` time); `start`, `end`, `skip`: a wait of pi-quota-wait (`source: quota-wait`; `waitedMs` on `end`; `window` and `resetAt` when the event has them); `fallback`: without quota-wait, a contact the fallback rule did not let go, with its `outcome`, and `window`, `utilization` of the deciding reading (the 5h one for `deny`; for `wait` and `downgrade` the exhausted unified window, else the exhausted model-scoped one of the reviewer's own family, shown as `7d`: a `downgrade` follows a scoped reading alone, D127; none for `queue`). `taskId` is the session it concerns (`"main"`, the child's name, else quota-wait's session id), on `fallback` the contact's id (the attempt's review id, joining its `review` line, or the hand-off's name; an attempt an Esc ended while it was held has its `review` line too, `error`, and never spawned); `sessionId` the main session's. Never a header, a model or an error text |
| `mqueue` | **`target`**, **`branch`**, **`waitMs`** (int ≥ 0), **`outcome`** (`merged` \| `conflict` \| `red` \| `aborted` \| `left` \| `revise` \| `refused` \| `error`), `rereview` (bool), `sessionId`◊, `arms`∥ | v2, local-first: one queued `request_merge` (`docs/task-router.md` "The merge queue"), one line per call that entered the queue; `taskId` is the node; `target` the branch it merges into (the parent node's or the main branch), `branch` the node's (`""` for a lock released after a restart whose node is no longer in the tree); `waitMs` from the enqueue to the lock (or to leaving it); `outcome`: `merged`, `conflict` = the rebase onto the target conflicted (aborted), `red` = a check failed, `aborted` = the call's turn stopped while it held the lock, or a lock held at shutdown released at the next `session_start`, `left` = the call was aborted while it waited, `revise` = the review asked for changes, `refused` = a refusal after the lock (a scope, a stopped node, a dirty target), `error` = a review or git error; `rereview` = the review read a tree another review had approved before the rebase |
| `reroute` | **`from`**, **`to`**, `reason`, `fromModel`†, `toModel`† | provider fallback (rate limit, outage) |
| `check` | **`exit`**, `durationMs` | the card's check ran after the child reported |
| `corrective` | — | one corrective message to the child |
| `escalate` | **`from`**, **`to`**, `attemptOf`, `fromModel`†, `toModel`†, `ability`†, `fromLevel`†, `toLevel`† (int ≥ 0) | re-spawn one level above the failed attempt (the higher of its planned and ran member's levels on `ability`) |
| `verdict` | **`verdict`** (`accepted` \| `partial` \| `rejected` \| `unjudged`), `note`, `reviewOf`† | the parent's judgement; `unjudged` when killed without one |
| `spotcheck` | `requested` (`true`) | an accepted verdict was drawn for a spot-check review (`spotCheck.share`); the parent was told to spawn a `review` card with `reviewOf` |
| `force` | **`action`** (`set` \| `clear` \| `used` \| `expired` \| `rejected`), **`source`** (`command` \| `settings`), `model`, `effort`, `reason` (`unknown-model` \| `usage`), `target`° (`reviewer`), `member`° | the force override (task-router local mode): `/force` set, cleared or rejected; a forced spawn used it; a `next:N` force ran out; `taskId` is `""`; `target` and `member` name the reviewer override (`/force reviewer`), the one force whose subject is a member rather than a model (°), and a force for spawns carries neither |
| `hint` | **`trip`** (`identical-call` \| `no-change-writes` \| `alternation` \| `repeated-error` \| `churn` \| `check-failing` \| `over-size` \| `risky-path` \| `context-soft` \| `context-stall` \| `outside-worktree` \| `context-fold` \| `uncached`◊ \| `budget-unsupported` \| `same-test`◊ \| `diff-apply`◊ \| `verify`◊ \| `turns`◊), **`stage`** (`hint` \| `steer` \| `parent`), `count` (int ≥ 0), `sessionId` | a tripwire fired (task-router local mode; `outside-worktree` = the write guard blocked an `edit`/`write` in the main checkout while a worktree was active; `context-fold` (v2, local-first) = the main was told to fold, at a package boundary above the soft value or at E14f, `taskId` `"main"`; `uncached` (v2, local-first) = a local request of the main read `input + cacheWrite` ≥ E14b uncached tokens, once per stretch of such requests, and not for the session's first request, a request after a fold (its prompt is smaller than the last one's) or the first local request after one on another model, `taskId` `"main"` (a package child's breaker trip of the same name is LF8's); `budget-unsupported` (v2, local-first) = a medium package child's request went out without its E13 thinking budget (the server's build or chat template cannot take it, its `/props` could not be read, the request left no room for an answer under it, or at policy API 2 there is no request hook), once per child, `taskId` the child's name, no message to the child (the user's note is once per session): the child's spawn line says which E13 level was drawn, this line that it was not applied; in a local-first session `context-soft` is the main's E14m value, or a package child's E14c with the child's name as `taskId`): `hint` = a `<router-hint>` went into the tool result (main) or a message (child); `steer` = the main session got the escalation; `parent` = a stuck child's parent was told; `count` = the trip's detections since the last progress (for `context-fold` and `uncached` the process's running total, never reset, not even at a new `session_start`; for a package child's `context-soft` that child's total, which a re-spawn of its name starts again; for `budget-unsupported` always 1); `taskId` is `"main"` or the child's name; the hint's text is never logged; the local-first breakers (◊, from 0.5.0: a package child's same check failing in a row, an `edit`/`write` of one path failing in a row, the node's red gate checks, its turns, a request's uncached tokens: `uncached` is the main's hint and a package child's breaker) are `hint` lines with `stage: hint` and `taskId` the child's name (the node id for `verify`), each entering the node's ladder |
| `review` | **`role`** (`merge` \| `plan-author` \| `plan-review` \| `delta` \| `steer` \| `spot`◊ \| `fit`◊ \| `corrective`◊ \| `integration`◊), **`member`**, **`model`**, **`outcome`** (`approve` \| `revise` \| `invalid` \| `timeout` \| `error`), `attempt` (int ≥ 1), `durationMs` (int ≥ 0), `fallback` (`budget` \| `error` \| `local-unavailable`◊ \| `transient`◊), `findings`, `blocking` (int ≥ 0), `inconsistent` (bool), `commit` (sha), `branch`, `overCap`◊, `class`◊, `classBy`◊, `tier`◊, `actualTier`◊, `reviewer`◊, `binding`◊, `rereview`◊, `of`◊, `sample`◊, `batch`◊, `sessionId`◊, `forced`° (`true`), `forceSource`° (`command` \| `settings`), `routedModel`°, `routedEffort`° | one overseer attempt (task-router local mode, §): `taskId` is the review id; `outcome` is the verdict's approval (`approve` when no finding is blocking) or how the attempt failed (an aborted attempt is an `error`); `fallback` = the attempt ran on the fallback member because the Opus budget was spent (`budget`) or attempt 1 failed (`error`; local-first: the same chosen member ran again, never a weaker one), or (local-first, ◊) the retries of a transient provider error ran out (`transient`, on the last retry's line, which ends the review), the retries being lines of their own, `attempt` counting on; `findings`/`blocking` count the verdict's findings, `inconsistent` marks a `verdict` field that disagrees with them; a review run under a `/force reviewer` override carries `forced`, `forceSource`, `routedModel` and `routedEffort` (°): the override's source and the routed pick it replaced, `member` and `model` staying the override's own; no verdict text is logged |
| `merge` | **`outcome`** (`merged` \| `refused` \| `revise` \| `fixer` \| `failed`), `reason` (`main-branch` \| `dirty` \| `behind` \| `fixer-running` \| `abandoned` \| `blocked` \| `size` \| `scope` \| `check` \| `main-dirty` \| `plan-changed` \| `no-worktree` \| `review-unavailable` \| `aborted` \| `git` \| `conflict`◊ \| `aborted-queue`◊), `commit` (sha), `nLines`, `nFiles` (int ≥ 0), `reviewId`, `pushed` (bool), `base`¶, `target`¶, `repo`¶, `repoId`¶, `class`◊, `classBy`◊, `tier`◊, `actualTier`◊, `node`◊, `sessionId`◊ | one `request_merge` call (task-router local mode, the merge gate): `taskId` is the branch; `outcome` is the call's status (`failed` = status `error`, with `reason` `review-unavailable`, `aborted` or `git`); `reason` is the fixed refusal or error code, never its text; `nLines`/`nFiles` the diff's size once it was read; `reviewId` the approving or rejecting review (absent on a local-first `inert` merge, which has none, and when a local-first advisory review could not run; it may name an advisory `revise`: `review.binding` says which); `pushed` only when the merge gate pushes |
| `plan` | **`action`** (`skeleton` \| `approve` \| `trigger` \| `amend` \| `reject`), `trigger` (`non-whitelisted` \| `interface-break` \| `regression` \| `over-budget` \| `remediation-failed`), `nTasks` (int ≥ 1), `reviewId`, `full` (bool), `sessionId`◊ | a plan of task-router local mode: `taskId` is the plan's slug; `skeleton` = the plan author's skeleton was accepted (by `plan_request`, or a milestone rewritten after rejected amendments), `approve` = `plan_request` committed the plan on main, `trigger` = a replan trigger opened (`trigger` its code), `amend` = an amendment was committed, `reject` = an amendment's review rejected it; `nTasks` counts the skeleton's tasks, `reviewId` is the plan author's run or the amendment's review, `full` marks a plan-review of the whole plan (else a delta review); no plan text is logged |
| `gatebypass` | **`from`**, **`to`** (shas), `repo`, `sessionId`◊ | a main branch moved outside the merge gate (task-router local mode; detected after a main-session `bash` result or a child's turn): `taskId` is the main branch, `repo` the repository's directory name (never a path); who moved it is unknown |

\* `arm` is required on a `v` ≤ 1 spawn whose parent session (or its root) has an assignment; v2 removed it.

∥ Optional, added with v2 (2026-11-26, from 0.3.0): `arms` (string[] of `"<id>=<level>"`, sorted; ids and levels from
`FACTORS`). In a cloud-first session only its `session` line has it, `["E0=as-used"]` or `["E0=cloud-only"]`, and only
while E0 is drawn (it agrees with `localMembers`: `cloud-only` = `off`); a `session` line without `localMembers` has no
`arms`. From 0.5.0, in an E0 v2 session, a `spawn` or `refuse` line whose E0b level applies
has `["E0b=as-used"]` or `["E0b=cloud-only"]`: a triggered spawn (¤), or a re-spawn of a chain drawn cloud-only (triggered or
not); a forced spawn, an explicit `model`, a ticket child, an unrouted spawn and a local-first spawn have none. A local-first package child's `spawn` line (from 0.5.0) also carries the child's own draws, the enabled ones of E12, E13 and E18 (unit: the child, `<sessionId>:<node>`), with the session's and E0b's, sorted; E13 only on a child that drew `E12=medium`. A local-first session (later releases) will carry it on every line, `[]` included. Legacy local mode never does. A gate `review` line
(each attempt) also carries its review's own factors, the review-unit ones (E3, from 0.4.0), drawn once per reviewed commit of a node: its `arms` are the
session's and the review's, sorted. E3's unit is the review, not the line: its id is (`sessionId`, `branch`, `commit`) of the
line (a node has one branch; the `merge` line's `node` maps it to the node id). One `review` line is written per overseer attempt
(`attempt`; a transient retry is another line), and the same commit asked again writes lines with new `taskId`s and the same draw,
so several `review` lines can form one unit. An analysis counts units (distinct `sessionId`, `branch`, `commit`) and clusters by
node and session, never counts lines or `taskId`s; `merge.reviewId` and `merge.commit` join a unit to its merge. No field was added
for this: a `review` line already carries `sessionId`, `branch` and `commit`.
The levels of `arms` are the session's own, from its snapshot (`task-router/arms`, `docs/task-router.md`, "The snapshot"), not
the `FACTORS` of a later release.

¶ Optional, added with v2 (2026-11-26, from 0.3.0) on a `merged` line: `base` the target branch's tip before the merge, `target`
the branch merged into, `repo` the repository's directory name (never a path), `repoId` the first 12 hex of its root
commit (`git rev-list --max-parents=0 HEAD`, sorted, the first), stable across clones and renames. A revert is found by
`repoId` and `commit`.

◊ Optional, added within v2 (from 0.4.0; no bump: new optional fields and new values). `sessionId` on `review`, `merge`, `plan`,
`node`, `split`, `crossing`, `lqueue`, `contact`, `ladder`, `quota`, `mqueue` and `gatebypass`: the main session's id (absent when unknown), as on `hint`.
The rest are written by a local-first merge gate only (a local-first session); their values are in `ENUMS_V2` (`review.*`, `merge.*`) and `FALLBACKS`. `class` (`inert` \| `standard`
\| `elevated`) is the change's risk class and `classBy` (string[], in `ARRAY_FIELDS_V2`: `risk` \| `ci` \| `policy-edit` \| `gate-config` \| `public-api` \|
`weakened-tests` \| `coupled` \| `multi-component-config` \| `error`) the proxies that fired (`error`: the class failed closed to
`elevated`, e.g. an unreadable policy file); `tier` (`small` \| `standard` \| `large` \| `inert`) the session's drawn tier, `actualTier`
(`small` \| `standard` \| `large` \| `over`) the diff's; `node` the node merged. On a `review`: `reviewer` (`haiku` \| `sonnet` \| `opus`
\| `qwen`) the reviewer chosen, `binding` (bool) whether its verdict can block (an advisory review's cannot), `overCap` (bool) the
review read a cut input (numstat, check output, the riskiest hunks) because the diff exceeded the large tier, `rereview` (bool, from
0.5.0) a later round that read only the changes since the commit the node's last review judged, `sample` (`inert` \| `ungated`, from 0.5.0;
`shadow`, written from 0.8.0 with E17's arms) a spot-check's sampled unit (`role: spot`, advisory, after the merge) and `of` what it reviews (the merged branch,
the shadowed review id, the ungated child's name), `batch` (string[] of node ids, from 0.5.0 while E4 is on) the leaves a batch review
covers (their `merge` lines have no `reviewId`; a batched unit is never in E17: E17's two strata are both reviews of a `small` diff (`actualTier` `small`) and are told, on the gate's own review lines (`role` not `spot`), by `binding`: true = the `small` stratum (qwen against Sonnet, both binding), false = the `inert-like` one (qwen against Haiku, both advisory: a standard-class change that holds only tests and inert files); neither `tier` nor `class` tells them, and an elevated change is in neither. A shadow (`role: spot`, `sample: shadow`) is always `binding: false`: it takes its stratum from the review its `of` names, not from its own `binding`). A local-first review's `member` is the one `localFirst.reviewers`
names for `reviewer`, outside the Opus budget; an advisory review's `revise`, or its failure, does not stop the merge. The roles `spot`, `fit`,
`corrective`, `integration` and the fallbacks `local-unavailable` (a local reviewer could not run: from 0.8.0 a qwen review of E17 that its
server could not run, on the line of the stratum's cloud reviewer that ran instead, `reviewer` naming it, `arms` still `E17=qwen`) and `transient` (the retries of
a transient provider error ran out: two, after 5 s and 20 s, on the same member) are new values; `FALLBACKS` lists every
`fallback` value.

† Optional, added 2026-10-04 (no `v` bump). `assigned`/`routeBase` (T5.21): who chose the worker tier
(`random` = task-level randomization sent a Qwen route to T1) and the worker tier the router computed; absent on
unrouted spawns. `unresolved` (T5.20): a relative card file's directory was missing under the task's cwd (card `cwd`,
else the parent's), so `bounded` was lowered without evidence the task is unbounded — exclude these spawns from
t0-verification statistics. `reviewOf` (T5.22): on a spot-check review child's spawn and verdict, the reviewed
task's `taskId`; agreement = that task's `accepted` vs this verdict.

† Also optional, added 2026-10-17 with the router's members and levels (no `v` bump); absent on unrouted
spawns and on older lines. On `spawn`: `ability` and `level` are the card's requirement (after the floor or a
profile's pin), `draft` marks a draft requirement, `workerLevel`/`reviewLevel` are the plan's legs on that
ability's scale; `workerMember`, `workerModel` and `startEffort` are the member, model and effort the child
**started on** (an accepted explicit model or effort included), `waitMs` the time it waited for a slot.
`workerTier` and **`workerEffort` keep their meaning: the planned worker leg** (after randomization and
escalation); `startEffort` is the effort the child started at. They differ for a fallback member (a write-0 plan
whose Qwen is busy logs `workerTier: qwen`, `workerEffort: xhigh`, and e.g. `workerMember: sonnet`,
`startEffort: high`) and for an accepted explicit effort. The randomized comparison keeps reading `assigned`
(intention to treat); the model a task ran on is `workerModel`, updated by its last `reroute.toModel`. On
`reroute` and `escalate`: `fromModel`/`toModel`, the models on both routes; `escalate` adds the re-spawn's
`ability` and `fromLevel`/`toLevel`. `escalate.from` is the route the failed attempt ran on last (after its
reroutes). It is `"?"` on older lines, and on a re-spawn whose failed task the router does not know (its attempt state
is in memory: a restart, a hand-off, a mistyped `attemptOf`); `fromModel` and `fromLevel` are absent when the attempt is unknown.
`fromLevel` is the level the escalation starts from: the higher of the failed attempt's planned and ran member's levels
on `ability` (D7), so it exceeds the level of `from`/`fromModel` when the planned member rates higher on `ability`
(a write-0 plan that fell back to Sonnet logs `from: "T1"`, `fromLevel: 1`).
`pi-analyse` counts an escalation in its failed task's row (card kind × `workerTier`).

‡ Optional, added with task-router's force override (local mode L2, no `v` bump); present only on a forced spawn.
`forced` is `true`, `forceSource` says whether `/force` or the settings `force` applied, and `routedModel`/`routedEffort`
are what routing would have chosen (the planned worker leg). `workerModel`/`startEffort` are the forced model and effort;
a forced model outside the router's members has no `workerMember`. A force is the owner's override of the placement, also in an
E0 cloud-only session (`session.localMembers` `off`), where it may name a local member: an analysis of E0 leaves `forced`
spawns out. A `force` line has no task, and a `hint` line's
`taskId` may be `"main"`: `pi-analyse` counts only the task events (`reroute`, `check`, `corrective`, `escalate`,
`verdict`, `spotcheck`) as "task events without a spawn".

⁂ Optional, added within v2 (from 0.5.0; no bump). `session.cloudOnlyShare` (number, 0 < s ≤ 1): the share of E0's cloud-only
arm the session's draw used, read from the session's snapshot (`task-router/arms`), not from the settings at the time of the
line: a resume under another share repeats the first line's value. Written only while E0 is drawn, that is, where
`localMembers` is written by an eligible cloud-first session; absent in the legacy `local-mode` line and in a session outside E0.
It makes a later change of `experiments.cloudOnlyShare` visible in the data: an analysis of E0 groups sessions by the share they
were drawn with. A number, so no `ENUMS_V2` key. From 0.5.0 it is also on the line of every E0 v2 session, whatever its start
profile (a local-first start may switch to cloud-first and draw): the share of triggered task chains drawn cloud-only. A
session is E0 v2 when it is eligible (as for E0), its share is above 0 and its snapshot was taken by router 0.5.0 or later; a
session first started earlier keeps E0 (v1) after an upgrade. Telling the lines apart: an E0 v1 session line is
`profile: "cloud-first"` with `localMembers`; every other line with `cloudOnlyShare` is an E0 v2 session's (no `localMembers`,
no `arms`, no version field: its spawns carry `E0b=…`).

¤ Optional, added within v2 (from 0.5.0; no bump): the counterfactual of the as-used plan, on a routed spawn line (not on a ticket
child's, not on an unrouted one), computed the same way in both E0 arms. `planned` is the member (a router settings key, such as
`qwen-local`) the as-used plan picked, before E0's filter and before any health fallback; `localUp` is that member's `up`
(`memberState`: its cached health probe answers, a member without a `health` URL counts as up, ∧ not blocked by a provider limit,
∧ `dailyCap` not reached; a busy server is up), written only when `planned` is a `route: "local"` member; `triggered` is `true`
iff the router chose the member (no force, no explicit `model`), `planned` is a local member, it was up, and the same plan on the
table without the local members (E0's cloud-only table) succeeds; else `false` (so `triggered` is on every such line). A spawn
the caller or the owner placed, and one a cloud-only session would refuse, is therefore never triggered, in either arm. `workerMember`
stays where the child started. Uses: the trigger analysis (an E0 comparison counts only sessions with at least one `triggered` spawn,
the only ones the cloud-only filter could have changed; the trigger is computed identically in both arms) and the local server's uptime
(`localUp` over the spawns whose `planned` is local). An accepted explicit `model` is the plan's member (never triggered); a forced
spawn (`forced`) logs what routing would have chosen (never triggered). The router plans once more for the line only (no effect on
routing): in a `cloud-only` session on the full table (the as-used plan), in an `as-used` session on the cloud-only table (is there a
cloud plan). A re-spawn's (`attemptOf`) counterfactual is a model of the other arm's attempt, not a replay: the other plan keeps its own
lineage of attempts, and in a `cloud-only` session an attempt whose local member was down is taken to have run where the real one ran.
If, in a `cloud-only` session, the plan for the line fails (the as-used plan picks nothing, for example an explicit
cloud model below its level), the line has `triggered: false` and no `planned`. In an E0 v2 session (from 0.5.0) the same three
fields are computed the same way, whatever the chain's arm: the E0b draw reads the logged `triggered`, so the trigger is the same in
both arms; a re-spawn's counterfactual follows the other table's lineage of the chain. An E0b-applied spawn refused after its level
applied writes a `refuse` line instead (it keeps the three fields and `estTokens`). `estTokens` (int ≥ 0, from 0.5.0) is the
card files' verified token estimate, rounded, on every routed `spawn` line and every `refuse` line, the same in both arms (a
pre-treatment covariate for E0b). Outside that (v1, or a spawn with no applied E0b level), a spawn that is refused has no line, and the refusal has no line of its own: this includes a spawn refused at the selection
after the counterfactual was computed (no member up or free within `queueMaxSec`: every candidate blocked by a provider limit, at its
`dailyCap`, down or full; either arm can see it, as used on the local member's slot, in a `cloud-only` session on the cloud members). Its
`triggered` is lost with it, so counts of `triggered` spawns omit such spawns (rare with the default table: the cloud members have no
`health` or `slots`). A reader that rejects unknown fields must take the three keys and `estTokens`. They are strings and booleans, so
no `ENUMS_V2` key; `planned` is a member name (a settings key), not an enumerated list.

※ Optional, within v2, from 0.9.0; no bump: `preferred` (a member name, a settings key such as `qwen-fast`) on a routed
`spawn` line whose kind prefers a member (`profiles.<kind>.member`, cloud-first only; `docs/task-router.md`, "Preferred
members and server pools") among its worker leg's candidates. Absent on ticket, forced and explicit spawns (an explicit
`model`), and when the kind prefers none or its member is no candidate of the leg. A string, not a boolean, so a line names
the member without the settings; `preferred` ≠ `workerMember` is a preference that lost (its server busy until
`queueMaxSec`, or down). No `ENUMS_V2` key and no list grows. `preferred` is post-treatment under E0: a plan on E0's cloud
table (E0b's cloud-only arm, an E0 v1 cloud-only session) never names a local member (that table has none), so a unit
whose kind prefers a local member carries it in the as-used arm only. An analysis across E0 arms must not split or filter by it (no covariate; use
`kind` or `planned`). With a preference E0b's `planned` (¤) may name the preferred member where 0.8.1 named another of the
same cost (a fast member instead of `qwen-local`); E0b's arms and `triggered` are unchanged while the two members share one
`health` URL and neither has a `dailyCap` (their up-state is then the same).

§ Optional, added with task-router's overseer (local mode L4, no `v` bump). The router spawns its own children (an
overseer: `kind: "overseer"`; a fixer: `kind: "implement"`) with a ticket instead of a card: their `spawn` line has
`ticket` (the role), the member's `workerTier`, `workerEffort`, `workerMember`, `workerModel`, no `cardHash` and no
verdict (a kill logs no `unjudged`). Each overseer attempt adds a `review` line; a `review` is no task event, and the
overseer's session is a child named by its ticket `spawn` line.

° Optional, added within v2 (no bump: new optional fields and new values) with
the `/force reviewer` override (`docs/local-mode/issue-reviewer-model-follows-session.md`
§3 b): on a `force` line, `target` (`reviewer`) and `member` (the member's
name) name the reviewer override; on a `review` line, `forced` (`true`),
`forceSource` (`command` | `settings`), `routedModel` and `routedEffort` say
the review ran under the override and name the routed pick it replaced, as a
forced `spawn` line's (‡) do. `ENUMS_V2` grew by `force.target` (`["reviewer"]`)
and `review.forceSource` (`["command", "settings"]`); both only grow.

## Examples: local mode

One line per event that local mode added, as `v: 1` lines (before 0.3.0; pi-economics keeps the same lines in its `LOGS.md`, and its `test/logs-examples.test.ts` runs each through its contract): a
`/force` set by the command, a hint to the main session, a ticket `spawn` of a merge overseer and its `review`, the
rejected `request_merge`, a main branch moved outside the gate, and a plan approved by `plan_request`.

```jsonl
{"v":1,"ts":"2026-11-02T09:00:00.000Z","event":"force","taskId":"","action":"set","source":"command","model":"anthropic/claude-sonnet-5-5","effort":"high"}
{"v":1,"ts":"2026-11-02T09:01:00.000Z","event":"hint","taskId":"main","trip":"identical-call","stage":"hint","count":3,"sessionId":"s-main"}
{"v":1,"ts":"2026-11-02T09:02:00.000Z","event":"spawn","taskId":"ovs-merge-1","kind":"overseer","ticket":"merge","workerTier":"T2","workerEffort":"high","workerMember":"opus","workerModel":"anthropic/claude-opus-5-5","sessionId":"s-ovs-merge-1","parentSessionId":"s-main"}
{"v":1,"ts":"2026-11-02T09:05:00.000Z","event":"review","taskId":"rv-1a2b3c4d","role":"merge","member":"opus","model":"anthropic/claude-opus-5-5","outcome":"revise","attempt":1,"durationMs":180000,"findings":2,"blocking":1,"commit":"0123abc","branch":"lm/parser"}
{"v":1,"ts":"2026-11-02T09:05:01.000Z","event":"merge","taskId":"lm/parser","outcome":"revise","commit":"0123abc","nLines":42,"nFiles":2,"reviewId":"rv-1a2b3c4d"}
{"v":1,"ts":"2026-11-02T09:10:00.000Z","event":"gatebypass","taskId":"main","from":"0123abc","to":"4567def","repo":"app"}
{"v":1,"ts":"2026-11-02T09:20:00.000Z","event":"plan","taskId":"parser","action":"approve","nTasks":4,"reviewId":"rv-5e6f7a8b"}
```

## Examples: version 2

A cloud-first session drawn into E0's cloud-only arm, one outside E0 (routing
off: no `localMembers`, no `arms`), and a merge with the fields a revert needs.

```jsonl
{"v":2,"ts":"2026-11-30T09:00:00.000Z","event":"session","taskId":"s-main","profile":"cloud-first","mainModel":"anthropic/claude-opus-5-5","startSet":false,"localMembers":"off","routerVersion":"0.3.0","arms":["E0=cloud-only"]}
{"v":2,"ts":"2026-11-30T09:10:00.000Z","event":"session","taskId":"s-plain","profile":"cloud-first","mainModel":"anthropic/claude-opus-5-5","startSet":false,"routerVersion":"0.3.0"}
{"v":2,"ts":"2026-11-30T09:30:00.000Z","event":"merge","taskId":"lm/parser","base":"0123abc","outcome":"merged","commit":"89abcde","nLines":42,"nFiles":2,"reviewId":"rv-9a8b7c6d","repo":"app","target":"main","repoId":"a1b2c3d4e5f6"}
```

## Examples: 0.5.0

An E0 v2 session (first started under 0.5.0): its `session` line carries the share and no `localMembers` or `arms`. Spawn `t1`
was triggered (the as-used plan picked the local member while it was up) and its chain drawn cloud-only: it ran on a cloud
member. Spawn `t3` was triggered and drawn cloud-only too, and every cloud member was down: a `refuse` line in its arm. Spawn
`t2`'s plan picked a cloud member: not triggered, no arm.

```jsonl
{"v":2,"ts":"2026-12-03T09:00:00.000Z","event":"session","taskId":"s-main","profile":"cloud-first","mainModel":"anthropic/claude-opus-5-5","startSet":false,"routerVersion":"0.5.0","cloudOnlyShare":0.5}
{"v":2,"ts":"2026-12-03T09:01:00.000Z","event":"spawn","taskId":"t1","cardHash":"988975daea7ef376","kind":"implement","workerTier":"haiku","workerEffort":"medium","workerMember":"haiku","workerModel":"anthropic/claude-haiku-5-5","planned":"qwen-local","localUp":true,"triggered":true,"estTokens":4200,"sessionId":"s-t1","parentSessionId":"s-main","arms":["E0b=cloud-only"]}
{"v":2,"ts":"2026-12-03T09:05:00.000Z","event":"spawn","taskId":"t2","cardHash":"74e46dd9f1e7dcc2","kind":"lookup","workerTier":"T1","workerEffort":"high","workerMember":"sonnet","workerModel":"anthropic/claude-sonnet-5-5","planned":"sonnet","triggered":false,"estTokens":900,"sessionId":"s-t2","parentSessionId":"s-main"}
{"v":2,"ts":"2026-12-03T09:20:00.000Z","event":"refuse","taskId":"t3","kind":"implement","importance":"normal","sessionId":"s-main","reason":"no-member-up","ability":"write","planned":"qwen-local","localUp":true,"triggered":true,"estTokens":4200,"arms":["E0b=cloud-only"]}
```

An E0 v1 session (first started under 0.4.0, resumed under 0.5.0: it keeps its per-session draw) drawn cloud-only (its `session`
line names the share it was drawn with) in which the as-used plan picked the local member while it was
up: the spawn ran on a cloud member, and the line says the filter changed it (`triggered`). The second spawn's plan picked a cloud member.

```jsonl
{"v":2,"ts":"2026-12-02T09:00:00.000Z","event":"session","taskId":"s-main","profile":"cloud-first","mainModel":"anthropic/claude-opus-5-5","startSet":false,"localMembers":"off","cloudOnlyShare":0.1,"routerVersion":"0.5.0","arms":["E0=cloud-only"]}
{"v":2,"ts":"2026-12-02T09:01:00.000Z","event":"spawn","taskId":"t1","cardHash":"988975daea7ef376","kind":"implement","workerTier":"haiku","workerEffort":"medium","workerMember":"haiku","workerModel":"anthropic/claude-haiku-5-5","planned":"qwen-local","localUp":true,"triggered":true,"estTokens":4200,"sessionId":"s-t1","parentSessionId":"s-main"}
{"v":2,"ts":"2026-12-02T09:05:00.000Z","event":"spawn","taskId":"t2","cardHash":"74e46dd9f1e7dcc2","kind":"lookup","workerTier":"T1","workerEffort":"high","workerMember":"sonnet","workerModel":"anthropic/claude-sonnet-5-5","planned":"sonnet","triggered":false,"estTokens":900,"sessionId":"s-t2","parentSessionId":"s-main"}
```
