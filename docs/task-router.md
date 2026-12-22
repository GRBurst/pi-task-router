# `programs.piTaskRouter` (`modules/task-router.nix`)

The module contract: every option, its default and its effect, the routing
profiles, the local components (the retired local mode) and the scout gate. Extracted from pi-economics' `docs/pi-economics.md`
(section `taskRouter`) at `3d0f2e1`; the options moved from
`programs.piEconomics.taskRouter` to `programs.piTaskRouter`, the actor from
`programs.piEconomics.actorSubagents` to pi-setup's
`programs.pi.actorSubagents`, and the agent dir is pi-setup's
`programs.pi.agentDir`. The outcome log's schema: `docs/outcome-log.md`.

The task-router, as it stands after the router redesign's Group 7 (close-out).
The new defaults are Group 5's (R5, after the RF1–RF5 follow-ups; pi-economics' pre-publication history);
Groups 1–2 came from the author's system configuration at commit `566fd0d`,
"R'"; Groups 3–7 were made in pi-economics. Group 6 (the scout gate) changed no default. It routes subagent spawns by task
card through actor-subagents' spawn policy: the card gives a required ability
and level (abilities and levels per member), the importance table gives the
legs (worker, and a review where the cell has one), and a leg runs on the
cheapest free member among its candidates (cost order, slots, health probes,
daily caps, a provider's block; a busy cheapest pool is waited for up to
`queueMaxSec`, then the next member). There is no Qwen chain: under the
defaults the local Qwen comes first and Haiku after it; the free-cloud slot
(`models.qwen-cloud`) is empty, and a settings file that names its model makes
it an ordinary member after local. A provider error moves a child to a free
member of its leg on another provider. The pick or the move reserves the slot
at once (60 s, and while pi lists the child running), so concurrent spawns and
moves never share one; an explicit `model` runs on its member alone (it waits
`queueMaxSec`, then the spawn is rejected) and fails over only at or above it.
A re-spawn (`attemptOf`) goes one level above the member the failed task ran
on. Spawns, moves, escalations and verdicts go to the outcome log
(`<agentDir>/task-router/outcomes/YYYY-MM.jsonl`); the router registers the
`task_verdict` tool. Main session only: children do not route.

| Option | Default | Effect |
|---|---|---|
| `enable` | `false` | entry `task-router` of pi-setup's registry `programs.pi.extensions` (pi-setup links `<agentDir>/extensions/task-router` → the package; `forChildren = false`); asserts `programs.pi.actorSubagents` (below) |
| `package` | the flake's `packages/task-router` | the extension (`package.json`, `index.ts`, `core/`); its tests run when it builds |
| `settings` | `{}` | written to `<agentDir>/task-router/settings.json` when non-empty (`<agentDir>` = `programs.pi.agentDir`); free-form, the schema and defaults are `packages/task-router/core/settings.ts` (`models` and `importanceTable` merge over the defaults: `models.<member>` field by field, `model = ""` removes the member; a given table cell replaces the default cell); the rollback to the routing before the new defaults is `lib.importJSON` of `packages/task-router/test/fixtures/today-config.json`; pi-setup's `programs.pi.router.localHealthUrl`, when set, is `models.qwen-local.health` unless that is given in `settings` |
| `profile` | `"cloud-first"` | the routing profile a session starts with ("Routing profiles", below): `"local-first"` defines `settings.profile = lib.mkDefault "local-first"` (a `settings.profile` given in `settings` wins); the default writes nothing; local-first needs an actor with `passthru.spawnPolicyApi >= 3` unless `settings.localFirst.experimental = true` (the degraded preview) is set (an assertion) |
| `localMode.enable` | `false` | the retired local mode's switch ("Local components", below; changed in LF19, a breaking change): defines `settings.profile = lib.mkDefault "local-first"` (no longer `settings.mode = "local"`), so the settings file is written even for `settings = {}`, and local-first's assertion applies (`pi-task-router: profile local-first needs programs.pi.actorSubagents with passthru.spawnPolicyApi >= 3 (or settings.localFirst.experimental = true)`; the former `>= 2` assertion is gone); asserts `enable` (`pi-task-router: programs.piTaskRouter.localMode.enable requires programs.piTaskRouter.enable`) and that a given `settings.profile` is `"local-first"` (`pi-task-router: programs.piTaskRouter.localMode.enable needs programs.piTaskRouter.settings.profile = "local-first" (found …)`; a `settings.mode` stands in only when no profile is set, and the module always sets one) |

Models are configured through `settings.models`, as in the option's example. A
non-local member's `model` must be `provider/id` (a blank one is no member, a
local member's is not held to it): the provider keys its quota readings, and a
bare id would run on the foreground model, so such a member is a settings
problem, from 0.8.1 (a new member is dropped, a default one keeps its default):

```nix
programs.piTaskRouter.settings = {
  models = {
    qwen-local.health = "http://localhost:11545"; # where the local server answers
    haiku.model = ""; # no Haiku: write 0 falls back to Sonnet
  };
  queueMaxSec = 60;
};
```

`packages/task-router/test/fixtures/models-example.json` (every member written
out) is read by the package's settings test and by the `module-eval` case
`task-router-models`.

## Task cards

Every child spawn carries a task card in its `task` argument; the router picks
the model and the effort from the card, and the orchestrator sets neither. A
card that is missing or malformed is refused, and the refusal repeats the
schema; the session's prompt shows the same one. The fields:

| Field | Meaning |
|---|---|
| `kind` | the profile the card plans on: `scout`, `mechanical`, `implement`, `debug-design`, `review`, `plan`, `spec`, `lookup`, plus every `profiles.<kind>` you define |
| `files` | the files the task touches; their size estimates feed the context filter |
| `check` | a command that proves the work (optional) |
| `acceptance` | what must hold afterwards |
| `t0` | six booleans, the cheap-tier claims (below) |
| `t2` | the top-tier triggers (below); `[]` when none applies |
| `importance` | `high` or `critical`, optional; raises the importance (default `normal`) |
| `attemptOf` | the name of a failed child: the re-spawn escalates one level above the model it ran on (optional) |
| `skills` | extra skill names, inlined into the child's brief (optional) |
| `cwd` | the directory `files` and `check` resolve against (optional) |
| `reviewOf` | the task id a spot-check review card reviews (optional) |
| `package` | the package node a local-first child works on (optional) |

Two kinds write a document and are pinned to the top of the write scale: `plan`
writes a TDD implementation plan with the `tdd-implementation-planner` skill,
`spec` a design record with `spec-creator`. Both write only the files the card
names, and both run in the cloud in a local-first session.

**t0 — the cheap-tier claims.** The orchestrator claims the card is simple
enough for the lowest tier; a key is true only if it is sure. The router
verifies the claims and can only lower them: `bounded` when a file's directory
does not exist, `small` against `t0Limits` (default 10 files, 150000 tokens),
`verifiable` without a check, `specified` without acceptance criteria,
`lowRisk` against `riskGlobs` and `riskKeywords`. `linear` stays a claim.

- `bounded`: the task stays in one area and cannot grow mid-task
- `specified`: goal, files and acceptance are fixed; nothing is left to decide
- `verifiable`: the `check` command proves the work without judgement
- `lowRisk`: no credentials, secrets, migrations, deletes or production
- `small`: within `t0Limits`
- `linear`: one straight sequence of steps, no back-and-forth

**t2 — the top-tier triggers.** Any trigger sends the card to the top level of
its ability: `open-design`, `interface-change`, `security`, `concurrency`,
`migration-destructive`, `repo-wide`, `unknown-root-cause`. Substrings of
`t2Keywords` in the file names, the check and the acceptance text force the
same escalation (and lower `lowRisk`).

**Levels.** A level is a number on the card's ability's scale; a member meets
it when its `abilities.<ability>` is at least the level. Under the defaults
the write scale runs 0 = `qwen-local` (and `haiku`), 1 = `sonnet`, 2 = `opus`;
the read scale 0 = `qwen-local`, 1 = `haiku`, 2 = `sonnet`, 3 = `opus`. The
scales follow the members: they move when `models` changes.

**From card to plan.**

1. The `kind` gives the profile: its ability (`write` or `read`), importance
   table, tools, skills and placement.
2. The level: a `t2` trigger gives the top; else a write card starts at 0 when
   all t0 hold, at 0 as a *draft* when exactly one soft key (`bounded`,
   `small`) misses, and at 1 on any other miss; a read card ignores t0 and
   starts at its scale's bottom. `minLevel` raises the level and clears a
   draft; a pinned `level` (the `plan` and `spec` profiles) ignores all of it.
3. The importance — the max of the card's, the parent session's, the
   `pathRules` matches and, cloud-first only, the main's effort (`xhigh` gives
   `high`, `max` gives `critical`) — picks the cell in the table's row for the
   level.
4. The cell gives the worker leg (a level and an effort step) and, where it
   has one, a review leg. A draft adds a review at the next level up; a
   read-only profile at `critical` raises the worker's effort step instead of
   adding a review (`readOnlyReview`).
5. Each leg runs on the cheapest free member meeting its level — cost first,
   then the kind's `profiles.<kind>.member` preference, then `order` and name
   — at the leg's step on that member's effort ladder.

The plan is what routing decided; what runs depends on the members: the pick
waits for the cheapest up pool up to `queueMaxSec`, then moves to the next
member. Three things sit on top of the table: a `profiles.<kind>` override
(tools, skills, report, `level`, `minLevel`, `member`, `localFirst.placement`);
an explicit `model` on the spawn (accepted only at or above the routed level);
and `/force` or the settings' `force` (it wins over everything).

## Preferred members and server pools (from 0.9.0)

One local server can answer for two models, a deep one and a fast one. Two
settings serve that: a card kind can prefer a member, and members on the same
server share its slots (an example at the end of this section).

**A kind's preferred member.** `profiles.<kind>.member` names the member that
cards of that kind prefer; no built-in profile has one. It breaks ties, it pins
nothing: planning sorts the members by cost, then the preferred member first
among those of its cost, then `order` and name. The candidates at every level
stay the same, and so do the context filter, t0 levelling, drafts,
randomization, escalation (`attemptOf`) and `queueMaxSec`. A preferred member
costlier than the cheapest one meeting the kind's floor is kept, but never comes
first while a cheaper member is free (no problem is reported). A draft of the
kind (one soft t0 miss) prefers it too; the plan's review leg keeps its own
order. When a plan's worker-leg candidates include the preferred member and the
spawn names no `model`, the plan gets the reason `member: kind <k> prefers <P>`
and its `spawn` line `preferred: "<P>"` (`docs/outcome-log.md`); a forced
spawn, a ticket and an explicit `model` carry neither. `preferred` other than
`workerMember` marks a preference that lost (its server busy until
`queueMaxSec`, or down). A spawn with an explicit `model` plans without the
preference: its default effort and the level it is checked against are those
of the table's own order, as in 0.8.1. A forced spawn plans with it: without a
forced effort it takes the routed plan's effort, the preferred member's (a fast
member's `high` where the deep one's plan said `xhigh`), and its `routedModel`
names the preferred member's model. With a preference, E0b's `planned` can name
the preferred member where 0.8.1 named another of its cost; E0b's arms and
`triggered` stay as they were while the two members share one `health` URL and
neither has a `dailyCap` (their up-state is then the same). Cloud-first only: a local-first session drops the
field before it plans (every plan of a spawn: as used, E0's cloud plan, the
shadow), and its placement by kind and its packages keep
`localFirst.startMember`. A bad field is reported and dropped; the rest of the
profile stays:

- `profiles.<k>.member: must be a member name; dropped` (not a string);
- `profiles.<k>.member: no enabled member <m>; dropped`;
- `profiles.<k>.member: <m> has no <a> ability; dropped` (`a`: the kind's
  effective ability);
- `profiles.<k>.member: <m> has <a> <l>, below the kind's floor <f>; dropped`
  (`f`: the profile's pinned `level`, the top for `"top"`, else its `minLevel`,
  else the ability's lowest level).

**Server pools.** Enabled members whose `health` URLs name the same server form
one pool: the key is the URL's origin and path without a trailing `/` (an
unparsable URL as written, without a trailing `/`). A member without `health`,
or a disabled one, is a pool of its own. The pool holds the smallest `slots` of
its members (none set: unlimited). Members of one pool whose `slots` differ (an
unset one counts as a value) are a kept problem, named after the pool's first
member in (cost, `order`, name): `models.<first>.slots: members on the same
server (<url>) differ (<a>=<n>, <b>=<n|unset>, …); the pool holds
<cap|unlimited>`. A member is free while it is up, its probe not busy, and
fewer children than the pool holds are on its pool. Every admission (a routed spawn, a failover move, a
ticket's room) counts, once each:

- the routed children on a pool member, listed `running` or reserved (as
  before);
- the router's ticket children (overseers, the fixer) on a pool member, listed
  `running` or pending; a forced ticket holds the pool of the member whose model
  it runs;
- a child moved by `set_subagent_model` where it is listed running, by its
  model; a listed model that is no enabled member's (the actor's placeholder
  while a child spawns, a model outside the table) leaves the child counted
  where its record says;
- strays: agents listed `running` on a pool member's model that the router
  neither routed nor ticketed (children restored after `/reload`, unrouted
  ones). The main session is none.

Up, busy, `blocks` and `dailyCap` stay per member, and the local queue is
unchanged. Pools come from the settings' member table, never from E0's cloud
view, so a cloud-only plan still sees the local children on a server. A ticket
refused because a shared pool is full says `task-router: <m> has no free slot
(<cap>, shared with <others> on <url>)` (`<others>` in cost, `order`, name); a
one-member pool keeps `task-router: <m> has no free slot (<cap>)`. So a qwen
review ticket (E17's local reviewer) is refused while a fast child holds the
server's slot and takes the overseer's fallback; before 0.9.0 it ran beside
it. A mechanical card whose preferred fast member shares the deep member's
full slot waits up to `queueMaxSec`, then runs on the first free member
(Haiku), its line saying `preferred: "qwen-fast"`.

**What the pool guarantees, and what not.** The pool bounds placements, not
requests: at each admission the router places a child on a pool member only
while fewer visible children than the pool holds run or are reserved on that
server. It does not see:

- (a) an idle child woken by a message or a steer: it resumes without an
  admission;
- (b) a forced ticket's start: it starts without the pool's check (then it
  holds the slot);
- (c) two main sessions on one server: each counts only its own children;
- (d) a stray once it is no longer listed `running`;
- (e) the main session, never counted (it runs whenever it spawns, so counting
  it would leave every member on its server never free): a main on the deep
  model beside a fast child swaps models on the server, and the pool does not
  prevent it.

On a server that holds one model at a time (llama-server's router mode with
`max_instances 1`), each of them costs a model swap: an unload, a load and a
full re-prefill. Queueing the requests of a pool's members in cloud-first (the
local queue's holds extended to the pool) would give one request per server at
a time and cover (a) to (c); it is not in 0.9.0.

Without a shared server, spawn routing in steady state is that of 0.8.1. A
one-member pool, though, now also counts the children restored after `/reload`
and still running on its model, forced tickets on its model and children moved
onto it: after a `/reload`, a local member can be busy where 0.8.1 saw it free.

**Local-first.** The preference does not apply there, and a fast member is an
ordinary candidate: a spawn of a cloud-placed write-0 kind can spill over or
fail over onto it when the deep member is not up (at its `dailyCap`, say). Not
changed in 0.9.0.

An example: the default `qwen-local` and a fast model on its server, the fast
one preferred by mechanical cards. Without `profiles.mechanical.member` the fast
member (equal cost, a higher `order`) would come after the deep one and run
only what it cannot take (capped, blocked); with the pool it is never picked
while a deep child holds the slot.

```nix
programs.piTaskRouter.settings = {
  models.qwen-local = { model = "local/deep"; health = "http://localhost:11545"; };
  models.qwen-fast = {
    model = "local/fast"; tier = "qwen"; route = "local";
    abilities = { write = 0; read = 0; }; efforts = [ "high" "xhigh" ];
    contextWindow = 262144; cost = 0; order = 1; slots = 1;
    health = "http://localhost:11545"; # the same server: one pool
  };
  profiles.mechanical.member = "qwen-fast";
};
```

## Routing profiles

A session runs under one routing profile (local-first plan LF3; the design:
`docs/local-first/design.md` §5.1). `cloud-first` is the routing by task card
this document describes, and the default. `local-first` makes the main session
a coordinator whose local children do the work, one fresh child per package;
from 0.5.0 it is selectable without a flag (the ladder, the local queue and the merge queue
exist; before, it was a preview behind `localFirst.experimental`). It needs the actor's
request hooks (spawn policy API 3; "Hard dependency", below): below them it
is refused, or, under `"localFirst": {"experimental": true}`, a degraded preview.
That flag is no gate: it only allows the API-2 preview. Sessions logged by 0.4.x with
local-first carry `routerVersion` < 0.5.0 on their `session` line (preview data stays apart).

**Two kinds of profile.** The routing profile is the settings key `profile`
(singular, `"cloud-first"` or `"local-first"`). The card-kind profiles are
`profiles.<kind>` (plural, keyed by a card kind: its tools, skills and report),
unchanged. An object under `profile` is reported (`profile takes cloud-first |
local-first; card-kind profiles go under profiles.<kind>`) and dropped. A
card kind's place in a local-first session is
`profiles.<kind>.localFirst = {placement: "local" | "cloud"}`: the built-in
`scout`, `lookup`, `mechanical`, `implement` and `debug-design` are `local`,
`review`, `plan` and `spec` `cloud`; another value is reported
(`profiles.<kind>.localFirst: must be {placement: "local" | "cloud"};
dropped`). Cloud-first ignores it.

**Profile and the retired local mode.** The legacy local mode is retired
(local-first plan LF19, D59; spec RET-1): the settings key `mode` is read as
`profile`, `"local"` as `local-first` and `"default"` as no profile, each with
the problem `mode is deprecated; use profile`; a valid `profile` wins over it.
A local-first session is what local mode was: its local components ("Local
components", below) are on. Outcome lines that older releases wrote for it
name the profile `local-mode` (`docs/outcome-log.md`); none is written now.

**Per session.** The settings give the profile a session starts with; the
session entry `task-router/profile` (`{v: 1, profile, by: "settings" |
"command", at}`) keeps a switch, and every `session_start` restores the last
one (none: the settings; a stored local-first entry the gate above refuses
counts as none, with its notice). The first local-first start records the
settings' choice. `/profile` shows the session's profile; `/profile cloud-first` or
`/profile local-first` switches it from then on: one entry, one `profile` line
(`from`, `to`, `by`, `docs/outcome-log.md`) and the status line
(`local-first`; cloud-first leaves it alone). A switch keeps the session's E0 (v1)
arm. Under local-first:

- *The main model.* At the start of a local-first main session the router sets
  the model of the member `localFirst.startMember` (default `qwen-local`) with
  thinking `xhigh`, unless the user chose one: `--model` or `--models` on pi's
  command line, or a resumed session pi restores a model for. A reload sets
  nothing; a model the registry does not know leaves pi's default with one
  notice. The router never sets the main model again.
- *The section.* The main gets the coordinator section instead of the task
  cards: the session's tier budget (`standard` = `localFirst.tiers.standard`
  changed lines per package), the tree caps (`localFirst.tree`) and the
  do-or-split rule. It names only the tools the session has: with `worktrees`
  off it has no tree sentences (no `start_branch`, no split: no node exists),
  with `mergeGate` off no `request_merge` sentence. From 0.9.0 it also states
  that every `spawn_subagent` call needs a task card in `task` (the router
  places it; no `model` or `thinkingLevel`), with the card's fields, their
  types and an example card; with `worktrees` it adds that a package child's
  card names `package: <node id>` (a started child of a split), and that a
  package without a split sets `cwd` to the worktree `start_branch` returned.
- *Tools and hooks.* The local components whose switch is `auto`
  (`worktrees`, `mergeGate`, `plans`, `hints`) are on:
  `start_branch`, `request_merge`, `split`, `plan_request` and `amend_plan` register at
  the session's first local-first moment (a cloud-first session has none).
  Back in cloud-first they leave the active tool set (pi cannot unregister a
  tool), the hooks of those components stand still and the card section
  returns.

### The work tree (local-first)

A local-first request is a tree of nodes (local-first plan LF4; the design:
`docs/local-first/design.md` §5.2). Each node is a branch with its own
worktree; a node either does its work or is split into packages, each a child
node. Splitting replaces the size limit: a package small enough to do in one
child's session is done there, anything larger is split first.

- *Nodes.* In a local-first session `start_branch` takes an `estimate`
  (`{lines, kind: "code" | "plan" | "inert"}`, the changed lines expected; a
  cloud-first session with `worktrees` on shows the plain schema, without
  `parent`, `child` and `estimate`, and a profile switch registers the tool
  again).
  Without `parent` it starts the request node, cut from the main branch's tip
  as today. With `parent` (a node id) it cuts the new node from the parent
  node's branch tip; the node id is `<parent>.<slug>` and the branch
  `<branchPrefix><id>`, at most `localFirst.tree.maxDepth` levels below the
  request. A node keeps the profile it started in: after a switch to
  cloud-first, while a local-first node is open, `request_merge` still runs
  the local-first gate and the git guard stays on; new nodes cannot start.
  The tree lives in the session as entries
  `task-router/tree` (one op per change: `add`, `state`, `split`, …); a
  reload replays them. The outcome log gets a `node` line per node change and a
  `split` line per split (`docs/outcome-log.md`).
- *Split plans.* `split({node?, summary, children})` splits a node; without
  `node` it splits the root of the active node (the top-level plan; E16 =
  `opus` moves that to `plan_request`: it grounds the request's files and
  symbols on the root's worktree, runs one Opus plan-author ticket whose
  `submit_split` is checked as `split` is, and stores the plan as the root's split
  with no plan review, `reason: choice`; the main's `split` of the root is then
  refused, unless the author was unavailable: then it is the main's to write, and the
  request stays in its drawn arm. E16 acts only while the plans component is active:
  without it the factor is neither drawn nor on any line). A plan has
  1 to `localFirst.tree.maxChildren` children, each `{slug, goal, files (1–30
  globs), estimate, check, forbidden?}` (`forbidden`: globs the package must
  not touch). The router validates it (a slug whose node branch git refuses,
  such as `lock` for `<node>.lock`, is refused; `start_branch` refuses such a
  branch name too), commits it as canonical JSON at
  `<plans.dir>/split/<node>.json` on the node's branch (never on the main
  branch) and marks the node `split`. Only an active node splits, once; splits
  run one at a time, so of a concurrent `split` and `submit_split` of a node
  one is refused. The split of a package node (one started from its parent's
  split) stays inside that package's contract, the same rule its merge applies
  (scope): a child whose `files` leave the node's files, or lie in its
  `forbidden`, is refused with the path named, and every child inherits the
  node's `forbidden`. A child's glob counts as inside only when it cannot
  reach beyond the contract (`src/**` is not inside `src/form/**`); a root
  node has no contract and its plan is free. These split files are the router's
  own: they never count as a scope violation. `start_branch({parent, child:
  slug})` starts one package of the recorded split, its goal, files, estimate
  and check taken from the plan; each slug starts once. `start_branch({parent,
  slug})` with a slug of that split is the same package: it starts or
  re-activates it, with the goal, check and estimate from the plan. A pending
  plan review refuses the `child:` form; the `slug` form is not gated yet, a
  recorded follow-up.
- *Package children.* A spawn card with `package: "<node id>"` (an active node
  started from a split) runs on `localFirst.startMember` at `xhigh`, in the
  node's worktree, and its brief carries the package contract: goal, files,
  budget (the estimate), check and forbidden globs. A card with `t2` triggers
  is routed to the cloud instead, still in the worktree under the contract and
  counted as one open-ended contact (`kind: worker`). Below the depth cap the child also gets the
  tool `submit_split` and the do-or-split rule: it does its package, or it
  submits a split of it (`split`'s input without `node`, for its own node)
  and ends; the router tells the main, which starts the new children. Only
  the main starts children. A package child's shell runs only local git
  subcommands, an allow-list (`LOCAL_GIT` in
  `packages/task-router/core/local/package.ts`: `status`, `diff`, `log`,
  `show`, `add`, `commit`, `restore`, `checkout`, `switch`, `branch`,
  `reset`, `stash`, `mv`, `rm`, `grep`, `merge`, `rebase`, … and the read
  commands such as `rev-parse`, `ls-files`, `merge-base`, `cat-file`,
  `blame`). The router refuses every other git subcommand (`push`, `fetch`,
  `pull`, `remote`, `clone`, `ls-remote`, `archive`, `send-email`,
  `submodule`, `subtree`, `lfs`, `config`, `worktree`, a user alias, an
  external `git-x`), a `-c` other than `user.name`, `user.email`,
  `commit.gpgsign` and `color.*`, `--exec-path`, `rebase --exec`,
  `grep -O`, a computed command or git subcommand (`git $(…)`,
  `… | xargs git`), git where it cannot read it, and the remote tools `gh`,
  `glab`, `hub`, `ssh`, `scp`, `sftp` and `rsync`. This is a command filter,
  not a boundary: a script or program the child writes and runs
  (`bash ./push.sh`, `make push`, a test that shells out) and other network
  tools (`curl`) are not read by it. The boundary is the sandbox the children
  run in and that they hold no credentials for a remote; review and
  spot-checks catch the rest. A card without `package` goes to the start member when its
  kind's placement is `local` (its output is not gated), else it is routed as
  in cloud-first, and so is every `t2` card. Cloud-first ignores `package`.
  A `model` passed on the spawn is a pin and wins over the start member for both
  kinds of card: the placement still gives the child its worktree, its brief and
  its arms, and a package child keeps its node's effort.
- *Merges.* `request_merge` merges a node into its parent node's branch, the
  request node into the main branch. `behind`, the size, the red run and the
  review diff are taken against the parent's tip (a node behind it is rebased
  by the router: see "The merge queue and integration per level"). The parent moves by a
  fast-forward in its own worktree (a dirty one refuses `dirty`); only the
  request node's merge into main pushes (`mergeGate.push`) and records the
  main tip. A package node's merge is refused `scope`, naming the path, when it
  changes a file outside its contract's `files` or one matching `forbidden`.
  A node with a started child not merged yet is refused `blocked`, naming the
  open children: partial work never reaches its parent or the main branch.
  While a node has started children that are not merged yet, its branch is
  protected like the main branch: the git guard blocks committing or merging
  into it directly, in the main session and in children.

### Size: tiers, hints and crossings (local-first)

A local-first package is sized in changed lines (local-first plan LF5; the
design: `docs/local-first/design.md` §5.3): added plus deleted lines of the
node's worktree against its base, untracked files counted, the router's
split files (`<plans.dir>/split/**`) never.

- *Tiers.* `localFirst.tiers` gives the budgets `small` (60), `standard`
  (150) and `large` (300); the class `inert` has none. The session's tier is
  `standard` until the E2 factor draws it. An elevated package's budget is
  never above `standard`'s.
- *Budgets at the start.* The main's section and every package brief carry one
  line: `Budgets: package ≤ <b> changed lines; split ≤ <planLines> lines,
  ≤ <maxChildren> children.`
- *Start refusal.* `start_branch` refuses a `code` estimate above the session
  tier's budget; the text names the budget, `maxChildren` and how to split, and
  a start whose estimate the call gave, for a node the tree does not hold yet,
  also names the way into a split tree: start the node with an estimate of kind
  `plan`, then split it. A package of a recorded split keeps the plain advice,
  its estimate being the plan's, and so does a node the tree already holds:
  re-activating it keeps the recorded estimate and kind, so the route's claim
  would be false for it. `plan` and `inert` estimates are never refused. A split refuses a `code`
  child above that budget, naming the child and the budget, so a recorded
  package always starts. These two are the only places size blocks.
- *Hints at 80 % and 100 %.* While `hints` is on, the main's active node with
  a `code` estimate is measured after each write in its worktree and a package child's node on each
  of the child's turns. Each stage fires once per node: `Size: <n>/<b> changed
  lines (80 %). Finish or plan a split.` and `Size: <n>/<b> changed lines
  (100 %). The reviewer is now <reviewer>; consider a split.` (where E3's
  draw decides the reviewer, `<reviewer>` is `opus or sonnet`, in both arms.) The main gets it
  as a `<router-hint size="80|100">` block on its next tool result, a child as
  a message from the router. A hint never blocks, kills or pauses. (A branch
  without a node, in a cloud-first session with `worktrees` on, keeps the
  one-stage `over-size` hint.)
- *Crossings.* Each stage writes one `crossing` line: the node, the stage, the
  lines against the budget, the estimate, the tier, the class, the depth, the
  work kind, and when (turn, call, time since the node was first measured). A
  split whose rendered plan is longer than `localFirst.tree.planLines` is
  accepted and logged as a `crossing` of kind `plan` (the only crossings of
  that kind: a `plan` or `inert` estimate has no work stages); one with more than
  `maxChildren` children is refused. E15 sets both caps for a session
  (`5x150`, the default of the settings, or `3x80`: children × plan lines); once E15 is
  enabled its level replaces `localFirst.tree.maxChildren` and `planLines` (custom values
  of them hold only while E15 is off: the first level is a literal `5x150`, as E14's levels
  are); `maxDepth` stays the settings' (E6's).
- *At the gate.* The local-first `request_merge` never refuses on size: the
  reviewer follows the actual lines. The review's line budget follows the
  diff's numstat, so a `large` diff is reviewed whole. A diff above `large` is
  an over-cap review: the reviewer reads the
  numstat, the checks' output and the hunks of the riskiest files (risk rules
  first, then the most changed lines) within `localFirst.overCapBytes` (60000)
  bytes in all; the riskiest file is cut when it alone does not fit. Its
  `review` line says `overCap: true`. The legacy gate still refuses `size`.

### Classes and reviewers (local-first)

The local-first merge gate classes the change and picks its reviewer from
the class and the diff's actual size (local-first plan LF6; the design:
`docs/local-first/design.md` §5.4). The legacy gate keeps its Opus budget
and fallback member.

- *Classes.* A change is `inert`, `standard` or `elevated`; a mixed change
  takes its highest file's class. It is `elevated` when a proxy fires: a
  `riskGlobs` match (`risk`), CI or infrastructure (`ci`), the policy file
  itself (`policy-edit`), the gate's own configuration (`.pi/**`,
  `**/task-router*.json`: `gate-config`), a public API (`public-api`), a
  test file with more lines deleted than added (`weakened-tests`), three or
  more code files across two or more components (`coupled`), config files in
  two or more components (`multi-component-config`). It is `inert` only
  when every file matches `inertGlobs` and `mergeGate.extraChecks` holds at
  least one check, all of them passing; agent instructions (`AGENTS.md`,
  `CLAUDE.md`, `.pi/`, `skills/`, `prompts/`) and plans are never inert.
  Everything else is `standard`. Split files (`<plans.dir>/split/**`)
  never count. Any error classes the change `elevated` (`classBy: error`).
- *The policy file.* `localFirst.policyFile` (default
  `.pi/task-router-policy.json`, a repository-relative path) is read at the
  tip of the main branch, never from the branch under review, so a branch
  cannot grade itself; a node merged into its parent reads it there too. It is
  a JSON object with the optional keys `inertGlobs`, `testGlobs`, `ciGlobs`,
  `riskGlobs`, `configGlobs`, `publicApiGlobs` (lists of globs) and
  `componentDepth` (an integer ≥ 1, the directories that name a component);
  a key it omits keeps the settings' value. Without the file the gate uses the
  settings (`mergeGate.inertGlobs`, `riskGlobs`, `plans.publicApiGlobs`,
  built-in test, CI and config globs, `componentDepth` 1). A malformed file,
  an unknown key, a base that does not resolve or a failing git is an error,
  so the change is `elevated`.
- *Reviewers.* The stronger of what the class and the actual tier ask for:
  `inert` merges without a review once its checks passed; `elevated` gets
  Opus plus an orthogonal check, a configured `mergeGate.extraChecks` entry
  (all of them passed) or a red run that failed at the target: without
  either the gate refuses (`check`) before any review. A red run that passed
  there too is no orthogonal check by itself; the reviewer reads its "the
  check may be vacuous" note. A `small` diff gets Sonnet (Haiku, advisory, when
  it holds only tests and inert files); `standard` gets Opus or Sonnet as
  the E3 factor draws it for each review (Opus while E3 is off); `large` and above get Opus.
  E17 (`qwen`, drawn per review) replaces the cloud reviewer in the two cheap
  strata only: a `small` review (Sonnet, binding) and an inert-like one (Haiku,
  advisory) go to the local model at the same strength. Never `standard` and above,
  never an elevated change, never a batch's review (E4), and it never changes
  whether a review happens; the E17 arm is on the lines of those strata's reviews
  alone. A qwen review its server cannot run (down, no free slot, a provider error, its request left
  the local queue by the hook timeout) goes to the stratum's cloud reviewer, Sonnet or Haiku, at once and without a
  retry on qwen: that attempt's line has `fallback: local-unavailable` and the
  reviewer that ran, and every line of the review keeps `E17=qwen` (the unit is
  analysed as assigned). A qwen verdict that is invalid, a qwen child that idles twice without a verdict,
  one that times out while running (the time its request waits in the local queue is not on the `timeoutSec` clock), a kill and a child that is gone are qwen's own result: no fallback.
  A qwen review is as bounded as any: the same payload (goal, checks with the red
  run, numstat, diff), read-only tools, the verdict tool, a fresh child (never the
  author's session), and its requests wait in the local queue like a local child's.
  `localFirst.reviewers` names the member for each (`haiku`, `sonnet`,
  `opus`, `local`); a chosen reviewer does not spend the Opus budget, and
  its second attempt keeps the member. An advisory verdict never blocks, nor
  does an advisory review that fails (the merge then has no review id). A live
  `/force reviewer` override sits above the map and above the quota downgrade:
  its member reviews whatever the class, tier and map name, and whether a
  review happens is untouched ("Force override", above).
- *Order.* Cheap refusals come first: a dirty target checkout (`main-dirty`
  for the main branch, `dirty` for a parent node) is refused before any
  check or review.
- *Transient errors.* A review attempt ended by a transient provider error
  (429, 503, an overload, a rate limit, a dropped connection) is retried on
  the same member after 5 s, then 20 s; when both retries fail too, the
  review ends there (the last retry's line has `fallback: transient`) with
  the gate's usual `review-unavailable`. An Esc during a backoff ends the
  review at once.
- *Lines.* The `review` and `merge` lines carry `class`, `classBy`,
  `tier`, `actualTier` (and `reviewer`, `binding` on a review, `node` on
  a merge); see `docs/outcome-log.md`.

### The local queue (local-first)

One local server streams one request at a time well, so in a local-first
session at most one session holds the local stream: the main on a local
member's model, a local child, or one of the router's own reviews on a
local member (local-first spec LOC-6). A request of another session waits
before it is sent, first come first served, until the holder's request ends
and `localFirst.localQueue.affinitySec` (10) more pass: a holder that
requests again within it keeps the stream (its cache stays warm), so a
child's tool loop is not interleaved with another session's prompt. A kill,
pause or error of a child holder hands the stream over at once.

- *Where it waits.* A child or a review waits in the actor's `beforeRequest`
  hook (API 3, which a local placement gets; see "Routing profiles"); its
  request ends at its `usage`. The hook decides per request from the
  request's model: a hooked child that a failover moved to the cloud passes
  at once. The main waits in pi's `before_provider_request` (registered at
  the first local-first start or switch); its assistant message ends its
  request. The payload is never changed. A known limit: the main's
  compaction and branch-summary requests on a local model do not wait (pi
  sends them without `before_provider_request`), so they can run beside
  the holder; a child's are held like its other requests.
- *Leaving.* A waiter whose turn stops (Esc on the main, a kill, a pause, a
  shutdown of a child) leaves the queue at once, and the next waiter moves
  up. A child's or review's wait ends after `hookTimeoutSec` (600, the
  actor's timeout); the main's after `mainHoldSec` (600), whether or not
  pi gives it an abort signal. Then the request is sent anyway; a qwen review's attempt ends there (it falls back, REV-6).
- *Slots and `queueMaxSec`.* The queue is per request, inside running
  sessions; a member's `slots` and `queueMaxSec` stay the spawn-level limit
  (how many children a member runs, and how long a spawn waits for a free
  one). With `slots` above 1 on the local member, several local children
  run, and the queue serialises their requests.
- *Off.* `localFirst.localQueue.enabled = false`: no request waits.
  `mainHoldSec` is a number in (0, 2147483.647] and `affinitySec` one in
  [0, 2147483.647] (node's largest timer); another value is reported and
  the default kept.
- *Lines.* Each wait writes one `lqueue` line (who waited behind whom, how
  long, and whether it was granted, aborted or timed out); see
  `docs/outcome-log.md`.

### Thinking and context (local-first)

A local-first main runs at `xhigh`, set once with its start model and never
changed afterwards. A package child's thinking level and its thinking budget
are the router's own levers (local-first spec LOC-2, LOC-3, LOC-5); the
default members table is unchanged (`qwen-local` offers `xhigh` only: the
placement sets the child's level itself).

- *Thinking arms.* Factor E12 (`xhigh`, `medium`, unit: a package child's
  node) sets the effort of the node's child: `start_branch` writes it into the
  node, and the placement runs it. E13 (`unbounded`, `16k`, `32k`) is the
  thinking budget of a `medium` child, in tokens (16k = 16384); an `xhigh`
  child has none. Both ship disabled and open from release 0.5.0; see
  "Experiments".
- *The budget in the request.* A `medium` child's every request to a local
  model carries `thinking_budget_tokens` set to its E13 budget, after the
  request has waited for the local stream (a request whose wait ended without
  the stream goes out as it came). The field is llama.cpp's own: the server is
  verified as llama.cpp first (below), and pi's `compat` budget field for the
  model is not read. Like pi's own budget it leaves 1024 tokens of the request's
  `max_tokens` for the answer (no field when nothing is left). `unbounded` sends no field. A hooked child that a failover moved to
  the cloud gets none.
- *Verified build only.* The field goes out only to a server that reads it:
  llama-server build b10964 or later whose chat template has a thinking end
  tag (`</think>`); older builds and specialised templates ignore it
  silently. The router reads the build and the template from the member's
  `/props`, once per session, through the `fetch` the package injects
  (`servingFetch`; without one, as in a test, nothing is read). On a server it
  cannot verify, a `medium` child runs without a budget and the router says so
  once per session (`budget-unsupported`, a notice; "could not verify" when
  the `/props` read failed, which is read again at the next request, "does not
  support" when the server answered). The outcome log has one `hint` line
  `budget-unsupported` for each child whose budget did not go out (also with
  no room for an answer under it, or at policy API 2), so an E13 level is never
  read as applied when it was not.
- *Context values.* `localFirst.context` holds the defaults: a package
  child's soft hint `childSoftTokens` (65536), the main's `mainSoftTokens`
  (98304), the main's fold point `mainFoldTokens` (204800) and the uncached
  breaker `uncachedBreakerTokens` (65536). The factors E14c (`64k`, `32k`),
  E14m (`96k`, `64k`), E14f (`200k`, `150k`) and E14b (`64k`, `32k`) replace
  one each per session once enabled (`<n>k` = n × 1024 tokens); they open
  from release 0.8.0.
- *Hints.* All are messages or annotations, never blocks; the `hint` line
  carries the trip (`docs/outcome-log.md`). A package child gets one
  `context-soft` hint when its context passes the child value at one of its
  turns (armed again below it). The main's `context-soft` hint comes at the
  main value (not at `hints.contextSoftTokens`, which a cloud-first session
  with the hints on keeps) and names no fold. The main's `context-fold` hint comes at a package
  boundary (a node merged, and no other package's child working) while its
  context is above the main value, and at
  the fold point wherever it is: a fold rewrites the local prefix, which costs
  minutes of prefill, so the router names only those points. The router folds
  nothing itself and depends on no folding extension. When a local request of
  the main reads `input + cacheWrite` at or above the breaker value (the
  server's uncached prefill), the next tool result carries an `uncached`
  hint, once per stretch of such requests (a request below the value starts a
  new one). The session's first request, a request after a fold (its prompt is
  smaller than the last one's) and the first local request after one on
  another model prefill by themselves and give none. The main has no ladder. A package child's own uncached breaker
  (`usage` event, ladder) is one of the breakers below.

### Lean children (local-first)

A package child's brief and tool set are a factor (local-first spec LOC-7, design §5.7, E18; plan LF13). `full`
(the default) is today's: the spawner's system prompt, the profile's tools, the repository's context files. `lean`
replaces the spawner's system prompt with a short preamble and the package contract (goal, files, budget, check,
forbidden, the do-or-split rule when it applies, the budgets line); the contract is not sent twice. The `briefAppend`
stays in both arms (the task's skill blocks, the gate and the report lines). The tools are nine at most
(`LEAN_TOOLS`: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `context_map`, `context_peek`), narrowed to the
profile's own list where the profile gives one: a read-only card stays read-only. A file-restricted card (`read-only+files`)
keeps its guard: `edit` and `write` stop at its files. A card whose profile is `all` has no file guard, in lean or full.
The child loads no `AGENTS.md`/`CLAUDE.md` context files. Nothing else changes: the checks, the breakers and the git
allow-list are the same.

- *Enabling.* E18 (`full`, `lean`; unit: a package child) ships disabled; see "Experiments".
- *API 3 only.* The system prompt, tools and context-file switch are the actor's API 3 (the request-hooks patch);
  below it (the degraded preview) every child stays `full`, and the preview's notice says so.
- *Scope.* A package child on the cloud route (a `t2` card) takes the same factor.
- *Spawn line.* The child's arms (E12, E13, E18; the ones that are enabled) are on its spawn line, sorted, whatever its
  route (a local child or a `t2` cloud one): the line says which arm ran. E13 is on the line of a `medium` child only.

### Contacts, the ladder and spot-checks (local-first)

Every time the router asks a cloud model about a node on its own behalf is a
*contact* (local-first plan LF8; the design: `docs/local-first/design.md`
§5.5). The router decides when one happens; the main does not ask for them.

- *Contacts.* A review round, a plan review, an integration review, a fit
  check, a corrective, a hand-off, a spot-check and a `t2` package card the main spawns (a `worker`) each count on their node (the session entry `task-router/tree`
  keeps the counts, so a reload keeps them) and write one `contact` line:
  the node, its kind, `bounded` (one ticket with a fixed input and a
  structured answer) or `open` (an agent working on its own), the member and
  model, the node's class and tier, the round, how long it took and how it
  ended (`docs/outcome-log.md`). The Opus budget (`overseer.budget`) and the
  steer budget do not apply to a local-first session's contacts: every review
  ticket of the session is issued.
- *Review rounds.* A leaf's merge review asks for changes up to E10's rounds
  (2 by default). The second round reads only the changes since the commit
  the first one judged (its `review` line says `rereview: true`); a rebase
  that drops that commit reads the whole diff again. When the rounds are used
  up, the node enters the ladder instead of a gate fixer.
- *Plan review.* A split with more than one child, or an elevated one, gets
  one bounded plan review at the root (E7) or at every depth (E9) before any
  of its children starts: `start_branch({parent, child})` is refused until
  the verdict. The reviewer reads the split as canonical JSON, the node's goal
  and contract and the caps, and answers `approve` or `amend` (a corrected
  plan). An amendment replaces the children not started yet (a started child
  keeps its slug, branch and contract), is committed again on the node's
  branch and writes a `split` line with `reason: review`. An invalid answer
  is asked once more; then the original plan stands. A split with one child of
  standard class gets no plan review. The split that waited for it names the
  review in its reply: the outcome, the reasons, what the outcome meant (an
  `invalid` one is the re-ask that failed: the plan stands), and the gate the
  tree holds afterwards — `state: "cleared"`, or `"pending"` when the node's
  ladder stopped it and so refused the review's contact, which `meaning` says
  too — with `childrenMayStart` beside it. A package child's `submit_split`
  carries the same object, and while the gate stands its message to the main
  says the gate stands and why — a stopped node's never clears — and that
  `start_branch({parent, child})` is refused while the review is pending; it
  never tells the main to start. The gate and this wording cover the `child:`
  form: the `slug` form of the same package is not gated yet, a recorded
  follow-up.
- *Breakers.* While a package child works (pi-actor-subagents' API 3), the
  router counts its tool results and requests: the same check command failing
  `localFirst.breakers.sameTest` times in a row (3), an `edit` or `write` of
  one path failing `diffApply` times in a row (2), the node's gate check red
  `verify` times (2), `turns` turns (`plans.taskTurns` unless set) and
  `context.uncachedBreakerTokens` uncached input tokens in one request. A
  breaker that trips writes a `hint` line (`trip: same-test`, …) and enters
  the node's ladder; the child stops counting. Under an older API only
  today's hints run.
- *The ladder.* A tripped breaker, a red gate check that trips `verify` or a
  review whose rounds are used up enters the node's ladder. Its steps, each
  at most once per node: a fresh child retries the package at `xhigh` (after
  a child that ran at `medium`); a fresh child splits the node with
  `submit_split` (while nothing of it is merged and the depth cap allows);
  one bounded *corrective* (Sonnet, Opus
  for an elevated node: it reads the goal, the check, the last failures and
  the focal diff, and returns a root cause and a revised package card, with
  which a fresh local child starts); one open-ended *hand-off*: an agent one
  tier above the start member works in the node's worktree; then *stop*. A
  stopped node is `blocked`: the main gets one message naming the node, the
  steps taken and the last failure, the node's merge is refused and it takes
  no further contact; the user decides. E11 varies the contacts (corrective
  and hand-off, corrective only, or an Opus steer); it is drawn once per ladder
  entry (the node and the steps it had taken when the entry came), so the
  entry's `ladder` lines and its contacts carry `E11=<level>`. The steer step
  is one Opus ticket (role `steer`) that reads the failures and the focal diff;
  a fresh package child gets its summary and findings in its message. It is
  counted as a `corrective` contact (the contact kinds have no steer; its
  `ladder` line says `steer`). Outside its `steer` arm a local-first session
  never steers. Each step writes one `ladder` line.
- *Spot-checks.* After a merge, never before it and never in its way, a share
  of `localFirst.spotCheckShare` (0.1) of three kinds of units gets one
  bounded Opus review: an inert merge (it had no review), a gate review (a
  shadow review of the same input) and the report of a child whose card kind
  runs local and ungated. The draw is fixed per unit, so a unit is sampled or
  not on every replay. Its `review` line says `role: spot`, `sample` (`inert`,
  `shadow`, `ungated`) and `of` (the merged branch, the shadowed review id,
  the child's name). A spot verdict is logged only: it never reverts or
  blocks. A gate review in an E17 stratum (`E17` on its arms, either level) is
  shadowed at `localFirst.e17ShadowShare` (0.5) instead, in both arms; the
  shadow's line carries the shadowed review's arms. Cloud-first keeps its own
  spot-check (`spotCheck.share`).
- *Batching.* While E4 is on, consecutive small or inert leaves of one parent
  merge into it with their checks only, up to the E5 cap: 150 changed lines
  per batch, or 300 where E5 draws `300`; an elevated or larger leaf is reviewed on its own and closes the
  batch. Before the parent merges up, each batch gets one review of the
  parent's diff its leaves made (`review.batch` lists them); a revise refuses
  the parent's merge until the parent fixes it. With E4 off (the default)
  each leaf is reviewed at its merge.

### Quota (local-first)

A subscription's usage windows (Anthropic's 5-hour and 7-day limits) are
shared by the main, its children and the router's own reviews. The router
watches them in a local-first session; the waiting itself belongs to a
separate, optional extension, *quota-wait* (local-first spec Q-1 to Q-4,
REV-9; design `docs/local-first/design.md` §5.6).

- *Readings.* The router reads Anthropic's rate-limit headers
  (`anthropic-ratelimit-unified-{5h,7d}-{utilization,reset,status}`) of the
  main's responses and, through the actor's `afterResponse` hook (API 3), of
  each child's. One reading per provider and window is kept until its reset;
  a window `rejected` counts as exhausted. The provider is the prefix of a
  member's `model`: a non-local member's `model` must be `provider/id` (else a
  settings problem, the member is not taken); a blank one is no member. Other providers send none. A 5h or
  7d reading crossing `localFirst.quotaFallback.q5hOpenEnded` (0.8) upward
  writes one `quota` line `kind: threshold`. A rejected response whose
  `representative-claim` names one model's weekly window (`seven_day_opus`),
  with no unified window exhausted in it, gives one *scoped* reading for
  that model family (7d, utilization 1, the response's unified reset), kept
  until its reset like the others and writing no threshold line (D127). A
  scoped reading binds only the reviewers whose model id names its family
  (the provider's name is no family): a scope that matches no model binds
  nothing, by design (Q-4, D127, D128).
  A rejection whose claim names a unified window (`five_hour`, `seven_day`)
  that no window reading shows exhausted (its utilization or reset header
  missing) reads that window at 1 until its own reset, else the response's
  unified reset, else its `retry-after`; the fallback rule then binds as for
  any reading, and a crossing of `q5hOpenEnded` writes the threshold line. A
  `retry-after` with no claim (a per-minute limit, an overload) is transient
  and gives no reading.
- *quota-wait, optional.* When pi-quota-wait (its registry
  `globalThis.__quotaWait_v1`, version 1) is loaded, it holds a request that
  hit an exhausted window until the window resets, and resumes it. The
  router reads its registry lazily (at each local-first main's
  `before_agent_start`) and logs each wait's `start`, `end` and `skip` as
  `quota` lines (`source: quota-wait`). A child loads quota-wait only when
  the actor's `childExtensions` lists it. Without it (or another version),
  the first local-first main of the process gets one notice and the
  fallback below is on.
- *A waiting child is not stuck.* While quota-wait lists a package child's
  session as waiting, the child's breakers count nothing and trip nothing
  (its held turns are the quota's), and its node's ladder takes no step
  (`wait`: no hand-off, no stop, no message to the main). Another session's
  wait (the main's) holds nothing.
- *Reviews wait out an episode.* A local-first gate review whose attempt
  fails while quota-wait waits on the reviewer's provider waits until no
  wait is listed (each `end`, re-checked every 60 s; an Esc ends it), then
  runs the same step again: no retry spent, no fallback member; once per
  episode, and never after a spawn the actor refused. A wait with a
  `scope` (a per-model window) holds only its own model. A reviewer child that loads quota-wait itself does not fail: its turn
  is held. While quota-wait lists the child's session, the attempt's
  `overseer.timeoutSec` clock stands and no reminder is sent (D125); so it does while the child's request waits in the local queue (a qwen review's wait is the stream's, not the model's).
- *The fallback (without quota-wait).* Each overseer attempt on a cloud
  member (leaf and integration reviews, plan reviews, spot-checks,
  correctives, steers) first asks the fallback rule, with the provider's
  readings:
  - at most `quotaFallback.maxCloud` (2) of them run at once; the next
    waits for one to end, first come first served;
  - a unified window exhausted (≥ 1: the 5h window, or the unscoped 7d) on
    the reviewer's own provider: every review waits until the reading resets
    (re-checked every 60 s), the standard one too: Anthropic's 5h window is
    unified across models, so a lower tier of that provider would land on
    the same window (D127). D128: each tier is bound by its own provider's
    readings alone, so a standard review drops to the first tier below it
    that no provider binds (say an OpenAI tier while Anthropic's 5h window
    is exhausted), and waits when none is left; an elevated one waits.
    A same-provider chain is the D127 case;
  - a model-scoped window exhausted (one model's weekly limit) binds the
    reviewers of that family alone (the model's id names it: an `opus`
    reading binds an Opus reviewer; a Sonnet or Haiku reviewer goes, no
    line). An elevated review of that family waits the same way; a standard
    one drops to the first tier of `localFirst.reviewers` below it (Opus →
    Sonnet → Haiku) that is not exhausted itself, or waits when none is
    left. Its `review` line names the reviewer that ran and keeps the
    review's E3 arm; its `quota` line has `window: "7d"` and the
    utilization of its own family's reading;
  - the 5h window at `q5hOpenEnded` or above: no open-ended contact. The
    ladder's hand-off is the one: it is refused (unless its node's card
    claims a `t2` trigger), its step cannot run and the ladder stops the
    node (the main is told). The hand-off asks only at its start and
    never counts toward `maxCloud`: it lives until it is killed, so a slot
    it held would hold every review. A hand-off queued for a slot has no
    Esc: its node's ladder waits until a slot frees.
  Each contact the rule does not let go writes one `quota` line
  `kind: fallback` with its `outcome` (`queue`, `deny`, `wait`,
  `downgrade`, the last at a scoped reading, or at a unified one when a lower
  tier is on another provider (D128)); its `taskId` is the attempt's review id or the hand-off's
  name. With quota-wait the rule lets every contact go.
- *Settings.* `localFirst.quotaFallback = { maxCloud, q5hOpenEnded }`
  (`maxCloud` a positive integer, `q5hOpenEnded` a number in (0, 1]; else
  a problem and the default); a cloud-first session reads no header and
  writes no `quota` line.

### The merge queue and integration per level (local-first)

Merges into one branch happen one at a time, and a node that has merged
children is judged as a whole (local-first plan LF11; the design:
`docs/local-first/design.md` §5.2).

- *The queue.* A local-first node's `request_merge` takes the lock of its
  target (its parent node's branch; for the request node the main branch)
  before it reads any tip, and holds it through the rebase, the checks, the
  review and the fast-forward; then the next caller in arrival order goes.
  The queue lives in the session as entries `task-router/mqueue` (`enqueue`,
  `acquire`, `release`, `leave`). After a restart, a lock whose holder never
  released it is freed, and the waiters come back as reservations: a node
  that calls `request_merge` again takes its old place, ahead of later
  callers; a reservation never blocks anyone, and the next session start
  drops those whose node has merged or was abandoned. Esc on a waiting
  call leaves the queue (an error `aborted-queue`). Each queued call
  writes one `mqueue` line: target, branch, how long it waited, how it
  ended (`docs/outcome-log.md`).
- *Rebase.* A node behind its target is rebased onto the target's tip by the
  router, in the node's worktree. After it, the review of a node judged before reads its
  whole diff again (`rereview`); a retry with an unchanged commit and tree reuses its approval.
  A conflict aborts the rebase and refuses `conflict`, naming the paths. The
  request node's split plans leave its branch in one commit before its checks
  and review: they never reach the main branch.
- *A conflict or a red check.* Either releases the lock at once. The node gets
  one bounded fix: a fresh local child on its branch (no cloud contact), after
  which the main requests the merge again. A second conflict or red check
  enters the node's ladder at its first step.
- *Checks per level.* A node with merged children runs its own check and every
  merged child's check (each command once) on the rebased combined tree.
  Size never refuses such a merge.
- *Integration review.* A node with merged children gets an integration
  review instead of a leaf's merge review when E8 is on and the combined
  change has more than 150 changed lines or is elevated; otherwise its checks
  alone decide. The reviewer is chosen from the combined diff's class and
  size as for a leaf (over the large tier with the over-cap input); it counts
  as one `integration` contact. A file that only batch-reviewed commits
  touched (E4) stays in the numstat but not in the diff body: it was read
  with its batch. A binding revise enters the node's ladder at once: an
  integration has no rounds, and merged children are never split again.
- *Fit check.* After the last child of a split merges, one fresh local child
  (the local reviewer, role `fit`) compares the combined result with the
  node's goal, in the background, once per node. It is advisory: it never
  blocks a merge. A miss adds one fix package (slug `fix`) to the node's
  split and tells the main, which starts it like any package; it becomes a
  node of kind `fix`, merges through the normal gate, and a failure enters
  its ladder at its first step (its `ladder` lines say `reason: fit`).

## Local components

The milestones L1–L7 below, then a reference (switch, settings, tools, session
entries, events, failure modes) after the plans. They were built as the legacy
local mode (`mode: "local"`); local-first builds on them
(`docs/local-first/design.md`). Local mode is retired (LF19, D59; "Routing
profiles", above): below, a *local session* is a local-first one (local
mode's place) and a *cloud-first session* the former default mode.

**Local components (milestone L1).** For a main session driven by a local model
(Qwen). A local-first session (`profile`; `localMode.enable` and the
deprecated `mode: "local"` select it) is a local session; there is no
auto-detection: a Claude main under local-first runs as one too. The settings declare the local
components `hints`, `worktrees`, `mergeGate` and `plans`, each with
`enabled = "auto" | "on" | "off"` (default `"auto"`: on in a local session, off in
a cloud-first one), the `overseer` that serves them (no switch of its own), and `force` (below); L1 validates them (a bad value is reported and its
default kept); `hints` works since L3, the overseer since L4, `worktrees` since L5, `mergeGate` since L6 and `plans` since L7 (below). The keys, their defaults and
the messages are in `packages/task-router/core/settings.ts` and
`packages/task-router/core/local/settings.ts`. In a local session:

- Importance: the main session's effort is no importance source (a main at
  `xhigh`, the local member's only effort, would make every child `high`); the
  card's `importance`, the parent's importance and `pathRules` still count. The
  routing table, the members and the selection are unchanged, so level-0 work
  goes to the local member at cost 0 and the rest to Claude.
- The prompt section `task_cards` of the main session is the coordinator
  section ("Routing profiles", above; local mode's shorter `## Local mode`
  section is gone, RET-1 c). A child gets the card section without the
  orchestrator rule.
- The delegation nudge is off; hints (below) replace it.
- The status line `task-router` reads `local-first` and adds `hint <trip>`
  after a hint until the next progress.

In a cloud-first session with every component `"auto"`, the router registers the
same tools and hooks as before plus the `/force` command, the section is
byte-identical, outcome lines carry no new key while no force is active, and
`router-golden` is unchanged (`test/local-default.test.ts` pins the inventory).

**Force override (milestone L2).** The user, never the main model, can fix the
model (and effort) of routed spawns, in either profile:

    /force <model> [effort] [next[:N] | session]
    /force off
    /force

`<model>` is a member name (its `model`) or `provider/id`, resolved through pi's
model registry, so models outside the table and effort `max` are accepted; an
unknown model is refused with the first ten available ones, and the previous
force stays. Without `effort` the routed effort is kept. The scope defaults to
`session`; `next` is one spawn, `next:N` N spawns, then the force expires.
`/force off` clears it, `/force` alone shows it. The command force is kept as a
session entry (`task-router/force`), so a resumed session or a reload finds it.
The settings key `force = { model; thinkingLevel; }` (`model = ""`, the
default, is no force) forces every session; it is resolved once at
`session_start`, and an unknown model is a reported problem with the force
inactive. A command force takes precedence over the settings force while it
lasts. While a force is active, every routed spawn (one with a task card) is
planned as usual, without the spawner's `model` and `thinkingLevel`, then runs
on the forced model: a member through its
slot, as an explicit `model` does, without failover to another member; a
non-member at once, with no slot accounting. A forced spawn its member cannot
take is rejected as an explicit `model` is, but the text names the force and
how to end it instead of "leave `model` unset": ``force <model> (/force):
<cause>; `/force off` clears it`` (with a settings force underneath: ``…
`/force off` clears it, and the settings force <model> (settings `force.model`)
then applies``), or for the settings force ``force <model>
(settings `force.model`): <cause>; an empty `force.model` in the task-router
settings clears it, `/force <model>` overrides it for this session`` (`/force
off` does not end a settings force). Overseer reviews are not forced by it
(they run under `overseer.*`, or under the `/force reviewer` override below),
and with `routing = false` no spawn is forced; `/force` says both. The status line `task-router` shows `force <model> [effort]
[(<N> left)]`, after `local-first` in a local session. Logs: a `force` outcome line
(`taskId: ""`, `action` `set`, `clear`, `used`, `expired` or `rejected`,
`source` `command` or `settings`, optional `model`, `effort`, `reason`), and a
forced `spawn` carries `forced: true`, `forceSource` and the routed
counterfactual `routedModel`, `routedEffort` (`docs/outcome-log.md`).
The code: `packages/task-router/core/force.ts`, `core/forceinstall.ts` and the
force branch of `core/policy.ts`.

**The reviewer override (`/force reviewer`).** A second force, for the
overseer's reviews rather than for spawns:

    /force reviewer <member> [effort] [next[:N] | session]
    /force reviewer off

`<member>` is a member *name* only (a name of the model table's `enabled()`
members; a blank, unknown name, a provider/id or a member's own model is
refused with `task-router: /force reviewer: unknown member <ref>; members: <the
enabled names>`, and the previous override stays). Without `effort` the member
runs at the effort its settings name for it (`memberEffort`). The scope works
as above, counted per review *run*, not per attempt: `next:N` is N runs, spent
at a run's first started attempt (a run whose spawns were all refused spends
none; attempt 2 never straddles the override and the default), then the
override expires.

The override governs the five review roles that submit a verdict — `merge`,
`delta`, `plan-review`, `spot` and `integration` (`REVIEW_ROLES`,
`packages/task-router/core/local/overseer.ts`) — and not `plan-author`,
`corrective`, `steer` or `fit`, which write, fix, steer or check rather than
review, not the fixer (which runs under a force for spawns, above) and not
routed spawns. It changes *who* reviews, never *whether*: below the class
selection on the local-first gate (an inert merge still merges without a
review, an elevated one still gets its orthogonal check, and the binding or
advisory arm, the E3 and E17 draws and the line's `reviewer` arm are
unchanged), above the class→tier→`localFirst.reviewers` map, the qwen reroute
(REV-6) and the quota downgrade (D123/D127), so the override's member reviews
whatever the map would name; above the budget ladder on the legacy gate, on
every attempt and retry of a run (attempt 2 keeps the override's member with
`fallback: error`), and it is never held and never charged against
`overseer.budget` (a steer's budget skip stays).

The override is kept as a session entry of its own (`task-router/force-reviewer`),
so `/force off` does not end it and it does not end a force for spawns, and
`/force` shows both. A restored entry whose member is no longer enabled is a
reported problem (`force reviewer: unknown member <m>; the reviewer override is
inactive`) and stays inactive. It is not in the status line. Logs: its `force`
outcome lines carry `target: "reviewer"` and `member` (a force for spawns
carries neither), and a review run under it carries `forced: true`,
`forceSource`, `routedModel` and `routedEffort` — the routed pick it replaced
(`docs/outcome-log.md`, the ° note). The code: `core/force.ts`
(`REVIEWER_TYPE`, `resolveMember`), `core/forceinstall.ts` and
`core/local/overseer.ts` (`REVIEW_ROLES`).

**Hints (milestone L3).** With hints on (`hints.enabled = "auto"` in a local
session, or `"on"` in either profile) the router watches the main session's tool
calls (`tool_call`, `tool_result`, `turn_end`) and keeps a ring of the last
`4 × identicalCalls + 8` calls: the tool, a hash of its input, and for `edit` and
`write` the file's hash before and after. Pure detectors fire these trips (the
`hints` settings, defaults in brackets):

- `identical-call`: the same call `identicalCalls` (3) times with no tree change
  in between;
- `no-change-writes`: the last `noChangeWrites` (4) edits or writes left their
  file unchanged;
- `alternation`: two calls alternate `alternations` (2) times with no tree
  change;
- `repeated-error`: `repeatedErrors` (2) failures in a row of one tool whose
  error texts (lowercased, digits masked) have a character-trigram Jaccard
  similarity ≥ `errorSimilarity` (0.92);
- `churn`: one path written `churnEdits` (3) times within `churnTurns` (4) turns;
- `risky-path`: a write to a path that matches `riskGlobs` or a `critical`
  `pathRules` glob, once per path;
- `context-soft`: the context crosses `contextSoftTokens` (32000) tokens; it
  fires again only after the context has dropped below;
- `context-stall`: the context is at or above `contextPercent` (85) % for
  `stallTurns` (25) turns without a tree change;
- `check-failing` (with a worktree, below): the active branch's check command
  (a bash call whose whitespace-normalised command equals it; a non-zero exit is
  an error result in pi 1.4) failed `checkFailures` (2) times in a row; other
  calls between the runs do not reset the count, a passing run does and is
  progress (counted within the ring: failures that left it are forgotten);
- `over-size` (with a worktree, below): after a successful `edit` or `write`
  inside the active worktree, its diff against the branch's base (committed,
  staged and unstaged changes, plus untracked files: their lines are counted
  through the file system, binary or over 4 MB as 0) has more than the
  branch's size budget: a task branch's, and a branch without a plan's (the
  early split nudge, below its merge gate), `plans.splitLines` (100) changed
  lines (added plus deleted) or `plans.splitFiles` (3) files; a milestone
  branch's `plans.milestoneLines` and `mergeGate.maxDiffFiles`; each never
  above the merge gate's; the hint names that budget. The diff is a git process (5 s; a timeout or a
  failure means no trip), so it runs after the call, one at a time, and the
  hint goes into the next result;
- `outside-worktree`: the write guard (below) blocked a write. It is logged, not
  delivered as a hint (the block's reason is the message).

A tree change (an `edit` or `write` that changed its file's hash) is progress;
a file that cannot be hashed does not count. The tool result of the
call that tripped gets one more text block,
`<router-hint trip="<trip>" n="<count>"><fixed text></router-hint>`; a trip found
at `turn_end` goes into the next result. The same trip then stays quiet for
`cooldownCalls` (5) calls, but every detection counts: the `1 + persistTrips`-th
(third) one without progress carries a fixed escalation instead ("Spawn a
debug-design card for it; the router will route it to Sonnet or above."),
unless the steer overseer (below) takes it.
Children (local sessions only): the router sees a routed child's calls, without
results, through the spawn policy's `toolGuard`, composed in front of a
profile's file guard, and checks `identical-call` and `alternation`. The child
gets the hint as a message from `router`; when the trip persists, its parent
gets one notice per trip (`[router] <child> looks stuck (<trip> ×<n>); consider
killing it and respawning with attemptOf`). A hint never blocks a call; a hook
that fails is reported once (`task-router: hint engine: …`) and leaves the
result unchanged. Logs: a `hint` outcome line (`taskId` `"main"` or the child's
name, `trip`, `stage` `hint`, `steer` or `parent`, optional `count` and
`sessionId`; no text). The code: `packages/task-router/core/local/tripwires.ts`
(detectors), `core/local/hints.ts` (texts, cooldown, persistence),
`core/local/install.ts` (the main session), `core/local/childtrips.ts` and
`composeGuards` in `core/toolguard.ts` (children). In the main session, calls
that an extension makes from inside a tool (`ctx.executeTool`, events with `parentToolCallId`)
are not the model's and are skipped.

**Overseer (milestone L4).** The router spawns its own review agents through
the actor's spawn API (`spawnPolicyApi` 2): quiet, spawned by `main`, named
`ovs-<role>-<n>`, with a one-use ticket in the task card instead of a card.
The spawn policy takes the ticket before anything else: the agent runs on
`overseer.member` at `overseer.effort` (`opus`, `high`) with the read-only
`overseer.tools` (`read`, `grep`, `find`, `ls`; `bash`, `edit` or `write` there is
reported, `overseer.tools: <tool> can write; default kept`) plus one submit
tool, and a guard refuses every other tool. Its cwd is the repository's main
checkout (the main session's cwd), never the worktree under review: pi loads
`AGENTS.md` and project settings from the cwd, so the brief names the worktree
by its absolute path instead, and a run with a cwd inside it is refused (LD14).
Ticket spawns are not routed, and a force
reaches some of them: the fixer runs under an active force for spawns (D47),
a review under the `/force reviewer` override (above); `plan-author`,
`corrective`, `steer` and `fit` keep the member they have. They count like
routed children: each turn of an overseer or of the fixer counts toward its
member's `dailyCap`, and it holds a slot of its member while pending (60 s) or
listed running. The policy refuses a ticket
spawn, without waiting, on a member that is blocked after a provider error
(`<member> is blocked until <time>`), at its `dailyCap`, down or busy by its
health probe (`is down (its health check fails)`, `has no free slot (its
server is busy)`; only a member with `health`) or without a free slot, the
same checks a routed spawn passes (local mode's L8; a fixer under a force skips
them, as a forced spawn does): a review attempt then does not start (the
second one runs on the fallback member); with neither member left the merge
review fails closed (`error` `review-unavailable`, the detail names each
member's cause) and the merge is refused, and a fixer does not start
(`revise`). The agent reports through the submit tool only: a verdict
(`summary`, `verdict`, `findings` with id, category, target, criterion,
blocking) checked against its JSON schema and the rules (no code fence, unique
ids, every target in the diff or plan under review); an invalid one goes back with the
reasons, at most `resubmits` (2) times. An agent that goes idle without
submitting is reminded once, then the attempt fails; `timeoutSec` (900) bounds
an attempt, without the time its submissions are checked (a submission made
in time is judged); a failed attempt (timeout, error, invalid) is retried once on
`fallbackMember` at `fallbackEffort` (`sonnet`, `xhigh`), except a steer
review. The agent is killed after each attempt. The router runs an overseer only while
its own spawn policy is registered, and only that policy may take the ticket: an
agent it did not route is killed at once, with a warning, and the attempt is an
`error` that is neither charged nor retried. A ticket no policy took is closed
when its spawn fails. A submitted verdict is kept as a session entry
(`task-router/review`). Budget (a cloud-first session only: a local session
has no session cap, CON-11, RET-1 d; per session branch, session entries
`task-router/budget`): each spawn on `overseer.member` counts against `budget`
(15), a steer review also against `steerBudget` (3); with the budget spent a
review runs on the fallback member and a steer review is skipped. A pick of
`overseer.member` holds its unit from the pick on, so reviews running at the
same time cannot overrun the budget. These three counts (`budget`, `steerBudget`,
`resubmits`) and `mergeGate.fixerRounds` may be 0 (Opus never used, no steering,
no resubmits, no fixer); every other count is positive. (The status line no
longer shows the budget.) Steer (`hints.steer = "on"`; in a local session only
while the session's E11 draw is `steer`, CON-10, RET-1 d):
when a trip persists (above), the router spawns a steer review instead of the
escalation, with the trip and the last 12 calls (tool, target, result; no file
contents), one at a time, and sends its summary and findings to the main
session as a steer message (`task-router/steer`); without the spawn API or with
the steer budget spent the escalation goes into the result as before, and when
the review fails the escalation is sent as that steer message instead. In a local session without the spawn API (the
local-first preview, `localFirst.experimental`) the router warns once at
`session_start`: "task-router: local-first needs actor-subagents with
spawnPolicyApi ≥ 2 for its overseer; merges are refused and plans are unavailable". Logs: one
`review` outcome line per attempt (`taskId` the review id, `role`, `member`,
`model`, `outcome` `approve`, `revise`, `invalid`, `timeout` or `error`,
`attempt`, `durationMs`, optional `fallback`, `findings`, `blocking`,
`inconsistent`, `commit`, `branch`; no verdict text), and the agent's `spawn`
line carries `ticket` and opens no verdict slot (`docs/outcome-log.md`).
The code: `packages/task-router/core/local/overseer.ts` (tickets, the run,
the prompts), `core/local/schema.ts`, `core/local/verdict.ts`,
`core/local/steer.ts`.

**Worktrees (milestone L5).** With `worktrees` on (a local session, or `worktrees.enabled
= "on"`) the main session makes its code changes on branches in git worktrees.
The tool `start_branch` takes `slug` (`[a-z0-9-]{1,40}`, without `--`: the worktree
directory joins a plan unit's parts with it), `goal` and `check` (each
at most 300 characters, both required), optionally `repo` (an absolute path in the
repository; default: the session's cwd) and `plan` (a plan unit, below; without
plans `plans are not active`; give a slug or a plan, not both). It validates everything
first (a failure changes nothing), then makes the branch `<worktrees.branchPrefix><slug>` (`lm/`)
at the tip of the first existing branch in `mergeGate.mainBranches` in the worktree
`<worktrees.root>/<branch with / as -->` (`../{repo}.worktrees`; `{repo}` is the repository's
directory name, a relative root resolves against the repository root), and returns
`{branch, worktree, base, check}` as text and as `details` (`base` is the commit
the branch was made at); an error comes back as an error result with git's stderr
tail (a branch that git could not add is not left behind). The same slug again
re-activates the branch (a branch that is `merged`, `fixer` or `blocked` is refused;
one whose worktree disappeared is `abandoned`, and starting it again fails because
the branch exists). The newest started branch whose state is `active` is the
*active worktree* (local mode's section line about it is gone with that
section; the coordinator section names `start_branch`). While one is active:

- an `edit` or `write` whose resolved path is inside the main checkout (the
  worktree that has a main branch checked out) and in no linked worktree is
  blocked: "write in the worktree <dir>; use absolute paths under it" (bash is not
  parsed); one `hint` line per block (`trip` `outside-worktree`, `count` the blocks
  since the last write that passed). The guard reads facts that `start_branch`
  and `session_start` refresh, and answers at once;
- a card without `cwd` gets the worktree as its `cwd`, and the child session
  starts there (`PolicyResult.cwd`); a card's own `cwd` is the child's directory
  too (local sessions only: a cloud-first session leaves both as they were), the verify gate
  runs the check there, and a `read-only+files` child's relative paths resolve
  under it;
- the steer overseer (above) gets the branch's goal and check and the focal diff
  (at most 80 lines, then `… <n> more lines`; untracked files as `untracked file
  <path> (<n> lines)`) after the call lines, reads the worktree by its absolute path
  (its own cwd stays the main checkout, LD14), and its findings must name a path a
  record wrote or the diff changed.

Branches are session entries (`task-router/branch`, one per change) and are rebuilt
at `session_start`, where a branch whose worktree is no longer registered or is
prunable becomes `abandoned` (one entry; `start_branch` waits for this).
`cleanupBranch` (`git worktree remove`, then `git branch -d`) is what a merge calls;
a failure is the hint `cleanup failed: <git's tail>` and changes nothing else. Git
runs through `packages/task-router/core/local/git.ts` (an argv runner with a
process-group timeout, and the port); the tests run real git in temporary
repositories (`git` is a `nativeCheckInputs` of the package). The code:
`core/local/worktree.ts` (names, `startBranch`, the guard, cleanup),
`core/local/branches.ts` (the store), `core/local/branchtool.ts` (the tool).

**Merge gate (milestone L6).** With `mergeGate` on (a local session, or
`mergeGate.enabled = "on"`) a branch reaches a main branch (the first of
`mergeGate.mainBranches` that exists, `main`, `master`) only through the tool
`request_merge`, registered for the main session. It takes `branch` (default:
the active worktree's branch) and `summary` (at most 500 characters, for the
reviewer) and answers with the text `status: <status> (<reason>)`, the detail
and one line per finding, plus `details` `{status, reason?, detail, commit?,
reviewId?, findings?, pushed?}`; only `status: "error"` and invalid input are
error results. A named branch's repository is the one its branch record holds,
a settled (`merged`, `abandoned`) record not counting; the caller's working
directory answers only when no live record holds it, several repositories
holding a live record of the name are refused with every one named, and a
merged detail names the repository it merged in. The coordinator section names it
("Merge with request_merge;
…"). The pipeline runs the cheap and deterministic steps first and
Opus last (`packages/task-router/core/local/merge.ts`):

1. resolve the repository, the branch, its worktree, the main branch and
   `commit` (the worktree's `HEAD`);
2. refuse: `main-branch` (the branch is a main branch), `abandoned`, `blocked`,
   `fixer-running`, `dirty` (the worktree has uncommitted changes), `behind`
   (main is not an ancestor: rebase onto it in the worktree); `no-worktree`
   when no branch is given and none is active, when the branch has no
   worktree, or when several repositories hold a live record of the given
   branch (the detail names every one, and none is picked);
3. size: the diff `main...commit` over `maxDiffLines` (150) changed lines or
   `maxDiffFiles` (6) files is refused with `size` ("split the branch"), no
   review; only in a cloud-first session (a local session never refuses
   `size`: a node's size is its tier budget, SIZE-8, RET-1 b);
4. checks: the branch's check, then `extraChecks` (`[]`), in the worktree
   (`checkTimeoutSec`); the first failure is refused with `check` and the
   output's tail (40 lines, 4 kB);
5. red run (`redRun`, on): the branch's check at the base in a detached
   temporary worktree (removed afterwards); a check that passes there is
   marked for the reviewer ("passed — the check may be vacuous"), it refuses
   nothing;
6. approval reuse: an approval (`task-router/approval`) holds for exactly
   `(repo, branch, commit, tree)`; a new commit needs a new review. A
   local-first approval records its reviewer and holds only for a choice no
   stronger (an advisory Haiku approval never stands in for Sonnet or Opus).
   A review that ran under a `/force reviewer` override (owner, 2026-12-15)
   records the member and the model that ran beside the class's reviewer, and
   its approval is ranked by the family of that model: the part of the model
   id after the `/` names the family (`opus`, `sonnet`, `haiku`, `qwen`), in
   any case, and the provider's name never does. A model whose id names no
   family carries no strength, so no reuse that asks for one reuses it, while
   a merge that asks for none still does. Nothing else about an approval
   changed: a quota downgrade, a budget fallback and the legacy gate keep the
   entry they had, ranked by the class's reviewer or not at all;
7. review: the `merge` overseer (above) in the main checkout, the worktree by
   its absolute path; its input is the goal, the summary, the check runs, the
   red run, risky paths and the numstat and the whole diff. A file name with a
   control character, a double quote or a backslash is shown C-quoted, as git
   quotes it (it cannot forge a line of the input); the scope check reads the
   raw paths. The diff is never
   cut: its budget is 8 × (`maxDiffLines` + `maxDiffFiles`) lines, enough for
   any diff the size step lets through with git's 3 context lines; a longer
   one, or none while the numstat shows changes, fails the review closed
   (`error`). An overseer that cannot run (no spawn API, both attempts failed) is
   `error` `review-unavailable`; an abort of the tool call (Esc) kills it and any running check or red run, `error`
   `aborted`. A rejection counts (`rejections`) and answers `revise` with the
   findings;
8. merge, fast-forward only: when the main branch is checked out in a
   worktree, `git merge --ff-only` there (that checkout must be clean, else
   `main-dirty`), otherwise `git update-ref` with the old value; a `HEAD` that
   moved since the approval is reviewed again once. With `push` (off), `git
   push <remote> <main>` (`origin`; a failed push is reported in the detail,
   the merge stands). Then the main tip is recorded (`task-router/main-ref`),
   the branch becomes `merged` and, with `worktrees.removeAfterMerge`, its
   worktree and branch are removed. From 0.9.0 the merged detail then ends
   with `; removed worktree <path> and branch <branch> (nothing left to clean
   up)`, so the coordinator does not clean up again; a failed cleanup ends it
   with `; cleanup failed: <git's tail>` instead, and so does a partial one
   (the worktree removed, `git branch -d` refused): it names only the failure.
   Git failures are `error` `git`.

The refusal codes are `main-branch`, `dirty`, `behind`, `fixer-running`,
`abandoned`, `blocked`, `size`, `scope`, `check`, `main-dirty`,
`plan-changed`, `no-worktree`, `review-unavailable`, `aborted` and `git`
(`scope` and `plan-changed` belong to plans, below).

Fixer: at `rejectionsBeforeFixer` (2) rejections the router spawns a fixer
itself (a ticket, `fixerMember` at `fixerEffort`: `sonnet`, `high`; under a
force, the forced model) in the worktree, with the blocking findings as its
acceptance and the git guard composed in; the branch is `fixer`, main-session
writes into it are blocked and `request_merge` answers `fixer-running` until
the fixer reports to main (the router then kills it) or dies. A fixer round
rejected again with `fixerRounds` (1) used up makes the branch `blocked`:
abandon it and start a smaller one. `fixerRounds: 0` spawns no fixer (every
rejection answers `revise`). The fixer serves a branch without a node (a plan
unit or a hand-made branch, in any session); a slug start in a local session
is a node, whose rejections use its review rounds and then its ladder, whose
hand-off is the fixer one tier up (CON-1, CON-4; RET-1 e, D129).

Git guard: a `bash` or `powershell` call of the main session, of a routed
child or of the fixer that would write a main branch is blocked with "merging
into <main> goes through request_merge": `push` to a main branch (refspec,
`--all`, `--mirror`, `--delete`, or no refspec on a main branch), `merge`,
`pull`, `rebase`, `cherry-pick`, `revert`, `am`, `commit` or `reset` on a
main branch, `branch -f|-M|-m|-D|-d <main>`, `checkout -B`, `switch -C`,
`update-ref refs/heads/<main>`, and `filter-branch`. The classifier
(`core/local/gitcmd.ts`) splits the command (operators, `$(…)`, `bash -c`),
follows a literal `cd` and `git -C`, and asks git for the directory's branch
(2 s). A current-branch subcommand in a directory it cannot tell is blocked
("cannot tell the branch; run git with a literal -C <worktree>"); a command it
cannot parse is blocked only when it contains `git` ("router could not
classify this git command; split it"); everything else, git on other branches
included, passes.

Bypass detection: after every main-session `bash` result and every child's
turn the router reads the main tip of each known repository (the session
cwd's and every one with a branch record) and compares it with the recorded
one; the first sight of a repository is recorded silently. A tip that moved
outside the gate gives a `gatebypass` line, the warning `task-router: main
moved outside the gate (<repo> <main> <from>→<to>)` and a new record at once,
and a `<router-hint trip="gatebypass">` block in the next main tool result.
Nothing is reverted, and `user_bash` is not watched (the wording is neutral:
the router cannot tell who moved it).

Logs: one `merge` line per `request_merge` call (`taskId` the branch, `""` when none is known or the argument is no branch name,
`outcome` `merged`, `refused`, `revise`, `fixer` or `failed` (status
`error`), optional `reason` (the code), `commit`, `nLines`, `nFiles`,
`reviewId`, `pushed`) and the `gatebypass` line (`taskId` the main branch,
`from`, `to`, optional `repo`: the directory name), no free text
(`docs/outcome-log.md`). The code: `core/local/merge.ts` (the
pipeline, approvals, the fixer's brief, bypass detection, the tool),
`core/local/gitcmd.ts` and `core/local/childguards.ts` (the guard),
`core/local/install.ts` (the wiring).

**Plans (milestone L7).** With `plans` on (a local session, or `plans.enabled =
"on"`) a request that needs more than one branch is planned first. Plans need
`worktrees` and `mergeGate`: `"on"` without both is reported (`plans: needs
worktrees and mergeGate; off`) and switched off, `"auto"` stays inactive. The
main session gets two tools, `plan_request` and `amend_plan` (local mode's
section line about them is gone with that section). Both answer like `request_merge` (`status: <status>
(<reason>)`, the detail, one line per finding, and the result as `details`);
only `status: "error"` and invalid input are error results.

`plan_request` takes `slug` (`[a-z0-9-]{1,40}`), `request` (a digest of the
user's request, at most 2000 characters), `acceptance` (1–10 lines), `files`
(1–20 paths) and `symbols` (at most 40), for the repository of the session's
cwd (`packages/task-router/core/local/planflow.ts`):

1. ground: every file must exist and every symbol must occur as a word in one
   of them (`git grep -w`); the slug must be new (no plan record, no file
   `<plans.dir>/<slug>.md`, `docs/plans`); the main checkout must be clean.
   Failures are `refused` (`grounding`, listing every miss, `slug`,
   `main-dirty`), before any agent runs;
2. author: the `plan-author` overseer (above) gets the request, the acceptance,
   the grounding, the first 400 paths of `git ls-files` and the limits, and
   submits a skeleton through `submit_plan`: invariants and milestones (`M<n>`,
   goal, acceptance, `branch` `task` or `milestone`, `dependsOn`, at most
   `milestoneTasks` (5) tasks), each task (`M<n>.T<m>`) with goal, `files`,
   `create`, `forbidden`, `check` and `dependsOn`. The router validates it
   (JSON schema, unique ids, dependencies on earlier ids and no cycle, files
   that exist, `create` paths that do not but whose directory does, none of
   them under `plans.dir` (a plan file changes only through `amend_plan`), at most
   `splitFiles` (3) paths per task and `maxDiffFiles` (6) per milestone
   branch, never above the merge gate's files, a non-empty check; the author
   is told these and the lines a branch merges, the same budgets the merge
   enforces) and runs each task's
   check at the main tip in a detached temporary worktree: a check that
   cannot run (exit 126 or 127), that the git guard (above) blocks (it is not
   run), or that passes there (vacuous) goes back as a `check` finding; a
   worktree git cannot make fails the plan with `git` (as in `amend_plan`;
   never a pass). Each check has its own `checkTimeoutSec` (900 s); one
   round's red runs together have `plans.redRunSec` (3600 s): a check cut
   short by it, or not started, is a `check` finding as well. The author is
   told both.
   Rejections count against `plans.rounds` (2), per overseer
   attempt (the fallback author starts afresh); after them a
   skeleton that is still invalid is `refused` `invalid`, a check that still
   cannot run `broken-check`, and a vacuous one is accepted with
   `vacuousCheck: true` (the merge reviewer is told);
3. commit: the plan file `<plans.dir>/<slug>.md` (a heading, the request, the
   invariants, per milestone its tasks as checkboxes `- [ ] M1.T1: <goal>`
   with files, forbidden, check and dependencies, then the canonical skeleton
   as JSON in a `<details>` block) is committed onto the main tip with git
   plumbing (`plan(<slug>): approved <reviewId>`, a temporary index; the main
   checkout's index is not touched) and the main branch advanced as a merge
   does (fast-forward in the main checkout, else `update-ref`; `push`; the
   main tip recorded, so no `gatebypass`). The plan record
   (`task-router/plan`: slug, repository, file, skeleton hash, the approving
   review, the triggers) is kept as a session entry;
4. answer: `approved` with the path and the first unit that can start, as
   `start_branch {"plan": {"slug": "<slug>", "id": "M1.T1"}}`.

`start_branch` with `plan: {slug, id}` (instead of `slug`, `goal` and `check`)
starts a plan unit: a task of a milestone whose `branch` is `task`, or a whole
milestone whose `branch` is `milestone`. It refuses a plan that has no record in
the repository, a plan file that is not on the main branch or whose skeleton
(on the main tip or in the main checkout) no longer has the approved hash, an
unknown id, the wrong unit kind, a unit merged already and one whose
dependencies are not merged (`<id> depends on <a>, not merged yet`). The branch
is `lm/<slug>/<id>`, its goal and check come from the plan (a milestone's checks
joined with `&&`), and the result adds `files`: the task's whitelist (`files`
and `create`).

Plan-bound branches have guards and their own merge rules:

- plan guard: an `edit` or `write` of a plan file (in the main checkout or any
  of the repository's worktrees), by the main session, a routed child or the
  fixer, passes only when it changes nothing but checkboxes from `- [ ]` to
  `- [x]`; else it is blocked with "change the plan with amend_plan";
- whitelist guard: a write inside a plan-bound worktree to a path outside its
  task's `files` and `create` (and the plan file) is blocked with "<path> is
  outside the task's files; finish within them or call amend_plan (trigger
  <id> is open)" and opens a `non-whitelisted` trigger;
- turns: a main-session turn with a call whose path is in the active
  plan-bound worktree (or a bash command that names it) counts; more than
  `taskTurns` (12) open `over-budget` once (counted per session, not kept
  across a reload; once that trigger is closed the branch counts afresh);
- `request_merge`: the plan file at the branch's commit must still hold the
  approved skeleton (`plan-changed`); the size leaves out tick-only plan
  lines and is bounded by `splitLines` (100) and `splitFiles` (3) for a task
  branch, `milestoneLines` (250) for a milestone branch, never above the
  gate's own limits (`size`, opens `over-budget`); a changed file outside
  the whitelist, or a plan change that is not a tick of the branch's own
  tasks, is `scope` (opens `non-whitelisted`); then the unit's checks,
  `extraChecks` and, with `regression` `milestone` (the default) or `plan`,
  the checks of the merged tasks of the milestone or the plan (a failure
  there is `check` and opens `regression`; `off` runs none). Every check
  from the plan passes the git guard first, as the branch check does. There
  is no red run (the reviewer reads `passed` for a check the author left
  vacuous, else `failed`), and the reviewer gets the unit's goal and the
  invariants plus the tasks' `forbidden`. A fixer round rejected again
  blocks the branch, opens `remediation-failed` and says "restructure the
  task with amend_plan". A branch without a plan that changes an approved
  plan's file is refused `plan-changed`.

Triggers (`non-whitelisted`, `interface-break`, `regression`, `over-budget`,
`remediation-failed`) are kept in the plan record with ids `t1`, `t2`, …; the
same open trigger for the same task is not opened twice. `amend_plan` takes
`slug`, `trigger` (`{id}` of an open trigger, or `{id: "new", kind:
"interface-break", evidenceCommand}`), `changes` (1–8 of `add` a task after
`after` or as a new milestone, `replace` the task `id`, `remove` a task or
milestone) and `reason`. It refuses: no plan record (`no-plan`), a plan file
on the main tip that does not hold the approved skeleton (`plan-changed`), a
dirty main checkout (`main-dirty`, before any check or review runs), no
open trigger ("no replan trigger is open; finish the task as planned") or an
unknown one (`trigger`), a new trigger whose evidence command the git guard blocks, that exits 0,
cannot run (126, 127) or times out
in the active worktree or else the main checkout (`evidence`; one that fails otherwise opens the `interface-break`
trigger), a change to a checked task (ticked on main or merged: `checked`),
an amended skeleton that is invalid (`invalid`) and amended checks that
cannot run or that the git guard blocks (`broken-check`). Then a review: the whole plan (`plan-review`) for
an `interface-break`, a changed task with a path in `publicApiGlobs` (`[]`),
or a milestone added or removed; else the `delta` review (the trigger and its
evidence, the old and the proposed tasks, the dependants). An amended check
that exits 0 on the main tip is marked `vacuousCheck`; both reviews get a
"Vacuous checks:" line and the answer names it. Approved: the plan
file is rendered again, keeping the ticks of unchanged tasks, committed
(`plan(<slug>): amended <reviewId>`) and main advanced as above, the record
gets the new hash, the trigger is closed and live branches of changed tasks
take their new goal, check and whitelist. A `blocked` branch whose unit the
amendment changed, or whose `remediation-failed` trigger it answers, starts
over (`active`, its counts at 0; the answer names the `start_branch` that
resumes it; the reviewer is told "Approving unblocks <branch>"); one whose unit
it removed is `abandoned`. Until then
`start_branch` of the blocked unit names `amend_plan` and the open trigger.
Rejected: `rejected` with the
findings; after `rounds` rejections for one trigger the plan author rewrites
the trigger's milestone (only it; checked tasks unchanged), and the rewrite
is applied without review.

Known limit: a plan's record (`task-router/plan`), like a branch record,
lives only in the session that made it; nothing rebuilds it from the plan
file on main. In another session `start_branch {plan}` and `amend_plan`
answer "no approved plan <slug> … in this session: <file> on main was
approved in another session (plan records stay in the session that made
them); continue the plan there, or plan_request a new slug", and
`plan_request` refuses the slug the same way. Adopting the file at
`session_start` would trust any parseable plan file on main as approved and
still lack the merged units, which the branch records hold.

Logs: one `plan` line per plan event (`taskId` the slug, `action` `skeleton`
(an authored skeleton), `approve`, `trigger` (a new trigger), `amend` or
`reject`, optional `trigger` (the kind), `nTasks`, `reviewId`, `full`), no
free text (`docs/outcome-log.md`). The code: `core/local/plan.ts`
(the skeleton, its schema and rules, the file's rendering and parsing, the
tick rule), `core/local/plans.ts` (the store), `core/local/planflow.ts`
(`plan_request`, `amend_plan`), `core/local/plantools.ts` (the tools),
`core/local/planguard.ts` (the guards), plan-bound parts of
`core/local/worktree.ts` and `core/local/merge.ts`.

**Reference (milestone L8).** What the paragraphs above introduce, in one
place.

*Switch and components.* The session's profile is the switch: a local session
is a local-first one (`profile`; `localMode.enable` and the deprecated `mode:
"local"` select it, "Routing profiles", above). `hints`, `worktrees`,
`mergeGate` and `plans` each have `enabled` (`"auto"`: on in a local session
only; `"on"`; `"off"`). The overseer has no switch: it serves what needs it
(steer reviews, the merge review, the fixer, the plans). `force` works in both
profiles. The *active set* (`activeSet`, `packages/task-router/core/local/mode.ts`,
which takes the session's profile, never the settings' `mode`: RET-1 f) decides
the tools: `worktrees` and `mergeGate` by their switches (the merge gate does
not need worktrees), `plans` only while both are active too. The prompt
section has no component lines any more (local mode's `## Local mode` section
is gone, RET-1 c).

| Active | Tools |
|---|---|
| `worktrees` | `start_branch` |
| `mergeGate` | `request_merge` |
| `plans` | `plan_request`, `amend_plan` |

`/force` is registered in both profiles, `task_verdict` as before; the overseer's
submit tools (`submit_verdict`, `submit_plan`) are child tools of its agents
only.

*Settings* (`<agentDir>/task-router/settings.json`, design §3.0.1; the
defaults are `defaults()` in `packages/task-router/core/settings.ts`, the rules
`packages/task-router/core/local/settings.ts`). A bad value is reported once at
`session_start` as `<path>: <why>; default kept`. Counts are positive integers,
but `overseer.budget`, `overseer.steerBudget`, `overseer.resubmits` and
`mergeGate.fixerRounds` may be 0; member references and their efforts are
checked only while a local component can run. These rules run once, for the
profile a session starts with: a cloud-first start that a stored profile
entry or `/profile` turns local-first keeps the cloud-first result (a
`plans: "on"` switched off stays off; with every component `"auto"` the
member references stay unchecked).

| Key | Default | Unit, values | Effect |
|---|---|---|---|
| `mode` | — | `"default"`, `"local"` | deprecated (LF19): read as `profile` (`"local"` → `local-first`) with the problem `mode is deprecated; use profile` |
| `hints.enabled` | `"auto"` | `"auto"`, `"on"`, `"off"` | the hint engine (L3) |
| `hints.identicalCalls` | 3 | calls | `identical-call` |
| `hints.noChangeWrites` | 4 | writes | `no-change-writes` |
| `hints.alternations` | 2 | alternations | `alternation` |
| `hints.repeatedErrors` | 2 | failures in a row | `repeated-error` |
| `hints.errorSimilarity` | 0.92 | trigram Jaccard, (0, 1] | `repeated-error` |
| `hints.churnEdits` | 3 | writes of one path | `churn` |
| `hints.churnTurns` | 4 | turns | `churn` |
| `hints.checkFailures` | 2 | failed check runs in a row | `check-failing` |
| `hints.contextPercent` | 85 | % of the context window, (0, 100] | `context-stall` |
| `hints.stallTurns` | 25 | turns | `context-stall` |
| `hints.contextSoftTokens` | 32000 | tokens | `context-soft` |
| `hints.cooldownCalls` | 5 | calls | quiet time of one trip |
| `hints.persistTrips` | 2 | detections after the first | escalation or steer review |
| `hints.steer` | `"on"` | `"on"`, `"off"` | steer reviews instead of the escalation |
| `overseer.member` | `"opus"` | an enabled member | the reviews' member |
| `overseer.effort` | `"high"` | an effort of that member | |
| `overseer.fallbackMember` | `"sonnet"` | an enabled member | a failed or over-budget attempt |
| `overseer.fallbackEffort` | `"xhigh"` | an effort of that member | |
| `overseer.budget` | 15 | spawns on `overseer.member` per session branch, ≥ 0 | then the fallback member |
| `overseer.steerBudget` | 3 | steer reviews per session branch, ≥ 0 | then the escalation |
| `overseer.timeoutSec` | 900 | seconds per attempt | |
| `overseer.resubmits` | 2 | invalid submissions sent back, ≥ 0 | |
| `overseer.tools` | `["read", "grep", "find", "ls"]` | pi tools, none of `bash`, `edit`, `write` | plus the submit tool |
| `worktrees.enabled` | `"auto"` | `"auto"`, `"on"`, `"off"` | `start_branch` (L5) |
| `worktrees.root` | `"../{repo}.worktrees"` | path; `{repo}` = the repository's directory name, relative to the repository root | where worktrees go |
| `worktrees.branchPrefix` | `"lm/"` | string | branch names |
| `worktrees.removeAfterMerge` | `true` | bool | cleanup after a merge |
| `mergeGate.enabled` | `"auto"` | `"auto"`, `"on"`, `"off"` | `request_merge`, the git guard (L6) |
| `mergeGate.mainBranches` | `["main", "master"]` | branch names, non-empty | the first that exists is main |
| `mergeGate.maxDiffLines` | 150 | changed lines | `size` |
| `mergeGate.maxDiffFiles` | 6 | files | `size` |
| `mergeGate.extraChecks` | `[]` | commands | run after the branch check |
| `mergeGate.redRun` | `true` | bool | the check at the base |
| `mergeGate.rejectionsBeforeFixer` | 2 | rejections | the fixer starts |
| `mergeGate.fixerMember` | `"sonnet"` | an enabled member | |
| `mergeGate.fixerEffort` | `"high"` | an effort of that member | |
| `mergeGate.fixerRounds` | 1 | fixer rounds, ≥ 0 (0: no fixer) | then `blocked` |
| `mergeGate.push` | `false` | bool | push main after a merge |
| `mergeGate.remote` | `"origin"` | remote name | |
| `plans.enabled` | `"auto"` | `"auto"`, `"on"`, `"off"` | `plan_request`, `amend_plan` (L7; needs both above) |
| `plans.dir` | `"docs/plans"` | path relative to the repository root | plan files |
| `plans.taskFiles` | 2 | files | the plan author's target per task |
| `plans.taskLines` | 60 | changed lines | the plan author's target per task |
| `plans.splitFiles` | 3 | files | `over-size` trip (task branches and branches without a plan), paths per task, a task branch's merge |
| `plans.splitLines` | 100 | changed lines | `over-size` trip (task branches and branches without a plan), a task branch's merge |
| `plans.milestoneTasks` | 5 | tasks | per milestone |
| `plans.milestoneLines` | 250 | changed lines | a milestone branch's merge |
| `plans.taskTurns` | 12 | main-session turns | `over-budget` |
| `plans.rounds` | 2 | rejections | author rounds; amendments per trigger before the rewrite |
| `plans.redRunSec` | 3600 | seconds | the cap of one round's red runs together (each check has `checkTimeoutSec`) |
| `plans.regression` | `"milestone"` | `"milestone"`, `"plan"`, `"off"` | checks of merged tasks at a merge |
| `plans.publicApiGlobs` | `[]` | globs | a change there needs the whole-plan review |
| `force.model` | `""` | a member or `provider/id`; `""` = no force | the settings force (L2) |
| `force.thinkingLevel` | `""` | `""` or an effort | |

The router's shared `checkTimeoutSec` (900, seconds) bounds each check the
merge gate and the plans run, and `riskGlobs` marks risky paths for the
`risky-path` trip and the merge reviewer.

*Session entries* (`pi.appendEntry`, rebuilt at `session_start` from the
session branch; never in the model's context):

| customType | data |
|---|---|
| `task-router/force` | `{model, thinkingLevel?, scope: "session" \| "next", remaining?, source: "command"}` or `{cleared: true}` |
| `task-router/force-reviewer` | `{member, thinkingLevel?, scope: "session" \| "next", remaining?, source: "command"}` or `{cleared: true}` |
| `task-router/budget` | `{opusUsed, steerUsed}`, one per change |
| `task-router/review` | `{reviewId, role, member, commit?, verdict, approved?, ts}`, one per submitted verdict or skeleton |
| `task-router/branch` | `{repo, branch, worktree, base, state, rejections, fixerRuns, fixer?, goal?, check?, plan?: {slug, id}, files?, handmade?}`, one per change (`keep: true` on an update in place); `state` `active`, `merged`, `abandoned`, `fixer` or `blocked` |
| `task-router/approval` | `{repo, branch, commit, tree, reviewId, reviewer?, binding?, member?, model?}` (`reviewer`, `binding`: the local-first choice that approved; `member`, `model`: the member and the model a review ran on under a `/force reviewer` override, and the family its approval is ranked by) |
| `task-router/main-ref` | `{repo, branch, sha}`, the last main tip the router knows |
| `task-router/plan` | `{slug, repo, file, skeletonHash, approvedBy, triggers: [{id, kind, task?, open, rejected?}]}` |
| `task-router/arms` | `{v: 1, sessionId, experiments: {seed, cloudOnlyShare, factors: {<id>: {enabled, levels, weights}}}, routerVersion, arms: {<id>: level}, e17ShadowShare}`, once per main session, in either profile (Experiments, below); `arms` holds the session's draws of its enabled factors, E0 and E0b aside (E0's is on the `session` line, E0b's on `spawn` and `refuse` lines) |
| `task-router/chain` | `{v: 1, taskId, root, e0b?}`, one per routed spawn of an E0 v2 session (from 0.5.0): the task's chain root and the chain's E0b level once applied ("The snapshot", E0 below) |

A steer review's result reaches the main session as a displayed message of
type `task-router/steer`.

*Events* (the outcome log, text-free; `docs/outcome-log.md` has the
keys and one example line each): `force`, `hint`, `review`, `merge`,
`gatebypass` and `plan`; a forced `spawn` or `review` adds `forced`,
`forceSource`, `routedModel` and `routedEffort`, a ticket `spawn` adds
`ticket` and opens no verdict slot.

*Result codes* (`status: <status> (<reason>)`; only `error` is an error result):

| Tool | Status | Reasons |
|---|---|---|
| `request_merge` | `merged`, `refused`, `revise`, `fixer`, `error` | `main-branch`, `dirty`, `behind`, `fixer-running`, `abandoned`, `blocked`, `size`, `scope`, `check`, `main-dirty`, `plan-changed`, `no-worktree`, `review-unavailable`, `aborted`, `git` |
| `plan_request` | `approved`, `refused`, `error` | `grounding`, `slug`, `main-dirty`, `invalid`, `broken-check`, `author-unavailable`, `aborted`, `git` |
| `amend_plan` | `approved`, `rejected`, `refused`, `error` | `no-plan`, `plan-changed`, `trigger`, `evidence`, `checked`, `invalid`, `broken-check`, `main-dirty`, `review-unavailable`, `author-unavailable`, `aborted`, `git` |

*Failure modes.*

| Situation | What happens |
|---|---|
| a setting is invalid | reported once at `session_start` (`<path>: <why>; default kept`); `plans = "on"` without both `worktrees` and `mergeGate` is `plans: needs worktrees and mergeGate; off` |
| `force.model` cannot be resolved | reported at `session_start`; the settings force stays inactive |
| a forced spawn cannot run | rejected; the text names the force and how to end it (above) |
| a spawn of a task chain drawn cloud-only (E0b, from 0.5.0) whose plan on the cloud members finds no member (a re-spawn at a level only a local member reaches) | rejected with `no enabled member reaches <ability> level <n> (cloud-only task chain (E0b): local members are off)`; the router writes a `refuse` line (`reason: "no-plan"`, the chain's arm). An explicit `model`, local or not, is never refused for E0b: it is the caller's choice and carries no arm |
| an explicit `model` naming a local member, or a card whose level only a local member reaches, in an E0 cloud-only session (E0 v1: a session first started before 0.5.0) | rejected with the cause: `model <m> is not available: cloud-only session (E0): local members are off`, or `no enabled member reaches <ability> level <n> (cloud-only session (E0): local members are off)`; not the settings' "not an enabled member" or "blank or missing" (a force is not refused: it is the owner's override) |
| no spawn API (`spawnPolicyApi` < 2) in a local session (the local-first preview) | one warning at `session_start` ("task-router: local-first needs actor-subagents with spawnPolicyApi ≥ 2 for its overseer; merges are refused and plans are unavailable"); `request_merge` fails closed (`review-unavailable`), `plan_request` answers `author-unavailable`, steer falls back to the escalation; the git guard still blocks |
| an overseer's member and its fallback are blocked, capped, down or full | the review does not run: `request_merge` and `amend_plan` answer `error` `review-unavailable`, `plan_request` `author-unavailable` (the detail names each cause); a fixer does not start (`revise`) |
| an agent the router's policy did not place takes a ticket | killed with a warning; the attempt is an `error`, neither charged nor retried |
| a branch's worktree is gone | the branch becomes `abandoned` at `session_start` |
| a plan made in another session | its record is not here (known limit): `start_branch {plan}` and `amend_plan` refuse with "… was approved in another session …; continue the plan there, or plan_request a new slug", `plan_request` refuses its slug |
| git cannot make a red run's worktree | `plan_request` and `amend_plan` answer `error` `git` ("git failed: the red run of <id> has no worktree: …"); the check never counts as passed |
| a fixer did not survive a restart | its branch is `active` again ("the fixer … of … did not survive the restart"); a restored fixer is killed ("killed the restored fixer …: a restored agent runs without the router's git guard") |
| the actor restores routed children after a restart | in a local session, with routing and the router's policy on, the main session kills each child its policy did not place this session, at `session_start` or when the actor announces it, with the warning "task-router: killed the restored subagent(s) …: the actor restores a routed child without the router's tool guard and cwd; branches and worktrees stay"; not at a reload (its children kept their guards; a child still being spawned then is kept too), never in a child session (its copy cannot register a policy while main's is: the actor accepts one), and a cloud-first session keeps them (L8) |
| main moved outside the gate | `gatebypass` line, a warning and a `<router-hint trip="gatebypass">`; nothing is reverted |
| a hook of the hint engine fails | reported once (`task-router: hint engine: …`); the tool result is unchanged |

## Experiments (the router's randomizer)

The router randomizes its own levers and reads no experiments package
(since 2026-11-26, local-first plan LF1; before, pi-economics' experiments arm
could set `routing`, `verifyGate`, `autoEscalate`, `freshOnCold` and
`delegationRule`, logged as `spawn.arm`; outcome log v2 retired both,
`docs/outcome-log.md`). Its keys in `settings.json`:

| Key | Default | Unit, values | Effect |
|---|---|---|---|
| `experiments.seed` | `"task-router"` | string | the draws' seed |
| `experiments.cloudOnlyShare` | unset: 0.5 for an E0 v2 session, 0.1 for E0 v1 (the session's snapshot fills it) | share of triggered task chains drawn cloud-only (E0b); in a session first started before 0.5.0, of cloud-first sessions (E0 v1); [0, 1] | the cloud-only arm; 0 turns E0 and E0b off. The default is 0.5 until the owner's gate (≥ 30 E0b units per arm) is met; lowering it afterwards is the owner's settings change |
| `experiments.factors.<id>` | none: every factor off | `{enabled?: boolean, weights?: number[]}` | switches a factor of the registry on and weights its levels |

**Factors.** The registry `FACTORS` (`packages/task-router/core/strategy/arms.ts`)
fixes each factor's id, its unit (what one draw is for: a session, a review,
a package child, a request, a node, a package, a ladder entry), its levels
(the first is the default) and `from`, the first release whose mechanism runs
it. Every factor ships off, in every release: no release turns one on in
code. The owner turns a factor on in settings once E0b and E1 have data
(at least 30 E0b units per arm, the owner's gate below), for example
`"experiments": {"factors": {"E2": {"enabled": true, "weights": [2, 1, 1]}}}`;
without `weights` the levels are drawn with equal weights, and one-hot
weights (`[0, 1, 0]`) conclude a factor at a level. Settings never invent
levels. Each of these is a problem at `session_start` and keeps the default:
an unknown id; E0 and E0b (they run by `cloudOnlyShare`); a value that is no object;
`enabled` that is no boolean; `weights` that are not one non-negative number
per level, or all 0; an unknown key; and `enabled` before the factor's
release (`experiments.factors.E2 is available from 0.4.0`; the factor stays
off); and E17 enabled while `localFirst.e17ShadowShare` is not in (0, 1]
(`experiments.factors.E17 needs localFirst.e17ShadowShare in (0, 1]`: without its
shadow reviews E17 would run unmeasured) or while `localFirst.reviewers.local` names no enabled
local member (`experiments.factors.E17 needs localFirst.reviewers.local to name an enabled local member`: its
qwen arm would run cloud against cloud); each cause a problem, E17 stays off, whatever the profile. E2 and E3 have a mechanism in a local-first session from 0.4.0
("Running a factor"); the other factors follow in the releases their `from` names.

**The draw** (D61). A unit's level of a factor is
`pick(levels, weights, u)` with `u` the first 53 bits of
`sha256(seed ‖ 0 ‖ id ‖ 0 ‖ unit)` over 2^53
(`packages/task-router/core/strategy/draw.ts`): the same seed, factor and
unit always give the same level, and two factors drawn for one unit are
independent. A factor that is off gives its first level and no arm.

**The snapshot.** At the first `session_start` of a main session the router
stores the effective experiments settings in the session entry
`task-router/arms`: the seed, `cloudOnlyShare`, and for every factor of the
registry its effective `enabled`, its `levels` (the level order the session
took, the first its default) and its `weights` (code defaults included),
with the router's version, the session's own draws and E17's shadow share (`localFirst.e17ShadowShare`, frozen with E17: a resumed session shadows at
the share it began with). Every later draw of
the session reads it, so a resume, a reload, a settings edit or an upgrade
that changes a default, or moves a factor's first level, never changes an arm
of a running session: the weights are positional, so a draw needs the levels
they were stored with. A restore checks the whole shape (a malformed entry is
no snapshot, and the session takes a new one). E0 is not in `arms`: the shell
draws E0 only in an eligible session (D93: a child, an empty id, routing off
or no cloud member draws none), after the snapshot is written, so E0's arm is
the `session` line's `arms`. A child session and a session without an id take
none (they draw nothing); so did the retired local mode.

The snapshot's `routerVersion` decides the session's E0 design for its whole
life: a snapshot taken by a router before 0.5.0 marks an E0 v1 session (the
per-session draw), one taken by 0.5.0 or later an E0 v2 session (E0b, per
task chain); no snapshot, or a version that does not parse (an unreadable
`package.json`), runs no E0 at all. So an upgrade never moves a running
session from one design to the other. An E0 v2 session also appends a
`task-router/chain` entry `{v: 1, taskId, root, e0b?}` per routed spawn: the
task's chain root (`attemptOf` followed to the first attempt) and the
chain's E0b level once it applied. They are restored at `session_start`,
so a reload or a resume finds a re-spawn's chain and level.

**Arms on lines.** A local-first session (later releases) will carry `arms`,
the sorted `id=level` of its enabled factors, on every outcome line, and
a gate `review` line also carries the arm of its own review (E3, below); a
cloud-first session carries `arms` on its `session` line only, and only
E0's (`["E0=as-used"]` or `["E0=cloud-only"]`) while E0 is drawn; from
0.5.0, a `spawn` or `refuse` line whose E0b level applies carries
`["E0b=as-used"]` or `["E0b=cloud-only"]` (`docs/outcome-log.md`).

**Running a factor.** A factor runs in three steps, all the owner's: the
gate, the switch and the weights.

- *The owner's gate.* No release enables a factor in code: the registry's
  `enabled` is `false` for every id (a check holds it). The owner enables one
  in `settings.json` once the analysis (pi-economics' PA-1) reports at
  least 30 E0b units per arm (forced spawns excluded, refused units
  included) and has reported E0b and E1 (randomizing before a baseline
  exists pollutes the data). Time alone counts nothing while the local
  server is often off; the owner may waive the gate explicitly. Before
  0.5.0 the gate was two weeks of E0 with a share above 0. A factor named before its release is a
  problem at `session_start` and stays off, so a settings file may be
  written ahead of an upgrade. Stage 1 is E2 with the reviewer factor E3.
- *The switch.* `experiments.factors.<id>.enabled: true`. It acts on
  sessions that start afterwards: a running or resumed session keeps the
  snapshot it took ("The snapshot"). Turning a factor off is the same edit
  and again reaches new sessions only. Without the setting a factor has no
  arm on any line and its default level runs.
- *The weights.* `weights` has one number per level, in the registry's level
  order (the first level is the default); they are relative, need not sum to
  1, and a 0 never draws its level. Equal weights are the default; a one-hot
  vector pins every new session (for a review factor such as E3, every review
  of a new session) to one level, which is how an experiment concludes. Changing the weights starts a new population: the sessions
  before it keep theirs, and the arm on each line says what ran, so analysis
  groups by the line's arm, not by the settings. The weights of a session are in its
  `task-router/arms` entry.

Stage 1, in a local-first session:

| Factor | Unit | Levels (weights in this order) | Effect |
|---|---|---|---|
| E2 | session | `standard`, `small`, `large` | the session's size tier: the package budget at `start_branch` and `split`, the budgets line, the 80 % and 100 % hints, and the `tier` of its `node`, `crossing` and gate lines |
| E3 | review | `opus`, `sonnet` | the reviewer of a standard-class change whose actual size is `standard` |

E2 is drawn once per session from the seed and the session id, so its arm is
on the `session` line and on every line of the session. E3 is drawn once per
review, from the seed, the session id, the reviewing node and the reviewed
commit: a REVISE and a new commit is a new review with a new draw, while the
same commit asked again (a retry after an unavailable reviewer) keeps its
draw. A parent's review of the commit its last child merged into it (a
fast-forward) is a review of its own, with its own draw. The arm is on
each `review` line of that review (an attempt, a retry and a re-request of the
same commit are several lines with one draw: count units, `sessionId` +
`branch` + `commit` of the line, not lines), beside the session's, and on no other
line; it is on every gate review whatever its class and size, but the level
changes the reviewer only for a standard-class change of `actualTier:
standard`, so an analysis of E3 keeps the lines with that `class` and
`actualTier`. The 100 % size hint names no draw (it is sent before the
commit that E3's draw needs, and the worker is never told it): where E3
decides the reviewer it reads `opus or sonnet`, the same in both arms. A node that is still open
after a switch to cloud-first keeps its gate and its E3 draw, but its lines
carry no arms. Such a review is missing from the analysis, and that loss is
unbiased: whether a node outlives a switch does not depend on its review's
draw.

**E0, the cloud-only reference.** The reference every other factor is
measured against: what the work costs and how good it is when no spawn runs
on a local member. It has two designs. From 0.5.0 a new session runs E0 v2,
factor `E0b`, drawn per task chain where the arms can differ; a session
first started before 0.5.0 keeps E0 v1, factor `E0`, drawn once per session
(its snapshot's version decides, "The snapshot"). Drawn per session, E0
collected almost nothing: the local server was down for most spawns planned
on it, and a session of days is a huge, mixed unit.

*E0b (E0 v2, from 0.5.0).* Its unit is a *task chain*: the first spawn of a
task and every re-spawn of it (`attemptOf`, followed to its first attempt)
within one main session, `<main session id>:<root task id>`. A spawn is
*triggered* when the router chose its member (no force, no explicit
`model`), the as-used plan starts on a `route: "local"` member, that member
is up and the same plan without the local members succeeds: the `triggered`
of its `spawn` line (below), computed the same way whatever the arm. A
triggered spawn in a cloud-first profile draws its chain's level from the
seed and the unit: `cloud-only` with probability `cloudOnlyShare`, else
`as-used`. An unset share is 0.5 in an E0 v2 session (until the owner's gate is
met); `"experiments": {"cloudOnlyShare": 0}` turns E0b off for new sessions.
A chain drawn `cloud-only` is planned again on the table without the local
members, with the as-used plan's random draws replayed, so the two plans
differ only in the local members; its selection and failover see only cloud
members. Once a chain is drawn cloud-only (it ran, or was refused under the
draw) every later re-spawn of it routes cloud-only too, triggered or not,
from what really ran (its escalation starts from the cloud member that
failed): a retry keeps the first coin. Only `attemptOf` links a re-spawn to
its chain, so retry a refused or failed spawn under a new name with
`attemptOf: <old name>`: a retry without it starts no link and is not held
cloud-only (an accepted limit, plan D109). An `as-used` chain routes as before.
A spawn that is not triggered, of a chain not drawn cloud-only, draws
nothing and routes as before. A force or an explicit `model` (local or not)
is never refused and never carries an arm, also in a chain drawn cloud-only
(the chain stays cloud-only after it). The force is read once, before
planning; only a spawn the router chose, whose unit hashes to `cloud-only`
and whose chain is not drawn yet, waits for the local member's health probe
before its selection. A spawn whose level applies carries
`arms: ["E0b=<level>"]` on its `spawn` line; if it is refused after the
level applied (its cloud plan finds no member, or the selection finds none
up or free), it writes one `refuse` line in its arm instead, so the unit
stays in its arm. The `session` line of an E0 v2 session carries
`cloudOnlyShare`, whatever the start profile, and no `localMembers` or
`arms`. E0b draws only at a cloud-first spawn: a spawn after
`/profile local-first` draws none, and a session that started local-first
draws at its triggered spawns once switched to cloud-first. Spill-over into
the main session is measured per unit by the analysis (the main's tokens
attributable to the task); interference between units of one session
remains (the analysis clusters by main session).

*E0 v1 (a session first started before 0.5.0).* At a cloud-first
`session_start`, while the snapshot's `cloudOnlyShare` is above 0, the
router draws the session's arm through the registry from the seed and the
session id: `cloud-only` with probability `cloudOnlyShare`, else `as-used`.
An unset share is 0.1 for a v1 session (also under a router built from main
before its 0.5.0 release), so a default install writes a `session` line per
session and routes one session in ten to cloud members only; with the share
at 0 there is no draw, no `session` line, routing as before.
A session resumed from before
keeps the share of its snapshot ("The snapshot"): it stays cloud-only or
as-used, and keeps writing its `session` line, whatever the settings say. In a `cloud-only` session
the router routes no spawn to a `route: "local"` member: the plan, the
selection and the failover see those members as blank (`model = ""`). A
force is the owner's override and keeps its member (`/force` or the settings
force may name a local one: its `spawn` line has `forced: true`, and an
analysis of E0 leaves forced spawns out). An explicit `model` that names a
local member is refused ("cloud-only session (E0): local members are off"),
and so is a card whose level only a local member reaches. An `as-used`
session routes as before. Either way the session writes a `session` line
(`localMembers` `"off"` or `"on"`, `cloudOnlyShare` (from 0.5.0: the snapshot's share the
draw used), `arms` `["E0=cloud-only"]` or `["E0=as-used"]`); with the share at 0
nothing is drawn and no `session` line is written.

*The counterfactual on every routed `spawn` line (from 0.5.0).* The same three
fields in both arms, so an analysis of E0 (and E0b's draw, which reads the
logged `triggered`) can tell which spawns the cloud-only filter could have changed:
`planned` is the member the as-used plan picked, before E0's filter and before
any health fallback of the selection; `localUp` is that member's `up`, written
only when it is a `route: "local"` member; `triggered` is `true` iff the router
chose the member (no force, no explicit `model`), the plan picked a local member, it was up and the same plan on the table
without the local members succeeds (else `false`). `up` is the selection's own
(`memberState`): the member's health probe answers (the probe is the selection's,
cached per URL for 30 s; a member without a `health` URL counts as up), it is
not blocked by a provider limit, and its `dailyCap` is not reached; a busy
server (`slots`) is not down. They serve the trigger analysis (the share of
spawns the as-used plan sends to a local member while it is up, the only ones
where the arms can differ) and the local server's uptime (`localUp` over the
planned local spawns). An accepted explicit `model` is the plan's member, and a
force logs the member routing would have chosen (its `routedModel`); neither is
ever triggered, as a spawn a cloud-only session would refuse is not either, so
the trigger is the same in both arms. In an `as-used` session the plan is the
one that routes; the router plans once more, on the table without the local
members, to know whether a cloud plan exists. In a `cloud-only` session it plans
once more, on the full table. Either way the second plan is for the line only: a
private attempt state, the real plan's random draws replayed, so the routing, the
random stream and the attempt state are what they were without the logging; a
cloud-only session therefore also probes the local server (at most one probe per
30 s) when a plan picks a local member. A re-spawn's counterfactual is a model of the other arm's attempt (that plan keeps its own lineage; in a cloud-only session an attempt
whose local member was down is taken to have run where the real one ran), not a replay. When that second plan fails in a cloud-only session (it picked nothing), the line has
`triggered: false` and no `planned`. In an E0 v1 session a spawn the cloud-only plan refuses has no line,
nor has one refused at the selection after its counterfactual was computed (no member up or free within `queueMaxSec`; either arm can see
it): the refusal has no line of its own, so counts of `triggered` spawns omit such spawns (rare with the default table, whose cloud
members have no `health` or `slots`). In an E0 v2 session the plan that runs always plans on the real attempt state, and the
other table's lineage of a chain feeds only these three fields; a spawn refused after its E0b level applied writes a `refuse`
line with the three fields, so E0b's counts keep it. Every routed `spawn` line and every `refuse` line also carries
`estTokens`, the card files' verified token estimate, rounded (the same in both arms). A ticket
child's and an unrouted line carry none of these.

A session is in E0 (v1 or v2) only when it is a main session with an id, routing is on
(`routing`, and the actor's spawn-policy API is there), the member table
has at least one enabled cloud member (a `route` other than `local`; a
table of local members only has no cloud-only arm) and its share is above 0. Any other session draws
nothing and writes its `session` line (a cloud-first one only while the share is above 0) without `localMembers`
and `cloudOnlyShare`, a cloud-first one also without `arms`; a child
session that loads the router writes none. The retired local mode was not part of E0: it
wrote its `session` line with `profile: "local-mode"` and never drew; `mode: "local"` is local-first now. Within an E0 v2 session,
a forced spawn, an explicit `model`, a ticket child, an unrouted spawn and a local-first spawn never
carry an E0b arm.

## Scout gate, dependencies and checks

**Scout gate (Group 6, 2026-10-28).** Haiku at medium scored 0.646 against
Sonnet high's 0.917 (threshold 0.825, H6.4; two runs per task and arm), so
`lookup` keeps its floor: `profiles.lookup.minLevel` stays 2
(`packages/task-router/core/settings.ts`), and `scout` and `review` stay at read 2.
The Qwen arm did not run, which cannot change the outcome. Beyond the gate,
Haiku at xhigh scored 0.917 (about 0.3x Sonnet high's list cost, 3.4x its wall
time); using it needs a member of its own and is a host decision. Caveats: six
tasks, two judges with κ 0.29. Scores and the record: the router plan
`router-g3-g7`, Execution Record, Group 6 (kept with the author's system
configuration).

Hard dependency: the router needs pi-setup's `programs.pi.actorSubagents`
with `passthru.spawnPolicyApi >= 1` (the router registers through
`registerSpawnPolicy`, and its shell swallows the absence of the API, so
without the patched build it would do nothing); an assertion says so
(`pi-task-router: programs.piTaskRouter requires programs.pi.actorSubagents
with passthru.spawnPolicyApi >= 1 …`). The local components' overseer needs
`spawnPolicyApi >= 2` (it spawns through the API's `spawn` and `childTools`);
the retired local mode's assertion of it is gone (LF19): `localMode.enable`
selects local-first, whose assertion below covers it. Local-first needs `spawnPolicyApi >= 3`
(the request hooks: `beforeRequest`, `afterResponse`, `hookTimeoutMs`, the
`usage`, `tool_result` and `hook` events; local-first spec §2.6): with
`profile`, `localMode.enable` or `settings.profile` local-first a third assertion says so
(`pi-task-router: profile local-first needs programs.pi.actorSubagents with
passthru.spawnPolicyApi >= 3 (or settings.localFirst.experimental = true)`),
unless `settings.localFirst.experimental` is set. At run time the router reads
the level from the API object (`policyApi` 3; absent: 2 with the spawn API,
else 1) at each `session_start` and `/profile local-first`: below 3 a
local-first session stays cloud-first, written nowhere, with one notice
("task-router: profile local-first needs the actor's spawn policy API 3 (found
API 2); …"); under `localFirst.experimental` it runs as a degraded preview
with one notice per process ("task-router: local-first on the actor's spawn
policy API 2 is a degraded preview: no child gating, budgets, breakers from
results or contextFiles"): spawns are placed, without request hooks. At API 3
a local placement's policy result carries the hooks, `hookTimeoutMs` =
`localFirst.localQueue.hookTimeoutSec` × 1000 (a number in (0, 2147483.647],
the actor's cap; another value is reported and 600 kept), whatever its role (the router's
own overseer reviews and fixers on a local member too); a cloud placement gets
none, since the actor stops cache warming for a hooked child (a local model is
never warmed). The hooks are decided at spawn: a failover retune that moves
a child to the other route, or the actor's restore of a child after a restart
(no policy call), does not change them; the local queue (LF10) therefore
decides per request from the request's model and returns at once for a cloud
model. Without Nix (`pi install`), a missing
actor is reported once at `session_start` ("task-router: needs
pi-actor-subagents with the spawn-policy API (__subagentsApi_v1), which is
not loaded; task-router routing is off …"): no `task_verdict`, no
`task_cards`, no nudge; the effort guard and fresh-on-cold stay on.

The settings file has readers outside this repository: pi-economics'
`pi-analyse` and its bench, whose `router` base follows the router's
settings. `packages/task-router/core/settings.ts` owns the schema.

**Golden test.** `checks/router-golden/golden.txt` records every decision of
`planSpawn` over the router's own golden grid (`test/golden/grid.ts`: 146,880
plan cases, 470,016 explicit-model cases) and of `resolveLeg` over the
selection's 96 states (`select` lines, picks named by member), under three
settings: the defaults (`defaults`), a fixture with every member's model set
and the free-cloud slot empty (`empty-slot`), and the rollback fixture
`test/fixtures/today-config.json` (`today`, the routing before the new
defaults, with the free cloud configured: the only recorded witness of that
code). `generate.ts <router dir>` prints it; the check `router-golden`
runs it on `packages/task-router`, diffs against the file (comment lines aside)
and asserts P2 as an invariance over the `empty-slot` and `defaults` lines:
with the free-cloud slot empty, no selection picks it and the cloud's state
(its running count, open, capped or blocked) changes no decision; a wait for
the local slot is allowed. After a deliberate
change of a decision, a group of the redesign re-records the file by hand
(`node --experimental-strip-types checks/router-golden/generate.ts packages/task-router`,
header `# R' = <source>, <date>`) and puts the diff of old and new file in its
record. The redesign's Groups 3–7 are closed; Group 6 re-recorded nothing.

**Log contract.** pi-economics' check `log-contract` runs the real code path
of every log writer (its token-meter, cache-lifecycle and experiments, and this
router at its router input) into one agent dir and requires `pi-analyse
--check` to pass and every report section to have data; the merge gate runs
there on this package's fake git (`test/fake-git.ts`: one merged and one
refused request, one bypass), since the check has no git. `AGENTS.md` lists
what it imports from this repository.

Checks of the router's behaviour: `task-router` (the package's tests),
`typecheck-task-router`, `iface-subagents-task-router`,
`iface-policy-task-router`, `iface-subagents-runtime-guard`, `router-golden`,
`module-eval`, `home-files`, `nix-route-smoke`, `pi-install-smoke`,
`pi-install-actor`, `pi-install-local`, `pi-install-duplicate`,
`pi-install-scope-replaced`, `pi-install-scope-both`, `pi-git-route`. In
pi-economics: `log-contract` (its `iface-experiments-task-router` read the
router's `ExperimentsApi`, which outcome log v2 removed; it leaves with
pi-economics' v2 contract).

## Legend

The vocabulary of this document and the code, then the codes the comments
carry.

| Term | Meaning |
|---|---|
| ability | what a card does: `write` (changes files) or `read` (answers); members rate both |
| level | a number on an ability's scale; a member meets it at `abilities.<ability>` ≥ it |
| tier | a member's label (`qwen`, `haiku`, `T1`, `T2`); the log records it, routing works on levels |
| member | a named entry of `models`: model string, tier, route, abilities, effort ladder, cost, slots, health |
| pool | the members sharing one `health` URL; they share the server's `slots` |
| leg | one routed step: a worker leg and, where the cell has one, a review leg |
| cell | one table entry (level row × importance): the worker leg and the review leg |
| draft | a write-0 card with one soft t0 miss; it gains a review at the next level up |
| pin | a profile's `level`: the card ignores t0, t2 and `minLevel` |
| floor | a profile's `minLevel`: the lowest level the kind plans on |
| kind | the card's profile name (the built-ins plus your `profiles.<kind>`) |
| profile | two things: the routing profile (`profile`: `cloud-first` or `local-first`) and a card-kind profile (`profiles.<kind>`) |
| t0, t2 | the card's cheap-tier claims and top-tier triggers (Task cards, above) |
| importance | `normal`, `high` or `critical`; the table's second axis |
| force | `/force` or the settings' `force`: the model for the next spawns, over the table |
| outcome log | `<agentDir>/task-router/outcomes/YYYY-MM.jsonl`: spawns, moves, verdicts (`docs/outcome-log.md`) |

**Provenance codes.** Comments and documents carry codes of the design records
written while the router lived in pi-economics and in the author's system
configuration: `spec §n` (a design record's section), `D…` a decision, `OD…`
or `OQ…` an open decision or question, `T…`, `M…`, `L…` milestone-plan tasks
and milestones, `E0`, `E17` experiment arms (Experiments, above), `PRO-`,
`REV-`, `CON-`, `LOC-` local-first feature ids, and bare ids like `mi8` or
`qf MP-2` naming items and review batches of those records. They are
provenance, not required reading; this repository holds no plans except the
two historical ones under `docs/local-mode/` (root `AGENTS.md`).
