# Plan LF1–LF20: the local-first build

Status: revision 3, re-reviewed; owner questions answered (Q25, Q26: 2026-11-26).
Scope: every requirement of `docs/local-first/spec.md` (REQ ids without the `REQ-` prefix below), from
`docs/local-first/design.md` revision 6 (*design*). Precondition: the router at 0.2.1 (branch
`local-first-design`, tip ccbfb8f); the cross-repository milestones of §15.2 for the tasks that name them.
Numbering continues the local-mode plans (`docs/local-mode/plan-L1-L3.md` = P13, `plan-L4-L8.md`): decisions
D59+, disagreements X33+, snippets S31+, questions Q24+, risks R13+, runbooks G11+. Task ids `LF<m>.T<n>`;
status `[ ] todo` → `[r] red seen` → `[g] green` → `[x] done`. One task = one scenario = one commit. Size:
≤ 2 production files plus the task's one test file, about 60 changed lines; a task that must touch a third
production file says why.

## 1. Motivation

Cost per accepted package at ≤ 0.1× cloud-only with acceptance ≥ 0.9× (design §2, decision 13): the local
main coordinates, fresh local children do sized packages on worktree branches of a work tree, and the cloud
is called only at budgeted contact points chosen by risk class and size, with the router randomizing its own
levers so pi-economics can draw per-factor trade-off curves. The built local mode (L1–L8) has the pieces at
one level and for the main only (design §7, 28 gaps); this plan closes the gaps without changing
cloud-first (G7).

## 2. Approach

Shape of the diff:

- **Strategy parts** (new `core/strategy/`, pure, no I/O; §5.9 seams, D60): `types.ts` (the `Strategy`
  interface, S31), `draw.ts`, `arms.ts` (`FACTORS`, S32), `tiers.ts`, `classify.ts`, `reviewer.ts`,
  `points.ts`, `ladder.ts`, `breakers.ts`, `quota-rule.ts`, `brief.ts`, and `local-first.ts`, the one
  composition the mechanism sees.
- **Mechanism** (new, except `core/profile.ts`, which is extended beside its card-kind exports, D82):
  `core/profile.ts`, `core/armstore.ts`, `core/quota.ts`, `core/facts.ts`;
  `core/local/`: `tree.ts`, `treestore.ts`, `split.ts`, `splittool.ts`, `package.ts`, `size.ts`,
  `sizehints.ts`, `overcap.ts`, `policyfile.ts`, `contacts.ts`, `ladderdrive.ts`, `corrective.ts`, `spot.ts`,
  `batch.ts`, `serving.ts`, `lqueue.ts`, `mqueue.ts`, `mqfix.ts`, `levelchecks.ts`, `fit.ts`, `thinking.ts`,
  `api3.ts`, `planreview.ts`, `integration.ts`.
- **Edited**: `core/outcome.ts` (v2, new builders), `core/log.ts` (`arms`), `core/shell.ts`,
  `core/local/install.ts`, `merge.ts`, `overseer.ts`, `branchtool.ts`, `worktree.ts`, `gitcmd.ts`,
  `childtrips.ts`, `core/policy.ts`, `core/prompt.ts`, `core/settings.ts`, `core/types.ts`, `core/api.ts`,
  `modules/task-router.nix`, `docs/outcome-log.md`, `docs/task-router.md`, README and the version files at
  releases.
- Every local-first path keys on the session's profile (`profile.current()`), never on
  `isLocal(settings)`; the legacy `mode: "local"` keeps today's behaviour until LF19 retires it (D59, Q24).
- One new flake check, `pi-hooks` (LF1.T0: pi's provider hooks on both transports, offline); the other new
  tests run in `task-router`; three module-eval cases; the iface checks follow pi-setup's API 3 (LF7).
  `router-golden` is never re-recorded.
- Revision 2 (the plan review, `APPROVE-WITH-FIXES`): the orchestrator's calls are D63, D64 (M1), D65 (M3),
  D81 (M1), D82 (M6), D83 (B1), D84 (M5), D86 (M2), D87 (M4) and the task changes they name; the planner's
  fixes of the minors are D59, D85, D88–D92, X41, X43–X46 and the inserted tasks (letter suffixes).

## 3. Decisions

| # | Decision | Rationale | Rejected |
|---|---|---|---|
| D59 | Legacy local mode stays untouched until LF19; local-first is the new profile beside it; LF19 aliases `mode: "local"` to local-first and rewrites the superseded local-mode cases (X37c); no task before LF19 changes local-mode behaviour (LF2.T6 and LF6.T12 included) (orchestrator's call; Q24 resolved, §18) | local mode is disabled in the author's setup (pi-economics `docs/scope.md`), so no owner session depends on it; the reasons are the code: `test/local-*` is the regression net for the gate, worktree and overseer code local-first extends; package users of the published `localMode.enable` keep a working path; no task pays a local-mode test rewrite | change local mode in place from LF3 on (every task rewrites local-mode tests; the shared gate code loses its net while it changes most) |
| D60 | Strategy parts are pure functions in `core/strategy/`, composed once in `local-first.ts` into a `Strategy` (S31) that the mechanism gets in its deps; a source scan (NR-6) keeps the seam | design §5.9: a later strategy layer swaps parts without touching the mechanism | a strategy language now (out of scope, §5.9); parts read settings directly (no seam) |
| D61 | Draw `u = ⌊H / 2^11⌋ / 2^53`, H = the first 64 bits of `sha256(seed‖0‖id‖0‖unit)` (the first 53 bits, exact in a double); the effective experiments settings are snapshot in `task-router/arms` at the session's first `session_start` | reproducible per unit, independent across factors, stable across resume, settings edits and code-default changes | `Math.random` (not reproducible); the experiments package (owner decision 2026-11-16); 64 bits (not exact as a double) |
| D62 | `arms: string[]` of `"id=level"` on every line of a local-first session; in a cloud-first session only on its `session` line (E0, v1) and on an E0b-applied `spawn` or `refuse` line (E0b, D98); a line joins its session by `sessionId`/`parentSessionId` | `OutcomeEvent` has no nested objects; one field for every factor; additive; cloud-first lines other than `session` stay as v1 (NR-2) | a field per factor (schema churn per factor); `arms` on every cloud-first line (changes every line for E0 alone) |
| D63 | Every factor ships disabled, at every release; the owner enables each in settings after E0b and E1 have data (§15.3's owner gate: ≥ 30 E0b units per arm, waivable by the owner, D100); concluding a factor = the owner sets one-hot weights; a later release may move its first level (orchestrator's call) | randomizing before a baseline exists pollutes the data; the owner sees E0/E1 first | r1: the release that completes a stage turns its factors on (no baseline, review M1) |
| D64 | `experiments.cloudOnlyShare` defaults to 0.1 from R1 and 0.5 from 0.5.0 (D104), settable to 0 (orchestrator's call; who is eligible: D93); it is the share of triggered task chains for E0b, of eligible sessions for E0 (v1) | the cloud-only baseline accrues from day one; a session without a `route: "local"` member is unaffected (its cloud-only = as-used) | r1: 0 (E0 might never run before the levers randomize) |
| D65 | The request node (level 0) is a branch off the main branch: `start_branch` with `estimate.kind = "plan"`; it merges into the main branch through today's gate; only that merge pushes and records the main-ref; a node→parent merge fast-forwards the parent in its worktree and never pushes; `behind`, size, red run and review diff take the target's tip as base (LF4.T11a–f; orchestrator's call, M3) | design §5.2 node = branch + worktree; partial work never reaches the main branch | root = the main branch (children's partial merges land on main) |
| D66 | Split plan = canonical JSON `<plans.dir>/split/<node>.json` (spec §2.3), committed in the node's worktree by a path-limited commit (`git add <f>` + `git commit --only -m … -- <f>`; hooks run, a failing hook refuses the split with its output) | deterministic validation and diff; other changes in the worktree stay uncommitted; the worktree stays in sync with its branch | Markdown (prose parsing); plumbing + `update-ref` (moves a checked-out branch under its worktree's index, R20) |
| D67 | Only the main starts children (`start_branch({parent, child})`); a package child's only extra tool is `submit_split` (depth < cap) | design §11.19; no nested sessions | children spawning children |
| D68 | Size during the work: worktree diff plus untracked lines, measured on the actor's `turn` events (API v1), hints sent with `api.send` | size hints need no API 3 | waiting for child tool results (API 3) |
| D69 | Local queue at request level: the main's `before_provider_request` (awaited) and API 3 `beforeRequest` for children and qwen reviews; release at the request's end + `affinitySec`; spawn-level `slots`/`queueMaxSec` unchanged | design §5.7: one stream, main included; the affinity keeps a session's cache warm | spawn policy only (misses the main); pausing the main only (misses children) |
| D70 | Merge queue: an in-process async lock per target held inside `request_merge`'s execute; `task-router/mqueue` entries restore waiters; the router runs `git rebase` in the node's idle worktree; a conflict aborts the rebase and spawns a bounded local fix child (`cwd` = the worktree) | design §5.2/§12.14 semantics; no extra process | a daemon or file lock (design: state in the main's tree state) |
| D71 | Package children's effort is set by the placement (`PolicyResult.thinkingLevel`), not by adding `medium` to `qwen-local.efforts` | the default members table drives `router-golden` (NR-1) | editing the default member (golden drift for `medium` cards) |
| D72 | Breakers (S42): same-test = the same normalized check command fails 3× in a row; diff-apply = 2 consecutive failing `edit`/`write` on one path; verify = 2 red gate check runs of the node; turns = child turns ≥ limit; uncached = `input + cacheWrite` ≥ value | deterministic from tool results and usage (API 3) | parsing test names out of runner output (runner-specific) |
| D73 | Quota headers: Anthropic `anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}`; other providers → unknown; the fallback depends only on quota-wait's absence | design §5.6; headers are a reader, not a gate | per-provider parsers for unused providers |
| D74 | One outcome-log bump, at LF1 (owner's decision); everything after is additive | `docs/outcome-log.md` rule | a bump per milestone |
| D75 | Names: `profile`, `localFirst.*`, `experiments.*`; tools `split`; child tools `submit_split`, `submit_fit`, `submit_correction`; command `/profile`; entries `task-router/{profile,arms,tree,mqueue}` | design §8 leaves names to the builder | — |
| D76 | Checks per level: `checksFor(node)` = the node's check ∪ every merged child's check (dedup by command), run on the rebased tree in the queue's checks step | design §11.24 | re-running every descendant's check (unbounded) |
| D77 | Fit check: one fresh local child after the node's last child merges; advisory; `miss` → tree op `fit` adds a `fix` child to the node's split and one message to the main | design §12.16 | a blocking fit check (superseded r6) |
| D78 | Corrective = a new overseer role `corrective` with `submit_correction`; the hand-off = today's fixer card one tier up | reuses the ticket machinery (`overseer.ts`) | a new contact path beside the overseer |
| D79 | Spot-check sampling is a deterministic draw per unit with `spotCheckShare`, not a factor (no `arms` entry) | design §6: the instrument, not a factor | a factor |
| D80 | The router is loaded only in the main; child facts come from the actor (API v1 events now, API 3 later) | `childtrips.ts` header; design §8 | loading the router into children (two copies compete for the claim) |
| D81 | Local-first is selectable only from R3, the release with the ladder (LF8), the local queue (LF10) and the merge queue (LF11); before it only with `localFirst.experimental: true` (default false; PRO-9); LF12.T10 lifts the gate (orchestrator's call) | without the ladder and the queues a failed check or a racing sibling has no defined path; preview data stays apart (`session.profile` + `routerVersion`) | r1: R2 ships local-first openly (review M1) |
| D82 | Extend, do not replace: `core/profile.ts` keeps `profileFor`, `skillBlocks`, `skillNames`, `BUILTIN_PROFILES` and gains `createRoutingProfile`, `PROFILE_TYPE`; the card-kind `Profile` and `profiles` keep shape and meaning and gain the optional `localFirst.placement` (PRO-10, S34b); the session-level type is `RoutingProfile`; the key `profile` (the design's word, `/profile`, the module option) answers an object value with a problem pointing to `profiles.<kind>`. Migration: none for existing settings (orchestrator's call) | a live module and a live key stay byte-compatible; one place for "profile" code | r1: a new `core/profile.ts` (overwrites the live module, review M6); renaming the concept (the design, the command and the option say profile) |
| D83 | Plan review and integration review are contacts (B1): plan review = bounded, payload = the split JSON + the node's goal and contract, verdict `approve \| amend`, an amendment replaces the unstarted part of the split (tree op `split`, recommitted, one `split` line `reason: review`); integration review = the S39 reviewer by the combined diff's actual size and class, as for leaves; over `large` → the O3 input (numstat, check output, riskiest hunks within `overCapBytes`); each counts one contact (`plan-review`, `integration`); no review point → the integration merges on checks only (TREE-8) (orchestrator's call) | design §5.5 decision 8: these are contact points with budgets; E7–E9 then change behaviour | r1: points decided, contacts not built; Opus on every integration (contradicts E8 and the budgets) |
| D84 | Actor API 3 is specified whole before PS-1 publishes (spec §2.6): `beforeRequest(payload, info)` with `info.requestId`, `info.signal`; Esc, kill, pause and shutdown abort the signal and drop the request; a hook pending > `hookTimeoutMs` lets the request proceed unchanged and emits a `hook` event; `requestId` pairs `beforeRequest`, `afterResponse` and `usage`; detected by `api.policyApi >= 3` (orchestrator's call) | API 3 is published once; a held child must not leak a pending promise or a queue entry | r1: `{name, model}` only (review M5) |
| D85 | `<plans.dir>/split/**` is router-owned: excluded from size (numstat pathspec), class, scope and the review diff; validated by the router (S37). Q26 (accepted by the owner): one commit removes the request's split files on the root branch inside its merge-queue turn, before the checks and the review, so the approval covers the merged tree | a plan node would be elevated by S38's config rule; a removal after the approval forces a re-review (MQ-2) | counting them; removing them after the review |
| D86 | Consumer contract per release: `ENUMS_V2` (`core/outcome.ts`, `{"<event>.<field>": values}`) beside `EVENTS_V2`; PE-n (§15.2) before every release that adds events, enum values or fields (orchestrator's call) | pi-economics' `contract.ts` validates closed sets (`event` `oneOf`, `fallback` literal); a release would fail its `log-contract` | r1: commit messages as the contract (review M2) |
| D87 | E17 measurement: while E17 is enabled, the shadow share in both E17 strata = `localFirst.e17ShadowShare` (default 0.5, equal per arm, owner Q25; other units keep `spotCheckShare`); batched reviews (E4) are never in E17; the harm rule is pre-registered in pi-economics (PA-4, spec §2.7); the switch is the owner's settings (orchestrator's call; δ 3/5 pp and the rate 0.5: owner, Q25) | a 0.1 shadow dilutes detection below any usable rule (review M4) | r1: a Wald 5 pp rule at 10 % (unsound) |
| D88 | API 3 is required for local-first: the module asserts it and the runtime refuses local-first below it (one notice, cloud-first), except under `localFirst.experimental` (a degraded preview, XR-2) | one rule for both install paths; no data from a half profile | r1: the module asserts while the runtime degrades (review m9) |
| D89 | Classifier proxies (X41): the policy file holds `{inertGlobs, testGlobs, ciGlobs, riskGlobs, configGlobs, publicApiGlobs, componentDepth}`; a component = the first `componentDepth` directories of a path (a root file's component is ""; default 1; a `packages/*` monorepo sets 2); every proxy that fired is logged (`classBy` on `merge` and `review`) | "settable in the policy file" made true; single-top-dir monorepos covered; misclassing is measurable | top-level directories only (never fires in `packages/…`) |
| D90 | Ungated local output (CON-8 ii) = children placed local by kind (PRO-10 b, `meta.ungated`), never package children; the artifact = the child's final report as delivered to the main (X44); the shadow reviewer gets the brief, the report and read-only tools | defines the unit and the payload | sampling package children (their gate already reviews them) |
| D91 | quota-wait contract (QW-1) is router-proposed (amended by D121: the router follows quota-wait's published v1): events on `pi.events` channel `quota-wait:v1` (design §5.6's `quota-wait:*`), detection and the current waits through `globalThis.__quotaWait_v1 = {version: 1, waits()}` | reconciles the design and the draft; the router needs no subscribe API | two subscription paths |
| D92 | `core/strategy/local-first.ts` (the composition) is a shared file: a lane adds its parts there only in one wiring task, serialised with the other lanes (§15.1) | parallel lanes do not collide on it | each part task edits it |
| D93 | Who is in E0 and what `localMembers` says (LF1 review M1, M2; orchestrator's call): (a) E0 is drawn only in a main session with an id (no child, no empty id) while routing is on (`routing` and the actor's spawn-policy API) and the member table has at least one enabled cloud member (`route` other than `local`); any other session writes its `session` line without `localMembers` and draws nothing; (b) a `/force` (command or settings) onto a local member in a cloud-only session is allowed, the owner's override: its spawn line carries `forced: true` and analysis excludes forced spawns; (c) `localMembers: off` = the router routed no spawn of the session to a local member (forced spawns excluded); (d) a cloud-only session that is asked for a local model by name, or whose plan only a local member could meet, is refused with the cause "cloud-only session (E0): local members are off". E0 v2 (2026-11-28): (a) stays the session eligibility; (b)–(d) apply to v1 sessions; v2's per-spawn exclusions are D96; the v1 checks stay, on a session started with `routerVersion: "0.4.0"`, while v1 code exists (owner Q5; LF20.T5a) | an explicit `model`, a force and `routing: false` bypass the router's placement, so the arm cannot claim them; a table of local members only would lose every delegation in a drawn session (the default share is 0.1) | draw E0 whatever the table (a local-only table loses all delegation in 10 % of sessions); forbid a force in a cloud-only session (it removes the owner's override); keep "no spawn ran on a local member" (false for a force) |
| D94 | E0 v2 unit (factor `E0b`) = task chain `u = mainSid:rootTaskId`; trigger = R3A's `triggered` (MEAS-4, §1) | contrast exists only where the as-used plan is local and the server is up; chains keep one draw so a failed cloud-only attempt cannot be "re-rolled" onto local (and vice versa) | per spawn without chain (retries re-roll: contamination, a unit's outcome would mix arms); per session (v1: few, huge, mostly trigger-free units) |
| D95 | `localUp` = `memberState(...).up` (health ∧ ¬blocked ∧ ¬capped) at selection time, via the cached probe; busy slots are not excluded | blocked or capped already force cloud in both arms (no contrast); busyness is a routing outcome (ITT) | health-only (dilutes with blocked/capped spawns); probe after the draw (arm-dependent: invalid) |
| D96 | Not triggered: forced, ticket (structurally: no counterfactual), explicit `model`, no cloud plan; an explicit local model in a v2 session is never refused (owner Q6) | the arm cannot claim a caller's pin; a spawn without a cloud counterpart has no cloud-only arm | refuse an explicit local model in a drawn chain (v1's way: costs a parent turn and is unrepresentative); trigger without `cloudPlanOk` (cloud-only arm would refuse: a dropout correlated with the arm) |
| D97 | Cloud-only = re-plan on the `cloud` deps with the as-used plan's rng draws replayed; the plan that runs plans on the real attempt state (D107) | the two plans differ only in the local members; side effects (attempts, rng) stay as if one plan ran | re-plan with fresh rng (the arms would differ in `randomizeLeg` too); filter `cands` only (the plan's level, labels, explicit check would be the local plan's) |
| D98 | Lines: `arms: ["E0b=<level>"]` on an E0b-applied `spawn` or `refuse` line only; the session line of every E0 v2 session, whatever its start profile, carries `cloudOnlyShare` (R3A's field, I4); a cloud-first one no `localMembers`; none carries `arms` or a version field. Telling lines apart: an E0 (v1) session line is `profile: "cloud-first"` with `localMembers`; every other line with `cloudOnlyShare` is an E0 v2 session's (its `routerVersion` ≥ 0.5.0) | the unit's arm sits where the unit starts; other task events join by `taskId`/`attemptOf`; D62 kept "no nested objects, one field"; no version field, because the factor id and the line's shape already state the design; the SRM check (PA1-17) needs the share of every v2 session, local-first starts included (they may switch to cloud-first and draw) | `e0Version: 2` on the session line (rev 1: one more `ENUMS_V2` key, contract row and check for a fact the id and the line's shape state); `arms` on every task event (changes verdict/escalate lines for E0b alone); a new field `e0` (a second arms mechanism); v2 only for cloud-first starts (rev 2's line rule: a switched session drew without a share on its line) |
| D99 | v1 kept for sessions whose snapshot `routerVersion` < 0.5.0 (owner Q3); v2 for snapshots ≥ 0.5.0; neither without a parsable snapshot version (D108). `FACTORS.E0` stays exactly as exported (unit `session`, v1); `FACTORS.E0b` added: unit `chain` (a new `FactorUnit`), levels `as-used`, `cloud-only`, from `0.5.0`, weights from the share (`effective`, as E0); `experiments.factors.E0b` ignored with a problem, as E0 | RND-5's promise; no snapshot format change (the version is already stored); LOG-4: exports only grow, and an analysis reading `E0` must not mix both designs (owner Q4) | switch running sessions to v2 (breaks RND-5, mixes a session's data); an `e0` key in the snapshot (shape change: old routers would re-snapshot); `FACTORS.E0` → unit `spawn`, `version: 2` in place (rev 1: changes an exported value, LOG-4 violation; an old reader of E0 would union both designs unnoticed); E0b unit `spawn` (the draw's unit is the chain, not one spawn) or `child` (pi-economics' `factorsSection` would tabulate E0b per child session) |
| D100 | Owner gate: ≥ 30 E0b units per arm (forced excluded, refused included), PA-1 has reported E0b and E1; the owner may waive it explicitly, recorded in the plan's decision log (owner Q2; a process rule, no code). Power at 30/arm, α 0.05 two-sided, power 0.8, log-normal costs (z-sum 2.80, √(2/30) = 0.258), *without* design effect: the primary estimator (D110, ratio of arithmetic means, CV = √(e^{σ²} − 1)) detects ≈ 2.6× (σ_ln = 1) to ≈ 8× (σ_ln = 1.5); the secondary ratio of geometric means ≈ 2.1× to 3×. Session clustering multiplies the log-scale MDE by √DEFF, DEFF = 1 + (m̄ − 1)ρ (PA prints m̄ and the cluster count) | gate on information, not time; enough for G1's 10× target when clustering is weak (σ_ln ≤ 1.5), not for quality (≈ 200/arm) | ≥ 2 weeks (counts nothing when the server is off); ≥ 200/arm (unreachable at today's volume); rev 2's statement (geometric means, no DEFF) for an arithmetic-mean estimator |
| D101 | No blocked randomization; analysis post-stratifies by `kind` and adjusts by regression (Lin 2013, interacted; "CUPED-style") with session-clustered bootstrap CIs; the model is D110's | the stateless hash draw keeps determinism (resume, retry) that a block counter would lose; post-stratification recovers most of blocking's precision | per-kind block counters (state, not resume-stable); unadjusted only (small n) |
| D102 | E0b draws only while the profile at the spawn is cloud-first; a v2 session may start in any profile (its line carries the share, D98); local-first spawns are out of scope, revisited after LF12 (owner Q7) | E0 is a cloud-first arm (design §6); a local-first spawn's placement is the tree's, not the plan's | v1's "a switch keeps the arm" (meaningless for per-chain draws); v2 only for cloud-first starts (I4: a switched session would draw outside every share block) |
| D103 | `estTokens` (int ≥ 0, `round(verified.tokens)`) on every routed spawn line and every `refuse` line | a pre-treatment covariate for D110 that only the router knows; identical in both arms | recompute in pi-economics from `files` (paths are not logged: text-free rule) |
| D104 | `experiments.cloudOnlyShare` default 0.1 → 0.5 from 0.5.0 until the gate (D100) is met; lowering it afterwards is the owner's settings change (or a later release's default), never automatic. Amended by the LF20 review (M6, main's decision 2026-11-28): the 0.5 default is E0 v2's only. An unset share has no code default; the session's snapshot fills it by the design it runs (`defaultShare`): 0.5 when taken by router 0.5.0 or later, else 0.1, so a router run from main before its 0.5.0 release (the owner's system follows main untagged) keeps E0 v1 at 0.1 | at 0.1, 30 cloud-only units need ≈ 300 triggered chains (≈ 10 weeks at full uptime), at 0.5 ≈ 60; a running v1 session is unaffected (its draws read its snapshot, RND-5; every session first started under 0.5.0 is v2, D99); an explicitly set share is kept | 0.1 (gate out of reach at today's uptime); a share lowered by code when PA-1 reports the gate (a measuring repository would steer routing: pi-economics scope) |
| D105 | Fixed shares; no paired shadows, no adaptive allocation (owner Q8) | the simplest valid design until uptime is known; the estimators and the SRM check (PA1-16, PA1-17) assume a fixed share per block | paired shadows now (an E17-style follow-up once uptime is known); adaptive allocation (breaks fixed-share estimators and SRM) |
| D106 | v2 event `refuse` (`EVENTS_V2` grows): an unchosen spawn of a v2 session whose E0b level applies (triggered at a cloud-first spawn, or a re-spawn of a chain drawn cloud-only) and that is refused after its level applies writes one line: `taskId`, `kind`, `importance`, `ability`, `attemptOf`, `sessionId` (the main's; there is no child), `planned`/`localUp`/`triggered`, `estTokens`, `reason` ∈ `ENUMS_V2["refuse.reason"]` = [`no-plan` (the cloud plan from the real history fails), `no-member-up`, `no-member-free` (the selection's `none`)], `arms: ["E0b=<level>"]`. Both arms. Refusals before the level applies (T0 verification, skills, the as-used plan) and every refusal outside E0b write nothing, as today | a cloud-only spawn is refused when every cloud candidate is capped or down while the as-used arm runs local: without a line the unit vanishes from one arm only (SRM needs > 1 000 units to see 1–2 %); a separate event, because the contract requires child-session ids on `spawn` ("spawn: tier mix, child-session join") and readers count `spawn` lines as children; skills read only the card (`skillBlocks(names, port)`), T0 and the as-used plan precede the trigger: arm-invariant | no line (rev 2: an arm-dependent dropout); a `spawn` line with a flag (no child session; every reader of `spawn` would need a filter); free-text reason (text-free rule); a `refuse` line for every refused spawn (outside E0b nothing depends on it; R3A M4 left those lineless) |
| D107 | The plan that runs always plans on the real attempt state `d.attempts` (C2 a); `shadow` holds, per task id, the attempt history of the table that did not run (cloud lineage for undrawn and as-used chains, as-used lineage for cloud-only chains) and feeds only `planned`/`localUp`/`triggered` and `cloudPlanOk` (C2 b; exception: R3A's L2 fallback); a chain drawn cloud-only (ran or refused) routes every later unchosen spawn on `cloud` from `d.attempts` whatever its own trigger, `arms: ["E0b=cloud-only"]`, `cloudPlanOk` = whether that cloud plan succeeds (C2 c; the LF20 review I1 corrected rev 3's "`true` as R3A's v1 cloud-only session": a sticky spawn refused `no-plan` logged `triggered: true`) | escalation, `retries`, the `escalate` line's `from` and the failover list then describe what ran; a retry after a cloud-only failure is usually planned on a cloud member, so it is not triggered and would otherwise run on the as-used plan (local failover possible: contamination); the trigger stays arm-invariant because `cloudPlanOk` and `planned` keep their R3A lineages | rev 2's per-table lineages committed from the plan that runs (retry from the counterfactual: wrong level, wrong `from`, overwritten history, possibly local); re-drawing a re-spawn on its own trigger (contamination, above); sticky only after a cloud-only spawn *ran* (a refused drawn spawn's retry would leave the arm) |
| D108 | The shell's deps gain `routerVersion?: string` (default `ROUTER_VERSION`), threaded into `arms.start` (the snapshot) and the `session` line's `routerVersion`, not into `parseSettings` (factor `from` gates stay at the package's version); `harness()` takes a `routerVersion` option (consumer-visible: pi-economics' `log-contract` imports it, PE-3). `armstore` exposes the own entry's `version()`. `e0Mode(eligible, share, snapVersion)`: no snapshot (legacy local mode, a child: `snapVersion` undefined) → `off`; a version not matching `^\d+\.\d+\.\d+` (`""` from an unreadable `package.json`, `settings.ts` l.13) → `off`; ¬eligible or s ≤ 0 → `off`; else `atLeast(v, "0.5.0")` (settings.ts l.458, exported; no second parser) ? `v2` : `v1` | without it every LF20 session is v1 (`package.json` stays 0.4.0 until R3's release) and T5's RED cannot go green; `off` is the smallest safe rule for an unknown version: one guard, no state; neither design can be claimed for a session whose router version is unknown, a wrong guess files the session under the wrong design (v1: a whole-session cloud-only draw and `E0_OFF` refusals; v2: per-chain draws), while `off` only loses that session's data (no arm on any line, so no unit enters either analysis); it arises only from a broken install or a hand-edited snapshot. Behaviour change: such a session drew E0 (v1) before | bump `package.json` in LF20 (also opens E12/E13's `from: "0.5.0"`); `""` → v1 (rev 2's accident: `semverLt("")` undefined; a broken 0.5.0 install would refuse explicit local models); `""` → v2 (a broken pre-0.5.0 snapshot would switch a running session's design, RND-5); fail the session start (routing would stop over a measurement field); the version through `parseSettings` too (E12/E13 would open in every LF20 test) |
| D109 | The chain root is persisted: `core/chainstore.ts` (new) keeps `{v: 1, taskId, root, e0b?}` per task id, appended as a `task-router/chain` session entry once per spawn of an E0 v2 session when its level is known, restored at `session_start` (the profile/tree store pattern); `root = chains.get(attemptOf)?.root ?? attemptOf ?? taskId`, `e0b = prev?.e0b ?? (applied ? level : undefined)`. `AttemptState` stays per process (R3A); PA keeps a unit whose lines disagree on the level with its first triggered spawn's arm (ITT) and reports the count | `attempts: new Map()` (`shell.ts` l.141) is per process: after a reload a→b→c drew c on `sid:b`, a fresh coin conflicting half the time at s = 0.5, and dropping conflicting units biased the estimate (depth-3 chains are failing chains, and reaching depth 3 depends on the arm); the chain level must survive a reload for C2 c | persist the whole `AttemptState` (a larger change; escalation after a reload starts from `"?"` in both arms, RG6); state the limit only; drop conflicting units (biased, above) |
| D110 | Estimators pre-specified (PA1-16). Primary: ratio of arm means of unit cost, as-used ÷ cloud-only, each arm's mean Lin-adjusted (per-arm OLS on covariates centred at the pooled mean): `kind` (a kind with < 5 units in either arm pooled into `other`; the term dropped below two levels) + `ln(1+estTokens)`; `importance` and `planned` (same pooling) join only at ≥ 100 units per arm; a rank-deficient arm falls back to unadjusted, stated. Unadjusted beside it. Cost per accepted unit = Σ cost ÷ #accepted per arm (ratio of sums), unadjusted. Secondary: ratio of geometric means (the same model on ln cost). CIs: cluster bootstrap over main sessions (B = 2000, percentile); the report prints the cluster count G and m̄; G < 20: also the unit-level bootstrap CI with the warning that the clustered CI is unreliable and the unit-level one ignores within-session correlation. Binary outcomes (accepted, escalated, revised, refused): risk differences with Newcombe hybrid-score CIs and the cluster bootstrap; descriptive below 200/arm | at ≈ 30 per arm, 5 covariates interacted per `kind` stratum overfit (≈ 60 units); a mean over accepted units conditions on a post-treatment variable; few clusters make a cluster bootstrap anti-conservative; Wilson intervals are for single proportions | rev 2's Lin model on 5 covariates per stratum; a mean over accepted units; Wilson CIs for differences; `level` as a covariate (post-treatment in the cloud-only arm, changelog M1) |
| D111 | Force and concurrency: the force is read once, synchronously, before planning; a spawn with a force or an explicit `model` is chosen, never triggered, and takes R3A's path with no pre-selection await; only an unchosen spawn whose hash level is cloud-only and whose chain is not yet drawn awaits the probe before its selection, and it never reads the force again; after any await, commits write only the spawn's own key (`d.attempts`, `shadow`, the chain store), before `resolveLeg` (which writes `ranMember` into `d.attempts.get(name)`); R3A's synchronous `shadow = dry.attempts` becomes the same own-key write (behaviour-preserving: `respawn` writes only `st.set(taskId)`) | "peek, await, consume" lets two concurrent spawns both read `/force X next:1`, the bug R3A L1 fixed (`1162a0b`); clones taken before an await and committed after it overwrite a concurrent spawn's entry (`dryPlan` clones the whole map) | rev 2's "peek the force before planning, consume it after the await"; committing the cloned maps |
| D112 | CON-3's plan-review point (LF8.T4; orchestrator's call, option a): `planReview = (children > 1 ∨ elevated) ∧ ((depth 0 ∧ E7 on) ∨ E9 on)`: the "> 1 child or elevated" condition holds at every level, E9 only extends E7's point from the root to every depth; integration review iff E8 on ∧ (combined diff > 150 lines (`INTEGRATION_LINES`, design §5.5) ∨ elevated); rounds = E10; an absent factor or unknown level reads as its default (E7, E8, E9 on, E10 2). `NodeFacts` gains `lines` (the combined diff's added + deleted) | spec §2.8 (l.262): the defaults are the design's review points; the plan's own LF8.T4 RED table gives no review for a 1-child standard root under the defaults | E9 on → plan review at every split regardless of its size (a plan review for every 1-child standard split under the defaults, contradicting the RED table) |
| D113 | S43's fallback rule is kept literal (LF9.T6; orchestrator's call): at exhaustion (a window ≥ 1) only reviews (`review`, `plan-review`, `integration`, `spot`) wait (elevated) or drop a tier (which of the two: amended by D127); a non-review ask (corrective, fit, a hand-off the 5h rule lets through) → `go`; the rule is only the fallback while quota-wait is absent, and quota-wait is the main path | S43; quota-wait design §6.5 (the waits are quota-wait's) | gating every ask at exhaustion (duplicates quota-wait's waits in the fallback) |
| D114 | At API 3 only a local placement gets the request hooks (`beforeRequest`, `hookTimeoutMs`; LF7.T2): a spawn of a local-first session whose model is a `route: "local"` member's, whatever its role (the router's own children too: an overseer's review or a fixer on a local member, D69's qwen reviews); a cloud placement gets none, the router's own included. Known limit (review rv-lf7 I1): the hooks are decided at spawn; a failover retune across routes (`core/failover.ts`) or the actor's restore of a child after a restart (no policy call) does not change them, so a hook decides per request from `info.model` (LF10.T6) | owner, PS-1 Q8: the actor stops cache warming for a child with `beforeRequest`, which a cloud child needs and a local model never gets | hooks on every spawn of a local-first session (a cloud child loses its cache warming); none for the router's own children (D69's qwen reviews could not join the local queue) |
| D115 | `localFirst.localQueue.mainHoldSec` bounds the main's wait in the local queue whether or not its `before_provider_request` has `ctx.signal`; the signal only ends the wait sooner (`aborted`); past the bound the main's request proceeds with one `lqueue` line `outcome: timeout` (LF10.T5 follow-up; amends spec LOC-6 and §1's `localQueue` row, which bounded only a main without a signal) | owner, after LF10.T5 (Q1): G17 never verified that Esc aborts `ctx.signal`, and a main with no bound can hang, which is worse than an occasional early proceed | LOC-6 as first written: no bound for a main with a signal (it waits until the holder's end, kill or pause) |
| D116 | `contact.kind` gains `worker` (appended): TREE-6's `t2` package card, which goes to the cloud as an open-ended contact, is one `contact` line `kind: worker`, `shape: open`, `outcome: done`, recorded by the shell when the policy accepts its spawn (`meta.contact: "open"`): the routed member and model, the class of the card's files by the settings' policy (never inert), the session's tier (review rv-lf8 M2; amends spec §2.4) | owner, after rv-lf8 M2: TREE-6 and CON-2 count it, and none of §2.4's kinds fits (`handoff` is the ladder's step; one kind for two causes would mix them in the analysis) | `handoff` for both; a plan task later |
| D118 | MQ-4's restored queue (LF11.T2): at `session_start` a lock whose holder wrote no `release` is released, one `mqueue` line `outcome: aborted` each; the waiters come back in order as dormant reservations: never granted and never blocking anyone; a node that calls `request_merge` again takes its restored place (ahead of later live waiters); a dormant reservation leaves when its node merges or is abandoned | owner, LF11 Q1: no live call survives a restart, so a restored waiter cannot be granted, and dropping it would lose its place | grant a restored waiter at once (no call to run it); drop the waiters (MQ-4 would be vacuous) |
| D119 | `mqueue.outcome` gains `revise`, `refused`, `error` (appended to the spec's `merged`, `conflict`, `red`, `aborted`, `left`): every queued `request_merge` writes exactly one `mqueue` line, a lock tenure that ends in a review's revise, a refusal after the acquire (scope, a stopped node, a dirty target) or an error too; `taskId` = the node id, `sessionId` the main's (LF11.T3; amends spec §2.4) | owner, LF11 Q2: PA-3's waits are not biased by tenures without a line | no line for those tenures |
| D120 | CON-9 against the integration contact (LF11.T8b; rv-lf8's note): the contact's tier and class come from the full combined diff (S50), but its diff body omits each file that only batch-reviewed commits touched (on the history before the rebase: the files of the batch ranges minus the files of every other commit); such a file stays in the numstat. A file touched by a batch-reviewed and another commit stays in the body; when every merged child is batch-covered the body may be empty, the checks still run | owner, LF11 Q3 (option D): CON-9 "not again" holds without changing S50's reviewer choice | (A) the full diff, the batch-reviewed leaves named (tokens re-read); (C) no integration ticket when every child is batch-covered (S50's reviewer choice changes) |
| D121 | The router follows quota-wait's published v1 (`docs/events.md` of its repository; LF9.T4; owner): the types it reads are copied into `core/quota.ts` (a subset: unknown fields ignored); `__quotaWait_v1` is read lazily, at `session_start`, at `before_agent_start` and at each view until found, never only in the router's `session_start`; events through the registry's `subscribe` (unsubscribed at `session_shutdown`), never also the session bus; absent at the first `before_agent_start` (or `version` ≠ 1) → one notice per process, the fallback on | quota-wait's v1 is frozen and differs from D91: pi's bus is per session (a child's events never reach the main's), the registry appears at quota-wait's own `session_start` (load order not fixed), `skip` has no `waitId` and optional window fields | D91 as proposed (the bus: a child's waits unseen, the main's counted twice with `subscribe`); a change of quota-wait (frozen) |
| D122 | The `quota` line (LF9.T2–T4; owner): `taskId` = the session it concerns (`"main"`, the child's name, else the quota-wait event's `sessionId`), `sessionId` the main session's; `resetAt` (ISO), `waitedMs` from an `end`, `utilization` on a header line; `window` absent on a `skip` without one; `threshold`: one line per provider and window when a reading crosses `quotaFallback.q5hOpenEnded` upward (both windows), re-armed by a reading below it | spec §2.4 names the fields, not their sources | a threshold per window of its own (no setting for 7d) |
| D123 | `kind: "fallback"` (LF9.T7; owner): one `quota` line per contact the fallback rule does not let `go`, with `outcome: queue \| deny \| wait \| downgrade` (`ENUMS_V2["quota.outcome"]`, appended), `window` and `utilization` of the deciding reading (5h for `deny`, the exhausted one for `wait`, `downgrade`; none for `queue`); T7's "`fallback` recorded" is this line, no new `FALLBACKS` value; a downgraded review keeps its E3 arm, its `reviewer` is the one that ran | without `outcome`, `wait` and `downgrade` are told apart only by a join | `FALLBACKS` += `quota` |
| D124 | The quota fallback's reach (LF9.T7; owner, Q4): it gates every overseer attempt on a cloud member (`route` ≠ `local`) of a local-first session (leaf and integration reviews, plan reviews, spot-checks, correctives, steers; `ask.open` false), in flight from the attempt's start to its end, queued first come first served; the ladder's hand-off, the open-ended contact, only at its start (`deny` → its step fails and the ladder's next step, `stop`, tells the main; `queue` → it waits for a slot), never counted in flight; a `downgrade` is one tier of `localFirst.reviewers` (Opus → Sonnet → Haiku; none below: `go`, no line); an elevated review's `wait` re-checks the view every 60 s (an Esc ends it); a `fallback` line's `taskId` is the contact's id (the attempt's review id, the hand-off's name) | spec Q-4 counts every cloud contact, but a hand-off lives until it is killed: counted, an idle one would hold a slot and queue every review | count the hand-off until its kill; leave the hand-off ungated (`deny` would never fire) |
| D125 | A reviewer child that quota-wait holds (review rv-lf9 M1; owner): while quota-wait's `waits()` lists an overseer child's session (pi-setup's `quotaWait.enable` loads quota-wait in children too: a failed turn is held until the reset, the child does not err), the attempt's clock (`overseer.timeoutSec`) stands and no reminder is sent; at the `end` it runs again. A local-first session only (the shell's `waiting`, LF9.T5) | REV-9 forbids a closed gate for a quota episode, and T8 covers only a child that errs (no quota-wait in it): a held child timed out at 900 s, step 2 timed out on the same member, the merge was refused | treat such a `timeout` like T8's error (the child is killed and respawned after the episode: its held turn is lost) |
| D126 | The fit check (LF11.T9, TREE-9): it runs in the background (never awaited by `request_merge`) after the merge line of the child whose merge makes every child of its parent's split merged, once per node (a node with a `fit` contact or a fix package gets no second check; the fix package's own merge starts none); no factor gates it. One overseer ticket, role `fit`, on `localFirst.reviewers.local`, advisory (`binding: false`), read-only, cwd the main checkout, worktree the node's; input: the node's goal and check, its split, the combined numstat and diff `base..tip` (60k characters); `submit_fit` `{verdict: fit \| miss, reasons ≤ 5 × ≤ 200}` (a miss names ≥ 1); its `review` line role `fit`, one counted `fit` contact (`fit` → approve, `miss` → revise). A miss adds one split child (slug `fix`, `fix-2`, …; goal from the reasons; files = the combined change's paths, ≤ 30; estimate the session tier's budget, `code`; check the node's), started as a node of kind `fix`, and one steer message to the main; a miss on a node no longer open is its contact only. The fix node is an ordinary node (MQ-3, then its ladder from S40's first step); its ladder lines carry reason `fit` (the trip kept) | owner, LF11 F1–F4 | a check awaited by the merge (design: advisory); the failure's own reason on a fix node's ladder (`fit` would stay unwritten) |
| D127 | The quota fallback's downgrade is model-scoped (R3; main's decision; amends S43, D113 and LF9.T7's downgrade): Anthropic's 5h window is unified across models, so a lower tier at an exhausted 5h window lands on the same window; the rule (`core/strategy/quota-rule.ts`): a unified window exhausted (the 5h window, or the unscoped 7d) → every review `wait`s (an elevated one as before, a standard one now too, re-checked every 60 s); a model-scoped reading (a per-model 7d scope) binds the reviewers of its own family alone (the ask carries `models`: the reviewer's own model first, then the tiers below it; a model's id names its family, `opus` ⊂ `claude-opus-5-5`, the provider's name never): an opus reading → an opus reviewer: standard `downgrade`s, elevated `wait`s; a sonnet or haiku reviewer `go`es with no line; a downgrade lands on the first lower tier the reading does not bind itself (`opus` + `sonnet` exhausted → haiku; the gate asks the rule again for the shorter chain and `Admission.tier` says how many tiers), and `wait`s when none is left; a unified reading beside it → `wait`. The scoped reading comes from the headers alone, as quota-wait's adapter reads it (the fallback is on only without quota-wait, which would carry the scope): a response with `anthropic-ratelimit-unified-status: rejected`, no unified window exhausted in it, and a `representative-claim` of `seven_day_<family>` is one reading `{window: 7d, scope: <family>, utilization: 1, resetAt: the unified reset}` (`parseQuota`, `core/quota.ts`); `QuotaView.scoped` (family → utilization) holds the live ones; a scoped reading writes no `threshold` line. `quota` lines keep their schema: a `wait` names the exhausted unified window, else the scoped one as `window: "7d"`; a `downgrade` (scoped alone) names `window: "7d"` and the utilization of the reviewer's own family's reading (`deciding`, `core/local/contacts.ts`; D128: a `downgrade` at the first tier's unified window names it too) | main, R3: the 5h and unscoped 7d windows bind every model, so the S43/D113 downgrade only moved a review to a model that was exhausted too, and the review failed instead of waiting; only a per-model scope leaves the lower tier a window | keep S43 literal (downgrade at any exhausted window); wait at every exhaustion (a scoped one would never drop: a per-model 7d scope, say Opus's, still leaves Sonnet); a scoped reading for every reviewer whatever its model (first built, then refined by the main before the tag: a sonnet reviewer under an opus reading needs no tier change) |
| D128 | The quota fallback's downgrade is provider-aware (amends D127; owner, D128): a reviewer tier is bound by its own provider's view, not the contact's (`QuotaView` per provider; the gate's `view(provider)` lookup, `core/strategy/quota-rule.ts` `peers`): a unified window exhausted on its provider (5h, or unscoped 7d) or a scoped reading of its family ≥ 1 binds it. The first tier not bound → go (as before). The first tier bound: an elevated review waits; a standard one downgrades to the first tier below that no provider's view binds (any provider), or waits when none is. A same-provider chain (Opus → Sonnet → Haiku) behaves as D127 (unified → wait). Non-review contacts, the queue and the deny rule are unchanged. The `quota` line names the provider and window of the first tier's deciding reading; its schema is kept. Red first: `lf-quota` "Q-4 D128 …", `lf-quota-shell` "Q-4 D128 …" (mixed-provider chains: a downgrade to another provider's tier, an elevated wait, every provider exhausted → wait) | a unified window of the other provider must not hold a review whose own provider is free, and a free tier on another provider is a real way down | keep D127 (one view for the chain: a free lower tier on another provider waits in vain) |
| D129 | RET-1 e (LF19.T5; main's decision): the S28 gate fixer is kept for branches without a node in every session (L7 plan units, hand-made branches); after T1 a legacy slug branch is a node → its review rounds → the CON-4 ladder, whose hand-off is the fixer one tier up; RET-1 e is satisfied by the nodes | a plan unit keeps its remediation path (blocked → `remediation-failed` → `amend_plan`) | (b) no gate fixer in any local session: a branch without a node would be revised forever and never open `remediation-failed` |
| D130 | E7 is nested in E9 (LF17.T2; main's decision): the root's plan-review point is E7's only where E9 is off, since E9 at `on` covers every level, the root included (CON-3's "at every level iff E9 on"); E7 off with E9 on still reviews the root (by E9), E7 on with E9 off reviews it. `points` keeps D112's formula; the analysis of E7 stratifies by E9 (PA note: E7's effect is measured where E9 is off) | CON-3's literal text; the LF17.T2 RED ("the drawn off level of E7 removes the root's plan-review ticket") is stated with E9 off | E7 reads the root only, regardless of E9 (drops D112's E9 disjunct at the root: a re-reading of a spec line the owner did not ask to change) |
| D131 | Unit keys of E6–E10 are `<sessionId>:<id>` (LF17.T2; main's decision, as E3's and E12's): E6, E7, E9 by the request (`<sid>:<root node id>`), E8 by the node (`<sid>:<node id>`), E10 by the package (`<sid>:<node id>`, a leaf's review rounds). `unitArmLines` (`core/local/tree.ts`) is the one composition. A line about a node (`node`, `split`, `contact`, `ladder`, and the review lines of its gate, leaf, batch and rounds, and of its ladder entry's steer and corrective tickets: rv-lf18m minor 3) carries the arms of its request and of its own units. Consumer note for pi-economics: every node-bound line carries all five factors when enabled: E6, E7, E9 of its request and E8, E10 of the node. E8 acts only on an integration review, E10 only on leaf and batch rounds, E6 on the split caps and E7/E9 on plan reviews; a review line carries no node id (`taskId` is the review id), so it joins its node by `branch` (its node's branch). Unit = `<sessionId>:<root>` / `<sessionId>:<node>` (a request's root is the node's first id segment). The bare node id of the spec table would draw the same level in every session with a node of that name; the prefix does not change any factor's levels or weights | spec's literal "request (root node id)" unit id collides across sessions with a same-named node; E3 and E12 already key by session | bare node id (cross-session coincidence of draws) |
| D132 | The coordinator's sentence states the session's cap (LF17 review m1; main's decision): "depth at most N below the request" is the settings' depth; a request with E6 `flat` has depth 1, and its own cap is enforced where it binds: `start_branch` and `split` refuse a node below it with `maxDepth N` named (TREE-2), a flat depth-1 package gets no `submit_split`, and the ladder takes no split step there. One session holds several requests with different E6 draws, so no session-level sentence can be exact. The root's `start_branch` reply naming its request's maxDepth is not built (not needed for enforcement; the refusal names it) | a per-request sentence needs the request's draw in the coordinator section, which is session-level (`armMap`); the refusal is the exact, per-request statement | a per-request coordinator sentence (the section is built once per turn, not per request) |
| D133 | E16 (rv-lf18 m1, m2; main's decision): (a) E16 acts only while the plans component is active for the session (`plan_request`, the author's way in, is live only then): otherwise the factor is inert for every request, **neither drawn nor listed** (RND-1: no draw, no arm; as E17 outside its strata; `createArmStore(…, inert)`, the shell's predicate `id === "E16" && !activeSet(settings, true).plans`), and the main's `split` of the root is the top-level plan as with E16 = `local`; the predicate is read when the snapshot is taken and its result kept in the `task-router/arms` entry (`inert`, rv-lf18m nit 2, RND-5): a factor inert at the start stays inert after a resume (no arm appears mid-request), one active at the start follows the live predicate off (its `plan_request` is gone: the root's `split` must open, never a dead end) and on again; (b) an unavailable Opus author (the spawn API or policy not ready, the ticket failing after its two attempts, an invalid plan after its re-ask) answers `error` `author-unavailable` and **releases the root's `split` to the main** (the default plan author, which E16 = `local` has; its plan then runs the S49 plan review as any); the request keeps its drawn arm (E16=`opus`, analysed as assigned, ITT, RND-7) and no new line, field or enum value is written: the author's own `review` lines tell the failure (outcome `error`/`timeout`/`invalid`, attempt 2 on the fallback member with the existing `fallback: error`; none when the author was never ready). The release is the process's memory (a restart asks the author again with `plan_request`); (c) CON-2 exception: the author's ticket is not a counted contact (the contact kinds have no plan-author kind and `worker` is the `t2` package card; as the legacy `plan_request` author never was one): its cost is on its `review` lines (role `plan-author`, `arms` E16) | (a) a factor must not run in an arm that never had its treatment; a request whose root can never be planned is a dead end; (b) liveness at no measurement cost (the arm is assigned and recorded; the Opus outage rate is itself a result); (c) the spec's "every time the router asks a cloud model about a node" read to the letter would make the author a counted contact; the ticket's review lines already carry its cost per arm | a settings problem `E16 needs plans` (the factor's snapshot would say `enabled` for sessions that cannot run it differently from one that can); a new fallback enum value; the author as a counted contact |
| D134 | E7 × E16 are not orthogonal (the LF18 merge with LF17, rv-lf18 m6; main's brief, the behaviour as built): **E7 has no effect on a request whose E16 is `opus`** (nor has E9 at the root), **unless the author was unavailable** (D133 b: the root's `split` is then the main's, `authored` is false and the plan is reviewed per E7/E9 as with E16 = `local`). The root's plan is then the author's (`plan_request`, D133) and S49's plan review runs on the main's `split` path only: the authored split is stored with its op not marked for a review (`splitNow(…, authored)`: `due` is false), so no `plan-review` ticket, no contact and no `pendingPlanReview` follow, whatever E7 and E9 drew. The draws stay: the request's lines carry `E7=…` and `E16=opus` (analysed as assigned, ITT, RND-7); the analysis (PA) reads E7 on E16 = `local` requests with E9 off (or with E16 off), where D130 holds as stated; E9's deeper levels (a package's own split, a main's `split` of a node) act as before in both arms. Pinned by `lf-arms-shell` "stage 5: E7 has no effect where E16 is opus" (red when the `authored` guard is dropped: the node is left pending a review nothing runs) | the author's plan is the treatment of E16 (Opus replaces the main's plan and its review, as the legacy `plan_request` has no review); reviewing it for E7 on would run a second cloud contact in the arm that replaces the first, and `plan_request` has no `pending` review path | draw E7 only for E16 = `local` requests (a unit's draw would depend on another factor's draw: breaks RND-1's independent draws); a plan review of the author's plan when E7 is on (changes E16's treatment) |

D94–D111 are the E0 v2 decisions (owner, 2026-11-28; milestone LF20). C1, C2, I1–I9 and M1–M9 cite the findings of
its plan review (e0v2-r2), kept with the plan; "changelog M1" is its minor M1 (`level` is the running plan's, so not
arm-invariant).

## 4. Where design and code disagree (verify before the task)

| # | Point | Resolution |
|---|---|---|
| X33 | Design §5.7 assumes the main's request can be held; pi 1.4 must await `before_provider_request` handlers, and `extensions.md` says provider hooks run "only when that transport exposes the corresponding stage" | LF1.T0's `pi-hooks` check proves awaiting, payload rewrite and response headers on `openai-completions` and `anthropic-messages` before any task relies on them; a failure → stop and report (R16). Verified by LF1.T0 (pi 1.4.0, the locked nixpkgs): on both transports the hook is awaited (a 300 ms hold delays the request), its returned payload is sent, `after_provider_response` gets the status and the headers |
| X34 | "Uncached input" for llama.cpp: pi's openai-completions usage mapping (`input` = prompt − cached?) | read pi's provider before LF12.T8; D72 adjusts the sum |
| X35 | Quota header names (D73) are from knowledge, not from a captured response | fixtures use them; G13 (owner) captures one response; a mismatch is one constant |
| X36 | The budget field: resolved (D117, owner): once the server is verified as llama.cpp (build ≥ b10964, template end tag) the field is always llama.cpp's own `thinking_budget_tokens` (K6.12), whatever pi's `compat.thinkingTokenBudgetField` or its alias `supportsThinkingTokenBudget` say: llama.cpp ignores other names silently. First version (LF12.T3/T4): the registry's compat field, default `thinking_budget_tokens` | `BUDGET_FIELD` in `core/local/thinking.ts`; no registry read |
| X37 | Existing tests that change: (a) `flags`, `local-prompt`, `review-log`, `rule` stub `__piExperimentsApi_v1` — the stubs go, flag cases use settings (LF1.T1b, T1c, owner decision); (b) `outcome.test.ts` `v: 1` literals and spawn `arm` (LF1.T2); (c) at LF19 the local-mode cases for the gate size refusal (`local-merge-refuse`, `local-merge-plan`), the `localSection` text (`local-prompt`), the session overseer budget and steer default (`local-overseer`, `local-overseer-shell`, `local-steer`), fixer rounds (`local-fixer`); (d) snapshot lists of `ROLES`/`REASONS`/`TRIPS` grow; (e) `local-default`'s key inventory gains `experiments` (LF1.T4) and `localFirst` (LF3.T2); (f) `test/fake-api.ts` grows for API 3 (LF7.T2): consumer-visible, since `test/harness.ts` imports it and pi-economics' `log-contract` imports the harness — additive only, named in PE-3 (g) the harness' default settings pin `experiments.cloudOnlyShare: 0` (LF1.T4a); the default-mode cases that assert on whole line lists and fire `session_start` (`test/shell.test.ts:21, 56, 70`; `policy.test.ts:132, 287, 439`; `unrouted.test.ts:22–64`) keep their assertions; (h) `local-plan-guard` "AC-L2 plan": its expected `plan` line gains `sessionId: "s-main"` (LF6.T7, owner's decision PA Q1: the gate's lines carry the main session's id, an additive optional field on a legacy line too; recorded by review lf56 m8) | each named in its task with the reason |
| X38 | Design §7.4 "children keep the `isChild` guards": the router is not loaded in children (D80) | the guards stay for the main's hooks; child-side gating goes through the actor |
| X39 | Gap 19 "fold through the folding extension's per-model settings or a hint" | a hint only; the router depends on no pi-economics component |
| X40 | "Queue persisted in the main's tree state" (§5.2) | a separate entry type `task-router/mqueue` in the main's session: same persistence, simpler replay |
| X41 | Classifier triggers "≥ 3 coupled files", "weakened tests", "multi-component config" have no definition | deterministic proxies in S38; their globs and `componentDepth` are policy-file keys (D89); "weakened tests = deleted > added" misses weakening at equal counts, accepted as a stand-in; the proxy that fired is logged (`classBy`) |
| X42 | `sizeOf` (`merge.ts:38`) measures commits only | the gate keeps it; hints add worktree and untracked lines (SIZE-2, LF5.T3) |
| X43 | Design §5.1 "`/model` before the start hook" is unobservable: the router's body runs at `session_start` (`index.ts:11`, `guardSingleCopy`) | PRO-4 tests the model flag and the resumed session's model only; LF3.T6 reads how pi 1.4 exposes the flag (`pi.getFlag` or the startup model) first. LF3.T6 found no accessor: `userChoseModel` reads `process.argv` for the exact forms `--model <x>` and `--models <x>` (pi 1.4's `parseArgs` takes no `--model=x` and no `-m`) and the branch for a resumed model. Residual argv edges, accepted and unpinned (LF3 review F): (i) `--model` or `--models` as the last argument: pi ignores it, the router counts it as a choice; (ii) arguments after `--` are still read as flags; (iii) an SDK host (pi-web) passes its own `process.argv`, so the router may override a model the host chose; (iv) `/new` after a `/model` in the same process starts a new session whose `session_start` sets the start model again |
| X44 | CON-8 (ii)'s artifact: the router (main only, D80) must read a child's final report | LF8.T16 starts by reading how the actor delivers it into the main's session (entry type and fields); absent → the sample covers the brief and the actor's `AgentInfo` only, and R25 records it |
| X45 | Holding the main's request needs an abort path: `ctx.signal` inside `before_provider_request` | LF1.T0 (iv) checks it; absent → the main's hold is bounded by `localFirst.localQueue.mainHoldSec` (600) and then proceeds with one `lqueue` line `outcome: timeout`. LF1.T0 (iv): `ctx.signal` is an `AbortSignal` inside the hook on both transports (its abort on Esc is not exercised offline; G17). D115: `mainHoldSec` bounds the main's hold with a signal too |
| X46 | QW-1 cites a quota-wait design that exists only as a draft in pi-economics' work area | the contract is router-proposed (D91); LF9.T4 tests against a fake; a published change is one task; resolved by D121 (quota-wait v1 is published: `docs/events.md` of its repository) |

## 5. Gate (AGENTS.md rules)

| Rule | Result |
|---|---|
| Tests first; a new check seen red once | PASS — every task has RED; §11 lists a plant per new test file |
| Rendered-text matching rules | PASS — only the module-eval cases match text; they compare assertion lists (no `match`/`hasInfix`) |
| Assertion messages `pi-task-router:` + negative case | PASS — LF7.T3 adds one assertion with its case; LF19.T7a changes the `localMode.enable` assertion with its case |
| No import-from-derivation | PASS — the module reads option values |
| Leak check | PASS — fixtures: user `u`, `http://localhost:8080`, `x.invalid`; no paths in log fields |
| Boundary names | PASS — members keep their neutral default names; no consumer extension is named |
| iface copies of the actor API | PASS — LF7.T1 updates the copy with the lock bump; no `tsconfig.json` |
| `flake.lock` only when needed | PASS — only LF7.T1 (pi-setup API 3) |
| Root `package.json` via `nix run .#render` | PASS — release tasks only |
| Runtime guard; nothing outside the guarded body; no flags/providers in it | PASS — `/profile`, `split`, the hooks register in the body; tools for a cloud-first default register at the first switch |
| Claim protocol frozen | PASS — untouched (NR-4) |
| Package checks (`PI_TIMING`) | PASS — no new extension; the new `pi-hooks` check (LF1.T0) runs pi 1.4 offline with a probe extension and a `localhost` fake server, like `checks/pi-package/` |
| README checks | PASS — release tasks update the install line; LF19.T8 adds the `localMode.enable` migration note |
| Consumers outside (outcome log, `log-contract` exports) | PASS with a note — LF1's bump breaks pi-economics until PE-1; every release that adds events, enum values or fields has its PE-n (D86); exports only grow (LOG-4) |

Complexity tracking: D59 keeps two local paths alive until LF19 (need: the regression net for the shared gate
code and the published `localMode.enable` path; the simpler alternative, an in-place change, is rejected in
D59). D81 keeps an experimental gate until R3 (need: no open local-first without its failure paths; the
simpler alternative, shipping it open at R2, is rejected in D81).

## 6. Files to read first (listed, not read by the planner)

`AGENTS.md`; `docs/local-first/design.md` §5–§12; `docs/local-first/spec.md`; `docs/outcome-log.md`;
`docs/task-router.md`; `docs/local-mode/design.md` (LD7, N1, N4); `docs/local-mode/merge-gate-sizing.md`
§2.1; `docs/local-mode/limitations.md` (G1–G10); P13 §7. Code: `core/shell.ts`, `core/local/install.ts`,
`merge.ts`, `overseer.ts`, `branchtool.ts`, `worktree.ts`, `gitcmd.ts`, `childtrips.ts`, `tripwires.ts`,
`hints.ts`, `branches.ts`, `plans.ts`, `planflow.ts`, `steer.ts`, `core/policy.ts`, `core/api.ts`,
`core/outcome.ts`, `core/log.ts`, `core/settings.ts`, `core/types.ts`, `core/prompt.ts`,
`core/randomize.ts`, `core/spotcheck.ts`, `core/forceinstall.ts`; tests `test/harness.ts`, `fake-pi.ts`,
`fake-api.ts`, `fake-git.ts`, `git-repo.ts`, `merge-rig.ts`, `overseer-rig.ts`, `rand.ts`, `text-free.ts`;
`modules/task-router.nix`, `checks/module-eval/cases/task-router.nix`; pi 1.4 `docs/extensions.md` (hooks).

## 7. Commands

    F=git+file://$PWD o=(--option eval-cache false) cap=$((20 * 1024 * 1024))
    chk() { for c in "$@"; do (ulimit -v $cap && exec timeout -s KILL 900 nix build --no-link -L "$F#checks.x86_64-linux.$c" "${o[@]}") || echo "FAILED $c"; done; }
    # fast loop (no tsc locally; types only through chk typecheck-task-router)
    cd packages/task-router && HOME=$(mktemp -d) node --test --experimental-strip-types test/<file>.test.ts
    # milestone end: every check
    bash <loop-router.sh> <worktree> <log prefix>    # prints "DONE n checks, f failed"

Keep-green sets: **KG-R** `task-router typecheck-task-router router-golden`; **KG-I**
`iface-subagents-task-router iface-policy-task-router iface-subagents-runtime-guard`; **KG-M** `module-eval`;
**KG-S** `leak boundary`; **KG-P** `render-package pi-package-manifest home-files pi-install-smoke
pi-install-actor pi-install-local pi-install-duplicate nix-route-smoke readme`. Every task: KG-R; module
tasks KG-M; doc tasks KG-S; release tasks all (the loop).

## 8. Type-checking strategy

`typecheck-task-router` (strict tsc over `core/` and `test/`) after every GREEN. Expected rejections:
`Record<FactorId, …>` tables missing a factor; a `Strategy` missing a part; non-exhaustive `switch` over
`LadderStep`, `RiskClass`, `Tier`, `ContactKind`, `NodeKind` (`const _: never = x`); an event builder given a
field of another event (per-event input types); the API 3 copy differing from pi-setup's (KG-I).

## 9. Testing strategy per layer

| Layer | Covers | Needs |
|---|---|---|
| Strategy units | tiers, classifier, reviewer, points, ladder, breakers, quota rule, brief, draws | `node --test`, tables and properties with `test/rand.ts` (seeded) |
| Mechanism units | profile, arms and tree stores, split validation, queues, quota parser, serving, thinking payload | `fake-pi` entries, a fake clock, a fake `fetch`, a fake `__quotaWait_v1` |
| Git integration | split commit, parent branching, rebase, ff-only, numstat, policy at base, revert fields | `test/git-repo.ts` (real git, temp dirs) |
| Shell integration | hooks, tools, command, lines | `test/harness.ts`, `fake-pi`, `fake-api` (extended for API 3 in LF7.T2: `requestId`, an `AbortController` per held request, a timeout knob) |
| Transport | pi's provider hooks on both transports (X33, X45) | `pi-hooks` (LF1.T0): pi 1.4 offline, a `localhost` fake server |
| Golden | cloud-first routing | `router-golden`, never re-recorded (NR-1) |
| Module | profile option, API 3 assertion (with the experimental exception), the `localMode.enable` migration | `module-eval` cases |
| Interface | the actor API copy | KG-I |
| Package | install paths | KG-P, unchanged (no new extension) |
| Live | — | N/A: design §5.7 forbids agent-run live tests; owner runbooks G11–G16 (§12) |
| Consumer | pi-economics reading v2 | its `log-contract` against each release commit (PE-1…PE-6, `--override-input`), not here |

## 10. Scenario coverage (REQ → task; the check is the spec's)

| REQ | Task | REQ | Task | REQ | Task | REQ | Task |
|---|---|---|---|---|---|---|---|
| NR-1 | every task (KG-R) | NR-2 | LF1.T1a, T2 | NR-3 | LF1.T1 | NR-4 | every task |
| NR-5 | LF10.T2 | NR-6 | LF3.T1 | NR-7 | every task to LF18 | RET-1 | LF19.T1–T7 |
| MEAS-1 | LF1.T5 | MEAS-2 | LF1.T9, T9a, LF2.T7, LF3.T5 (the `/profile` switch) | RND-1 | LF2.T1 | RND-2 | LF1.T8 |
| RND-3 | LF2.T3 | RND-4 | LF2.T2 | RND-5 | LF2.T5 | RND-6 | LF2.T6 |
| RND-7 | LF18.T6 | RND-8 | LF1.T2 | PRO-1 | LF3.T2 | PRO-2 | LF3.T5 |
| PRO-3 | LF3.T3 | PRO-4 | LF3.T6 | PRO-5 | LF3.T6 | PRO-6 | LF4.T10 |
| PRO-7 | LF3.T7 | PRO-8 | LF3.T8 | HM-1 | LF3.T9, LF7.T3, LF19.T7a | TREE-1 | LF4.T7 |
| TREE-2 | LF4.T2 | TREE-3 | LF4.T1, T3 | TREE-4 | LF4.T4, T5 | TREE-5 | LF4.T8 |
| TREE-6 | LF4.T12 | TREE-7 | LF4.T11a–f | TREE-8 | LF11.T8, T8c | TREE-9 | LF11.T9 |
| TREE-10 | LF8.T5 | TREE-11 | LF4.T6 | TREE-12 | LF4.T9, LF18.T4 | TREE-13 | LF4.T13 |
| SIZE-1 | LF5.T1 | SIZE-2 | LF5.T3, T3a | SIZE-3 | LF5.T2, LF14.T1 | SIZE-4 | LF5.T4 |
| SIZE-5 | LF5.T6, T7 | SIZE-6 | LF5.T5, T6 | SIZE-7 | LF6.T5 | SIZE-8 | LF5.T9, T10, LF11.T8d |
| SIZE-9 | LF5.T11 | SIZE-10 | LF5.T8 | CLS-1 | LF6.T1, T1a | CLS-2 | LF6.T4 |
| CLS-3 | LF6.T2 | CLS-4 | LF6.T3 | REV-1 | LF6.T5, T8 | REV-2 | LF6.T6 |
| REV-3 | LF6.T10 | REV-4 | LF6.T9 | REV-5 | LF18.T5, LF16.T2 | REV-6 | LF18.T6 |
| REV-7 | LF18.T7 | REV-8 | LF6.T12 | REV-9 | LF6.T13, LF9.T8 | REV-10 | LF6.T11 |
| CON-1 | LF8.T3 | CON-2 | LF8.T2 | CON-3 | LF8.T4 | CON-4 | LF8.T5 |
| CON-5 | LF8.T6, T7 | CON-6 | LF8.T10 | CON-7 | LF8.T12 | CON-8 | LF8.T15, T16 |
| CON-9 | LF8.T17, T18 | CON-10 | LF8.T13 | CON-11 | LF8.T14 | Q-1 | LF9.T1, T3 |
| Q-2 | LF9.T4 | Q-3 | LF9.T5 | Q-4 | LF9.T6, T7 | LOC-1 | LF10.T1 |
| LOC-2 | LF12.T1 | LOC-3 | LF12.T2–T4 | LOC-4 | LF8.T9 | LOC-5 | LF12.T5–T8 |
| LOC-6 | LF10.T3, T5, T6 | LOC-7 | LF13.T1, T2 | LOC-8 | LF10.T2 | MQ-1 | LF11.T1, T5, T5a |
| MQ-2 | LF11.T4 | MQ-3 | LF11.T6 | MQ-4 | LF11.T2 | MQ-5 | LF11.T7 |
| LOG-1 | LF1.T6, T7 | LOG-2 | LF1.T3 (+ builders per milestone) | LOG-3 | LF1.T3 | LOG-4 | LF1.T3 (+ `ENUMS_V2`/`FALLBACKS` per builder) |
| XR-1 | LF7.T1 | XR-2 | LF7.T2, LF13.T2 | XR-3 | LF7.T2, LF10.T5, T6 | PRO-9 | LF3.T2, T5, T9, LF12.T10 |
| PRO-10 | LF3.T2a, LF4.T12 | TREE-14 | LF4.T12a | CON-12 | LF8.T4a–c | CON-13 | LF11.T8a, T8b, T8d |
| CON-14 | LF11.T8c | REV-11 | LF18.T5a | | | | |

Every REQ of spec §3 appears above; the factors' end-to-end tasks (LF14–LF18) cover RND-1/RND-4 for their
factors with `enabled` by settings.

## 11. Planted violations (one per new test file; tick when the red was seen)

| Check (test file) | Plant | Must FAIL | Seen |
|---|---|---|---|
| `lf-default` NR-3 | a comment-free `globalThis.__piExperimentsApi_v1` read left in `shell.ts` | the source scan | [x] |
| `outcome` RND-8 | `spawnEvent` keeps `arm` (after LF1.T1 no caller passes one, so NR-2 "cloud-first lines" cannot see it) | "RND-8 v2" | [x] |
| `lf-default` NR-2 | the shell writes a second `session` line at share 0.1 | "NR-2 the session line is the only new line" | [x] |
| `lf-outcome` | a builder copies `goal` text into a field | LOG-3 text-free | [x] |
| `lf-session-log` | write `session` in cloud-first with share 0 | MEAS-1 | [x] |
| `lf-merge-log` | `repoId` from `HEAD` instead of the root commit | LOG-1 | [x] |
| `lf-arms` RND-2 | `unit` dropped from the hash input | determinism-by-unit frequencies | [x] |
| `lf-arms` RND-3 | `id` dropped from the hash input | the joint-frequency property | [x] |
| `lf-arms-shell` RND-5 | draw from live settings instead of the snapshot | the resume property | [x] |
| `lf-e0` | cloud-only arm keeps `route: "local"` members | MEAS-2 | [x] |
| `lf-e0` | the force looks its member up in the cloud-only view | "MEAS-2 force" | [x] |
| `lf-e0` | E0 drawn with routing off, with no cloud member, or with the explicit local model's old refusal text | "MEAS-2 routing off", "MEAS-2 eligibility", "MEAS-2 refusals" | [x] |
| `lf-e0` (LF3.T5) | a `/profile` switch redraws or drops the `cloud-only` arm | "MEAS-2 profile switch" | [x] |
| `lf-arms` RND-2 | the hash shifts 10 bits, not 11 | "RND-2 known answers" | [x] |
| `lf-outcome` | the shell writes `localMembers: "other"` | LOG-4 | [x] |
| `lf-session-log` | the draw uses `Math.random` | "MEAS-1 resume" | [x] |
| `lf-seams` NR-6 | `core/local/merge.ts` imports `core/strategy/tiers.ts` | the import scan | [x] |
| `lf-settings` PRO-1 | `mode: "local"` overrides `profile` | PRO-1 | [x] |
| `lf-profile` | restore takes the first entry | PRO-3 | [x] |
| `lf-start-model` | `setModel` also on `model_select` | PRO-5 | [x] |
| `lf-prompt` | the section omits the tier budget | PRO-8/SIZE-9 | [x] |
| `lf-tree` | `maxDepth` compared with `<` instead of `≤` | TREE-2 | [x] |
| `lf-split` / `lf-split-git` | the commit takes every staged file (`commit -a`) | TREE-4 commit (a staged unrelated file stays uncommitted) | [x] |
| `lf-tree-git` | the base stays the main tip | TREE-1 | [x] |
| `lf-start-child` | a slug may start twice | TREE-5 | [x] |
| `lf-placement` | `cwd` = the main's cwd | TREE-6 | [x] |
| `lf-merge-target` | target = the main branch | TREE-7 | [x] |
| `lf-tree-log` | `split` line without `depth` | TREE-11 | [x] |
| `lf-top-plan` | the root split stored on the main branch | TREE-12 | [x] |
| `lf-tiers` | elevated not capped | SIZE-1 | [x] |
| `lf-tiers-git` | untracked files not counted | SIZE-2 | [x] |
| `lf-start-refusal` | inert estimates refused | SIZE-4 | [x] |
| `lf-size-hints` | the guard returns `{block: true}` at 100 % | SIZE-5 | [x] |
| `lf-overcap` | the riskiest hunk exceeds `overCapBytes` | SIZE-8 | [x] |
| `lf-classify` / `lf-classify-git` | the policy read from the branch tip | CLS-2 | [x] |
| `lf-reviewer` | `min` instead of `max` strength | REV-1 property | [x] |
| `lf-reviewer-gate` | the advisory verdict blocks | REV-4 | [x] |
| `lf-contacts` / `-shell` | the counter not persisted | CON-2 after resume | [x] |
| `lf-ladder` | split offered after a child merged | TREE-10 | [x] |
| `lf-breakers` | diff-apply counts non-consecutive failures | CON-5 | [x] |
| `lf-corrective` | the payload carries the full transcript | CON-6 (payload shape) | [x] |
| `lf-ladder-shell` | steer spawned with E11 ≠ steer | CON-10 | [x] |
| `lf-spotcheck` | the spot verdict gates the merge | CON-8 | [x] |
| `lf-batching` | an elevated leaf batched | CON-9 | [x] |
| `lf-quota` / `-shell` | the notice repeats per session | Q-2 | [ ] |
| `lf-facts` | the member copy wins over the registry | LOC-1 | [x] |
| `lf-serving` | a global `fetch` used | NR-5 | [x] |
| `lf-lqueue` | the affinity extends to another session | LOC-6 (no two holders) | [x] |
| `lf-mqueue` / `-git` / `-shell` | the lock released before the ff | MQ-1 interleaving property | [x] |
| `lf-integration` | only the parent's check runs | TREE-8 | [x] |
| `lf-fit` | a `miss` refuses the merge | TREE-9 | [x] |
| `lf-thinking` | the field set without the build check | LOC-3 | [x] |
| `lf-context` | the fold hint inside a package | LOC-5 | [x] |
| `lf-lean` | the lean brief drops the forbidden list | LOC-7 property | [ ] |
| `lf-api3` | API 2 → a throw instead of the notice | XR-2 | [ ] |
| module-eval `task-router-local-first-needs-api-3` | the assertion removed | the negative case | [ ] |
| `pi-hooks` (LF1.T0) | the probe's hook returns at once and sets `x_probe` after a `setTimeout` | (i) awaited and (ii) rewritten fail on both transports | [x] |
| `lf-default` NR-2 v1 capture (LF1.T1a) | the fixture empty | the capture case | [x] |
| `lf-merge-target` TREE-7 base (LF4.T11b) | `behind` keeps `main.sha` | a child cut after main moved is refused `behind` | [x] |
| `lf-merge-target` TREE-7 no push (LF4.T11d) | the node→parent merge calls `pushPort` | the fake remote records a push | [x] |
| `lf-merge-target` TREE-14 (LF4.T12a) | the scope check only for `plan`-bound branches | a path outside the package's `files` merges | [x] |
| `lf-settings` PRO-9 (LF3.T2) | `experimental` ignored | local-first active without it before LF12.T10 | [x] |
| `lf-settings` PRO-10 (LF3.T2a) | `localFirst` added to the built-in `scout` without `placement` | the built-in table case; the snapshot property catches a changed `tools` | [x] |
| `lf-planreview` CON-12 | children start before the verdict | "ticket" (no child before the verdict) | [x] |
| `lf-planreview` amend | the amendment replaces started children | the started-slug case and the TREE-3 property | [x] |
| `lf-integration` CON-13 | the integration reviewer from the leaf's drawn tier, not the combined diff's actual size | the reviewer property | [x] |
| `lf-integration` CON-14 | a ticket for every node merge | the "ticket iff `integrationReview`" property | [x] |
| `lf-integration` over-cap | the full diff sent, no `overCap` | input ≤ `overCapBytes`, `overCap: true` | [x] |
| `lf-spotcheck` REV-11 | the E17 shadow drawn with `spotCheckShare` | the 0.5 frequency per arm | [x] |
| `lf-api3` XR-3 | the fake ignores `signal` | the aborted hold settles | [ ] |
| `lf-lqueue` XR-3 (LF10.T6) | an aborted waiter stays queued | the next waiter is granted at once | [x] |
| `lf-outcome` ENUMS_V2 | a builder writes `kind: "other"` | the `∈ ENUMS_V2` assertion | [x] |
| `lf-arms-shell` stage n (LF14–LF18) | a factor drawn without its `enabled` setting | the "without the settings → no arm" case | [x] |
| module-eval `localMode.enable` (LF19.T7a) | the option still sets `mode = "local"` | the expected HM-1 b list | [x] |
| `lf-session-log` MEAS-3 (R3A.T1) | the shell writes the settings' share instead of the snapshot's | the resume case | [x] |
| `lf-split` TREE-15 (R3A.T2) | `splitNow` passes no contract | the `src/other.ts` refusal | [x] |
| `lf-e0` MEAS-4 (R3A.T3) | the cloud-only arm's logging plan shares the router's `attempts` (plant 1), or draws from its random stream (plant 2) | "MEAS-4 logging changes no routing" | [x] |
| `lf-e0v2` MEAS-5 predicate (LF20) | drop `¬explicit` from `triggerOf` | rows with explicit=1 | [x] |
| `lf-e0v2` D108 e0Mode (LF20) | drop the parse guard (`""` → `atLeast` false → v1) | `""` and `"x"` rows | [x] |
| `lf-e0v2` D108 router version (LF20) | `arms.start` keeps `ROUTER_VERSION` | the snapshot's and the line's `routerVersion` ≠ the injected one | [x] |
| `lf-e0v2` MEAS-7 (LF20) | the triggered cloud-only spawn runs the as-used plan (the plan of the delta, "use `base` deps for the selection", stayed green: the selection's candidates are the running plan's, and the deps differ only in blank local members) | a local `workerMember` or a local member in `failover` | [x] |
| `lf-e0v2` NR-1 as-used (LF20) | path C's not-triggered branch commits `cfDry` into `d.attempts` and runs the cloud dry plan's leg | the as-used line differs from s = 0 | [x] |
| `lf-e0v2` MEAS-8 (LF20) | key the draw by `args.name` instead of the root | a retry with a different level | [x] |
| `lf-e0v2` MEAS-8 reload (LF20) | do not restore `task-router/chain` entries at `session_start` | c draws on `sid:b` | [x] |
| `lf-e0v2` MEAS-9 (LF20) | compute `localUp` after the draw (cloud-only: from the cloud plan's start) | counterfactual differs between s=0 and s=1 | [x] |
| `lf-e0v2` MEAS-10 (LF20) | keep v1's `E0_OFF` refusal for an explicit local model in v2 | the spawn is refused | [x] |
| `lf-e0v2` MEAS-11 (LF20) | drop the `refuse` write | no `refuse` line | [x] |
| `lf-e0v2 › MEAS-11` (as-used) | write `refuse` only for `cloud-only` | the as-used refusal leaves no line | [x] |
| `lf-e0v2` MEAS-12 (LF20) | rev 2's lineage: plan the run on `shadow` | the retry runs at n, `from` = L | [x] |
| `lf-e0v2 › MEAS-12` (sticky) | re-spawns decide on their own trigger | the untriggered retry runs on the as-used plan (local failover or `workerMember`, no `arms`) | [x] |
| `lf-e0v2` MEAS-13 a (LF20) | peek the force before planning, consume it after the await | two forced spawns or force lines ≠ `[set, used, expired]` | [x] |
| `lf-e0v2` MEAS-13 b (LF20) | re-read the force after the await | A runs forced | [x] |
| `lf-e0v2` MEAS-13 c (LF20) | commit the cloned maps after the await | one entry missing in `d.attempts` or `shadow` | [x] |
| `lf-e0v2` MEAS-1 v2 (LF20) | write `localMembers: "on"` on the v2 line | key present | [x] |
| `lf-e0v2 › MEAS-1 v2` (share) | keep R3A's `e0drawn` gate for `cloudOnlyShare` | key absent on the v2 line | [x] |
| `lf-e0v2` MEAS-1 v2 local-first start (LF20) | write the share only on cloud-first lines | key absent | [x] |
| `lf-e0v2` MEAS-2 resume (LF20) | e0Mode from the running router's version instead of the snapshot's | the resumed 0.4.0 session turns v2 | [x] |
| `lf-e0 › MEAS-2` (v1 fixture) | ignore the snapshot version (always v2) | v1 cases lose `localMembers` | [x] |
| `lf-arms` RND-1 (LF20) | give E0's row E0b's unit (`chain`) | E0's literal row differs (LOG-4 guard, owner Q4) | [x] |
| `lf-arms` RND-2 E0b (LF20) | `u = sid` (v1 unit) | all units of a session share one level → joint test fails | [x] |
| `lf-e0` RND-5 v1 share (LF20) | the v1 draw reads the settings' share instead of the snapshot's | the 0.4.0-snapshot session draws at 0.5 | [x] |
| `dry-plan` live source (LF20) | ignore `live` (spare hash only) | `used` empty; the plan differs from `planSpawn` with the same source | [x] |

## 12. Coverage gap and manual runbooks (owner-run, before any live arm; G1–G10 first)

Not reached by the checks: a real llama-server, a real actor, real provider headers, real git hosts.

- **G11 thinking budget**: one local-first session with E12 forced `medium`, E13 `16k`; llama-server's log
  shows the request's `thinking_budget_tokens` and the reply's reasoning ends below it.
- **G12 local queue**: main on the local model plus one package child; llama-server's `/slots` never shows
  two processing tasks; the outcome log has `lqueue` lines.
- **G13 quota headers**: one cloud review; the router's `quota` line shows `source: headers` and a
  utilization; else fix D73's constant.
- **G14 a two-level tree**: one request split into two packages, one further split; `node`/`split`/`merge`
  lines form the tree; the main branch gets one ff merge.
- **G15 lean child**: E18 forced `lean`; the child's session shows no context files and ≤ 12 tools. Under `lean` a package child with
  depth below the cap can call `submit_split` (the child tool is admitted by the tools allowlist), and its do-or-split line
  is followed (rv-lf13 m3); the live run shows the child's tool list.
- **G16 merge queue**: two siblings request merges into one parent in one turn; one `rereview: true`.
- **G17 abort while held**: a local package child held in the local queue behind the main; Esc in the main,
  then `kill` of the held child: the held request never reaches llama-server (its `/slots` shows one task),
  the `lqueue` line says `aborted`, the next waiter proceeds; with `hookTimeoutSec` set to 30 a hold past it
  proceeds and logs `timeout`.
- **G18 the experimental preview (R2)**: `localFirst.experimental = true` on API 2: the notice once, local
  children placed, no `beforeRequest`; `session.profile = "local-first"` with `routerVersion` 0.4.x, so
  pi-economics keeps preview data apart. Its non-leaf merges (LF4.T11a–f) take the leaf review path; the integration contact and the combined-diff review arrive with LF8 and LF11 (R3).

## 13. Snippets

**S31 — `core/strategy/types.ts`**

```ts
export type RoutingProfile = "cloud-first" | "local-first";   // the card-kind `Profile` (core/types.ts) is another type (D82)
export type Tier = "small" | "standard" | "large" | "inert";
export type RiskClass = "inert" | "standard" | "elevated";
export type NodeKind = "leaf" | "plan" | "integration" | "fix";
export type ReviewerName = "haiku" | "sonnet" | "opus" | "qwen";
export type Arms = Readonly<Record<string, string>>;           // factorId → level (enabled factors only)
export interface ReviewerChoice { reviewer: ReviewerName | "none"; binding: boolean; fresh: true; orthogonal: boolean; stratum?: "small" | "inert-like" }
export interface Strategy {
  sessionTier(a: Arms): Exclude<Tier, "inert">;
  tierBudget(t: Tier, c: RiskClass): number;                   // Infinity for inert
  tierOfLines(lines: number): Exclude<Tier, "inert"> | "over";
  treeCaps(a: Arms): { maxDepth: number; maxChildren: number; planLines: number };
  classify(files: readonly FileFact[], p: Policy): { cls: RiskClass; inertLike: boolean; why: string[] };
  reviewer(i: { cls: RiskClass; actual: Tier | "over"; inertLike: boolean; review: Arms }): ReviewerChoice;
  points(n: NodeFacts, a: Arms): { planReview: boolean; integrationReview: boolean; rounds: number };
  ladder(s: LadderState, a: Arms): LadderStep;
  breaker(c: Counters, l: BreakerLimits): Trip | undefined;
  quota(q: QuotaView, ask: ContactAsk): QuotaDecision;
  child(a: Arms): { effort: "xhigh" | "medium"; budget?: number; brief: "full" | "lean" };
  context(a: Arms): { childSoft: number; mainSoft: number; mainFold: number; uncached: number };
}
```

**S32 — `core/strategy/draw.ts`, `arms.ts`**

```ts
export const draw = (seed: string, id: string, unit: string): number =>   // u ∈ [0, 1)
  Number(BigInt("0x" + sha256hex(`${seed}\0${id}\0${unit}`).slice(0, 16)) >> 11n) / 2 ** 53;
export const pick = <L extends string>(levels: readonly L[], w: readonly number[], u: number): L => {
  const s = w.reduce((a, b) => a + b, 0); let acc = 0;
  for (let i = 0; i < levels.length; i++) { acc += w[i] / s; if (u < acc) return levels[i]; }
  return levels[levels.length - 1];
};
export interface Factor { id: FactorId; unit: "session" | "review" | "child" | "request" | "node" | "package" | "ladder"; levels: readonly string[]; weights: readonly number[]; from: string; enabled: false }
export const FACTORS: Readonly<Record<FactorId, Factor>>;     // spec §2.8; `from` = the release completing its mechanism; never enabled by code (D63)
export const assign = (snap: ExperimentsSnapshot, id: FactorId, unit: string): string;  // disabled → levels[0]
```

`sha256hex` = `node:crypto` `createHash("sha256")` (pure: no I/O).

**S33 — arms on lines**: `createOutcomeLog(…, { arms: () => string[] })`; `append(ev, unitArms = [])` sets
`ev.arms = [...new Set([...sessionArms(), ...unitArms])].sort()` iff `armed()` (the session is local-first);
the `session` line always carries the session's arms (E0 in cloud-first); unit arms come from the builder's
caller (`assign` for E3, E12, E13, E17, …).
Until LF14 (unit arms, LF14.T1) the lines carry only session arms: the `session` line and, on a local-first session, every line (S33 with `unitArms` empty). A review-unit factor (E3, E17) has no arm on any line before LF14. Since LF14.T1 the gate's `review` lines carry the review's own arms (`log.review(i, unitArms)`, `RunArgs.arms`, `NodeDeps.reviewArms`); no other line has a unit arm yet.

**S34 — `core/profile.ts` (extended, D82)**: `createRoutingProfile(settings, append)` → `{ current(): RoutingProfile | "local-mode";
restore(branch: Entry[]): void; set(p, by): void }`; `restore` = last `task-router/profile` entry's
`profile`, none → `settings.profile ?? (settings.mode === "local" ? "local-mode" : "cloud-first")`.
`/profile` handler: no argument → `ctx.ui.notify(current)`; a valid name → `set`, one `profile` line,
`ensureLocalTools()` the first time, `pi.setActiveTools` per S34a. S34a: local-first tools =
`start_branch request_merge split plan_request amend_plan`; switching to cloud-first removes them from the
active set (they cannot be unregistered). `set("local-first")` refuses while the gate of D81 holds (PRO-9)
or the actor is below API 3 without `experimental` (D88).

**S34b — card kinds in local-first** (`Profile.localFirst?: {placement: "local" | "cloud"}`; built-ins):
`scout`, `lookup`, `mechanical`, `implement`, `debug-design` → `local`; `review`, `plan` → `cloud` (the
reviewer table and E16 decide those). A `package` card is placed by the tree (TREE-6) whatever its kind; a
`t2` card goes to the cloud whatever its kind.

**S35 — `core/local/tree.ts`**

```ts
export interface Node { id: string; parent?: string; depth: number; kind: NodeKind; branch: string; worktree: string;
  base: string; profile: Profile; estimate: Estimate; state: "active" | "split" | "merged" | "blocked" | "abandoned";
  split?: SplitPlan; started: string[]; merged: string[]; contacts: Record<ContactKind, number>; ladder: LadderStep[]; effort: "xhigh" | "medium" }
export type TreeOp =
  | { op: "add"; node: Node } | { op: "state"; node: string; state: Node["state"] }
  | { op: "split"; node: string; plan: SplitPlan } | { op: "contact"; node: string; kind: ContactKind }
  | { op: "ladder"; node: string; step: LadderStep } | { op: "fit"; node: string; child: SplitChild };
export const apply = (t: Tree, o: TreeOp): Tree;      // pure; unknown node → t unchanged + problem
export const replay = (ops: readonly TreeOp[]): Tree; // = ops.reduce(apply, empty)
export const canSplit = (t: Tree, id: string, n: number, caps: Caps): string | undefined; // reason or ok
```

Depth: the request node 0; `canSplit` refuses when `node.depth + 1 > caps.maxDepth` or `n > maxChildren`.

**S36 — `task-router/tree` entries**: one `TreeOp` per entry, `{v: 1, …op}`; restore =
`replay(entries.filter(type === TREE_TYPE).map(e => e.data))`.

**S37 — split validation** (`validateSplit(plan, node, caps) → string[]`, one reason per violation, in
order): `summary` non-empty ≤ 400; `1 ≤ children.length ≤ caps.maxChildren`; slugs match and are unique;
each `goal` ≤ 400; `files` 1–30, no `..`, not absolute; `estimate.lines` integer ≥ 0, `kind` valid; `check`
non-empty; the node is `active` and not yet split; `depth + 1 ≤ maxDepth`. Rendered line count > `planLines`
is not a violation: one `crossing` (kind `plan`).

**S38 — classifier** (per file; the change's class = max; any error → `elevated`):
elevated iff `riskGlobs` ∪ `ciGlobs` (default `.github/**`, `.gitlab-ci.yml`, `flake.nix`, `flake.lock`,
`**/Dockerfile`) ∪ gate config (`policyFile`, `.pi/**`, `**/task-router*.json`) ∪ `plans.publicApiGlobs`
match; or a test-glob file with `deleted > added` or deleted (weakened tests); or ≥ 3 changed code files in ≥ 2
top-level components (coupled, X41); or config files (`**/*.json`, `**/*.toml`, `**/*.yaml`, `**/*.yml`, `**/*.nix`: a glob is
anchored, so `**/` reaches below the root) in ≥ 2 components (multi-component config). inert iff MGS §2.1 (`inertGlobs`, its exclusions) and ≥ 1
`extraChecks` entry passes (CLS-3). inert-like iff every file inert, or every file in `testGlobs` ∪
`inertGlobs`. Policy (D89) = `{inertGlobs, testGlobs, ciGlobs, riskGlobs, configGlobs, publicApiGlobs,
componentDepth}` from `git show <base>:<policyFile>`, absent → settings (`componentDepth` 1); a parse error →
elevated. A component = the first `componentDepth` directories of a path (a root file's is ""). Built-in defaults, constants in
`core/local/policyfile.ts` behind `settingsPolicy(s)` (not settings keys; the policy file overrides them): `testGlobs`
`**/test/**`, `**/tests/**`, `**/__tests__/**`, `**/*.test.*`, `**/*_test.*`, `**/*.spec.*`; `ciGlobs` as above plus `.ci/**`;
`configGlobs` as above; `inertGlobs` = the setting `mergeGate.inertGlobs` (MGS §2.1's list). One kind per file: a config file
under a test glob is a test, not config; instruction and plan files are code for `coupled` (never inert, never inert-like).
Only a proven absence of the policy file falls back to the settings: an unresolvable base, a git failure, a directory or
symlink at the path → error (elevated); the file is read at the sha the base resolved to. The file list excludes
`<plans.dir>/split/**` (D85); an empty list → inert-like. Result `why: string[]` = every proxy that fired
(`risk`, `ci`, `gate-config`, `public-api`, `weakened-tests`, `coupled`, `multi-component-config`,
`policy-edit`, `error`), logged as `classBy`.

**S39 — reviewer** (`strength`: none 0 < haiku 1 = qwen-advisory < sonnet 2 = qwen-binding < opus 3):

| actual \ class | inert | standard | elevated |
|---|---|---|---|
| inert | none (inert) | sonnet binding (read as small: no model-declared exemption) | opus + orthogonal |
| small | none (inert) | sonnet binding (E17: qwen binding); inert-like: haiku advisory (E17: qwen advisory) | opus + orthogonal |
| standard | none (inert) | E3: opus \| sonnet | opus + orthogonal |
| large, over | none (inert) | opus (over: `overCap`) | opus + orthogonal |

LF6 review M1 (the cells were "small/inert = sonnet binding" and "—"): the class `inert` gets no review at any size
(design §5.3 "inert: unlimited, only for the inert class", REV-10), and a non-inert class with `actual = inert` is read as
`small`, never an exemption (MGS §2.1, design §5.4: errors fail closed). `reviewer` normalises both itself, so a caller
may pass `tierOfLines(n)` for every class. The advisory Haiku (E17 qwen) is the class `standard` at `small` with `inertLike`.

**S40 — ladder** (`core/strategy/ladder.ts`)

```ts
export type LadderStep = "retry-xhigh" | "split" | "corrective" | "handoff" | "steer" | "stop";
export interface LadderState { effort: "xhigh" | "medium"; taken: readonly LadderStep[]; mergedChildren: number; state: string; depth: number; maxDepth: number; quotaWait: boolean }
export const next = (s: LadderState, e11: "corrective-handoff" | "corrective" | "steer"): LadderStep | "wait" => {
  if (s.quotaWait) return "wait";                                       // Q-3
  const seq: LadderStep[] = [
    ...(s.effort === "medium" ? ["retry-xhigh" as const] : []),
    ...(s.mergedChildren === 0 && s.state === "active" && s.depth < s.maxDepth ? ["split" as const] : []),
    ...({ "corrective-handoff": ["corrective", "handoff"], corrective: ["corrective"], steer: ["steer"] } as const)[e11],
    "stop"];
  return seq.find((x) => !s.taken.includes(x)) ?? "stop";
};
```

**S41 — coordinator section** (pinned text; `{…}` filled): "You coordinate; local children do the work.
Tier budget this session: {tier} = {budget} changed lines per package (inert unlimited). Start every package
with start_branch and an estimate; above the budget, split it: at most {maxChildren} children per node, depth
at most {maxDepth} below the request, plans at most {planLines} lines. One fresh child per package; it either
does its package or submits a split and ends — you start the children of a split. Merge with request_merge;
the router chooses the reviewer and queues merges."

**S42 — breakers**: counters per child node from API 3 `tool_result` and `usage` events:
`sameTest` (key = check command with whitespace collapsed; reset on a passing run or a different key),
`diffApply` (key = path; a success resets only its path; the counter is the most failures of any path, so `a ✗, b ✓, a ✗`
trips at 2), `verify` (gate red runs; reset never), `turns`, `uncached`
(per request). `breaker(c, l)` returns the first trip in that order.

**S43 — quota**: `parse(provider, headers) → {window, utilization (0–1), resetAt}[]` (a window's `-status: rejected` →
utilization ≥ 1, quota-wait design §5.4);
`QuotaView = {active: ActiveWait[], util: Map<window, number>, cloudInFlight: number, quotaWait: boolean}`; `util` holds
only readings whose `resetAt > now` (a reading leaves the view at its reset: a stale 1.0 never keeps "exhausted", review
rv-lfb3 M2);
rule (only when `!quotaWait`): `cloudInFlight ≥ maxCloud` → `queue`; `util(5h) ≥ q5hOpenEnded` and the ask is
open-ended and not (elevated review or `t2`) → `deny`; a unified window exhausted (`util ≥ 1`: the 5h window, or the unscoped
7d) → every review `wait` (D127); a model-scoped window exhausted (`scoped`: a family's weekly limit, `QuotaView.scoped`, read from a rejection's `representative-claim`)
binds the reviewers of that family alone (`ask.models[0]`: the reviewer's model, then the tiers below it): elevated review `wait`,
standard review `downgrade` to the first lower tier not bound itself (opus → sonnet → haiku), `wait` when none; any other reviewer `go`; else `go`.
(First written: any exhausted window → elevated `wait`, standard `downgrade`; amended by D127.)

**S44 — local queue** (`lqueue.ts`): state `{holder?: {sid, lastEnd?}, waiters: FIFO}`;
`acquire(sid)`: free, or holder = sid → grant; else enqueue, resolve on hand-over. `end(sid)`: `lastEnd =
now`, arm a timer of `affinitySec`; `acquire` by the holder before it fires keeps the stream; on fire, or on
`kill`/`error` of the holder → hand over to the first waiter, writing `lqueue` with `waitedMs`.

**S45 — merge queue** (`mqueue.ts`): `Map<target, {holder?, waiters}>`; `acquire(target, node, signal)` →
`Promise<Release>`; abort → `leave`. In `request_merge` (local-first): acquire → `git rebase <target tip>` in
the node worktree (conflict → `rebase --abort`, release, `mqfix`) → (the root only, Q26: the
split-file removal commit, D85) → `checksFor(node)` (red → release, `mqfix`) → the review step by kind:
a leaf → approval for `{repo, branch, commit, tree}` or a new review (`rereview` iff the tree differs from the
last approved); a node with merged children → `points(n, arms).integrationReview` ? the integration contact
(S50) : checks only (TREE-8, CON-14) → `git merge --ff-only` on the target (LF4.T11d) → release; every step
writes the entry op.

**S49 — plan-review contact** (`core/local/planreview.ts`): when `points(n, arms).planReview` at a `split`
(a split with > 1 child or an elevated node: at the root iff E7, at every level iff E9; D112): a bounded ticket, role `plan-review` (exists in
`ROLES`), reviewer = Opus for an elevated node, else Sonnet; payload = the canonical split JSON, the node's
goal and contract, the caps; read-only tools; verdict via the harness: `{verdict: "approve" | "amend",
amend?: SplitPlan, reasons: string[]}`; `approve` → nothing; `amend` → `validateSplit` (invalid → one
re-ask, then the original plan stands and the `contact` line says `outcome: invalid`), the unstarted
children are replaced (started slugs keep theirs), recommitted (D66), tree op `split`, one `split` line
`reason: review`; the split's children start only after the verdict. One `contact` line (`kind:
plan-review`), counted per node.

**S50 — integration contact** (`core/local/integration.ts`): input = the combined diff `target..node tip`
(rebased), its actual tier (`tierOfLines`) and class (`classify` over its files); reviewer =
`reviewer({cls, actual, inertLike, review: arms})` as for a leaf (S39); `actual = over` → the O3 input
(numstat, the level checks' output, the riskiest hunks within `overCapBytes`) and `overCap: true`; binding
as the leaf table says; approval keyed `{repo, branch, commit, tree}` (MQ-2 reuse); one `contact` line
(`kind: integration`) counted on the node; a revise → the ladder at its first step for the node (no split:
TREE-10).

**S51 — API 3 holds, the router's side** (`lqueue.ts`, `api3.ts`): `beforeRequest(p, {requestId, signal,
…})` enqueues `requestId`; `signal.abort` (Esc, kill, pause, shutdown, the actor's timeout) → the waiter
leaves the queue (a holder releases at once, no affinity), one `lqueue` line `outcome: aborted | timeout`;
the hook's promise then resolves with the payload unchanged (the actor ignores it). The router sets
`hookTimeoutMs` = `localFirst.localQueue.hookTimeoutSec × 1000` (600 s) in the placement's
`PolicyResult`.

**S46 — thinking payload**: `withBudget(p, field, n) = {...p, [field]: n}` when `budgetSupported(props) =
build ≥ 10964 ∧ template has a thinking end tag`; `unbounded` → `p`.

**S47 — lean brief**: the package contract (goal, files, budget, check, forbidden), the build and test
commands from the split, and "do or split" (when allowed); tools `read edit write bash grep find ls` +
`submit_split` (when allowed) ≤ 12; `contextFiles: false`; full = today's brief + the same contract.

**S48 — size hint texts** (pinned): 80 %: "Size: {lines}/{budget} changed lines (80 %). Finish or plan a
split." 100 %: "Size: {lines}/{budget} changed lines (100 %). The reviewer is now {reviewer}; consider a
split." Never a block.

## 14. Tasks

Every task: read §6's files for its area first; RED → GREEN → CLEAN; KG-R green before the commit. "XR"
names a cross-repository dependency (§15.2). Paths under `packages/task-router/` unless stated; tests are
`test/<name>.test.ts`.

Defaults (plan-L4-L8's bullets, stated once): **Depends** = the previous task of its milestone; a task names
every other dependency, always a cross-milestone or an API-3 one (`Depends: … XR PS-1`). **Check** =
`task-router` (the spec names the case). **Keep green** = KG-R; + KG-M for `modules/` and `checks/module-eval/`;
+ KG-S for docs; + KG-I for `core/api.ts`; + the line under the milestone's heading. Tasks inserted by plan
revision 2 carry a letter suffix (`LF4.T11a`); ids never renumber; the text order is the dependency order. A
task whose GREEN is a test only (a characterization or a guard) says so and names its plant in §11.

### LF1 — E0 and E1 measurement (design §6 first stage, §5.8)

E1 needs no router lever: pi-economics splits the meter's `timings` by date and router version (PA-1); the
router adds `routerVersion` to `session` lines here and `lqueue` lines in LF10. Keep green: KG-P from LF1.T0.

#### LF1.T0 Provider hooks on both transports (X33, X45) `[x] done`
- Files: `checks/pi-hooks/default.nix` (new), `checks/pi-hooks/probe.mjs` (new: a probe extension and a fake HTTP server on `localhost`); third file `checks/default.nix` (one registration line).
- Why first: LF9.T3 (headers), LF10.T5 (the main held in the local queue) and PS-1's `beforeRequest` (the actor's mirror of pi's hook) rely on it.
- RED: the check runs pi 1.4 offline (`pi -p`, as `checks/pi-package/`) against the fake server twice, `openai-completions` (the llama transport) and `anthropic-messages` (base URL overridden); the probe's `before_provider_request` holds 300 ms and sets `x_probe: 1` in the payload; `after_provider_response` records `status` and the fixture header `anthropic-ratelimit-unified-5h-utilization`; assertions: (i) the server receives the request ≥ 200 ms after the hook started (awaited; the hook holds 300 ms, so the margin is 100 ms: LF1 review), (ii) the body has `x_probe: 1` (rewritten), (iii) the probe saw the status and the header, (iv) `ctx.signal` is an `AbortSignal` inside the hook. Seen red with the plant (§11).
- GREEN: none in the router (a verification check). A failed (i)–(iii) on a transport → stop and report (R16); X33 records the result for both transports.
- Keep green: KG-P.

#### LF1.T1a The v1 line fixture (NR-2 a) `[x] done`
- Files: `test/fixtures/v1-lines.jsonl` (new); test `lf-default` (new) "NR-2 v1 capture".
- RED: the case compares a default-settings harness session (fake clock; spawn, verdict, spotcheck, hint, review, merge) with the fixture → fails while the fixture is empty.
- GREEN: test only: the fixture is recorded at this commit, before any v2 change, and committed; the case passes. LF1.T2 compares against it.

#### LF1.T1b Flag cases through settings: `flags`, `local-prompt` (X37a) `[x] done`
- Files: tests `flags`, `local-prompt` only (no production change).
- Why: these cases stub `__piExperimentsApi_v1` to set a flag; the router falls back to settings today, so setting the flag through settings passes before and after LF1.T1. Cases that test the experiments read itself are deleted (reason: owner decision 2026-11-16, recorded with the author's configuration).
- RED: N/A (a refactor of tests); evidence: the same assertions pass before (stub) and after (settings).

#### LF1.T1c Flag cases through settings: `review-log`, `rule` (X37a) `[x] done`
- As LF1.T1b for `review-log` and `rule`.

#### LF1.T1 Drop the experiments read (NR-3) `[x] done`
- Files: `core/shell.ts`; test `lf-default` "NR-3 no experiments read".
- XR: PE-1 (pi-economics' `iface-experiments-task-router` reads `ExperimentsApi`); the commit says so.
- RED: "NR-3 no experiments read" scans `core/**/*.ts` for `__piExperimentsApi_v1|ExperimentsApi` → hits `shell.ts:56–83`.
- GREEN: `withFlags` returns the settings value; remove `ExperimentsApi`, `armOf` and the `arm` argument at the spawn line.

#### LF1.T2 Outcome log v2 (RND-8, NR-2 b) `[x] done`
- Files: `core/outcome.ts`; tests `lf-default` "NR-2 cloud-first lines", `outcome` (X37b literals).
- RED: LF1.T1a's session → every line = its fixture line with `v: 2` and without `arm` → fails on `v: 1`.
- GREEN: `SCHEMA_VERSION = 2`; drop `arm` from `spawnEvent`'s input type and output.

#### LF1.T3 `session` builder, `EVENTS_V2`, export snapshot (LOG-2, LOG-3, LOG-4) `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` (new).
- RED: `sessionEvent` missing; LOG-4 snapshot of the names and values of `TRIPS`, `ROLES`, `REASONS`, `TRIGGERS`, `PLAN_TYPE`, `BRANCH_TYPE` (literal, taken from today) must be a subset of the exports; `ENUMS_V2` holds `session.profile` and `session.localMembers` (§2.4) and `FALLBACKS = ["budget", "error"]` (today's `fallback`), both exported; LOG-3 runs `text-free` over the builder.
- GREEN: `sessionEvent({now, sessionId, profile, mainModel, startSet, localMembers, routerVersion})`; `export const EVENTS_V2 = ["session"] as const` (each later builder task appends its event); `export const ENUMS_V2` and `export const FALLBACKS = ["budget", "error"] as const` (LF6.T7 appends).

#### LF1.T4 Experiments settings (spec §2.1) `[x] done`
- Files: `core/types.ts`, `core/settings.ts`; test `lf-settings` (new) "experiments keys".
- RED: `experiments: {seed: "s", cloudOnlyShare: 0.2}` parsed; no key → `0.1` (D64); `cloudOnlyShare: 2` → one problem, default 0.1; `0` accepted.
- GREEN: `ExperimentsSettings {seed, cloudOnlyShare, factors}` (factors parsed in LF2.T4), defaults per §2.1.
- Keep green: `local-default` (the default-mode key inventory gains `experiments`; reason: D64, named in the commit).

#### LF1.T4a Default-mode tests pin the share to 0 (X37g) `[x] done`
- Files: `test/harness.ts` (one file, test-only; additive for pi-economics' harness import, PE-3).
- RED: with LF1.T4's default 0.1, the default-mode cases of X37(g) fail: `test/shell.test.ts:21, 56, 70`, `policy.test.ts:132, 287, 439`, `unrouted.test.ts:22–64` (each gets an extra first `session` line); seen red before the change.
- GREEN: the harness' default settings, and the settings those files build, set `experiments.cloudOnlyShare: 0`; the cases pass with their assertions unchanged. LF1.T5 and LF1.T9 set the share explicitly.
- Keep green: `local-default`.

#### LF1.T5 `session` line (MEAS-1) `[x] done`
- Files: `core/shell.ts`; test `lf-session-log` (new).
- RED: legacy local-mode harness session → one `session` line (`profile: "local-mode"`); cloud-first with share 0 → none; with the default share (0.1) → one, carrying `arms: ["E0=<level>"]` (LF2.T7; until then without `arms`).
- GREEN: write it in the `session_start` handler (inside the guarded body); `routerVersion` from the package manifest's version constant.

#### LF1.T6 Merge-line fields for reverts: builder (LOG-1) `[x] done`
- Files: `core/outcome.ts`; test `lf-merge-log` (new) "LOG-1 builder".
- RED: `mergeEvent({…, base, target, repoId})` drops the fields.
- GREEN: optional fields `base`, `target`, `repoId`, `class`, `tier`, `actualTier`, `node` (the last four filled from LF5/LF6).

#### LF1.T7 Merge-line fields for reverts: the gate fills them (LOG-1) `[x] done`
- Files: `core/local/merge.ts`, `core/local/gitcmd.ts` (a `rootCommit` port if the port set lacks one); test `lf-merge-log` "LOG-1 git".
- RED: a real-git merge (`git-repo.ts`, `merge-rig.ts`) → the line's `repoId` = first 12 hex of `git rev-list --max-parents=0 HEAD` (sorted, first), `base` = the target tip before, `target` = the branch merged into.
- GREEN: compute at step 9 (`advanceMain`); `repoId` cached per repository.

#### LF1.T8 The deterministic draw (RND-2) `[x] done`
- Files: `core/strategy/draw.ts` (new); test `lf-arms` (new) "RND-2".
- RED: import fails; then: equal draws for equal inputs (property, 1 000 random triples), `pick` frequencies over 20 000 units within ±2 % of weights (1:1, 1:1:1, 9:1).
- GREEN: S32 `draw`, `pick`.

#### LF1.T9 E0 cloud-only arm (MEAS-2) `[x] done, but one RED case moved to LF3.T5 (the `/profile` switch; `/profile` does not exist before LF3); the review fixes are LF1.T9a`
- Files: `core/policy.ts`, `core/shell.ts`; test `lf-e0` (new).
- RED: cloud-first session with share 1 → no spawn placed on a `route: "local"` member (property over random cards from `rand.ts`), `session.localMembers = "off"`; share 0 → no draw, routing = today; a `/profile local-first` switch keeps a cloud-only draw (no local member in that session, MEAS-2; moved to LF3.T5); `router-golden` green with the default share (E0 lives in the session, never in `planSpawn`'s defaults).
- GREEN: at `session_start`, `E0 = pick([as-used, cloud-only], [1-s, s], draw(seed, "E0", sessionId))`; the policy filters `route === "local"` members when `cloud-only`.
- Keep green: `router-golden` (NR-1).

#### LF1.T9a E0's eligibility, forces and refusals; review minors (LF1 review M1–M3, D93) `[x] done`
- Files: `core/shell.ts`, `core/policy.ts`, `core/table.ts`, `core/settings.ts`, `core/outcome.ts`; tests `lf-e0`, `lf-session-log`, `lf-settings`, `lf-default`, `lf-arms`, `lf-outcome`; `checks/pi-hooks`; the docs of LF1.T10.
- RED: a force onto a local member in a cloud-only session runs, its line says `forced` and the member (a pin); `routing: false`, no actor API, a table with no enabled cloud member, a child session and an empty session id draw nothing and write no `localMembers`; an explicit local model and a level only a local member reaches are refused naming "cloud-only session (E0): local members are off"; `experiments: null` (and a non-string `seed`, a non-object `factors`) is a settings problem, not a throw; NR-2 at the real share 0.1 (`[session, …v1 lines with v: 2]`); RND-2 known answers; LOG-4 as subsets over the lines the router writes.
- GREEN: the eligibility in `session_start`; `localMembers?` on `sessionEvent`; the refusal causes in `createPolicy`; the settings checks; the pi-hooks threshold (200 ms against a 300 ms hold).
- Docs: spec MEAS-1, MEAS-2, §2.4, §2.8; `docs/outcome-log.md` (`localMembers`, the forced exclusion, the dedup of session lines, `ENUMS_V2`'s scope, the v2 consumer break); `docs/task-router.md` (E0, the failure table).

#### LF1.T10 Docs: outcome log v2 `[x] done`
- Files: `docs/outcome-log.md`, `docs/task-router.md`.
- RED: N/A (docs); KG-S.
- GREEN: the v2 section (bump reason, `arm` retired, `session`, the merge fields), the `experiments` keys; dated notes per the versioning rule.

### LF2 — The randomizer framework (design §6, §8)

#### LF2.T1 Factor registry (RND-1) `[x] done`
- Files: `core/strategy/arms.ts` (new); test `lf-arms` "RND-1".
- RED: `FACTORS` deep-equals spec §2.8 (literal table: ids, units, levels, `from`; all `enabled: false`, D63).
- GREEN: S32 `Factor`, `FactorId` union, `FACTORS`.

#### LF2.T2 Assignment and the disabled default (RND-4) `[x] done`
- Files: `core/strategy/arms.ts`; test `lf-arms` "RND-4".
- RED: `assign(snap, "E2", u)` with E2 disabled → `"standard"` for all units; enabled with weights [0,1,0] → `"small"`.
- GREEN: `assign` per S32; weights from the snapshot, else the factor's.

#### LF2.T3 Independent factors (RND-3) `[x] done`
- Files: `core/strategy/arms.ts`; test `lf-arms` "RND-3".
- RED: written first against a plant (§11: `id` dropped from the hash) and seen failing; then the plant is removed.
- GREEN: none beyond T2 (the test guards the hash input); CLEAN: the plant gone.

#### LF2.T4 Factor settings (spec §2.1) `[x] done`
- Files: `core/settings.ts`, `core/types.ts`; test `lf-settings` "factor keys".
- RED: `experiments.factors.E2 = {enabled: true, weights: [1, 1, 1]}` parsed; an unknown id, a wrong weight count, a negative weight → one problem each; with an injected router version `0.3.0`, `E2.enabled` → the problem `experiments.factors.E2 is available from 0.4.0` and E2 stays disabled (spec §2.8; the version is a parameter, so the case survives releases).
- GREEN: validate against `FACTORS` (count = levels; `from` ≤ the router's version by a numeric triple compare).

#### LF2.T5 Arms snapshot entry (RND-5) `[x] done`
- Files: `core/armstore.ts` (new), `core/shell.ts`; test `lf-arms-shell` (new) "RND-5".
- RED: settings change between two `session_start`s of one session (`fake-pi` branch with the entry) → the draws equal the first snapshot's (property over 50 sessions); the same for a changed code default (the deps inject a `FACTORS` copy with E2 enabled) — the snapshot holds the effective set.
- GREEN: `createArmStore(append, factors = FACTORS)`: at `session_start` restore `task-router/arms` or write one holding, for every factor id, the effective `{enabled, weights}` (code default merged with settings) plus `seed` and `cloudOnlyShare`; `armsFor(unitKind, unit)`.

#### LF2.T6 Arms on lines (RND-6) `[x] done`
- Files: `core/log.ts`, `core/shell.ts`; test `lf-arms-shell` "RND-6".
- RED: with E2 enabled and the log's `armed()` port stubbed `true` (the profile store arrives in LF3; legacy local-mode sessions stay unarmed, NR-7), every line carries `arms` containing `"E2=…"`, sorted; `armed()` false → no `arms` key except on the `session` line (E0, NR-2).
- GREEN: S33; the shell wires `armed = () => false` until LF3.T3 replaces it.

#### LF2.T7 E0 through the registry `[x] done`
- Files: `core/shell.ts`; test `lf-e0` "E0 via registry".
- RED: E0's level from `assign(snap, "E0", sid)` equals LF1.T9's draw for 1 000 session ids; `arms` holds `E0=…` while share > 0 in an eligible session (D93).
- GREEN: replace the inline pick by `assign` (E0's weights = `[1-s, s]`).

#### LF2.T8 Docs `[x] done`
- Files: `docs/task-router.md`, `docs/outcome-log.md` (`arms`).
- GREEN: the randomizer (D61–D63), the snapshot, factor settings, E0's default share and how to set it to 0. Then PE-1 and release R1 (§15.3).

### LF3 — Seams and profiles (design §5.1, §5.9; gaps 1–3)

#### LF3.T1 The `Strategy` seam (NR-6) `[x] done`
- Files: `core/strategy/types.ts`, `core/strategy/local-first.ts` (new); test `lf-seams` (new).
- RED: the scan: `local-first.ts` exports `localFirst(settings): Strategy`; no file outside `core/strategy/` imports a strategy file other than `types.ts`, `local-first.ts`, `arms.ts` (the last for `FACTORS`/`assign` in `armstore.ts`); no file in `core/strategy/` imports outside it except `node:crypto` and `../types.ts`.
- GREEN: S31; `localFirst` returns stubs that throw `not yet` for parts later tasks fill (each part's task replaces its stub).

#### LF3.T2 Profile setting (PRO-1) `[x] done`
- Files: `core/types.ts`, `core/settings.ts`; test `lf-settings` "PRO-1".
- RED: `profile` parsed; invalid → problem + `cloud-first`; an object (a card-kind profile in the wrong key) → the problem `profile takes cloud-first | local-first; card-kind profiles go under profiles.<kind>`; `{profile: "cloud-first", mode: "local"}` → `cloud-first`; `{mode: "local"}` → legacy local mode, unchanged; PRO-9 a: `profile: "local-first"` without `localFirst.experimental: true` → the problem `profile local-first is experimental before 0.5.0; set localFirst.experimental` and `cloud-first`.
- GREEN: `profile?: RoutingProfile` (`core/types.ts`; the card-kind `Profile` keeps its name and shape); `localFirst` defaults (§2.1) as one nested object, `experimental: false`.

#### LF3.T2a Card kinds in local-first: `profiles.<kind>.localFirst` (PRO-10, M6) `[x] done`
- Files: `core/types.ts`, `core/settings.ts`; test `lf-settings` "PRO-10".
- Keep green: `brief`, `card`, `policy`, `prompt`, `requirement`, `route`, `settings`, `table`, `top` (every reader of `Profile`/`profiles`, unmodified).
- RED: `profiles.scout.localFirst = {placement: "cloud"}` parsed; `{placement: "x"}` → one problem; `BUILTIN_PROFILES.<kind>.localFirst` per S34b; property: for every built-in kind and random overrides without `localFirst`, `profileFor(kind, s)` minus `localFirst` deep-equals the value before this task (a snapshot taken in the RED commit).
- GREEN: `Profile.localFirst?: { placement: "local" | "cloud" }` (optional, so every existing literal type-checks); built-in values per S34b; validation accepts the field (`mapLegacyProfiles` passes it through). Migration: none; existing `profiles.<kind>` entries keep their meaning, the field is read only in a local-first session (LF4.T12).

#### LF3.T3 Profile store (PRO-3) `[x] done`
- Files: `core/profile.ts` (extended: new exports beside `profileFor`, `skillBlocks`, `skillNames` and the re-exported `BUILTIN_PROFILES`, which stay unchanged), `core/shell.ts` (the log's `armed()` port from LF2.T6 = `current() === "local-first"`); test `lf-profile` (new) "PRO-3".
- Keep green: the `Profile` readers listed under LF3.T2a.
- RED: property over random entry sequences: restored = the last entry's profile; none → settings.
- GREEN: S34 `createRoutingProfile`, `PROFILE_TYPE = "task-router/profile"`.

#### LF3.T4 `profile` builder (LOG-2) `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` "profile".
- RED: `profileEvent` missing (import fails); then its fields ≠ spec §2.4 and `text-free` over it.
- GREEN: `profileEvent({from, to, by})`; `EVENTS_V2` += `profile`; `ENUMS_V2["profile.by"]`.

#### LF3.T5 `/profile` (PRO-2) `[x] done`
- Files: `core/profile.ts`, `core/shell.ts`; test `lf-profile` "PRO-2".
- RED: `fake-pi` command call `local-first` (with `localFirst.experimental`) → one entry `by: "command"`, one `profile` line, status `local-first`; without it → the PRO-9 notice, no entry; `bogus` → usage text, no entry; none → the current profile.
- GREEN: `pi.registerCommand("profile", …)` in the guarded body; the status line from `profile.current()`.
- Also (MEAS-2, deferred from LF1.T9; test `lf-e0` "MEAS-2 profile switch"): RED: a session that drew `cloud-only` at its `session_start`, then `/profile local-first` (with `localFirst.experimental`) and a spawn → no spawn placed on a `route: "local"` member, no new draw and no second `session` line from the switch; a session drawn `as-used` stays as-used the same way. GREEN: the draw stays in the shell for the session; only `session_start` redraws.

#### LF3.T6 The local start model (PRO-4, PRO-5) `[x] done`
- Files: `core/profile.ts`, `core/shell.ts`; test `lf-start-model` (new).
- RED: three cases (no choice → `setModel(startMember's model)` and `setThinkingLevel("xhigh")` (LOC-2 main); a model flag → neither; a resumed session with a model → neither); PRO-5 property: random event sequences → ≤ 1 `setModel`, only inside `session_start`. The design's "`/model` before the start hook" is not observable (X43): no case.
- GREEN: `startModel(ctx, settings)`; the model via `ctx.modelRegistry.find` (as `forceinstall.ts:22–29`); not found → one notice, pi-setup's default stays; the thinking level is set only together with the start model.

#### LF3.T7 Per-session section and tools (PRO-7) `[x] done`
- Files: `core/shell.ts`, `core/local/install.ts`; test `lf-profile` "PRO-7".
- RED: cloud-first default → `/profile local-first` registers the local tools once and activates them; back to cloud-first → `setActiveTools` without them, section = `cardSection`; legacy local mode unchanged (`local-shell` green).
- GREEN: `ensureLocalTools()`; `before_agent_start` chooses the section by `profile.current()`; the hooks of `installLocal` gate on the session's profile (`"local-first"` or `"local-mode"`).
- Note: a third file (`core/local/mode.ts`) only if `componentOn` needs the profile; say so in the commit.

#### LF3.T8 Coordinator section (PRO-8) `[x] done`
- Files: `core/prompt.ts`; test `lf-prompt` (new) "PRO-8".
- RED: `coordinatorSection(b)` equals S41 with the values filled (the pinned text is the criterion).
- GREEN: S41; `before_agent_start` uses it for local-first (one line in `shell.ts`, allowed as the third file).

#### LF3.T9 Module option `profile` (HM-1 a) `[x] done`
- Files: `modules/task-router.nix`, `checks/module-eval/cases/task-router-profile.nix` (new).
- RED: the case sets `programs.piTaskRouter.profile = "local-first"` (and `settings.localFirst.experimental = true`, PRO-9) and expects `settings.profile = "local-first"` in the rendered settings → fails (no option).
- GREEN: `profile = lib.mkOption { type = lib.types.enum ["cloud-first" "local-first"]; default = "cloud-first"; }`; `settings.profile = lib.mkDefault cfg.profile` only when not the default (the default render unchanged: KG-M `readme`, `task-router`).

#### LF3.T10 Docs `[x] done`
- Files: `docs/task-router.md`, `README.md` (the routing profile vs the card-kind `profiles`, `profiles.<kind>.localFirst`, `/profile`, the module option, `localFirst.experimental` until R3).

### LF4 — Packages, nodes and the tree (design §5.2; gaps 4, 5, 18)

#### LF4.T1 Tree model and replay (TREE-3 a) `[x] done`
- Files: `core/local/tree.ts` (new); test `lf-tree` (new) "TREE-3 replay".
- RED: property: for random op sequences, `replay(ops)` = folding `apply`; an op on an unknown node leaves the tree unchanged with one problem.
- GREEN: S35 types, `apply`, `replay`.

#### LF4.T2 Caps (TREE-2) `[x] done`
- Files: `core/local/tree.ts`, `core/strategy/local-first.ts` (`treeCaps` from settings; E6/E15 later); test `lf-tree` "TREE-2".
- RED: depth 3 node split → reason names `maxDepth 3`; 6 children → reason names `maxChildren 5`; depth 2 with 5 → ok.
- GREEN: `canSplit` per S35.

#### LF4.T3 Tree entries (TREE-3 b) `[x] done`
- Files: `core/local/treestore.ts` (new), `core/shell.ts` (restore at `session_start`); test `lf-tree` "TREE-3 resume".
- RED: ops written through the store, a fold (entries kept, messages dropped) and a resume → the restored tree deep-equals the live one.
- GREEN: S36; `TREE_TYPE = "task-router/tree"` exported (log-contract may import it).

#### LF4.T4 Split validation (TREE-4 rules) `[x] done`
- Files: `core/local/split.ts` (new); test `lf-split` (new).
- RED: one case per S37 rule → exactly that reason; a valid plan → `[]`; the canonical rendering is byte-stable (sorted keys, 2 spaces, trailing newline).
- GREEN: `validateSplit`, `renderSplit`, `SplitPlan`/`SplitChild` types.

#### LF4.T5 Split commit (TREE-4 commit) `[x] done`
- Files: `core/local/split.ts`, `core/local/gitcmd.ts` (if a port is missing); test `lf-split-git` (new).
- RED: real git: worktree with an unrelated staged file → after `commitSplit`, HEAD's tree has `<plans.dir>/split/<node>.json` = the rendering, the unrelated file is still staged and uncommitted; a failing `pre-commit` hook → refusal with its output.
- GREEN: D66.

#### LF4.T6 `node` and `split` builders (TREE-11) `[x] done`
- Files: `core/outcome.ts`; test `lf-tree-log` (new) "builders".
- RED: `nodeEvent`/`splitEvent` missing (import fails); then each field set ≠ spec §2.4 and `text-free` over both.
- GREEN: `nodeEvent`, `splitEvent` per spec §2.4; `EVENTS_V2` += both; `ENUMS_V2` += `node.kind`, `node.outcome`, `split.reason`.
- decision (lf56-fix, review m10): `nodeLine(n, tier)` takes the session's drawn tier (`sessionTier(arms)`, as `crossing` and
  `merge` carry it); `inert` for an inert estimate. Test `lf-tree-log` "TREE-11 a node line's tier is the session's drawn tier".

#### LF4.T7 `start_branch` with a parent (TREE-1) `[x] done`
- Files: `core/local/worktree.ts`, `core/local/branchtool.ts`; test `lf-tree-git` (new).
- RED: real git: `start_branch({goal, estimate: {kind: "plan", lines: 0}})` → a level-0 node off the main tip; `start_branch({parent: root, …})` → its branch's base = the root's tip (not the main tip); `add` op and a `node` line written.
- GREEN: `startBranch(d, input, cwd, base?)`; the schema gains `parent`, `child`, `estimate` (spec §2.3), validated in local-first only (legacy schema unchanged: `local-schema` green).

#### LF4.T8 Start a child of a split (TREE-5) `[x] done`
- Files: `core/local/branchtool.ts`, `core/local/tree.ts`; test `lf-start-child` (new).
- RED: `{parent, child: slug}` takes goal/files/estimate/check from the split; parent not `split` / unknown slug / started slug → one refusal each.
- GREEN: lookup + `started` bookkeeping (tree op `add` with `parent`).

#### LF4.T9 The `split` tool (TREE-4, TREE-12 a) `[x] done`
- Files: `core/local/splittool.ts` (new), `core/local/install.ts`; test `lf-top-plan` (new) "TREE-12 local".
- RED: the main's `split({node: root, …})` validates, commits on the root's branch (not the main branch), writes op `split`, one `split` line (`reason: "choice"`), node state `split`.
- GREEN: tool registration in the local-first tool set (S34a).

#### LF4.T10 Nodes keep their profile (PRO-6) `[x] done`
- Files: `core/local/tree.ts`, `core/local/install.ts`; test `lf-profile` "PRO-6".
- RED: switch to cloud-first while a node is `active` → its `request_merge` still runs the local-first gate; a new `start_branch` after the switch is not offered (tools inactive).
- GREEN: `node.profile` stamped at `add`; mechanism reads it for that node's merges.

#### LF4.T11a The merge target (TREE-7 a) `[x] done`
- Files: `core/local/merge.ts`, `core/local/tree.ts`; test `lf-merge-target` (new) "TREE-7 target".
- RED: fake git: a child node's `request_merge` resolves `target` = the parent node's branch and tip; the root → the main branch; a nodeless (legacy) branch → the main branch, its facts unchanged (`local-merge-*` green).
- GREEN: `targetOf(node) = tree.parentBranch(node) ?? mainBranch`; `Facts` gains `target: {name, sha}` beside `main` (filled = `main` for nodeless branches).

#### LF4.T11b `behind` and size against the target (TREE-7 b) `[x] done`
- Files: `core/local/merge.ts`; test `lf-merge-target` "TREE-7 base".
- RED: real git: root cut from main; main gains a commit; a child cut from the root; the child's `request_merge` → not refused `behind` (today `merge.ts:324` tests `isAncestor(main.sha, commit)`), and the line's `nLines` = numstat(root tip, child tip), not numstat(main, child) (`:335`).
- GREEN: `:324` and `:335` take `target.sha`.

#### LF4.T11c Red run and review diff against the target (TREE-7 c) `[x] done`
- Files: `core/local/merge.ts`; test `lf-merge-target` "TREE-7 red-run base".
- RED: real git, the same shape as T11b: the red run's recorded base (fake runner) = the root tip (`:385`); the review input's diff = `target..commit` (`:395`), the review ticket's `base` (`:403`) and the `branches.put` record's `base` (`:412`) = the target tip.
- GREEN: all four (`:385`, `:395`, `:403`, `:412`) take `target.sha`.

#### LF4.T11d Advance the parent in its worktree, never push (TREE-7 d, D65) `[x] done`
- Files: `core/local/merge.ts`, `core/local/gitcmd.ts` (an `ffIn(worktree, commit)` port if missing); test `lf-merge-target` "TREE-7 no push".
- RED: real git with a fake remote and `mergeGate.push = true`: a node→parent merge fast-forwards the parent branch by `git -C <parent worktree> merge --ff-only` (its worktree stays in sync), and the remote records no push; a dirty parent worktree → refused `dirty`; the root→main merge pushes once, as today (`:233–253`).
- GREEN: advance branches on `target` being a main branch: main → today's step 9; else `ffIn(parent worktree)`, no push.

#### LF4.T11e The main-ref record only for main (TREE-7 e) `[x] done`
- Files: `core/local/merge.ts`; test `lf-merge-target` "TREE-7 main-ref".
- RED: a node→parent merge writes no `task-router/main-ref` entry; the root→main merge writes one (`:443`).
- GREEN: the entry under the main-target branch of T11d.

#### LF4.T11f The guard protects open parents (TREE-7 f) `[x] done`
- Files: `core/local/worktree.ts` (`writeGuard`); test `lf-merge-target` "TREE-7 guard".
- RED: a `git commit` in the parent's worktree by the main while the parent has open children → blocked; after the last child merged → allowed.
- GREEN: the guard's protected set = main branches ∪ branches of nodes with `started` − `merged` ≠ ∅.

#### LF4.T12 Package child placement (TREE-6) `[x] done`
- Files: `core/local/package.ts` (new), `core/policy.ts`; test `lf-placement` (new) "TREE-6".
- RED: a spawn card with `package: "<node>"` in a local-first session → `PolicyResult` with the local member, `cwd` = the node's worktree, `briefAppend` = the package contract, `meta.node`; a `t2` card with `package` → the cloud route and a `contact` of shape `open` (counted in LF8); PRO-10 b: a card without `package` whose kind's `localFirst.placement` is `local` → the start member, `meta.ungated = true` (a CON-8 (ii) unit); `cloud` → today's planning.
- GREEN: `placePackage(card, tree, strategy, arms)`; the card field `package` (validated: an `active` node); `placeByKind(card, profile)`.

#### LF4.T12a Package scope at the gate (TREE-14) `[x] done`
- Files: `core/local/merge.ts` (the scope refusal, `:344–350`, today for plan-bound branches only), `core/local/tree.ts` (`contractOf(node)`); test `lf-merge-target` "TREE-14".
- RED: a package node whose diff touches a path outside its split child's `files` → refused `scope` naming the path; a path matching `forbidden` → refused `scope`; inside → not refused; the router-owned `<plans.dir>/split/**` is never a scope violation.
- GREEN: package nodes are plan-bound: the scope check reads `contractOf(node)` as it reads a plan task's files today. `boundOf(…, main.sha, …)` (`:329`) is not consulted for package nodes, so `main.sha` there does not matter.

#### LF4.T12b A package child cannot push or reach a remote (R26) `[x] done`
- Files: `core/local/package.ts`; test `lf-placement` "R26".
- RED: a package child's `bash` call `git push …` or `git remote …` is refused by the spawn policy's `toolGuard` (`core/toolguard.ts`) with a reason naming the command; `git status`, `git add`, `git commit` in its worktree are allowed.
- GREEN: the package child's guard composes a pure `refusesRemote(cmd)` rule (`core/local/package.ts`); no rule exists today (`childguards.ts`, `toolguard.ts`, `worktree.ts`).

#### LF4.T13 `submit_split` and do-or-split (TREE-13) `[x] done`
- Files: `core/local/package.ts`; test `lf-placement` "TREE-13".
- RED: depth < cap → `childTools` has `submit_split` and the brief states the rule; at the cap → neither; calling it → validate, commit, op `split`, `terminate: true`, one message to the main naming the node.
- GREEN: the child tool's `execute` calls `validateSplit`/`commitSplit`.

#### LF4.T14 Docs `[x] done`
- Files: `docs/task-router.md` (nodes, the tree, split plans, the tools).

### LF5 — Size tiers and hints (design §5.3; gaps 6, 7)

#### LF5.T1 Tiers (SIZE-1) `[x] done`
- Files: `core/strategy/tiers.ts` (new), `core/strategy/local-first.ts`; test `lf-tiers` (new) "SIZE-1".
- RED: the table; property: `tierBudget(t, "elevated") ≤ 150` ∀t; `tierOfLines` monotone; inert = `Infinity`.
- GREEN: constants from settings (`localFirst.tiers`).

#### LF5.T2 Session tier (SIZE-3) `[x] done`
- Files: `core/strategy/local-first.ts`; test `lf-tiers` "SIZE-3".
- RED: arms `{E2: "large"}` → `large`; E2 absent → `standard`; property: ∀ levels of E2, `sessionTier(arms) =
  arms.E2 ?? "standard"`, never `inert`.
- GREEN: `sessionTier(arms: Arms): Tier` in the composition; no settings read.

#### LF5.T3 Changed lines during the work (SIZE-2) `[x] done`
- Files: `core/local/size.ts` (new), `core/local/gitcmd.ts` (port `diffNumstatWorktree`, `untrackedLines` if missing); test `lf-tiers-git` (new).
- RED: real git: 10 added committed + 5 modified uncommitted + an untracked 7-line file + an ignored file → 22 (+ deleted counted); the gate's `sizeOf` unchanged (`local-merge-*` green).
- GREEN: `workSize(git, wt, base)`.
- decision (lf56): no `gitcmd.ts` port: `Git.diffStat` (`core/local/git.ts`, D42) already is the worktree numstat plus the
  untracked lines; `workSize` sums it.

#### LF5.T3a Split files excluded from size (SIZE-2, D85) `[x] done`
- Files: `core/local/size.ts`; test `lf-tiers-git` "split files".
- RED: real git: a node commits a 120-line `<plans.dir>/split/<node>.json` and 10 code lines → `workSize` = 10;
  the same file under another path counts.
- GREEN: a `:(exclude)<plans.dir>/split/**` pathspec in both numstat calls and the untracked walk.
- decision (lf56): the numstat is filtered by `isSplitFile` (`core/local/split.ts`, D85's one definition) instead of a
  pathspec: the same lines, and no second spelling of the rule (`withoutSplits`, `core/local/size.ts`; the gate reuses it).
- review lf56 M1 (fixed): the local-first gate's size (`actualTier`, `overCap`, `merge.nLines`/`nFiles`) is
  `sizeOf(withoutSplits(st, plans.dir))` (`core/local/merge.ts`); test `lf-reviewer-gate` "SIZE-2 the gate's size drops the split files".

#### LF5.T4 Start refusal (SIZE-4) `[x] done`
- Files: `core/local/branchtool.ts`; test `lf-start-refusal` (new).
- RED: `estimate.lines = budget + 1` → refusal text names the budget, `maxChildren` and `split` (prefix assertions); `kind: "inert"` and `kind: "plan"` → not refused; property: no other tool result in the harness run contains the refusal prefix.
- GREEN: compare with `strategy.tierBudget(sessionTier, "standard")`.
- decision (lf56): `NodeDeps` gains `strategy` (the shell's composition) and `arms()` (the session's arms map); the refusal
  also applies to a split's package whose recorded estimate is above the budget (a third production file: `core/shell.ts` wires them).
- review lf56 M2 (fixed, owner: refuse at the split, keep the child refusal): `validateSplit(plan, node, caps, budget)` refuses a
  `code` child whose estimate is above `tierBudget(sessionTier, "standard")`, naming the child and the budget
  (`children[i].estimate: <slug>: …`); `splitNow` passes the session tier's budget. The child-start refusal stays as a backstop
  (a split recorded otherwise). Test `lf-split` "SIZE-4 split children above the budget".

#### LF5.T5 `crossing` builder (SIZE-6 a) `[x] done`
- Files: `core/outcome.ts`; test `lf-size-hints` (new) "builder".
- RED: `crossingEvent({...})` → a line with every spec §2.4 `crossing` field, `event ∈ EVENTS_V2`, every
  enumerated field's value ∈ its `ENUMS_V2` list (`stage`, `kind`, `tier`, `class`), no prompt text (`text-free`);
  fails first: no builder, `crossing ∉ EVENTS_V2`.
- GREEN: the builder; `EVENTS_V2` += `crossing`; `ENUMS_V2.crossing` = its enums.
- decision (lf56): `kind` is the work kind = the node's estimate kind `code | plan | inert` (design §5.3 "the work kind"; SIZE-10's
  `kind plan`), not the node kind; `estimate` its lines; `tier` ∈ S31 `Tier`; `class` ∈ `RiskClass`. Consumer-visible (PE-2):
  `crossing.stage` [80, 100], `crossing.kind`, `crossing.tier`, `crossing.class`.
- decision (lf56-fix, review m5): `kind: plan` has one meaning, a split above `planLines` (SIZE-10): a `plan` estimate gets no
  work stages (LF5.T6). `crossing`, `node` and `split` carry the optional `sessionId` (the main session's, as on the gate's lines,
  owner's decision PA Q1); a package child's crossing carries the main's id, whose router measures it.

#### LF5.T6 Main hints 80 %/100 % (SIZE-5 main, SIZE-6) `[x] done`
- Files: `core/local/sizehints.ts` (new), `core/local/install.ts`; test `lf-size-hints` "SIZE-5 main", "SIZE-6".
- RED: the main's active node grows 0 → 130 → 160 lines (budget 150) → one 80 % hint, one 100 % hint (S48 texts), two `crossing` lines with every field; the guard never blocks; legacy local mode keeps its one-stage monitor (`local-over-size` green).
- GREEN: `createSizeStages(budget)` → `observe(lines) → (80|100)[]`, once per stage per node.
- decision (lf56): a stage is reached at `lines ≥ stage % × budget`; `observe(lines, budget)` takes the budget per observation
  (`tierBudget(sessionTier, class)`: a class that turns elevated caps it); the class is the settings policy's of the worktree's files
  with `inertChecked: false` (never inert during the work; the gate classifies again at merge); an `inert` estimate has no stages
  (lf56-fix, review m5: nor a `plan` estimate);
  `sinceStartMs` counts from the node's first measurement. The main's hint is a `<router-hint size="80|100">` block on the next
  tool result (`sizeBlock`), not a trip: no `hint` line. Both stages fire at once when a write jumps over both.

#### LF5.T7 Package children's hints (SIZE-5 child) `[x] done`
- Files: `core/local/sizehints.ts`, `core/local/childtrips.ts`; test `lf-size-hints` "SIZE-5 child".
- RED: `fake-api` `turn` events of a package child + a `workSize` fake rising past 80 % and 100 % → two `api.send` hints, two `crossing` lines, no kill/pause.
- GREEN: D68.
- decision (lf56): the shell routes a `turn` of a child whose card has `package` to `installLocal`'s `packageTurn(child, node)`
  (`createChildSizes`, `core/local/sizehints.ts`: one read at a time per child, the same per-node stages as the main's, so a
  respawned package child gets no stage twice); the hint is `sizeBlock` sent with `api.send(child, text, "router")`; `turn` is the
  child's turns, `call` the calls its tripwire guard saw (`childTrips.calls`, 0 without the guard). Only while `hints` is on.

#### LF5.T8 Plan budgets (SIZE-10) `[x] done`
- Files: `core/local/split.ts`; test `lf-split` "SIZE-10".
- RED: a split rendering to 151 lines (`planLines` 150) → accepted + one `crossing` (kind `plan`); 6 children → refused (TREE-2's reason).
- decision (lf56): the crossing is logged by `splitNow` (`core/local/splittool.ts`, port `SplitDeps.crossing`; `split.ts` unchanged):
  stage 100, `lines` = the rendered lines, `budget` = `planLines`, kind `plan`, class `standard` (a split file never counts toward
  the class, D85), turn and call the main's (also for a child's `submit_split`); at exactly `planLines` none. The m7 check below
  is task R3A.T2.
- Review LF4 m7 (decided (owner, 2026-11-27): yes; implemented by R3A.T2, test `lf-split` "TREE-15"): a package node's split
  (`submit_split`) was not checked against the node's own contract, so a child whose `files` leave the contract's, or that drops
  its `forbidden`, was accepted and its work refused only at the node's merge (TREE-14). Now a split of `auth.form` (files
  `src/form/**`, forbidden `src/db/**`) with a child `src/other.ts` is refused naming the path, and the children inherit
  `forbidden`.

#### LF5.T9 No size refusal at the gate (SIZE-8 a) `[x] done`
- Files: `core/local/merge.ts`; test `lf-overcap` (new) "no size refusal".
- RED: property over sizes 0–5 000 lines and 1–40 files: a local-first `request_merge` never returns `reason: "size"`; legacy local mode still refuses (`local-merge-refuse` green).
- GREEN: skip `oversize` (`merge.ts:42`, `:341`) when the node's profile is local-first.
- decision (lf56): "local-first" at the gate = the merged branch is a node whose `profile` is `local-first` (`lf` in `pipeline`); a
  nodeless branch keeps the legacy gate. The property runs 11 sizes (5 edges, 6 seeded) on a real repository; `test/node-rig.ts`
  holds the node rig (moved from `lf-merge-target`).

#### LF5.T10 Over-cap review input (SIZE-8 b) `[x] done`
- Files: `core/local/overcap.ts` (new), `core/local/merge.ts`; test `lf-overcap` "SIZE-8".
- RED: a 900-line diff → review input = numstat + check output + hunks of the riskiest files (riskGlobs first, then by changed lines) with total ≤ `overCapBytes`; `review.overCap = true`; never the fail-closed `diffBudget` refusal (`merge.ts:117`) in local-first.
- GREEN: `overCapInput(stat, hunks, checkOut, bytes, risk)`.
- decision (lf56): over-cap = the actual tier `over` (`strategy.tierOfLines` of the gate's lines) or, in local-first, a diff the
  review's line budget would cut (a `large` diff of scattered hunks); the whole diff is then read and split per file (`fileHunks`).
  Whole file parts in risk order while they fit (a part that does not fit is skipped, smaller ones may follow); the riskiest part
  alone above the budget is shown cut, marked `… cut: the rest of <path> is not shown`; the input (goal, summary, red run, risky
  paths, invariants, then numstat, checks, hunks) is cut to `overCapBytes` in all. `RunArgs.overCap` → the review line's `overCap`
  (KEYS += `overCap`; LF6.T7 adds the other review fields).
- decision (lf56-fix, review m7; supersedes the cut-diff half above): over-cap ⇔ the actual tier `over`. Local-first budgets
  the review's diff from the numstat (`diffBudget({maxDiffLines: linesOf(st), maxDiffFiles: st.length})`, the split files
  included), never from `mergeGate.maxDiffLines`, so a `large` diff of scattered hunks is reviewed whole; a cut diff still turns
  over-cap as a backstop. Test `lf-overcap` "SIZE-8 never the diff budget's refusal".

#### LF5.T11 Budgets at the start (SIZE-9) `[x] done`
- Files: `core/prompt.ts`, `core/local/package.ts`; test `lf-prompt` "SIZE-9".
- RED: the section and a package brief contain the session tier's budget and the plan budgets (prefix/line assertions on the rendered lines).
- GREEN: one line `Budgets: package ≤ <b> changed lines; split ≤ <planLines> lines, ≤ <maxChildren> children.`
  rendered by `budgetLine(tier, s)` (`core/strategy/brief.ts`), used by both.
- decision (lf56): `budgetLine(tier, strategy, arms)` (the package budget `tierBudget(tier, "standard")`, the caps `treeCaps(arms)`),
  re-exported by `local-first.ts` (NR-6: the mechanism imports no other strategy file; `Strategy` keeps its parts). S41 stays as
  pinned; the section is S41, then the line on its own line (`coordinatorSection(b, budgets)`); the shell now takes the tier, budget
  and caps of S41 from the composition (`sessionTier(arms)`, as SIZE-3) instead of `standard` and the settings. The package brief
  has the line after `forbidden`.

#### LF5.T12 Docs `[x] done`
- Files: `docs/task-router.md` (tiers, hints, crossings, the start refusal, over-cap reviews).
- decision (lf56): `docs/outcome-log.md` gains the `crossing` row here (the event LF5 adds); the review fields follow in LF6.T14.

### LF6 — Classes and reviewers (design §5.4; gaps 8, 9, 11, 12)

#### LF6.T1 Classifier rules (CLS-1) `[x] done`
- Files: `core/strategy/classify.ts` (new), `core/strategy/local-first.ts`; test `lf-classify` (new).
- RED: one case per S38 rule; mixed changes → the highest; a thrown glob error → elevated; `why` lists every
  proxy that fired (`classBy`, D89), sorted; `componentDepth: 2` makes `packages/a/x.nix` +
  `packages/b/y.nix` multi-component, depth 1 does not.

#### LF6.T1a Split files are router-owned (CLS-1, D85) `[x] done`
- Files: `core/strategy/classify.ts`; test `lf-classify` "split files".
- RED: a change set of `<plans.dir>/split/n1.json` only → `inertLike`, not elevated by the `plans.dir` config
  rule; with one code file → the code file's class.
- GREEN: drop `<plans.dir>/split/**` from the list before the rules, by `ctx.isSplit` (the composition passes `isSplitFile(plansDir, path)`,
  `core/local/split.ts`: the one definition, a plain prefix; the classifier has none of its own; test "split files: one definition").

#### LF6.T2 Inert needs a check (CLS-3) `[x] done`
- Files: `core/strategy/classify.ts`; test `lf-classify` "CLS-3".
- RED: inert files without a configured passing `extraChecks` entry → standard.

#### LF6.T3 Inert-like (CLS-4) `[x] done`
- Files: `core/strategy/classify.ts`; test `lf-classify` "CLS-4".
- RED: tests + docs only → `inertLike`; one code file → not.

#### LF6.T4 Policy from the base (CLS-2) `[x] done`
- Files: `core/local/policyfile.ts` (new); test `lf-classify-git` (new).
- RED: real git: the branch edits `policyFile` to mark everything inert → classed elevated, by the base's policy; no file → settings; malformed → elevated.
- GREEN: `git show <base>:<policyFile>`.

#### LF6.T5 Reviewer table (REV-1, SIZE-7) `[x] done`
- Files: `core/strategy/reviewer.ts` (new), `core/strategy/local-first.ts`; test `lf-reviewer` (new).
- RED: S39 table cases; property REV-1 over random (class, actual, inertLike); SIZE-7: drawn tier small, actual 200 lines → opus.

#### LF6.T6 E3 for standard (REV-2) `[x] done`
- Files: `core/strategy/reviewer.ts`; test `lf-reviewer` "REV-2".
- RED: review arms `{E3: "sonnet"}` → sonnet; absent → opus.

#### LF6.T7 `review` and `merge` line fields `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` "review fields".
- RED: `reviewEvent` with the new fields → every spec §2.4 `review`/`merge` field; `role ∈ ROLES`,
  `fallback ∈ FALLBACKS`, `class`, `tier`, `actualTier`, `classBy` ∈ `ENUMS_V2`; fails first: no fields, no
  `FALLBACKS` export.
- GREEN: spec §2.4's `review` and `merge` fields; `ROLES` gains `spot`, `fit`, `corrective`, `integration`
  (X37d snapshot grows); exported `FALLBACKS = ["budget", "error", "local-unavailable", "transient"]` (D86;
  consumer-visible: PE-2).
- Owner's decision (PA Q1 = yes): an optional `sessionId` (the main session's id; absent when unknown) on the `review`, `merge`,
  `plan` and `gatebypass` lines, additive within v2 (`docs/outcome-log.md`, versioning rule); `installLocal` stamps it on the
  four lines it writes.
- decision (lf56): `ENUMS_V2` gains `review.class|tier|actualTier|reviewer|sample|classBy` and `merge.class|tier|actualTier|classBy`;
  `actualTier` = `small | standard | large | over` (`tierOfLines`), `tier` = the crossing tiers (`small | standard | large | inert`),
  `classBy` = the classifier's proxies plus `error` (a test reads them from `classify.ts`). `RunRole` = `Role` without the four new
  roles: `PROMPT` and `RunArgs.role` take it until a later stage adds their prompts. The `outcome-log.md` rows gain the fields now
  (◊ footnote), LF6.T14 adds the prose.
- review lf56 M3 (fixed, owner): `classBy` is a `string[]`; `ARRAY_FIELDS_V2 = ["review.classBy", "merge.classBy"]`
  (`core/outcome.ts`, append-only like `ENUMS_V2`) names the keys whose `ENUMS_V2` values apply per item; documented in
  `docs/outcome-log.md` and `AGENTS.md`; pi-economics reads it (PE-2). Test `lf-outcome` "review fields" checks every line by it.
- Gate-wiring obligations (lane (b) review of LF5.T1–T2, LF6.T1–T6; the tasks that wire `classify`, `readPolicy` and
  `reviewer` into the gate, LF6.T8–T12, honour them):
  1. `actual` for `reviewer` is `tierOfLines(n)` of the combined diff, for every class; never `"inert"` derived from the
     start estimate's `kind` (`reviewer` itself reads class `inert` as no review and a non-inert class's `"inert"` as small).
  2. `ctx = {glob: globMatch, plansDir: settings.plans.dir, isSplit: (p) => isSplitFile(settings.plans.dir, p), policyFile: settings.localFirst.policyFile, inertChecked}`;
     validate both paths as repository-relative, no `./`, no trailing `/` (else `policy-edit` and the split filter
     silently miss). `ClassifyContext` is in `core/strategy/types.ts`; the gate imports no strategy part (NR-6).
     decision (lf56-fix, review m8; D59): the settings normalise `./x`, `x/`, `x//y` (legacy accepted them) to the form git
     prints, in every profile and without a problem; only an absolute path, a `..` segment or nothing left (`""`, `.`) is
     reset to the default (test `lf-settings` "gate paths and tiers").
  3. `inertChecked` = at least one configured `mergeGate.extraChecks` entry, all passing (a failing one refuses `check`
     anyway): classify after the checks, or classify with "configured" and keep the refusal.
  4. `readPolicy` `{error}` (unresolvable base, git failure, directory/symlink at the path, malformed file) → the gate
     builds `{cls: "elevated", inertLike: false, why: ["error"]}` in one place; `classBy: ["error"]` is logged on `review`
     and `merge`; a gate test pins it for a malformed file, an unresolvable base and a git failure (CLS-2). The fallback
     policy is `settingsPolicy(settings)`; `PolicyGit` = `policyGit(run)` from the runner `createGit` is built on (`install.ts`
     keeps it), a fake in the gate's tests.
  5. Which base (owner's/orchestrator's decision): in node→parent merges (D65) the merge policy is read at the main
     branch's tip, not at the node's or the parent's: conservative, a policy change takes effect only once it is on main,
     so a policy edit committed on a parent branch outside a gate never governs its children. For a merge into main the
     base is main's tip.
  6. Settings: validate `localFirst.tiers` positive integers with small ≤ standard ≤ large (`tierOfLines` assumes it);
     `mergeGate.inertGlobs` is a string list (spec §2.1).

#### LF6.T8 The gate uses the choice (REV-1) `[x] done`
- Files: `core/local/overseer.ts`, `core/local/merge.ts`; test `lf-reviewer-gate` (new) "REV-1".
- RED: overseer rig: class standard, 200 lines → the ticket's member = `localFirst.reviewers.opus`; legacy local mode keeps `pickMember` (`local-overseer` green).
- GREEN: `pickMember` takes a `ReviewerChoice` in local-first.
- decision (lf56): `RunArgs` gains `choice` (the `ReviewerChoice`) and `line` (the review line's fields); `pickMember(s, role, b, choice)`
  maps it through `localFirst.reviewers` (`qwen` → `local`), effort = `overseer.effort` for `overseer.member`, `fallbackEffort` for
  `fallbackMember`, else the member's highest; a chosen reviewer is outside the Opus budget (CON-11), and attempt 2 keeps the chosen
  member (`fallback: error`), never a weaker one. The gate classes after the checks and the red run (obligation 3: `inertChecked` =
  ≥ 1 configured `extraChecks` entry), in `classOf` (`merge.ts`), the one fail-closed place (obligation 4): no reader, an unreadable
  policy → `{elevated, inertLike: false, why: ["error"]}`; the reader is `MergePorts.policy` (`policyGit` over install's runner,
  `LocalDeps.policyGit` a seam; the node rig reads the real repository, `lf-reviewer-gate` fakes the base and git failures). The
  review's arms are the session's (`arms()`) until a per-review draw exists. Obligations 2 and 6 are `validateLocal` rules
  (`lf-settings` "gate paths and tiers"). A `none` choice (inert) runs the legacy pick until LF6.T11.

#### LF6.T9 Advisory reviews (REV-4) `[x] done`
- Files: `core/local/merge.ts`; test `lf-reviewer-gate` "REV-4".
- RED: inert-like + haiku `revise` → merged; `review.binding = false`.
- decision (lf56): an advisory approval is recorded like a binding one (its review id on the merge, the approval key reused on
  a repeated request); a binding reviewer's revise keeps the legacy path (the test pins a small code change → Sonnet `revise`).
- decision (lf56-fix, review m6): the approval entry records the choice's `reviewer` and `binding`; local-first reuses it only when
  its `strength` (S39) is at least the current choice's (a legacy approval, without a reviewer, only where none is needed). Test
  `lf-reviewer-gate` "REV-4 an approval holds only for a reviewer at least as strong (review lf56 m6)".

#### LF6.T10 Elevated: Opus + orthogonal check (REV-3) `[x] done`
- Files: `core/local/merge.ts`; test `lf-reviewer-gate` "REV-3".
- RED: elevated with a red `extraChecks` entry and an Opus approve → refused `check`; both green → merged; no second LLM ticket.
- decision (lf56): the extra checks already refuse before any ticket (step 5), so the new rule is the red run's: "the orthogonal
  check (red run and `extraChecks`) passing" (REV-3) reads as both, where present, and at least one of them: an elevated change is
  refused `check` before any ticket when the red run shows the branch check vacuous (`passed` at the target) or when neither a red
  run nor a configured extra check ran. The detail names the class's proxies. Tests whose elevated changes had a vacuous `true`
  check (`lf-overcap` SIZE-8, `lf-reviewer-gate` REV-1) now give a real one. Reversible; reported to the owner.
- decision (lf56-fix): replaces the rule above (review lf56 m1, owner: design §5.4 lists the checks as alternatives): the
  orthogonal check is (≥ 1 configured `mergeGate.extraChecks` entry, all passed) OR (the red run `failed` at the target); without
  either an elevated change is refused `check` before any ticket. A red run that `passed` is no orthogonal check by itself; the
  review input keeps its "passed — the check may be vacuous" note. `lf-reviewer-gate` "REV-3": the `vac` case (vacuous branch
  check + a passing extra check) merges after one Opus review; a vacuous check without an extra check is refused.

#### LF6.T11 Inert merges (REV-10) `[x] done`
- Files: `core/local/merge.ts`; test `lf-reviewer-gate` "REV-10".
- RED: inert + passing extra check → merged without a ticket, `merge.class = "inert"`; no configured check → standard path (CLS-3).
- decision (lf56): an inert merge has no `reviewId` and records no approval (nothing was reviewed); the audit sample (§5.5) is a
  later stage's: LF8.T16 (CON-8 b; review lf56 m4, accepted).

#### LF6.T12 Cheap refusals first (REV-8) `[x] done`
- Files: `core/local/merge.ts`; test `lf-merge-target` "REV-8".
- RED: local-first: a dirty main checkout → refused `main-dirty` with zero tickets issued (overseer rig counts
  spawns); legacy local mode: unchanged order (`local-merge-*` green, NR-7).
- GREEN: in local-first only, probe main-dirty before step 8 (D59: the legacy gate is not changed).
- decision (lf56): the probe sits with the cheap refusals (after step 2 and the open-children check, before the checks), and
  covers the whole target as REV-8 says ("a dirty target or main"): a node→parent merge with a dirty parent worktree is refused
  `dirty` there too. Step 9 probes again (the checkout may change meanwhile).

#### LF6.T13 Transient errors retried (REV-9 a) `[x] done`
- Files: `core/local/overseer.ts`; test `lf-reviewer-gate` "REV-9 retry".
- RED: local-first, fake API: first attempt `error` with a 429/503/overloaded text → a second attempt after the
  backoff (fake clock), approve → merged; three transient errors → `fallback: "transient"` and the existing
  `error` outcome; the gate is not closed for a transient error on the first attempt (`overseer.ts:194`);
  legacy local mode keeps its behaviour (`local-overseer` green).
- GREEN: `isTransient(text)` + a retry loop of 3 with backoff 5 s/20 s behind the profile check.
- decision (lf56): the profile check is `RunArgs.retryTransient`, set by the gate for a local-first node; `isTransient` reads an
  `error` event's reason (429, 502, 503, 504, 529, overloaded, rate limit, too many requests, service or temporarily
  unavailable); a spawn refusal is not retried. At most two retries per run (`RETRY_MS` 5 s, 20 s) on the same member, each
  its own `review` line (`attempt` counts on, no `fallback`); once they ran out, the existing second attempt runs with
  `fallback: transient` and its failure is the existing `error` outcome. The quota-wait half of REV-9 stays with LF9.T8.
- review lf56 m3 (fixed): when the second attempt would rerun the same member (a chosen reviewer, local-first), the last retry
  ends the run: its line has `fallback: transient`, the run returns the existing `error` (three attempts, never a third retry).
  A second attempt on another member (no choice) keeps `fallback: transient`. Test `lf-reviewer-gate` "REV-9 retry".
- review lf56 nit (fixed): `attempt` = the step plus the retries so far, so a skipped step (a member without a model) keeps
  its number as before LF6.T13 (D59: legacy's fallback after a skipped first member is attempt 2). Test "REV-9 attempt numbers".
- review lf56 nit (fixed): `isTransient` also reads a dropped connection (`ECONNRESET`, `fetch failed`, `socket hang up`); an Esc
  ends a backoff at once (`pause` races the sleep with the signal). Test "REV-9 an Esc during a backoff".

#### LF6.T14 Docs `[x] done`
- Files: `docs/task-router.md` (classes, the policy file and its schema, reviewers), `docs/outcome-log.md`
  (fields, `FALLBACKS`). Then LF14 and release R2 (local-first still behind `experimental`, D81).

### LF7 — Actor API 3 (cross-repository: PS-1)

#### LF7.T1 Lock pi-setup at API 3; the router's copy (XR-1) `[x] done`
- Files: `flake.lock` (pi-setup input only), `core/api.ts`.
- Depends: XR PS-1 (published).
- RED: after `nix flake update pi-setup` (to the published PS-1 revision) `iface-subagents-task-router`/`iface-policy-task-router` fail (the copy lacks API 3).
- GREEN: copy spec §2.6's types (`RequestInfo` with `requestId`, `signal`; `hookTimeoutMs`; the `hook` event;
  `requestId` on `usage`, `afterResponse`, `tool_result`); KG-I green.
- As built: satisfied by the deps update before LF7 (`be2551b`: pi-setup locked at a073718, `spawnPolicyApi` 3, and the
  copy extended; with `6bde7d2`, nixpkgs and home-manager): the RED did not reproduce; the copy matches §2.6 and the
  request-hooks patch's `api.ts` type for type, both iface checks green. No commit of its own.

#### LF7.T2 Detection and degraded mode (XR-2) `[x] done`
- Files: `core/local/api3.ts` (new); test `lf-api3` (new); `test/fake-api.ts` gains `policyApi`, `tool_result`/`usage` emitters, calls of `beforeRequest`/`afterResponse` with a `requestId`, an `AbortController` per held call and a `hookTimeoutMs` knob. Consumer-visible: `test/harness.ts` imports it and pi-economics' `log-contract` imports the harness (X37f); additions only, existing exports unchanged; PE-3 replays it.
- RED: `policyApi` absent or `2` → local-first refused (XR-2, D88) unless `localFirst.experimental` → then one
  notice, spawns placed, no `beforeRequest` (the degraded preview); `3` → hooks returned with
  `hookTimeoutMs`; the fake aborts a held call → its promise settles, the fake proceeds with the payload
  unchanged.
- GREEN: `api3Of(api): {level: 1 | 2 | 3}` and `requireApi3(profile, s)`.
- As built: `requireApi3(profile, s, level) → {profile, notice?}`; the shell applies it at each `session_start`
  (`profile.restore`'s last step: a refusal is written nowhere) and at `/profile local-first`; the preview's notice comes
  once per process. At API 3 `requestHooks(s)`: a pass-through `beforeRequest` (LF10, LF12 fill it), `hookTimeoutMs` =
  `localQueue.hookTimeoutSec` × 1000, on local placements only (D114). The refusal without the flag is reached in the
  shell only from 0.5.0 (PRO-9 refuses first); the test parses its settings for 0.5.0. `lf-start-model`'s rig runs on
  an API-3 actor (else the preview's notice joins the notices it counts; X37 did not list it).

#### LF7.T3 Module assertion (HM-1 b) `[x] done`
- Files: `modules/task-router.nix`, `checks/module-eval/cases/task-router-local-first-needs-api-3.nix` (new).
- RED: the negative case (`settings.profile = "local-first"`, `spawnPolicyApi = 2`, no `localFirst.experimental`)
  expects exactly `["pi-task-router: profile local-first needs programs.pi.actorSubagents with
  passthru.spawnPolicyApi >= 3 (or settings.localFirst.experimental = true)"]` (spec HM-1 b) → fails (no
  assertion); a second case with `experimental = true` and API 2 evaluates without failed assertions.
- GREEN: the assertion; KG-M.

#### LF7.T4 Docs `[x] done`
- Files: `docs/task-router.md` (prerequisites), README prerequisites row (`readme-package` checks it).
- As built: `readme-package` pins the row's phrase "local-first needs the actor's request hooks (`spawnPolicyApi` 3, the
  request-hooks patch)" (seen red); the `profile` option's description and table row name API 3 too.

### R3 owner additions (2026-11-27)

Three small additions the owner decided on 2026-11-27 (open-questions answer B5 and B10, and "Other improvements" item 1);
they ride on release R3 (0.5.0). Only T2 changes routing behaviour (a refusal at the split); T1 and T3 add optional
fields, so no schema bump (§2.4), and the new keys only grow the consumer contract (LOG-4; PE-3 reads them). Factors stay OFF.
Keep green: KG-R; KG-S for the docs.

Note for E0 v2 (review M2): the spec rows MEAS-3 (the share on the `session` line) and MEAS-4 (the counterfactual on the `spawn`
line) keep their numbers here; the E0 v2 delta numbers its own rows after them. `cloudOnlyShare` is written only while `e0drawn`
is true (`core/shell.ts`, the session line: an E0 draw happened at the session start), so LF20.T5 (E0 v2) must widen that gate for
a v2 session, or its session line loses the share (and T1's test must follow). This plan's `dryPlan` plans on a clone of the
attempt map it is given and returns it (M3), so a v2 dry plan can build on it.

#### R3A.T1 `cloudOnlyShare` on the `session` line (B5; spec §2.4, MEAS-3) `[x] done`
- Files: `core/outcome.ts` (`KEYS`, `SessionInput`, `sessionEvent`), `core/shell.ts` (the session line); tests `lf-session-log` "MEAS-1" (its cloud-first expectation grows the key) and "MEAS-3" (new), `lf-default` "NR-2 the session line…" (its expected line grows the key); `docs/outcome-log.md`.
- Why: without the share on the line a change of `experiments.cloudOnlyShare` is invisible in the data (router 0.4.0 lines do not carry it).
- RED: a cloud-first session that draws E0 (share 0.1, 0.5 or 1) writes `cloudOnlyShare` equal to the snapshot's share, a number; after a resume with another share the line carries the snapshot's (the draw's), not the settings'; no key on a session outside E0 (legacy local mode, routing off, no enabled cloud member; share 0 writes no line at all); fails first: the builder writes no such key.
- GREEN: `sessionEvent` takes `cloudOnlyShare?: number` (a `KEYS` entry; a number passes `finish`); the shell passes the snapshot's share when E0 was drawn. A number, so no `ENUMS_V2` entry.

#### R3A.T2 A split stays inside the node's contract (B10, review LF4 m7; spec TREE-15) `[x] done`
- Files: `core/local/split.ts` (`validateSplit` gains the node's contract; `insideGlobs`), `core/local/splittool.ts` (the contract in, `forbidden` inherited); test `lf-split` "TREE-15"; `docs/task-router.md` (the split tool).
- RED: the split of `auth.form` (contract files `src/form/**` and `test/form.test.ts`, forbidden `src/db/**`) with a child whose `files` is `src/other.ts` → refused naming the path (`children[0].files: src/other.ts is outside the contract of auth.form (src/form/**, test/form.test.ts)`), through `submit_split` and `split` alike, nothing committed or logged; a child inside (`src/form/a.ts`, `src/form/ui/**`) → accepted and its committed `forbidden` holds `src/db/**` (its own entries after it, no duplicate); a child file inside the node's `forbidden` is refused too; a node without a contract (a root, a node started without `child`) is not checked; fails first: the split is accepted.
- GREEN: `validateSplit(plan, node, caps, budget?, contract?)`: each `files` entry of a child must lie inside `contract.files` and outside `contract.forbidden`; a plain path is matched by the contract's globs, a glob entry by two probe paths with its wildcards filled with U+0001, a character no path literal holds (a conservative heuristic, not a proof: a doubtful glob is refused, but two probes cannot show containment in a union of globs; TREE-14 at the merge stays the backstop; review L3: the filler was the letters `x`, `xy`, `x/y`, which a contract such as `src/x/**`, `src/xy/**` spells, so `src/*/**` passed it); `splitNow` passes `contractOf(tree, node)` and prepends the contract's `forbidden` to each child's before the commit.
- decision (owner, 2026-11-27): replaces the m7 note of LF5.T8.

#### R3A.T3 Counterfactual logging on the `spawn` line (item 1 of "Other improvements"; spec MEAS-4) `[x] done`
- Files: `core/policy.ts` (the as-used plan for logging, `counterfactual`; `ChildBase.cf`), `core/pipeline.ts` (`dryPlan`), `core/outcome.ts` (`KEYS`, `Counterfactual`, `spawnEvent`), `core/shell.ts` (the spawn line); tests `lf-e0` "MEAS-4 …" (new, five), `outcome` "R3A.T3", `unrouted`, `lf-default` "NR-2 …" and `local-default` "default mode: outcome keys" (a default-mode spawn line grows the three keys, and only them); `docs/outcome-log.md`, `docs/task-router.md` (E0).
- Why: a possible per-spawn E0 (v2, pending owner OK) needs to know how often a spawn is *triggered* (the as-used plan picks a local member and it is up) and how often the local server is up. The same fields in both arms let the session-level analysis keep only sessions with at least one trigger. No routing changes.
- RED: every routed `spawn` line carries `planned` (the member the as-used plan picked, before the E0 filter or any health fallback), `localUp` (the planned member's `up` as the selection reads it, `memberState`: cached health probe, no `health` URL = up, ∧ ¬blocked ∧ ¬capped; only when it is a `route: "local"` member) and `triggered` (`true` iff planned is local and up, else `false`); a down probe or a reached `dailyCap`: `localUp: false`, `triggered: false`, the spawn placed as before; the cloud-only arm writes the same three values as the as-used arm for the same card and probe; an accepted explicit model is the plan's member, a force logs the routed counterfactual; the randomized leg decides `planned` in both arms (draw 0 → sonnet, 0.99 → qwen-local); a ticket child's and an unrouted spawn line carry none; fails first: no such keys. Pin (it cannot be red before the change; its plants are): a cloud-only session over 80 cards with re-spawns routes, draws (the router's random stream, call by call) and escalates exactly as an as-used session on a table without local members does, with the local member above every cloud member, so a logging plan on the router's attempt state escalates from the wrong level.
- GREEN: `createPolicy` takes the as-used plan's pick for the line: the as-used arm's own plan; the cloud-only arm's `dryPlan` (`planSpawn` on the full table, on a private attempt state kept for the session, replaying the real plan's random draws and a hash of the task id for any further call); `counterfactual` reads the `memberState` of the picked member (the selection's cached probe, so no new probe machinery; a cloud-only session probes the local server at most once per 30 s); the three values ride on the child's entry (`cf`) to its `spawn` line.
- decision (main, 2026-11-27): `planned` comes from the plan that would route (the as-used arm) or a side-effect-free dry plan (the cloud-only arm), never a second real plan; `localUp` is `memberState.up`. Plants (§11): the logging plan on the router's `attempts`, and on the router's random stream, each seen red.
- review fix H1 (R3A review, main's decision): `triggered` = ¬forced ∧ ¬explicit `model` ∧ planned is a `route: "local"` member ∧ up ∧ a cloud plan exists (the same plan on the table without the local members succeeds: the predicate of the E0 v2 delta), computed identically in both arms; the as-used arm plans once more on the cloud-only table for it (a private attempt state, the real plan's draws replayed), as the cloud-only arm already did on the full table. RED (`lf-e0` "MEAS-4 triggered: …", three): an explicit local model and a forced spawn are not triggered (`["qwen-local", true, true]` before, in the as-used arm and in a forced spawn of both); a card only a local member reaches is not triggered; over a card sequence on a table where the cloud members reach less, a spawn triggered as used is never one the cloud-only arm refuses, and a placed one has the same trigger in both arms ("card 3: triggered as used, refused in cloud-only").
- review fix L1: the counterfactual's probe is started at once and awaited after the child's entry is written and a `next:N` force consumed (`withCf` patches `cf` onto the entry before the policy returns), so no await sits between reading a force and using it. RED (`force-policy` "L1: …"): `/force other/model next:1` and two spawns at once: both ran forced (`["other/model", "other/model"]`).
- review fix L2: in a cloud-only session the logging lineage (`shadow`) of an attempt whose local member was down (`cf.localUp === false`) gets the real attempt's ran member, as the as-used selection falls back the same way; a re-spawn's counterfactual then escalates from there; other re-spawn counterfactuals stay a model, documented in the ¤ note of docs/outcome-log.md. RED (`lf-e0` "MEAS-4 a re-spawn after a health fallback …"): a read re-spawn after a fallback: `planned` 'haiku' in cloud-only, 'sonnet' as used.
- review fix M4 (docs and a pin, no new event): a spawn refused at the selection after its counterfactual was computed writes no `spawn` line (and no `refuse` line: the owner may ask for one with E0 v2); the trigger counts omit it. Pin (`lf-e0` "MEAS-4 a triggered spawn refused at the selection writes no spawn line"): every cloud member at `dailyCap: 0`: as used placed and triggered, cloud-only refused with no line.

### LF8 — Contact budgets, the ladder, breakers, spot-checks, batching (design §5.5; gaps 10, 13–17)

#### LF8.T1 `contact` and `ladder` builders (LOG-2) `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` "contact, ladder".
- RED: `contactEvent`/`ladderEvent` → every spec §2.4 field; `kind`, `shape`, `outcome`, `step` ∈ `ENUMS_V2`;
  `TRIPS` ⊇ spec §2.4's new `hint` trips; fails first: no builders.
- GREEN: both builders; `ENUMS_V2["ladder.step"]` = S40's `LadderStep` (`steer` in, no `fix`); `EVENTS_V2` += `contact`, `ladder`; `TRIPS` += the new trips (X37d snapshot grows;
  consumer-visible: PE-3).
- As built: `TRIPS` = `HINT_TRIPS` (the 11 trips with a hint text, `HINT_TEXT`'s keys, the type `Trip`) + `BREAKER_TRIPS`
  (`LoggedTrip`, `hint.trip`); `hint-log` and `local-hints-engine` iterate `HINT_TRIPS` (X37d). Both lines carry `taskId = node`
  and the main's `sessionId`; `ENUMS_V2` gains `contact.{kind,shape,class,tier,outcome}` and `ladder.{step,reason,trip,outcome}`,
  `ladder.trip` = `BREAKER_TRIPS`, `contact.tier` = the node's drawn tier (`TIERS`). decision (spec silent): `ladder.outcome` ∈
  `started` (the step's action ran) | `error` (it could not: a refused spawn, a failed port) | `done` (`stop`'s report sent).
- Consumers (review rv-lf8 m2): PE-3. pi-economics' `log-contract` renders the router's lists and needs a `LINE` template for
  each new event. LF8 adds: `EVENTS_V2` += `contact`, `ladder`; `ENUMS_V2` += the 9 keys `contact.{kind,shape,class,tier,outcome}`
  and `ladder.{step,reason,trip,outcome}` (`contact.kind` with `worker`, D116); `TRIPS` += the 5 breaker trips (`same-test`,
  `diff-apply`, `verify`, `turns`, `uncached`; on `hint` lines, `taskId` = the child, for `verify` the node); fields written for
  the first time: `review.rereview` (LF8.T3), `review.sample` and `review.of` (LF8.T16), `review.batch` (LF8.T18), and
  `split.reason: review` (LF8.T4c).

#### LF8.T2 Contact counters (CON-2) `[x] done`
- Files: `core/local/contacts.ts` (new), `core/local/treestore.ts`; test `lf-contacts-shell` (new) "CON-2".
- RED: each contact kind increments `node.contacts[kind]` through a tree op and writes one `contact` line; after a resume the counts persist.
- GREEN: `createContacts(tree, log)` → `record(node, kind, shape, member, …)`.
- As built: `record(c: ContactRecord)` takes the whole `contact` line but its time and session id; a view over the tree store and
  the node log, no state of its own (the count is `node.contacts`, so it is what the tree replays); a contact on a node the tree
  does not hold writes nothing and returns the tree's problem. `NodeDeps.log` gains `contact` (the shell adds the main session's id,
  as on the node and split lines); `createOutcomeLog` gains `contact` and `ladder`; `install` returns `contacts`.

#### LF8.T3 Leaf rounds, diff-only re-review (CON-1) `[x] done`
- Files: `core/local/merge.ts`, `core/local/overseer.ts`; test `lf-contacts` (new) "CON-1".
- RED: overseer rig: round 1 `revise`, the child commits, round 2 → the payload's diff = `last-reviewed..commit` only; after `points.rounds` (2) rejections → the ladder (not today's fixer).
- GREEN: the last reviewed commit per node (tree op `contact` carries it).
- As built: the review contact (CON-2) is recorded by the gate for a local-first node: `kind: review`, `shape: bounded`, the
  class and the session's drawn tier, `round` = the branch record's rejections + 1, `durationMs` (`MergePorts.now`), the review
  id and `commit` on a verdict; a failed review (timeout, invalid, error; an Esc = `error`) is a contact too, named by its last
  attempt (`RunArgs.onAttempt`, told each attempt's member and model; `RunResult` unchanged), and carries no commit. The tree op
  `contact` gains `commit?`, `Node` gains `reviewed?` (set by it). A re-review reads `reviewed..commit` (numstat, diff, risky
  paths; one "Re-review (round n)" line) while `reviewed` is an ancestor of the commit (a rebase: the whole diff again); its
  review line has `rereview: true` (decision: `rereview` marks the diff-only re-review; MQ-2 adds the rebase case); its
  over-cap by the delta's size. decision: with the ladder port (`MergePorts.ladder`) a local-first node has no gate fixer:
  `revise` until `points(n, arms).rounds` rejections, then `ladder({node, reason: "check", failure: the findings, reviewId,
  commit})`, whose `detail` the `revise` answer carries; `reason: check` (spec §2.4's list has no `review`: a rejected review is
  the failed gate check). Without the port (until LF8.T8 wires it) today's fixer path stays. E10 is read from the session's
  arms map (its `package` unit's draw is LF17.T2's; absent → 2).

#### LF8.T4 Review points (CON-3) `[x] done`
- Files: `core/strategy/points.ts` (new), `core/strategy/local-first.ts`; test `lf-contacts` "CON-3".
- RED: the table: root with 1 child standard → no plan review; 2 children → plan review iff E7 on; integration with 151 lines or elevated → review iff E8 on; E9 on → plan review at every level (a split with > 1 child or elevated; D112); rounds = E10;
  with no arms (every factor disabled, D63) → each factor's default level (spec §2.8), i.e. the design's
  review points.
- GREEN: `points(node, arms): {planReview, integrationReview, rounds}`.

#### LF8.T4a Plan-review verdict (CON-12 a) `[x] done`
- Files: `core/local/planreview.ts` (new); test `lf-planreview` (new) "verdict".
- RED: `planReviewVerdict(raw, node)`: `approve` → `{ok, plan: null}`; `amend` with a valid `SplitPlan` →
  `{ok, plan}`; an invalid amendment (6 children, a slug outside the node's scope) → `{invalid, reasons}`;
  reviewer = Opus iff the node is elevated, else Sonnet (S49).
- GREEN: the pure part of S49; `validateSplit` reused.

#### LF8.T4b The plan-review ticket (CON-12 b) `[x] done`
- Files: `core/local/planreview.ts`, `core/local/splittool.ts` (call it after `split` and `submit_split`
  commit the plan); test `lf-planreview` "ticket".
- Depends: LF4.T9, LF4.T13, LF8.T2.
- RED: overseer rig: a root split with 2 children and no arms → one bounded ticket, role `plan-review`,
  payload = the canonical split JSON + the node's goal and contract + the caps (prefix assertions), read-only
  tools; no child starts before the verdict (`start_branch({parent, child})` is refused meanwhile, TREE-5: the split sets `pendingPlanReview` on the node, the verdict's op clears it); one `contact` line `kind: "plan-review"`, `node.contacts` +1;
  1 child standard → no ticket (CON-3).
- GREEN: `reviewSplit(node, plan, ports)` behind `points(n, arms).planReview`.
- As built: `splitNow` decides the point before its op (`points({depth, kind, children, cls, lines: 0}, arms).planReview`,
  local-first, the overseer ready); the op `split` then carries `review: true` (→ `node.pendingPlanReview`; `startable` refuses
  "the plan review of <node> is pending: …"), and the review runs after the split's serial section, awaited by the tool call
  (`split`'s and `submit_split`'s reply gain `review: {verdict, reasons}`). `reviewSplit` (planreview.ts) runs one ticket:
  role `plan-review`, `prompt: PLAN_REVIEW_PROMPT`, child tool `submit_plan_review` (`PLAN_REVIEW_SCHEMA`, checked by
  `planReviewVerdict`, `resubmits: 1` = the re-ask), `invalidEnds` (no attempt 2 after an invalid one), the chosen member
  (outside the Opus budget, CON-11) on attempt 2 after a timeout or error; the payload is `planReviewInput` (a head line, `Goal:`,
  `Contract:`, `Caps:`, then the canonical JSON = the split file's text). Its contact (`round` 1; a failure names its last attempt,
  else the chosen member) clears `pendingPlanReview` (the contact op of kind `plan-review`). decisions: the split's class = its
  packages' files by the settings' policy (no diff yet; never inert, as the size hints); the node's goal = its contract's, the
  root's = its branch record's; `SubmitSpec` gains `submit_plan_review` and `outcome(value)` (an amendment's review line is
  `revise`), `RunArgs` gains `prompt` and `invalidEnds`. Open: a session that ends during the review leaves the node pending
  (its children cannot start); no recovery yet.
- As built (review rv-lf8 M1, test `lf-planreview` "M1: …"): `reviewSplit` records its contact in a `finally` (a run or an
  amendment that throws: `error`, the plan stands; a contact a stale instance's store refuses is dropped). `installLocal`'s start
  closes every restored `pendingPlanReview` (`closeInterrupted`): one `plan-review` contact `error` (the chosen reviewer,
  `durationMs` 0) and one message to the main (`task-router: the plan review of <node> was interrupted (a restart); its plan
  stands: …`, a steer without a turn). An amendment resolves the live instance's split deps (`liveSplit`, by `SplitDeps.session`)
  and applies only while the live node is still pending, checked inside the serial section.

#### LF8.T4c Amendments applied (CON-12 c) `[x] done`
- Files: `core/local/planreview.ts`, `core/local/treestore.ts`; test `lf-planreview` "amend".
- RED: `amend` → the unstarted children replaced (a started child keeps its slug and branch), the split file
  recommitted path-limited (D66), tree op `split`, one `split` line `reason: "review"`; an invalid amendment →
  one re-ask, then the original plan stands, `contact.outcome = "invalid"`; property: ∀ verdicts, the
  tree's invariants (TREE-2, TREE-3) hold after the op.
- GREEN: `applyAmendment(tree, node, plan)` as a tree op.
- As built: the tree op is `split` with `amend: true` (`core/local/tree.ts`; `treestore.ts` unchanged: it persists any op); `amendedPlan(n, plan)` keeps a started child as the replaced split had it (slug, branch, contract), one the amendment dropped last; idempotent, so replay (TREE-3) re-applies it. `planReviewVerdict` returns that merged plan and refuses it above `maxChildren` (TREE-2: the started ones count), so the re-ask covers it.
- As built: the amendment is applied before the verdict's contact is recorded (the contact op clears `pendingPlanReview`: no child starts from the replaced plan meanwhile), through `PlanReviewPorts.amend`; splittool's `amendSplit` recommits the file path-limited, applies the op, writes the `split` line `reason: review` (and SIZE-10's crossing), no `node` line (the state stays `split`); the split's reply carries the amended children and commit. The amendment inherits the contract's `forbidden` as a split does. An amendment that cannot be applied (commit refused) makes the contact `error`, the plan stands.
- As built: the re-ask is the ticket's one resubmit (`submit_plan_review` `resubmits: 1`), one spawn.

#### LF8.T5 The ladder (CON-4, TREE-10) `[x] done`
- Files: `core/strategy/ladder.ts` (new), `core/strategy/local-first.ts`; test `lf-ladder` (new).
- RED: property over random failure sequences: each step at most once; `split` never after a merged child or in state `merged`; `retry-xhigh` iff medium; the E11 variants' sequences; `stop` last; `wait` while a quota wait is active.
- GREEN: S40.

#### LF8.T6 Breakers, pure (CON-5 a) `[x] done`
- Files: `core/strategy/breakers.ts` (new); test `lf-breakers` (new).
- RED: one case per breaker (S42) at limit − 1 (none) and limit (trip); reset rules.

#### LF8.T7 Breakers for package children (CON-5 b) `[x] done`
- Files: `core/local/childtrips.ts`, `core/local/contacts.ts`; test `lf-breakers` "CON-5 child".
- Depends: LF7.T2 (API 3 events in `fake-api`); XR PS-1.
- RED: `tool_result` events: three failing `npm test` runs → one `hint` line `trip: "same-test"` and the ladder entered; under API 2 → only today's trips (XR-2).
- As built: `createBreakers` in `core/local/childtrips.ts` (counting through `local-first.ts`, NR-6), created by the install with the ladder; the shell feeds every API event of a routed child whose card names a package (`lm.packageEvent`). Counters per child (a fresh child starts at zero; a tripped child counts no more), `verify` per node. A failing bash run is a check run keyed by its command; a passing run counts only as the current row's check (a read in between resets nothing); `edit`/`write` results with a path are applies. Below API 3 nothing counts (the `turn` event exists under API 2 too). Each trip: one `hint` line, stage `hint`, `count` = the counter (taskId: the child; the node for `verify`), and the ladder entry `reason: breaker` with the trip and a failure text.
- As built: `verify` = the gate's red check runs of a local-first node (`MergePorts.verify`, called at step 5's first red run); a trip appends the ladder's detail to the refusal. `contacts.ts` needed no change.

#### LF8.T8 The ladder driver `[x] done`
- Files: `core/local/ladderdrive.ts` (new), `core/local/install.ts`; test `lf-ladder-shell` (new) "driver".
- RED: a trip or a red gate check on a node → `strategy.ladder` consulted, op `ladder`, one `ladder` line; the step's action invoked through injected ports (fakes record them).
- Review LF4 m4 (recorded, not fixed in LF4): a crash between a split's commit and its tree op leaves the committed file and no
  op; a retry with the same plan fails "nothing to commit". The driver's split step (and `splittool.ts` `splitNow`) takes a
  node HEAD that already holds the same rendered file as the commit. RED: commit the file, drop the op, split again → `ok`.
- Review LF4 m9 (recorded, unverified risk): `submit_split` (like `submit_plan`) closes over the main instance's tree store
  and `pi.sendMessage`; a package child running across a `/reload` would apply its split to the old instance, and the new
  tree would see it only at the next `session_start`. Verify against pi's reload first (does the old instance's
  `appendEntry` still reach the session?); if so, resolve the store at call time (a `globalThis` handle of the live instance).
  RED: harness reload between a package spawn and its `submit_split` → the live tree has the node `split`.
- As built: `createLadderDrive({tree, strategy, arms, log, quotaWait, actions})` → `enter(entry)`: serial per node; the op `ladder` before the action; an action that cannot run (no port, a refused spawn, a throw) is an `error` line and the next step is taken at once; `stop` is final (`done`), and a closed or stopped node takes no step (`none`, no line); `wait` writes nothing. `quotaWait` is `false` until LF9 (Q-3). The merge's `ladder` port (LF8.T3) and the shell's handle `ladder` reach it; `NodeDeps.log` gains `ladder`.
- As built: the package steps kill the node's routed children (`LocalDeps.packageChildren`, the shell's routed children whose card names the package) and spawn a fresh child through the actor's spawn API as `main` (`respawn`): the policy places it (worktree, brief, `submit_split`); its card is the last child's, else one from the contract; its message `Package <id>: <goal>` / `Check:` / why and what to do / `Last failure:` (≤ 2000 characters). The split step asks it to `submit_split` and end.
- As built (m4): `commitSplit` takes a HEAD that already holds the same rendered file as the commit (`git.show`/`sha`, optional ports).
- As built (m9): verified against pi 1.7: after a reload the old instance's `pi.appendEntry`/`sendMessage` throw (`assertActive`: "This extension ctx is stale after session replacement or reload"). `submit_split` now resolves the live instance's split deps at call time (`setLiveSplit(sessionId, deps)` at each `start`, a `globalThis` map by the main session's id; the last start wins).

#### LF8.T9 Retry at xhigh (LOC-4) `[x] done`
- Files: `core/local/ladderdrive.ts`, `core/local/package.ts`; test `lf-ladder` "LOC-4".
- RED: a medium child trips → a fresh child on the same package at `xhigh` (placement's `thinkingLevel`); an xhigh child trips → next step `split`.
- As built: a node starts at `effort: "xhigh"` (was `medium`, which no child ran at: the policy placed every package child at xhigh, E12 off), so today's nodes skip the retry; LF12.T1 sets it from `child(arms)`. The placement's `effort` is the node's and the policy runs it; the tree op `ladder` with `retry-xhigh` sets the node's effort to xhigh, so the fresh child (`retryStep`: `respawn` with "do it again at full effort") runs at xhigh. The test makes a medium node by restoring the tree with its `add` op at medium.

#### LF8.T10 Corrective contact (CON-6) `[x] done`
- Files: `core/local/corrective.ts` (new), `core/local/overseer.ts` (`ROLES` += `corrective`; ticket with `submit_correction`); test `lf-corrective` (new).
- RED: payload = goal, check, the last failures (≤ 4 kB), the focal diff (≤ 8 kB); member Sonnet (standard) / Opus (elevated); `submit_correction` → a revised card, a fresh local child spawned with it.
- As built: `correctiveStep(ports)` is the ladder's `corrective` action: one overseer run, role `corrective` (now a `RunRole` with its `PROMPT`), the reviewer chosen as the plan review's (`choice`: Sonnet, Opus for an elevated package; outside the Opus budget), `invalidEnds`, one counted contact (`kind: corrective`, `shape: bounded`, `round: 1`; `revise` with a card, else `timeout | invalid | error`), then `correctedChild` = `respawn` with the revised card (files, check, acceptance replace the last child's card's; the message names the root cause). A failed contact is the driver's `error` step: the ladder climbs on.
- As built: the class is the settings' policy over the worktree's changed files against the node's base (`git.diffStat`), else over the contract's files (`policyClass`, shared with the split's review point); inert counts as standard.
- As built: the payload's bounds are characters (4096, 8192): the failures keep their newest end (oldest first, joined by `---`), the diff its start (`git.diff` of the worktree against the node's base, 400 lines asked). The failures are those of the node's ladder entries this process saw (the driver keeps the last 8 per node and passes them to every action; not persisted).
- As built (decision): `submit_correction`'s card is one package of the node's own: its slug, files inside the contract (TREE-14's scope check), the contract's check (the gate runs that one; changing it is the parent's amendment), S37's per-package rules; one resubmit.

#### LF8.T11 Hand-off step `[x] done`
- Files: `core/local/ladderdrive.ts`; test `lf-ladder-shell` "handoff".
- RED: after the corrective failed → one open-ended agent one tier up (today's `fixerCard` with the next member), `contact.shape = "open"`; a second failure → `stop`.
- As built: `handoffStep` is the ladder's `handoff` action: it kills the node's package children and spawns today's fixer ticket (`overseer.fixer`, which gains `member`, `name`, `prompt`) in the node's worktree on `handoffMember(settings)`, the first member at the next level of the write scale above the start member (`qwen-local` → `sonnet` by default; without a start member `mergeGate.fixerMember`), at that member's effort as a chosen reviewer's (`fixerEffort` for the fixer member). Its prompt `HANDOFF_PROMPT`, its brief the package contract (`packageBrief`, no split rule; there are no review findings for `fixerCard`), its message `ladderMessage` with the worktree; its guard the worktree's git guard and the package's remote rule (R26).
- As built (decision): the open contact (`kind: handoff`, `shape: open`, class by the settings' policy over the worktree's changes) is written when the agent is handed the package: `done`, or `error` for a refused spawn (the step did not run, the ladder climbs to `stop`); the agent's own cost is in its spawn and usage lines. A main-spawned `t2` package card (TREE-6's open-ended contact) is not counted here; review rv-lf8 M2 (D116) counts it as `kind: worker` (the shell, at the policy's acceptance; test `lf-placement` "M2: …").

#### LF8.T12 Stop and report (CON-7) `[x] done`
- Files: `core/local/ladderdrive.ts`; test `lf-ladder-shell` "CON-7".
- RED: `stop` → node `blocked`, one message to the main (node, steps, last failure; prefix-asserted), no later contact for the node (property over further events).
- As built: `stopStep` is the ladder's `stop` action: the tree op `state: blocked` and its `node` line, the node's package children killed, one message to the main (`LADDER_MESSAGE_TYPE` `task-router/ladder`, `triggerTurn`): `task-router: node <id> is blocked: the ladder stopped (CON-7); …`, `Steps taken: …`, `Last failure: …` (≤ 2000 characters), what stays (branch, worktree). The ladder line is `stop … done`.
- As built: "no further contact" holds in three places: the driver takes no step for a stopped node (LF8.T8), the tree op `contact` is refused for a node whose ladder holds `stop` (`tree.ts`; so `Contacts.record` writes no line), and `request_merge` of a stopped node is refused `blocked` before its checks and review (`merge.ts`).
- As built (review rv-lf8 M4, test `lf-ladder-shell` "M4: …"): a step kills every agent the actor lists whose policy meta
  names the node (`killKids`): the package children an earlier instance placed (kept by the actor across a `/reload`) and the
  hand-off, whose ticket now carries `node` in its meta (`Ticket.node`, `fixer({node})`). The shell treats a listed agent with
  `policyMeta.node` and no `role` that its policy did not place as that node's package child (`restoredPackage`): its events feed
  the breakers, `packageChildren` lists it (no card: a fresh child takes the last known card, else the contract's).

#### LF8.T13 Steer only as an arm (CON-10) `[x] done`
- Files: `core/local/steer.ts`; test `lf-ladder-shell` "CON-10".
- RED: a local-first session with persistent trips → no steer spawn unless E11 = `steer`; legacy local mode unchanged (`local-steer` green).
- As built: `SteerDeps.allowed?()` (absent → yes) joins `available()`; the shell passes `!nodes.localFirst() || nodes.arms().E11 === "steer"`,
  so a local-first main session's persistent trip gets the escalation block and spends no steer budget. E11's unit is `ladder` and
  nothing draws it yet: the check reads the arms map the ladder driver reads (the session's), so LF18.T1's draw reaches both;
  until then E11 = `steer` never holds and a local-first session never steers. The test stands a registry with E11's unit
  `session` (the shell's `factors` seam) in for that draw.
- decision (lf8 T13): the ladder's own `steer` step (E11 = `steer` in place of corrective/hand-off) has no action yet: it is an
  `error` step and the ladder climbs to `stop` (LF18.T1 "E11": a steer contact; its contact kind is not in spec §2.4's list).

#### LF8.T14 No session cap (CON-11) `[x] done`
- Files: `core/local/overseer.ts`; test `lf-contacts-shell` "CON-11".
- RED: 16 review tickets in a local-first session → all issued (no `fallback: "budget"`); legacy local mode keeps the cap.
- As built: the 16 node reviews were green before this task (LF6.T8: a chosen reviewer is outside the Opus budget); the red was
  "CON-11: steers": a local-first session with E11 = `steer` (T13) was refused its 4th steer by `steerBudget` (3).
  `OverseerDeps.capped?()` (absent → yes; the shell passes `!nodes.localFirst()`), `pickMember(..., capped)`: without the cap the
  budget always has room and nothing is charged (no `task-router/budget` entry, so no `opus N left` status) — for every pick of
  a local-first session, a plan-bound (legacy) branch's review in it included. The overseer exposes `capped()` for the steer's pick.

#### LF8.T15 Spot-check sampling (CON-8 a) `[x] done`
- Files: `core/local/spot.ts` (new); test `lf-spotcheck` (new) "sample".
- RED: `spotDue(kind, unit, share)` deterministic (D79); frequencies over 20 000 units within ±2 % of `share` for each sample kind.
- As built: `SAMPLE_KINDS` = spec §2.4's `review.sample` levels (the test compares them with `ENUMS_V2`); `spotDue` =
  `draw("task-router/spot", "spot:<kind>", unit) < share`: a fixed seed, not the experiments seed (D79: not a factor), so a
  unit's sampling does not move with the experiments' seed; the kinds draw independently; a larger share keeps every unit a
  smaller one sampled. `draw` reaches `core/local/` through a re-export in `local-first.ts` (NR-6). Red: the module was missing.

#### LF8.T16 Spot-check tickets (CON-8 b) `[x] done`
- Files: `core/local/spot.ts`, `core/local/merge.ts`; test `lf-spotcheck` "CON-8".
- RED: a sampled inert merge, a sampled ungated output and a sampled gate review → one bounded Opus ticket each after the merge, `review` line `role: "spot"`, `sample`, `of`; a `revise` never reverts or blocks; cloud-first keeps `core/spotcheck.ts` (`spotcheck` green).
- Review lf56 m4 (tracked here): REV-10's audit sample of inert merges is this task's. Since LF6.T11 an inert merge has no
  `reviewId` and records no approval, so inert merges are unaudited until this task lands (R2 ships them behind
  `localFirst.experimental` only).
- Ungated output (D90): a child placed local by its card kind (S34b; `meta.ungated = true`: scout, lookup,
  mechanical, implement, debug-design outside a package); the artifact sampled is its report as the main's
  session received it (the `[message from <child>]` entry; X44 verifies that shape first); a child that ends
  without a report is not sampled. The `review` line: `sample: inert | ungated | shadow` (spec §2.4), `of` =
  the merge's branch, the child's name or the shadowed review id.
- As built: X44 verified in the actor (`agent-message.ts`, `index.ts`): a child's message to the main reaches the main's session
  as `session.sendCustomMessage`, entry `{type: "custom_message", customType: "agent-message", content: "[message from <child>]: …",
  details: {parts: [{from, content}]}}`; readable, so R25 did not materialise. `spot.ts`: `spotCheck(ports, unit)` draws
  (`spotDue`), reads the unit's input only when sampled, runs role `spot` (now a `RunRole`, `PROMPT.spot`) on the chosen Opus
  reviewer (`localFirst.reviewers.opus`, fresh, `binding: false`, outside the session cap), `review` line `sample`, `of`, and a
  node-bound unit is a counted `spot` contact (CON-2). Inputs (`spotInput`): inert = a head line and the merged diff
  target..commit; shadow = a head line and the gate review's own input; ungated = the brief (the spawn's message) and the report;
  each artifact cut at `SPOT_CHARS` (60 000). Units: inert `<branch>@<commit>`, shadow the review id, ungated the child's name.
- As built: `merge.ts` records the unit (`seen.spot`) and `requestMerge` offers it through `MergePorts.spot` after the merge line,
  only for `merged`; install runs it in the background (`handle.spots()` awaits those in flight). The shadow covers a review this
  call ran and merged on (an advisory revise included), not a reused approval. Ungated: `ChildBase.ungated = {brief}` when the
  placement's `meta.ungated`; the shell's `kill` of such a child calls `ungatedEnded`, which takes the child's last message part
  in the main's branch (`lastReport`); none → not sampled.
- decision (lf8 T16): an ungated child "ends" at its `kill` (the actor's only end of a child; an idle child that is never killed
  is not sampled); the spot verdict reaches only the log and the review entry, never the main (it measures). Plant: the spot
  offered before the merge (red on "the spot-check after the merge").
- As built (review rv-lf8 M3, test `lf-spotcheck` "M3: …"): an ungated child's draw unit is its own session id (the spawn
  event's `childSessionId`, kept in `ChildBase.ungated.session`), else `<main session id>:<name>`; `of` stays its name. The
  name alone made every same-name child of every session draw alike.

#### LF8.T17 Batch selection (CON-9 a) `[x] done`
- Files: `core/local/batch.ts` (new); test `lf-batching` (new) "select".
- RED: consecutive small/inert merged leaves of one parent accumulate until the E5 cap; an elevated leaf is never batched and closes the batch.
- As built: `select(batches, leaf, cap)` is pure; a leaf is batchable when inert or of actual tier small (never elevated), and joins the open batch only when consecutive (its `base`, the parent tip before its fast-forward merge, is the batch `head`) and within the cap; anything else (an elevated or larger leaf, one above the cap, the parent moved in between) closes the open batch. `BATCH_CAP` 150 is the default the cap parameter takes until LF16.T1 reads E5. An inert leaf counts its lines toward the cap.

#### LF8.T18 Batch merges and review (CON-9 b) `[x] done`
- Files: `core/local/batch.ts`, `core/local/merge.ts`; test `lf-batching` "CON-9".
- RED: E4 on: two small leaves merge into the parent with checks only (`review` absent; the merge line has no review id, rv-lf8 N1: no `merge.batch` field, spec §2.4 has none: `review.batch` joined on `merge.node` names the leaves); the parent's merge up triggers one review of the accumulated diff, `review.batch = [ids]`; E4 off → per-leaf reviews.
- As built: the parent keeps its batches in the tree (`node.batches`; op `batch` per local-first leaf merged into a parent node while E4 is on, batched or closing the open batch; op `batch-review` marks a batch `reviewed` or `revised`), so a resume keeps them. A batched leaf skips step 8 and its merge detail says so; its `merge` line is today's without a `reviewId` (no `batch` field on `merge`: spec §2.4 has none; `review.batch` names the leaves, `merge.node` joins them). At the parent's merge request, after its checks and class, each batch not reviewed gets one review of the parent's range `base..head` (after a binding revise `base..` the parent's tip, the fix with it): classed and sized as a leaf's diff, the review's arms without E17 (REV-5), role `merge`, `review.batch` = its leaves, a counted `review` contact of the parent without the reviewed commit; a binding revise refuses the merge up (`revise`, the parent's rejections + 1, its rounds then the ladder), an advisory or reviewer-less (inert) batch is done. No spot sample of a batch review. Until LF11.T8b–c the parent's own review still reads its whole diff after the batch reviews (CON-9's "not again" applies to the integration contact). Resolved by LF11.T8b (D120): the integration contact's diff body leaves out the files only batch-reviewed commits touched.

#### LF8.T19 Docs `[x] done`
- Files: `docs/task-router.md` (contacts, the ladder, breakers, spot-checks, batching), `docs/outcome-log.md`.
- As built: `docs/task-router.md` gains "Contacts, the ladder and spot-checks (local-first)" (contacts and their counting, review rounds, plan review, breakers, the ladder and stop, spot-checks, batching); `docs/outcome-log.md` gains the `contact` and `ladder` rows, the breaker trips on `hint`, `split.reason: review`, and what `rereview`, `sample`, `of` and `batch` now mean on `review` lines (written from 0.5.0).

### LF9 — Quota (design §5.6; gaps 11, 23; consumes QW-1)

#### LF9.T1 Header parser (Q-1 a) `[x] done`
- Files: `core/quota.ts` (new); test `lf-quota` (new) "Q-1".
- RED: fixture headers (D73) → `{window, utilization, resetAt}`; unknown provider / missing headers → `[]`; malformed numbers → `[]`.

#### LF9.T2 `quota` builder `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` "quota".
- RED: `quotaEvent` → every spec §2.4 `quota` field; `kind`, `source`, `window` ∈ `ENUMS_V2`; `resetAt` an ISO
  string; fails first: no builder.
- GREEN: the builder; `EVENTS_V2` += `quota`.
- As built: `quotaEvent({now, name, provider, window?, source, kind, utilization?, waitedMs?, resetAt?, outcome?, sessionId?})`
  (D122, D123): `taskId` is the session it concerns (`"main"`, a child's name, else the quota-wait event's session id), `window`
  absent on a `skip` without one and on a `queue`, `waitedMs` whole ms (≥ 0), `resetAt` normalized to ISO (an unreadable time
  dropped), `sessionId` the main session's; `KEYS` += `provider`, `window`, `utilization`, `resetAt`; `ENUMS_V2` += `quota.window`,
  `quota.source`, `quota.kind` and `quota.outcome` (`queue | deny | wait | downgrade`, D123). Consumers: PE-3 (pi-economics'
  `log-contract` renders `EVENTS_V2`/`ENUMS_V2`; a `LINE` template for `quota` there).

#### LF9.T3 Reading the headers (Q-1 b) `[x] done`
- Files: `core/shell.ts`, `core/local/package.ts` (children's `afterResponse`); test `lf-quota-shell` (new) "Q-1".
- Depends: LF7.T2; XR PS-1 (children's `afterResponse`; under API 2 only the main's headers are read).
- RED: the main's `after_provider_response` and a child's `afterResponse` update the state; crossing 0.8 writes one `quota` line `kind: "threshold"`;
  a 1.0 reading past its `resetAt` → absent from the view (S43).
- Note: API 3 `afterResponse(info)` carries no provider (spec §2.6): the child's provider comes from its placement (the
  member it runs), and `parseQuota` gets that provider (review rv-lfb3 M3).
- As built: `createQuota({now, threshold, on, log})` in `core/quota.ts` keeps the last reading per provider and window; `util(provider)`
  holds a reading until its `resetAt` (S43), `view(provider)` is S43's `QuotaView` (its other fields come with T4, T7). A reading at or
  above `quotaFallback.q5hOpenEnded` after one below it, none or an expired one writes one `quota` line `kind: threshold`,
  `source: headers` (D122: both windows; `taskId` the session whose response carried it). The main's `after_provider_response` is
  registered at the first local-first start or switch, like the main's hold (AC-N3: the default mode's hooks stay); its provider is
  the session model's. At API 3 every spawn of a local-first session gets `afterResponse` (`package.ts` unchanged: the shell's policy
  wrapper covers the router's own tickets too), its provider the prefix of the model the child runs; a cloud child gets no
  `beforeRequest`, so it keeps its cache warming (PS-1). A cloud-first session reads none and writes no `quota` line.

#### LF9.T4 quota-wait detection (Q-2) `[x] done`
- Files: `core/quota.ts`, `core/shell.ts`; test `lf-quota-shell` "Q-2".
- Depends: XR QW-1 only for the live path; the router side is built against its own proposal (D91).
- RED: a fake `globalThis.__quotaWait_v1 = {version: 1, waits()}` present at `session_start` → fallback off,
  `waits()` seeds the active set; `start`/`end` events on `pi.events` channel `quota-wait:v1` → `quota`
  lines (`source: "quota-wait"`); `version: 2` or absent → one notice per process (two sessions, one
  notice), fallback on.
- GREEN: the router-proposed contract (spec §2.5, D91) as types in `core/quota.ts`; QW-1 asks quota-wait to
  publish exactly it.
- As built (D121: quota-wait's published v1 replaces the proposal): `core/quota.ts` copies a subset of its types
  (`QuotaWaitEvent`, `ActiveWaitV1`, `QuotaWaitRegistryV1`); `registryV1(x)` accepts `version === 1` with `waits` and `subscribe`.
  The state's `detect()` reads `globalThis.__quotaWait_v1` (a port in tests) at each local-first start, each `before_agent_start` and
  each view until found, subscribes once per registry object (a new object: the old subscription ends), and `close()` at
  `session_shutdown` unsubscribes; the session bus is not read. `view(provider)` gains `active` (`waits()` live, the provider's,
  as S43's `ActiveWait`) and `quotaWait`. Each `start`, `end`, `skip` event is one `quota` line `source: quota-wait` (`taskId`: "main"
  for the main session's id, a listed child's name, else the event's `sessionId`; `waitedMs` on `end`; `window`, `resetAt` when
  present), in a local-first session; a malformed event is dropped and nothing throws into quota-wait. Absent (or another
  version) at a local-first main's `before_agent_start`: one notice per process (`warnOnce`, key `quota-wait:task-router`;
  `quotaWaitNotice` names the fallback's limits); a cloud-first session tells nothing. Spec §2.5 and Q-2 follow D121.

#### LF9.T5 Waiting is not stuck (Q-3) `[x] done`
- Files: `core/local/ladderdrive.ts`, `core/local/childtrips.ts`; test `lf-quota-shell` "Q-3".
- RED: an active wait for the child's session → a turn-budget overrun trips nothing, the ladder returns `wait`, no message to the main.
- As built: "waiting" is quota-wait's `waits()` listing the child's session (`quota.waiting(sessionId)`; the shell maps a listed
  child's name to its session, local-first only). A waiting package child's API events neither count nor trip (`BreakerDeps.waiting`:
  its held turns are the quota's, so the turn budget resumes where it stood); the ladder's `quotaWait(node)` is true while one of the
  node's package children waits (the main's or another node's wait holds nothing). The tripwires' "looks stuck" alarm is the legacy
  local mode's only (`policy.ts` composes it under `mode: "local"`), so a local-first child has none to silence. No new line or key.

#### LF9.T6 Fallback rule (Q-4 a) `[x] done`
- Files: `core/strategy/quota-rule.ts` (new), `core/strategy/local-first.ts`; test `lf-quota` "Q-4".
- RED: S43's table (in-flight 2 → queue; q5h 0.85 + open-ended standard → deny; elevated review or `t2` → go; exhausted: elevated → wait, standard review → downgrade); `quotaWait` present → always go.

#### LF9.T7 Fallback in the contacts (Q-4 b) `[x] done`
- Files: `core/local/contacts.ts`, `core/local/overseer.ts`; test `lf-quota-shell` "Q-4".
- RED: three concurrent review tickets without quota-wait → the third waits until one ends; an exhausted window → a standard review on Sonnet (`fallback` recorded), the assigned arm kept on the line.
- As built (D123, D124): `createContactGate` (`contacts.ts`) holds the in-flight count (S43's `cloudInFlight`) and the queue; the
  shell builds it over `quota.view` and `strategy.quota`, on in a local-first session (with quota-wait the rule lets every contact go),
  and the overseer (`OverseerDeps.gate`, through `LocalDeps.contactGate`) asks it before each attempt on a cloud member (the role's
  kind: `merge` a review, `plan-review`/`delta` a plan review, `spot`, `corrective`, the rest `worker`; the class from the review's
  line) and before the ladder's hand-off (`fixer`'s `ask`: the node's class, `t2` when a package child's card claims one).
  The hand-off holds no slot (D124: excluded from `maxCloud`). A downgraded attempt runs the lower reviewer at its effort; its review
  line names it (`member`, `reviewer`) and keeps the review's E3 arm; the `quota` line (`source: headers`, `kind: fallback`, `taskId`
  the review id or the hand-off's name) carries the `outcome`. The deny test also covers the ladder: the hand-off's step fails, `stop`.
  Consumers: PE-3 (the `quota` line's `kind: fallback` lines start to appear, `outcome` as built in T2; no new key or enum value).
- R3 amendment (D127; red first in `lf-quota` "Q-4 S43's table", "Q-4 D127 …", "Q-1 D127 …", `lf-quota-shell` "Q-4 D127 …"): the downgrade of this task and of T6's
  table follows a model-scoped reading only; an exhausted unified window makes every review wait (the standard one too). `QuotaView` gains
  `scoped`; `parseQuota` reads a rejection's `representative-claim`; the gate's `deciding` names the unified reading first. Refined before the
  tag (the main; red first in `lf-quota` "Q-4 D127 a model-scoped exhaustion binds that family's reviewers…", `lf-quota-shell` "Q-4 D127 a scoped
  reading applies to its own family's reviewers alone" and "…the gate names the tier to run on…"): a scoped reading binds the reviewers of its family
  only (`ContactAsk.models`, `inFamily`; the overseer passes the reviewer's model and the tiers below, `tiersBelow`), a downgrade steps past a tier
  exhausted itself (`Admission.tier`) or waits when none is left. The notice's text
  (`quotaWaitNotice`) says so. Consumers: PE-3 (no key or enum change: `wait` lines now also come from standard reviews; `downgrade` lines
  carry `window: "7d"`).

#### LF9.T8 Reviews wait out a quota-wait episode (REV-9 b) `[x] done`
- Files: `core/local/overseer.ts`; test `lf-reviewer-gate` "REV-9 wait".
- RED: a ticket's attempt errors while `__quotaWait_v1.waits()` lists the provider → the ticket waits for `end`, then retries; never `fallback: "error"` for it.
- As built: `OverseerDeps.episodes` (the shell's quota state through `LocalDeps.episodes`: `waits()` and `nextEnd()`, which resolves
  at quota-wait's next `end` event). With `retryTransient` (REV-9's flag, the local-first gate's reviews), an attempt ending in any
  `error` (transient or not: an exhausted window's text need not match `isTransient`) while `waits()` lists its member's provider
  waits until none is listed (re-checked at each `end` and every `QUOTA_RECHECK_MS` = 60 s, `contacts.ts`; an Esc ends the run `aborted`), then
  reruns its step on the same member: no retry spent, no `fallback`, its `attempt` one higher; a spent retry that errs during an
  episode is not `fallback: transient`. No new line or key (the episode's `start`/`end` are T4's `quota` lines).
- Review rv-lf9 M1 (D125, test "REV-9 held"): `OverseerDeps.waiting(name)` (the shell's T5 `waiting`, through `LocalDeps.waiting`);
  `attempt()`'s poll skips the deadline and the reminder while it lists the child, and takes that time off the clock (`held`).
- Review rv-lf9 m6 (test "REV-9 wait bounds"): a step reruns once per episode (the run remembers the `waitId`s it waited out) and
  never after a spawn the actor refused (an error with `why`: a dailyCap, no slot).
- Review rv-lf9 nits (test "REV-9 wait scope"): a wait with a `scope` (a per-model window) holds only its own model (`holds`,
  `core/quota.ts`); one recheck constant; one `nextEnd` promise for every waiter; the attempt's `try` starts at its admission.

#### LF9.T9 Docs `[x] done`
- Files: `docs/task-router.md` (quota, the fallback, quota-wait as optional).
- As built: `docs/task-router.md` "Quota (local-first)" (the readings, quota-wait as optional and its notice, Q-3, REV-9 b, the
  fallback with the hand-off's exclusion from `maxCloud`, D124); also `docs/outcome-log.md` (the `quota` row, the v2 list, `taskId`
  and `sessionId` notes: the line was built in T2 without its doc) and spec Q-4's row (D124, the shell test).

### LF10 — The local queue and model facts (design §5.7; gaps 21, 22)

#### LF10.T1 Model facts from the registry (LOC-1) `[x] done`
- Files: `core/facts.ts` (new); test `lf-facts` (new).
- RED: a fake registry with `qwen` (ctx 262144, maxTokens 131072, levels) → those values, not the member copy; the model missing → the member copy.
- As built: `modelFacts(registry, member) → {source, contextWindow, maxTokens?, reasoning, levels}`, pure; the registry is pi's
  `ctx.modelRegistry` as a port (`find(provider, id)`, the reference split at its first slash; a throw counts as missing); the
  levels follow pi 1.4's `getSupportedThinkingLevels` (no reasoning → `off`; `null` hides a level; `xhigh`, `max` opt-in); a
  registry field without a usable value keeps the member's, field by field. No reader yet: the policy's `contextFit` and the
  context guard keep the member copy until a consumer (LF12's budget field, X36) reads the facts with a session's registry.

#### LF10.T2 Serving facts (LOC-8, NR-5) `[x] done`
- Files: `core/local/serving.ts` (new); test `lf-serving` (new).
- RED: injected fake `fetch` for `http://localhost:8080/{health,props,slots}` → `{live, build, templateEndTag, slots}`, one fetch per path per session; without an injected `fetch` → `unknown`, zero calls to `globalThis.fetch` (stubbed to throw).
- As built: `createServing({fetch?, url, timeoutMs?}) → {facts(), reset()}`; `live` = `/health` 200; `build` = the number of
  `/props` `build_info` ("b<build>-<commit>", llama-server's README); `templateEndTag` = the first of `THINK_END_TAGS`
  (`</think>`, design §5.7's qwen3.8 template) in `/props` `chat_template`; `slots` = the length of `/slots`' array; a field the
  server does not give (down, 501 `--no-slots`, a malformed body) is absent. The three paths are read in parallel, each once until
  `reset` (a session's start). No reader yet: the shell passes `deps.fetch` (none from `index.ts` today), so the consumer (LF12.T2's
  `budgetSupported`, LF18.T6) decides whether `index.ts` injects pi's `fetch`.

#### LF10.T3 The queue, pure (LOC-6 a) `[x] done`
- Files: `core/local/lqueue.ts` (new); test `lf-lqueue` (new) "LOC-6".
- RED: property over random interleavings of `acquire`/`end`/timer/`kill` with a fake clock: never two holders; FIFO hand-over; the holder's re-acquire within `affinitySec` keeps the stream; `kill` of the holder hands over.
- GREEN: S44.

#### LF10.T4 `lqueue` builder `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` "lqueue".
- RED: `lqueueEvent` → every spec §2.4 `lqueue` field; `waiter`, `outcome` (`granted | aborted | timeout`)
  ∈ `ENUMS_V2`; `waitedMs` an integer; fails first: no builder.
- GREEN: the builder; `EVENTS_V2` += `lqueue`.
- As built: `lqueueEvent({now, name, waiter, holder?, waitedMs, outcome, sessionId?})`: `taskId` is the waiting session's name
  (`"main"` or the child's, as on `hint` lines), `waitedMs` rounded to whole ms (≥ 0), `sessionId` the main session's; `ENUMS_V2`
  += `lqueue.waiter`, `lqueue.holder` (both `main | child | review`) and `lqueue.outcome`. Consumers: PE-3 (pi-economics'
  `log-contract` renders `EVENTS_V2`/`ENUMS_V2`; a `LINE` template for `lqueue` there).

#### LF10.T5 The main in the queue (LOC-6 b) `[x] done`
- Files: `core/shell.ts`; test `lf-lqueue` "main".
- Depends: LF1.T0 (`pi-hooks` proved X33: pi awaits `before_provider_request` on the openai-completions
  transport) and X45 (whether the hook sees `ctx.signal`).
- RED: `fake-pi`: the main on the local model requests while a fake child holds the stream → its handler resolves only after the child's `end` + affinity; one `lqueue` line `waiter: "main"`; a cloud main never waits;
  Esc (`ctx.signal` aborted) while held → the waiter leaves, `outcome: "aborted"`; if X45 found no signal
  → the hold ends after `mainHoldSec` (600 s, fake clock) with `outcome: "timeout"` and the request proceeds.
- GREEN: S51 for the main.
- As built (after T6): `mainHold` (`core/local/holds.ts`) registers `before_provider_request`, `message_end` and `agent_end`
  once, at the first local-first start or switch (PRO-7: a cloud-first default has none, `local-default`'s inventory). The main
  waits when the session is local-first, it is no child, the queue is on and `ctx.model` is a local member's; `ctx.signal`
  (X45) ends the wait (`aborted`, or `timeout` for a `"timeout"` reason); `mainHoldSec` bounds it with or without a signal
  (D115, the owner's follow-up: first built bounding only a main without a signal, as LOC-6 then read; lf-lqueue "LOC-6 b
  mainHoldSec bounds the main's wait with a signal too (D115)" seen red against it). The handler returns `undefined` (the payload unchanged). Its assistant `message_end` (and `agent_end`) ends the
  main's request; an end of a main that holds nothing is ignored by the pure queue. RED: lf-lqueue "LOC-6 b" with manual timers.
  Known limit (review rv-lf10 m3): the main's compaction and branch-summary requests go through `agent.streamFunction` without
  `onPayload`, so they fire no `before_provider_request` and bypass the queue (a hooked child's are held by the actor's
  `hookSummaryStream`); documented in `docs/task-router.md` and spec LOC-6. Later: hold on `session_before_compact`, end on
  `session_compact` / `session_compact_failed`.
- rv-lf10 fixes: an early affinity timer re-arms the deadline, capped at `MAX_TIMER_MS` (M1); `mainHoldSec` and `affinitySec`
  validated (m1); an aborted assistant message of the holding main releases without affinity (m2); a session's role is
  forgotten at its kill and at a spawn of its name (n1).

#### LF10.T6 Children and qwen reviews in the queue (LOC-6 c) `[x] done`
- Files: `core/local/package.ts`, `core/local/overseer.ts` (local-member tickets); test `lf-lqueue` "children".
- Depends: LF7.T2; XR PS-1.
- RED: two local children's `beforeRequest`s → serialised; a qwen review ticket's request waits behind a child; `usage` with the same `requestId` ends a request; the fake aborts a held child (kill, pause) → it leaves the queue, the next waiter is granted at once, one `lqueue` line `outcome: "aborted"`; a hold past `hookTimeoutMs` → `outcome: "timeout"` (S51).
- GREEN: S51 for children and tickets.
- Requirement (D114's limit, review rv-lf7 I1): `beforeRequest` decides per request from `info.model`: it holds only when
  `byModel(settings.models, info.model)?.route === "local"` and returns the payload at once for any other model (a hooked
  child a failover retuned to the cloud); a local child without hooks (retuned from the cloud, or restored by the actor
  after a restart) is outside the queue: RED case for the cloud model returning at once.
- As built (done before T5, whose RED then has a real hooked child as the holder): the files moved with D114: the hooks are
  attached by the shell's policy wrapper (`requestHooks(settings, holds.beforeRequest)`, `core/local/api3.ts`), and the queue's
  impure side is `core/local/holds.ts` (`createHolds`: `hold(sid, signal?, boundMs?)`, `end`, `drop`, `beforeRequest`,
  `onEvent`), not `package.ts`/`overseer.ts`. A request joins the queue when `localQueue.enabled` and its `info.model` is a
  `route: "local"` member's. A child's granted request ends at the `usage` of its requestId; `kill`, `pause` and `error` of a
  session release at once (its waits leave `aborted`); a waiter's signal with reason `"timeout"` (the actor's `hookTimeoutMs`) →
  `timeout`, any other → `aborted`. Roles: `"main"`, a ticket child other than a fixer → `review`, else `child` (taken at the
  session's first request). Every queued wait writes its line, also one granted within the same millisecond (`waitedMs: 0`).
  Timers (the affinity deadline) use the shell's injected `sleep`.

#### LF10.T7 Docs `[x] done`
- Files: `docs/task-router.md` (the local queue, `affinitySec`, its relation to `slots`/`queueMaxSec`).
- As built: `docs/task-router.md` "The local queue (local-first)"; `docs/outcome-log.md` (the schema's owner) gains the
  `lqueue` row, its `taskId` and `sessionId`◊ notes and the v2 additions' list entry.

### LF11 — The merge queue and integration per level (design §5.2, §12.14, §12.16; gap 27)

#### LF11.T1 The lock, pure (MQ-1 a) `[x] done`
- Files: `core/local/mqueue.ts` (new); test `lf-mqueue` (new) "MQ-1".
- RED: property over random interleavings of acquire/release/abort across 3 targets: ≤ 1 holder per target; FIFO per target; an aborted waiter never becomes holder.

#### LF11.T2 Persisted waiters (MQ-4) `[x] done`
- Files: `core/local/mqueue.ts`, `core/shell.ts` (restore); test `lf-mqueue` "MQ-4".
- RED: entries replayed after a resume → the same waiters in order; a holder recorded without `release` → released at `session_start` (one `mqueue` line `outcome: "aborted"`).
- GREEN: `MQUEUE_TYPE = "task-router/mqueue"` exported.
- As built (D118): `createMergeQueue({append, now})` writes one entry per change (`enqueue` on a wait, `acquire` on a
  grant, `release`, `leave` on a waiter's abort); `restore(branch, live)` replays them, writes a `release` for each
  stale holder (a second restore finds the lock free) and returns them (`{target, node, waitMs}`); the waiters come back
  as dormant reservations (`snapshot().dormant`), dropped with a `leave` entry when `live` denies their node (the
  shell: absent from the tree, merged or abandoned). The shell restores after the tree and writes the `mqueue` lines
  (`log.mqueue`); the queue is on the shell's return (`mqueue`) for T5. A node abandoned during the session keeps its
  dormant reservation until the next restore (it blocks nobody).

#### LF11.T3 `mqueue` builder (MQ-5 a) `[x] done`
- Files: `core/outcome.ts`; test `lf-outcome` "mqueue".
- RED: `mqueueEvent` → every spec §2.4 `mqueue` field; `outcome` ∈ `ENUMS_V2`; `REASONS ⊇ ["conflict",
  "aborted-queue"]`; fails first: no builder.
- GREEN: the builder; `EVENTS_V2` += `mqueue`; `REASONS` += `conflict`, `aborted-queue` (X37d;
  consumer-visible: PE-3).
- As built: `mqueueEvent({node, target, branch, waitMs, outcome, rereview?, sessionId?})`, `taskId` = the node;
  `ENUMS_V2["mqueue.outcome"]` = the spec's five + D119's `revise`, `refused`, `error`; `reasonText` gains the two
  reasons' texts (pinned in `local-merge-refuse`); `docs/outcome-log.md` gains the `mqueue` row. No writer yet (T5, T7).

#### LF11.T4 Rebase and re-review (MQ-2) `[x] done`
- Files: `core/local/merge.ts`, `core/local/gitcmd.ts` (`rebase`, `rebaseAbort` ports); test `lf-mqueue-git` (new) "MQ-2".
- RED: real git: the parent moved after an approval → rebase → new tree → a second review (`rereview: true`); parent unchanged → the approval reused (no ticket).
- As built: the ports are on the git port `core/local/git.ts` (`gitcmd.ts` is the command classifier), optional like
  `rootCommit`: `rebase(dir, onto)` (`git rebase -q onto`; a failure returns the unmerged paths) and `rebaseAbort(dir)`.
  A local-first node behind its target is no longer refused `behind`: after the cheap refusals (stopped, open children,
  REV-8's dirty target) it is rebased in its worktree onto the target's tip, and the pipeline goes on with the rebased
  commit; a conflict is aborted and refused `conflict` (T6 adds the fix). The review line has `rereview: true` for a
  rebased node reviewed before (`node.reviewed`), as for CON-1's re-review. The approval key is unchanged (`commit`,
  `tree`). Test change: `lf-merge-target` "TREE-7 second sibling behind" keeps the `behind` text through a git port
  without `rebase`, then the sibling is rebased and merged. The parent moves in the test while the first review runs
  (as a sibling's merge would before T5's lock), so the approval stands and the ff fails.

#### LF11.T5 The queue in `request_merge` (MQ-1 b) `[x] done`
- Files: `core/local/merge.ts`; test `lf-mqueue-git` "MQ-1 ff".
- RED: real git: sibling A's `request_merge` holds the lock, its review blocked on a deferred the test owns;
  sibling B's `request_merge` is started and the test awaits B's `mqueue` entry `op: "enqueue"` (a barrier, no
  sleeps); the test resolves A's review → A merged, then B rebased and merged, both ff-only; the merged tree
  of each = its reviewed tree (fake overseer records the reviewed tree id); the order is asserted on the
  `mqueue` lines.
- GREEN: acquire → S45's steps → release in `requestMerge`, in local-first only.
- As built: the queue reaches the gate through the node deps (`NodeDeps.mqueue`, `NodeDeps.log.mqueue`; required, like
  `reviewArms`: the shell passes its restored queue, the rigs their own), so `install.ts` is unchanged. `requestMerge`
  resolves the branch as step 1 does, and a local-first node's request acquires the lock of its target's name (the parent
  node's branch, else the first main branch) before the pipeline reads any tip, so a waiter reads its target after the
  holder's merge (then T4's rebase); the lock is held across §3.4.3's "moved" retry and released after the `merge` line
  and the request's `mqueue` line (D119's outcome map: `merged`, `conflict`, `red` when a check ran red, `aborted`,
  `revise` for revise and fixer, `refused`, `error`; `waitMs` from the acquire call to the grant by the gate's clock;
  `rereview` when its review was one). The cheap refusals run inside the lock (D119 counts them). A waiter's abort is an
  `aborted` error without a line until T7. Rig: `merge-rig`'s review hook may return a promise (the test's deferred).

#### LF11.T5a Split files leave the root before its review (D85; owner, Q26) `[x] done`
- Files: `core/local/merge.ts`; test `lf-mqueue-git` "split files".
- RED: real git: a root whose tree holds `<plans.dir>/split/root.json` and a child's split file → after the
  rebase step, one commit on the root branch removes `<plans.dir>/split/**`; the review diff and the approval
  key (`commit`, `tree`) are those after the removal (no re-review after the approval); the main branch's
  tree after the merge has no `split/` path; a node→parent merge keeps its split files.
- GREEN: `dropSplitFiles(worktree)` between the rebase and the checks, for a target that is a main branch.
- As built: `dropSplitFiles(git, worktree, plansDir, branch)` in `core/local/split.ts` (beside `commitSplit`): it deletes
  `<plans.dir>/split/` in the root's clean worktree and commits the path alone (`commitPath`, hooks run; message
  `task-router: the split plans leave <branch> (D85)`); no split file: no commit (so a retry keeps its commit and its
  approval); a refused commit restores the files and is the merge's `git` error. The gate calls it for a local-first
  node whose target is the main branch, after T4's rebase and before the plan, size, scope and check steps.

#### LF11.T6 Conflict or red → a bounded local fix (MQ-3) `[x] done`
- Files: `core/local/mqfix.ts` (new), `core/local/merge.ts`; test `lf-mqueue` "MQ-3".
- RED: a conflicting rebase → `rebase --abort`, lock released (the next waiter proceeds), one fresh local child spawned with the fix card (`cwd` = the node's worktree), no cloud ticket; the fix's failure → the ladder's first step.
- As built: `mqFix(pkg)` in `core/local/mqfix.ts` is the gate's `mqfix` port (`install.ts` passes it with the package ports):
  the ladder's `respawn` with the step name `mqfix` (the node's package children killed, a fresh package child that the
  spawn policy places in the node's worktree at the local member, the package's card; its message: the package, the
  failure and `mqfixAsk`). The gate notes the conflict (after `rebase --abort`) or the red check (when the `verify` breaker
  did not trip) and acts after the lock's release, in `requestMerge`: the node's first one records the new tree op
  `mqfix` (`node.mqfix`, so a resume keeps it; as LF8.T18's `batch` ops, an op beside spec §2.2's list) and spawns the
  fix; a later one, or a fix that cannot start, enters the ladder (`reason` `conflict` or `check`). The refusal's detail
  names the fix child or the ladder's step. Without the port (rigs) the refusal stays as before. Tests: `lf-mqueue`
  "MQ-3" (the shell: a conflict, the fix child's placement, no review, the ladder at the second conflict) and "MQ-3 red"
  (the merge rig: the waiter merges after the red holder's release; the second red enters the ladder).

#### LF11.T7 Abort leaves the queue (MQ-5 b) `[x] done`
- Files: `core/local/merge.ts`; test `lf-mqueue-shell` (new).
- RED: an aborted `request_merge` (signal) while waiting → `mqueue` line `outcome: "left"`, the queue without it; each merge → one line with `waitMs`, `rereview`.
- As built: a waiter whose signal aborts gets `status: error (aborted-queue)` with T3's text naming the target, writes
  its `merge` line (`reason: aborted-queue`) and one `mqueue` line `left` (its `waitMs` until the abort); the queue
  writes its `leave` entry. The test (the shell, `fake-pi`'s `callTool` takes the call's signal) holds the first
  sibling in its checks through the shell's `run` seam and checks the four lines: a revise, the left waiter, the
  holder's merge and the re-reviewed (rebased) merge.

#### LF11.T8 Checks per level (TREE-8) `[x] done`
- Files: `core/local/levelchecks.ts` (new), `core/local/merge.ts`; test `lf-integration` (new).
- RED: a parent with two merged children → the queue's checks step runs the parent's and both children's checks (deduplicated) on the rebased tree; a red child check → the ladder; property: no merge refused for size.
- GREEN: D76.
- As built: `checksFor(node, own)` (pure) = the node's checks, then the `check` of each child of its split in `node.merged`
  (split order; direct children only), each command once; step 5 runs them for a local-first node in its worktree after
  the rebase (and the root's split-file commit), each vetted as the branch check is. A red child check is step 5's red:
  MQ-3's one bounded fix, then the ladder (`reason: check`). The size property (three seeded levels of up to 2100
  lines under a 20-line `maxDiffLines`) holds since SIZE-8 (LF5): it is a guard, green from the start.

#### LF11.T8a The integration's reviewer (CON-13 a) `[x] done`
- Files: `core/local/integration.ts` (new); test `lf-integration` "reviewer".
- RED: combined diff `target..tip` of 40 lines in `*.md` + tests → inert-like reviewer; 200 standard lines
  → the large tier's reviewer (Opus); one elevated file → elevated (Opus fresh + orthogonal check); property:
  `integrationReviewer(d) = reviewer({cls: classify(d.files), actual: tierOfLines(d.lines), inertLike, review:
  arms})` ∀ generated diffs (the leaf table, S39, S50).
- GREEN: `integrationReviewer(diff, policy, arms, {strategy, ctx})`: the strategy and the classifier's context arrive as a parameter (NR-6: `core/local/` reaches strategy parts only through the composition).

#### LF11.T8b The integration contact in the queue (CON-13 b) `[x] done`
- Files: `core/local/integration.ts`, `core/local/merge.ts` (S45's review step by kind); test
  `lf-integration` "contact".
- Depends: LF8.T2, LF8.T4.
- RED: real git + overseer rig: a node with two merged children, combined 160 lines, no arms → one ticket
  for the combined diff with the chosen reviewer, one `contact` line `kind: "integration"`,
  `node.contacts.integration` +1, `review.role = "integration"`; approve → ff into the parent; revise → the
  ladder's first step for the node, never `split` (TREE-10); an unchanged tree on a retry reuses the approval
  (MQ-2).
- GREEN: `points(n, arms).integrationReview` ? `integrate(node, ports)` : the next task's path.
- As built: no separate `integrate`: a local-first node with merged children (`node.merged` not empty) takes step 8 by
  kind: role `integration` (its prompt in `overseer.ts`'s `PROMPT`; `RunRole` keeps out only `fit`), the reviewer
  `integrationReviewer` over the combined numstat with the policy at main's tip (`policyAt`, which `classOf` now uses),
  one counted `contact` of kind `integration` (it sets `node.reviewed` as a review contact does), the approval keyed
  as a leaf's (MQ-2's reuse). A binding revise counts a rejection and enters the ladder at once (no E10 rounds); the
  ladder itself never splits a node with a merged child (TREE-10). D120: the diff body leaves out `batchOnly`'s files
  (`integration.ts`: the reviewed batches' ranges against the other segments of `node.base..` the tip before the
  rebase; a batch off that history covers nothing, a git failure leaves nothing out), named in the input's
  `Batch-reviewed (CON-9: in the numstat, not in the diff): …` line (`ReviewFacts.batched`; the over-cap input too);
  only on a first read (a re-review since `node.reviewed` reads its own range). lf-batching "CON-9" now gives the
  parent 150 lines of its own so its integration review is due and checks the body; rv-lf8's note is resolved.
  Until T8c every such node took the integration review.

#### LF11.T8c Checks only without a review point (CON-14, TREE-8) `[x] done`
- Files: `core/local/merge.ts`; test `lf-integration` "checks only".
- RED: a node with merged children, combined 90 lines standard, no arms → level checks green → merged with
  zero tickets, no `review` line, `merge.reviewId` absent; checks red → the ladder; property over (lines,
  class, E8): a ticket is issued iff `points(...).integrationReview`.
- GREEN: the `else` branch of S45's review step for nodes.
- As built: `points({depth, kind, children, cls, lines}, arms)` with the combined diff's class and actual lines and the
  session's arms; no `integrationReview` → no step 7 lookup (an earlier approval is not reused: `merge.reviewId` stays
  absent), no step 8, no contact, no spot unit (the inert one stays the inert merge's); REV-3's orthogonal-check
  refusal of an elevated change still applies (E8 off). The red case is TREE-8's (MQ-3's fix, then the ladder). The
  property runs the eight cells of (E8 on/off, ≤ or > 150 lines, standard or elevated) with seeded sizes. Tests that
  needed a parent's own review (lf-reviewer-gate and lf-arms-shell "… two draws", lf-mqueue-git "split files") give
  the child 160 lines; lf-batching's E4-off, revise and resume cases lose the parent's review (30 lines).

#### LF11.T8d Over-cap integrations (CON-13 c, SIZE-8) `[x] done`
- Files: `core/local/integration.ts`; test `lf-integration` "over-cap".
- RED: a combined diff of 900 lines → the review input = numstat + the level checks' output + the riskiest
  hunks within `overCapBytes` (design O3), `review.overCap = true`, the reviewer = the `over` row (Opus); the
  contact is counted (`node.contacts.integration` +1, one `contact` line); never the `diffBudget` refusal.
- GREEN: reuse `overCapInput` (LF5.T10) with the level checks' output.
- As built: no code of its own: T8b's integration is step 8, whose SIZE-8 path (`overCapReview`: the facts, the
  numstat, step 5's checks with their output, the riskiest hunks within `overCapBytes`) and `overCap: true` apply as for
  a leaf; `integration.ts` is unchanged. The test was red before T8b and against the planted violation (`overCap` off
  for an integration); the §11 rows of lf-mqueue (the lock released at once: "MQ-1 ff" fails, "MQ-3 red" times out),
  TREE-8, CON-14 and over-cap are ticked.

#### LF11.T9 The fit check (TREE-9) `[x] done`
- Files: `core/local/fit.ts` (new), `core/local/install.ts`; test `lf-fit` (new).
- RED: the last child merges → one fresh local child with the fit brief and `submit_fit`; `miss` → op `fit` (a `fix` child added), one message to the main, the merge stands; `fit` → nothing; a failed fix package → the ladder's first step.
- As built (D126): `core/local/fit.ts` holds `submit_fit` (`FIT_SCHEMA`, `fitCheck`: a miss needs a reason, no blank one;
  `fit` is the review line's `approve`, `miss` its `revise`), `fitDue(node)` (open, split, every split child in `merged`, no `fit`
  contact, no fix package yet), `fixChild` (slug `fix`, `fix-2`, …; goal from the reasons ≤ 400; the combined numstat's paths
  without the split files, ≤ 30, else the children's files; estimate the session tier's budget, `code`; the node's check),
  `fitInput` (goal, check, split, numstat, diff cut at 60k characters) and `fitCheckRun`: one overseer ticket, role `fit`
  (`PROMPT.fit`; `RunRole` is every role now), the local reviewer (`choice` qwen, `binding: false`), cwd the main checkout,
  worktree the node's, `retryTransient`; one counted `fit` contact (the session tier, the numstat's class); a miss on a node
  still open applies op `fit` (the tree marks `node.fitFix`) and sends one `task-router/fit` message (steer, wakes the main).
  `merge.ts` sets `seen.fit` when a local-first merge completes its parent's split and calls the new port `MergePorts.fit` after
  the merge line (like the spot unit); `install.ts` runs it in the background with the spot-checks. `start_branch` gives the
  package `parent.fitFix` names kind `fix`; the ladder driver writes reason `fit` on a `fix` node's ladder lines. decision
  (lf11): the trigger is a merge only, so a split whose last child is abandoned instead of merged gets no fit check. Test
  `lf-fit` (6; red: no `fit.ts`; the §11 row's planted violation, the fit awaited and a miss refusing, failed "TREE-9");
  `local-overseer` "review F3" knows `submit_fit`.

#### LF11.T10 Docs `[x] done`
- Files: `docs/task-router.md` (the merge queue, per-level checks, the fit check).
- As built: `docs/task-router.md` gains "The merge queue and integration per level (local-first)" (the queue and its restored
  reservations, the rebase, the one bounded fix, checks per level, the integration review, the fit check); "Merges" points
  there for a node behind its parent; "Contacts" names the integration review and the fit check. `docs/outcome-log.md`'s
  `ladder` row says what `check`, `conflict` and `fit` mean now.

#### LF11 review rv-lf11 (ACCEPT; the minors fixed before the merge)
- M1: `Git.rebase` is one optional pair `{run, abort}`; an abort that fails is a `git` error (no new reason) naming the
  worktree, the conflicts and the abort's error, and asking for `git rebase --abort` there; no MQ-3 fix is spawned on it. Test
  `lf-mqueue-git` "MQ-2: a failed rebase --abort is a git error naming the worktree".
- M2: no ladder step inside the merge lock. The pipeline records the entry (`Seen.ladder`: an integration revise, a leaf's rounds
  used up, a batch revise) or the red run `verify` counts (`Seen.verify`); `requestMerge` takes them after `release()`
  (`followUp`: a `verify` trip first and alone, then MQ-3's fix or its ladder, then the review's entry), the details as before. A
  throw there keeps the refusal. The merge and `mqueue` lines now precede the ladder's. Test `lf-mqueue-git` "MQ-1: the ladder
  is entered after the lock's release" (all four sites, red before).
- M3: `fixOrLadder` treats a throwing `mqfix` spawn as a failed one (the op already spent the fix): the ladder follows, the detail
  says "the fix could not start: <error>". Test `lf-mqueue-git` "MQ-3: a fix whose spawn throws → the ladder".
- M5 (a test only): `lf-integration` "contact: CON-9 (D120) on a rebased root: …": main moves after the batches, the root is
  rebased by its merge and its split file leaves in its own commit; the body still omits the batch-only file. Green on arrival
  (it pins T8b's behaviour); planted violation: `batchOnly` up to the rebased `commit` instead of the pre-rebase `tip` → red.
- M4 (choice: recorded rebases, not patch-ids): each router rebase of a node appends the tree op `rebase` {node, from: its HEAD
  before, to: after, onto: the target's tip}; `Node.rebases` = [{base (its base then), from, to}] (replayed on resume).
  `batchOnly` reads the node's eras (`erasOf`: first base..first `from`, each `to`..next `from`, last `to`..the commit under
  review) and runs T8b's segment rule in each; covered and other files are unions over the eras. A rebase's replayed commits
  begin the next era, so they are not read twice. A rebase outside the router (the MQ-3 fix child resolving a conflict) is not
  recorded: its batches lie on no era and cover nothing (more review, the safe direction). Test `lf-integration` "contact:
  CON-9 (D120) after an earlier request's rebase: …" (a red root check after the first request's rebase, the integration in the
  second).
- M6: the op `rebase` also sets the node's `base` to `onto` (the target's tip), so the readers of `base..HEAD` (corrective's
  focal diff, the ladder's hand-off class, the fit check, the size hints) read the node's own work only; D120 keeps the first
  base in `rebases[0].base`. The branch record's `base` is not the node's and stays. Test `lf-mqueue-git` "MQ-2: a rebase moves
  the node's base to the target's tip" (also after a replay).
- M7: the merge that completes a split says so: "a fit check of <node> runs in the background (advisory, TREE-9): a miss
  arrives as a message". A miss while the node holds or waits for its target's lock (`FitPorts.merging`, install: the merge
  queue's snapshot; `NodeDeps.mqueue` picks `snapshot` too) is its contact only, like one on a node no longer open: no op `fit`,
  no message. Test `lf-fit` "TREE-9: a miss while the node merges up → its contact only".
- N1: a holding's release keeps its `Lock`; after a restore replaced the lock (and released the holding) it does nothing, and
  `tidy` drops only the map's own lock. Test `lf-mqueue` "MQ-4: a release after a restore under the holder is harmless".
- N3: `dropSplitFiles` decides on the tracked split files (`Git.lsFiles` takes an optional path); an ignored stray alone is no
  split file (it was a permanent `git` error). Test `lf-mqueue-git` "split files: an ignored stray is none".
- N6: a request whose signal is aborted before it asks for the lock is a plain `aborted` error with no `mqueue` line or entry
  (`left` stays for a waiter that left). Test `lf-mqueue-git` "MQ-5: a request aborted before it queues → aborted, no mqueue
  line".
- N8: docs/task-router.md says when a reservation goes: the next session start drops those of nodes merged or abandoned.
- Not taken (reasons): N2 (one lock per branch name across repositories over-serialises but is safe; a multi-repository tree
  is not in scope, and the key is in the persisted entries); N4 (re-offering due fit checks at `session_start` is a new
  trigger, beyond D126's "after the last child's merge": a later decision); N5 (the "moved" retry follows a HEAD move after
  this call's review, so its second pass is a re-review as well: the sticky flag is right in every reachable case); N7 (a
  stale holder's `waitMs` counts from its node's first ask, across a restart: a metric of a rare path, the restore keeps no
  per-session clock); N9 (the `request_merge` description is shared by both profiles and is model-facing text of every
  session; local-first's answers name the queue, the rebase and the absent size refusal: a change belongs to a prompt pass).

### LF12 — Thinking budget per request; context values (design §5.7; gaps 19, 20)

#### LF12.T1 Child effort (LOC-2) `[x] done`
- Files: `core/local/package.ts`, `core/strategy/local-first.ts` (`child`); test `lf-thinking` (new) "LOC-2".
- RED: child arms `{E12: "medium"}` → `thinkingLevel: "medium"`; absent → `xhigh`; the main stays at LF3.T6's
  `xhigh` (LOC-2: this task does not touch it); the default members table unchanged (D71; `router-golden`
  green).
- GREEN: `child(arms).thinkingLevel` in the placement's `PolicyResult`.
- As built: `child` (pure, `core/strategy/limits.ts`, wired in `local-first.ts`) = `{effort, budget?, brief: "full"}`: `medium` iff
  `E12 = medium`, else `xhigh`; `budget` = E13's level in tokens (`<n>k` = n × 1024) only within `medium`; `brief` stays `full` (LF13).
  The draw is made where LF8.T9 put the effort: `start_branch` writes the node's `effort` from `child(childArms(node))`
  (`NodeDeps.childArms`, the shell's: `armsFor("child", "<session>:<node>")`, the snapshot's deterministic draw), and the placement
  runs the node's effort (`Placement.effort`, `policy.ts`; the same lines as LF8.T9's). decision (lf12): no `package.ts` change beyond
  that: the draw is the node's, so a ladder retry (LOC-4) and a re-spawn keep it. Nothing enables E12 in code (D63), and its `from`
  (0.5.0) keeps it off before R3; the spawn line's `arms` for E12/E13 and E13's medium-only draw are LF15.T1's. Test `lf-thinking`
  "LOC-2" (red: `child` threw "not yet"; a medium draw ran xhigh).

#### LF12.T2 Build verification (LOC-3 a) `[x] done`
- Files: `core/local/thinking.ts` (new); test `lf-thinking` "supported".
- RED: `/props` fixtures: build 10964 + end tag → true; 10963, no tag, or unknown → false.
- As built: `budgetSupported(facts)` (`core/local/thinking.ts`) reads LF10.T2's `ServingFacts`: `build ≥ BUDGET_BUILD` (10964) and a `templateEndTag`; `"unknown"` (no injected `fetch`, NR-5) or an absent fact → false. The fixtures go through `createServing`, so the `/props` parse is covered end to end. Red: `core/local/thinking.ts` missing.

#### LF12.T3 Payload rewrite (LOC-3 b) `[x] done`
- Files: `core/local/thinking.ts`; test `lf-thinking` "payload".
- RED: S46: `16k` → `thinking_budget_tokens: 16384` (field from the registry's compat, X36); `unbounded` → unchanged; unsupported → unchanged + one `budget-unsupported` note per session.
- As built: `createThinking({local, facts, field, note})` → `rewrite(payload, model, budget)` and `reset()` (`core/local/thinking.ts`): no budget
  (`unbounded`, an xhigh child) or a non-local model → the payload as given; else `withBudget` (S46: a copy with the field; anything but a plain object
  comes back as given) iff `budgetSupported(facts)`; otherwise the payload as given and `BUDGET_UNSUPPORTED` through `note`, once per session. A
  facts failure counts as unsupported. The field: first the registry's `compat.thinkingTokenBudgetField` (`budgetField`), since D117 (X36, rv-lf12 N1) always
  `BUDGET_FIELD` = `thinking_budget_tokens` (no registry read; `budgetField` and the shell's registry are gone). decision (lf12): the note is a user
  notice (`ui.notify`, as the other `task-router:` notices), not an outcome-log line: no schema change. Plant seen: the support check
  skipped → "LOC-3 payload: an unsupported server …" fails.

#### LF12.T4 Wiring into `beforeRequest` (LOC-3 c) `[x] done`
- Files: `core/local/package.ts`; test `lf-thinking` "LOC-3".
- Depends: LF10.T6; XR PS-1.
- RED: a medium child's every request (fake API 3) carries the field; the hook composes with the queue (LF10.T6): wait first, then rewrite; an aborted hold returns the payload unchanged (S51).
- GREEN: `beforeRequest = (p, info) => lq.hold(info).then(() => rewrite(p))`.
- As built: the composition is the shell's (`policy` wrapper, `core/shell.ts`), not `package.ts`: since D114 the hooks are attached there
  (`requestHooks(settings, …)`). `afterHold(hold, rewrite)` (`core/local/thinking.ts`) = hold first (`holds.beforeRequest`, LF10.T6), then the rewrite
  of the payload it let through; a hold whose `info.signal` aborted (kill, pause, Esc, the actor's timeout) answers the payload as it came (S51).
  A hooked child's budget is fixed at its spawn: its result's `thinkingLevel` is `medium` and `meta.node` names its node →
  `strategy.child(childArms(node)).budget`; every other child (xhigh, no package) has none. The rewrite decides per request from `info.model`
  (a hooked child a failover retuned to the cloud gets nothing, no note). Ports: `registry` = the main session's `ctx.modelRegistry` (taken at
  its `session_start`, X36); the server's facts per member `health` URL through the new `Deps.servingFetch` (LOC-8, NR-5: `serving.ts` was
  waiting for this reader; `index.ts` injects `globalThis.fetch`, the one place; a harness without it: `unknown` → one `budget-unsupported`
  notice, no read); the note goes to `ui.notify` once per session (reset at `session_start`). Test `lf-thinking` "LOC-3 …" (red: the
  payload came back without the field). Plant seen: the `signal.aborted` guard dropped → the S51 case fails.

#### LF12.T5 Children's soft hint (LOC-5 a) `[x] done`
- Files: `core/local/childtrips.ts`; test `lf-context` (new) "child soft".
- RED: a package child's `contextTokens` (`AgentInfo`) passes E14c (64k) → one context hint; 32k under `E14c=32k`.
- As built: `context(base)(arms)` (`core/strategy/limits.ts`, wired in `local-first.ts`, where the last `notYet` stub went) =
  `{childSoft, mainSoft, mainFold, uncached}`: E14c/m/f/b's level in tokens (`<n>k` = n × 1024), else `settings.localFirst.context` (this also
  covers LF18.T2's RED, "E14"). `createChildContext` (`core/local/childcontext.ts`) reads `AgentInfo.contextTokens` (`api.list()`) at each `turn` event
  of a package child (shell `onEvent`, beside SIZE-5's `packageTurn`): past the value (`contextSoft`, armed again below it) → one
  `<router-hint trip="context-soft">` message to the child and one `hint` line (`taskId` = the child, `stage: hint`, `count` = its hints so
  far); on only while the session is local-first and `hints` are on; a kill forgets the child. decision (lf12): a new file, not
  `childtrips.ts` (LF8.T7 extends it in parallel), and no tripwire guard: a local-first package child has none today (the policy composes
  `childGuard` in legacy local mode only), so the turn event is the one hook. `HINT_TEXT["context-soft"]` reads a whole number of KiB in KiB
  (`kLabel`: 98304 → "96k", 65536 → "64k"; the legacy 32000 stays "32k"). Test `lf-context` "LOC-5 context(arms)", "LOC-5 child soft …" (new
  `test/pkg-rig.ts`: a local-first session at API 3 with a package node; `lf-thinking` uses it too).

#### LF12.T6 The main's soft hint (LOC-5 b) `[x] done`
- Files: `core/local/install.ts`; test `lf-context` "main soft".
- RED: local-first main → hint at 96k (not `hints.contextSoftTokens` 32000, which legacy local mode keeps).
- As built: `install.ts` `soft()` reads the limit from the strategy (`context(arms).mainSoft`, E14m: 96k, or 64k) while the session is
  local-first (`d.nodes.localFirst()`), else `hints.contextSoftTokens` (legacy local mode, unchanged text and value). decision (lf12, spec
  silent): the local-first main's `context-soft` text names no fold ("Context is above 96k tokens. Finish the package in hand; the router
  names the point to fold.", `mainSoftText`): the legacy text says "Fold finished work", which LOC-5 c forbids inside a package; the trip and
  the `hint` line are the same. The engine's own cooldown (`hints.cooldownCalls`) and count (`n` = detections since progress) apply.
  Test `lf-context` "LOC-5 main soft …" (red: the hint came at 32k; E14m ignored).

#### LF12.T7 The fold hint (LOC-5 c) `[x] done`
- Files: `core/local/install.ts`; test `lf-context` "fold".
- RED: the main above 96k inside a package (a node `active` with a running child) → no fold hint; at a package boundary (a merge just done) → one; ≥ E14f → one regardless (X39: a hint only).
- As built: `contextFold(state, tokens, {mainSoft, mainFold})` (`core/local/foldhint.ts`, pure): a reading below the soft value re-arms
  both reasons and drops a pending boundary; at or above E14f → `limit` (armed once per stretch); a pending boundary with the context above
  the soft value → `boundary` (once per stretch); a boundary spent on a reading is gone either way. "Inside a package" is the absence of a
  boundary (no running-child lookup: the rule needs none). A boundary = a node merged since the last reading (the tree's merged count grew;
  the baseline is the tree as restored at `start`, so a resume is none). `install.ts` `fold(ctx)` runs at every main tool result and turn end
  and delivers a `Delivery` of its own (no engine: no cooldown, no steer stage), `n` = the session's fold hints so far. decision
  (lf12, owner-approved): a NEW trip `context-fold` (`TRIPS` appended; `HINT_TEXT` entry = the boundary text; `foldText` has both; the
  `hint` line: `taskId` main, stage `hint`). Consumers: PE-3 (pi-economics' `log-contract` renders `TRIPS`; the new `hint.trip` value
  needs no `LINE` template, the `hint` template exists). `docs/outcome-log.md` lists the value. X37 (d): `local-hints-engine`'s pinned
  texts gain `context-fold`. Test `lf-context` "LOC-5 fold …". Plant seen: the boundary requirement dropped (the fold fires above the
  soft value anywhere) → the "inside a package" cases fail.

#### LF12.T8 The uncached breaker (LOC-5 d) `[x] done` (the main's half; the child's half with LF8)
- Files: `core/local/childtrips.ts`, `core/local/install.ts`; test `lf-context` "uncached".
- Depends: LF7.T2; XR PS-1 (children's `usage`); X34 first.
- RED: a child's `usage` with `input + cacheWrite ≥ 65536` → trip `uncached` (ladder); the main's `message_end` usage → a hint to the main (the main has no ladder).
- As built (main): `install.ts` `usageHint` on `message_end` (the hints component, local-first sessions, no child): an assistant message of a
  local member (`provider/model` of the message, `byModel` route `local`) whose `usage.input + usage.cacheWrite` ≥ `context(arms).uncached`
  (E14b: 64k or 32k) queues one `uncached` delivery (`n` = the session's, `uncachedText`), delivered at the next tool result; `cacheRead` does
  not count. decision (lf12, owner-approved): a NEW trip `uncached` on the `hint` line (`taskId` main); LF8 adds the same value for children
  (`BREAKER_TRIPS`): the merger keeps one entry in `TRIPS`. decision (lf12, spec silent): local main only (a cloud main's cache writes
  are not a re-prefill). Consumers: PE-3 (as T7: `TRIPS` grows by `uncached`; the `hint` template covers it); `docs/outcome-log.md` lists
  it. **X34 resolved**: pi's usage for llama.cpp has `input` = the prompt tokens the server evaluated, net of the cached ones (the meter's
  local lines: `input` = `promptN`, `cacheRead` = `cacheN`, `cacheWrite` = 0; e.g. `input 50736, cacheRead 11860`), so D72's sum
  `input + cacheWrite` needs no correction. The `message_end` hook is registered only with the work tree on (`localFirst.experimental`) and
  the hints on, once, at install or at the first switch to local-first (PRO-7); the legacy local mode's pinned hook list (`local-hints`) is
  untouched (NR-7; the first version registered it for every hints session and the full loop caught it). Test `lf-context` "LOC-5 uncached
  (main) …" (a cloud-first start that switches).
- **Blocked, not built (child half)**: a package child's `usage` ≥ E14b → trip `uncached` → ladder is LF8.T7's `createBreakers` (counts
  `uncached` per request from the `usage` event) + LF8.T8's ladder, both only on branch lf8. They read the limit from
  `settings.localFirst.context.uncachedBreakerTokens` (`install.ts` `limits: () => ({ ...breakers, uncached: … })`); after lf8 merges the
  E14b arm is the one-line swap `uncached: d.nodes.strategy.context(d.nodes.arms()).uncached`, with a RED in `lf-context` (a session with
  `E14b = 32k`: a child `usage` of 33k trips, of 31k does not).
- As built (child half, on lf8 after its rebase onto LF12): `install.ts` passes the breakers `uncached: nodes.strategy.context(nodes.arms()).uncached`
  (E14b, else `localFirst.context.uncachedBreakerTokens`); test `lf-context` "LOC-5 uncached (child): E14b = 32k …" (red: the
  settings' 64k did not trip at 33k).

- **rv-lf12 fixes** (review ACCEPT, no Major; owner: red first, one commit per finding):
  - M1 (T7, supersedes "no running-child lookup" above): the boundary is raised only when no listed agent is `running` with a placement
    `policyMeta.node` that is an `active` node (siblings run in parallel; a fold would queue their requests behind a re-prefill).
    Test `lf-context` "a merge while a sibling package's child is working" (`pkg-rig` `second`: a sibling package `auth.list`).
  - M2 (T3): `withBudget` leaves 1024 tokens of `max_tokens ?? max_completion_tokens` for the answer like pi's
    `clampThinkingBudgetToAnswerRoom` (no field when nothing is left).
  - M3 (T8): `core/local/uncachedhint.ts` (pure): one hint per stretch (a request below E14b re-arms), none for the session's first
    request (`session_start` resets), a request whose prompt (`input + cacheRead + cacheWrite`) is smaller than the last one's (a fold) or
    the first local request after one on another model. The text ends "fold only where the router names the point" (consistent with
    `context-fold`). Consumers: PE-3 (no new key or value; the `uncached` hint line is rarer).
  - M4 (T3): a medium child whose E13 budget did not go out has one `hint` line per child, trip `budget-unsupported` (taskId the child,
    stage `hint`, count 1): an unsupported or unverified server, no room for an answer under it, or no request hook at API 2 (at the
    spawn). decision (lf12, the smallest way: a value of an existing event): `TRIPS` is appended; Consumers: PE-3 (log-contract renders
    `TRIPS`; the `hint` template covers it); `docs/outcome-log.md` lists it. `createServing` does not keep a read with no answer (status 0:
    the next request reads again); the note is `BUDGET_UNVERIFIED` ("could not verify") when the build was not read, else
    `BUDGET_UNSUPPORTED`; each once per session.
  - M5: `NodeDeps.childArms` is required (typecheck-task-router was red on the two rigs that omit it).
  - M6: `nodeEffort` (`core/local/package.ts`): a node's stored `medium` stands only while E12 still draws `medium` for it (`LocalFirstView.childArms`);
    a node saved before LF12 (`medium` was dead data) runs xhigh with E12 off; a ladder-raised node (xhigh) stays xhigh. The rule is
    applied at the placement, not at the tree replay: the arm snapshot is restored after the tree.
  - M7: a boundary at exactly the soft value is spent at that reading.
  - Nits: N2 (outcome-log: what `count` is for the new trips), N3 (the `message_end` hook registers for `d.nodes?.localFirst()`), N5
    (`ContextBase` from the settings type), N8 (`childSoftText`: a package child is told to wrap up, not to hand off with a task card) done.
    N4 recorded: in the legacy local mode `kLabel` renders a `hints.contextSoftTokens` that is a whole multiple of 1024 in KiB (65536 →
    "64k", was "66k"; X37). N6 rejected: E13 is bound to the node's E12 draw (`child(arms).budget` exists only within `medium`), so a forced
    `medium` spawn gets what the unforced child of that draw would; a `budget` on the node would need a Node field and a tree op (hot files).
    N7 rejected: the `/props` read is bounded (5 s) and kept once answered; a server too slow to answer is the one the stream belongs to.
    N1 decided (owner, D117): once the server is verified as llama.cpp the field is always `thinking_budget_tokens`; pi's compat field and
    alias are not read. `budgetField`, `BUDGET_FIELDS`, `DEFAULT_BUDGET_FIELD`, `RegistryModel.compat`, `ThinkingDeps.field` and the shell's
    `registry` variable are removed; `lf-thinking` has a registry naming `thinking_budget` and still sees `thinking_budget_tokens`.
    Consumers: none (no log line carries the field).

#### LF12.T10 Local-first leaves the experimental gate (PRO-9 b, D81) `[x] done`
- Files: `core/settings.ts`, `core/profile.ts`; test `lf-settings` "PRO-9", `lf-profile` "PRO-9".
- Depends: LF8, LF10, LF11 complete (the ladder, the local queue, the merge queue).
- RED: `{profile: "local-first"}` without `experimental`, API 3 → local-first, no problem; API 2 → refused
  (D88, the XR-2 notice), cloud-first; LF3.T2's PRO-9 a case changes to this expectation (reason: D81, the
  gate ends at 0.5.0). Review rv-lf7 M2: `lf-api3` "XR-2" gains `/profile local-first` at API 2 without the flag →
  exactly `[[REFUSED(2), "warning"]]`, cloud-first, no `task-router/profile` entry and no `profile` line (the shell's
  gate composition, unreachable while PRO-9 answers first).
- GREEN: drop the experimental requirement; `experimental` keeps only its API-2 preview meaning.
- As built: `localFirstGate`, `LOCAL_FIRST_OPEN` and the `version` argument of `validateProfile` are gone from `core/settings.ts` (the gate was
  already version-keyed from 0.5.0; now it does not exist at any version), `restore` of `core/profile.ts` loses its `say` argument (a stored
  local-first entry stands) and `/profile`'s gate is XR-2's alone. In `core/shell.ts` the two wirings that still read `settings.localFirst.experimental`
  are open: the placement view (`localFirst`) always, the work tree's `nodes` outside the legacy local mode (PRO-7, D59: that mode's profile never
  changes and its tool set is pinned, `lf-profile` "PRO-7 legacy local mode"). The green run's one regression was a pin of the old behaviour:
  `lf-start-model` "PRO-5" listed `{profile: "local-first"}` as a gated sample; it now starts like `XP`. Tests: `lf-settings` "PRO-9" (any version,
  any flag value), `lf-profile` "PRO-3" (the stored-entry property without the gate), "PRO-9 restore" and "PRO-9" (API 3 switches; API 1/2 gets
  the actor's refusal, no gate text), `lf-tree` "PRO-9 b" (the tree and its tools without the flag at API 3: red at the shell after the settings
  went green), `lf-api3` "XR-2" (rv-lf7 M2: `/profile local-first` at API 2 without the flag → exactly `[[REFUSED(2), "warning"]]`, no entry, no
  `profile` or `session` line) and "XR-2 API 3 without the flag". Docs: `docs/task-router.md` (profile row, "Routing profiles"), spec PRO-9, §2.1 rows,
  README, the module option's text. Consumers: none (no line, key or value changes).

#### LF12.T9 Docs `[x] done`
- Files: `docs/task-router.md` (thinking arms, the budget field, context values). Then LF15 and release R3.
- As built: `docs/task-router.md` "Thinking and context (local-first)" (the arms, the budget in the request and its verification, the context
  values and the three hints); `docs/outcome-log.md` lists the `hint` trips `context-fold` and `uncached` (T7, T8). LF12.T10 (the gate) waits for
  LF8, LF11 (owner's order).

### LF13 — Lean children (design §5.7, E18 mechanism; gap 28)

#### LF13.T1 Lean brief and tools (LOC-7 a) `[x] done`
- Files: `core/strategy/brief.ts` (new), `core/strategy/local-first.ts`; test `lf-lean` (new) "brief".
- RED: S47; property over random package contracts: the contract lines are in both `full` and `lean`; lean tools ≤ 12.
- As built: `core/strategy/brief.ts` existed (SIZE-9's `budgetLine`); `lean(brief)` and `LEAN_TOOLS` (9 tools) are added to
  it, re-exported by `local-first.ts` (NR-6). The lean system prompt is a preamble plus the brief unchanged, so every
  contract line is in it (property: 200 seeded contracts, seed 47). Red: `test/lf-lean.test.ts` did not load (no export),
  committed as `b60a9a9`; green `7466a62`.

#### LF13.T2 Lean placement (LOC-7 b) `[x] done`
- Files: `core/local/package.ts`; test `lf-lean` "LOC-7".
- Depends: LF7.T2; XR PS-1.
- RED: `{E18: "lean"}` → `systemPrompt`, `tools`, `contextFiles: false` in the policy result; `full` → none of them; API 2 (the experimental preview) → `full` + the XR-2 notice.
- GREEN: spread `lean(brief)` into the placement's `PolicyResult` when `arms.E18 === "lean"`.
- As built: the placement carries `lean` (instead of `brief`) when the local-first view's `api3` is set and
  `strategy.child(arms).brief === "lean"`; `policy.ts`'s `result()` spreads it after `toolsFor` (its `tools` win; the file
  guard of `edit`/`write` stays). `limits.ts` `child().brief` now follows E18 (not in the task's file list). `shell.ts` adds
  `api3: api3Of(api()).level === 3` to the view (the one shell edit). The lean arm also covers a `t2` package child on the
  cloud (the factor's unit is the package child). Full node suite 1456/1456 green. The XR-2 notice is the existing one
  (`requireApi3`), not a new line.

#### LF13.T3 Docs `[x] done`
- Files: `docs/task-router.md` (lean children).
- As built: a "Lean children (local-first)" section before "Contacts, the ladder and spot-checks".
- rv-lf13: m1 (lean tools narrowed to toolsFor's list, `policy.ts` `leaned`), m2 (tests a, b, d in `lf-lean`), n2/n3 (docs);
  M1 (the spawn line's arms) is LF15.T1, option (b); m3 is the G15 live line. The file guard is the profile's: a card of
  profile `all` has none (full too), so the write-guard test uses a `read-only+files` card.

### LF14 — Factors, stage 1: E2, E3 (after LF6)

LF14–LF18 never enable a factor in code (D63, orchestrator's call): each milestone proves its factors end to
end with `experiments.factors.<id>.enabled = true` in the test's settings, and the registry property
`∀ f ∈ FACTORS: f.enabled === false` (LF2.T1) stays green. The owner enables them after E0/E1 have data
(§15.3).

#### LF14.T1 E2 and E3 end to end `[x] done`
- Files: `core/local/install.ts` (the session's tier from the snapshot); test `lf-arms-shell` (new) "stage 1".
- Note (LF2 review): until this task, lines carry only session arms (S33, `unitArms` empty); E3's per-review arm and any unit arm reach the lines here.
- RED: a harness session with E2, E3 enabled by settings → E2 drawn once per session (on the `session` line and
  every local-first line), E3 per review (on its `review` line), the drawn levels change the tier and the
  reviewer; the same session without the settings → no `E2`/`E3` arms, defaults used.
- GREEN: wire `sessionTier(arms)` (LF5.T2) and `reviewer(...)` (LF6.T6) to the snapshot's arms.
- Review lf56 m9 (tracked here, not fixed in LF6): E3's per-review draw belongs to this task. Until it lands the gate passes
  `review: armsFor("session")` (`core/local/merge.ts`, the `reviewer` call), so REV-2 is inert even with E3 enabled and no
  `review` line carries E3; E3 ships OFF until then.
- Done (lf14). Tests: `lf-arms-shell` "stage 1" (a harness session over real git: E2 and E3 enabled by settings, a review through the shell's
  overseer; `test/tree-rig.ts` `treeRig` takes `{apiExt, extra}`), `lf-reviewer-gate` "REV-2 E3 per review". RED seen: the Sonnet-drawn review
  ran `anthropic/claude-opus-5-5` (m9), and a stray session `E3` arm decided the gate's reviewer. "stage 1: E3 is a draw of the review, never
  of the session" is a pin of `armsOf`'s unit kinds (RND-1, RND-4), red only by a plant (E3's registry unit made `session`), as E2's test is.
- decision (lf14): the E2 half needed no code. `armMap` (the snapshot's session arms, `core/shell.ts`) already feeds `sessionTier` at every
  reader (start refusal, node and merge lines, crossings, brief budgets) since LF5/LF6; `install.ts` did not change. The test pins it.
- decision (lf14): E3's draw is made by the gate once per review: `NodeDeps.reviewArms(unit)` (required, review lf14 L4: an unwired E3 is a typecheck error; the shell: `armsFor("review", "<sessionId>:<unit>")`),
  unit = `<node id>:<reviewed commit>` (a review without a node: the branch name for the node id). A re-review after a REVISE is a new
  commit, so a new review and a new draw; the same node's same commit asked again (a review-unavailable retry, an approval reuse) keeps its
  draw, so a retry never re-rolls its reviewer. The commit alone is not the unit (review lf14 H1): a node merges into its parent by
  fast-forward, so the parent's tip is its last child's reviewed commit, and the parent's own review (another diff, another approval key)
  would share the child's draw. The review id is not the unit: it is minted per attempt inside the overseer, after the reviewer is chosen.
  `reviewer(...)` reads the review's arms only (a session `E3` is ignored). Local and reversible: the key is one expression in
  `core/shell.ts` and one argument in `core/local/merge.ts`.
- decision (lf14): E3's arm is on every gate `review` line (each attempt of the review) whatever the review is, as RND-6 says (every line carries
  its unit's enabled factors); it decides the reviewer only for a standard-class review of an `actualTier: standard` change, so an analysis of E3
  filters on the line's `class` and `actualTier`. The review's `merge` line carries the session's arms only (its unit is the merge). A review
  that is not run (an inert class) has no line and no arm. The factor is not conditional like E13: its unit is the review itself.
- decision (lf14, review L2): the 100 % size hint names the reviewer the size gives, the same text in every arm (the worker never learns the
  draw: it needs the commit, which does not exist yet): `reviewer(...)` is asked under every level of E3 and the distinct reviewers are
  joined, so where E3 decides (a standard-class change of the standard tier) the text reads "opus or sonnet", elsewhere one reviewer
  ("opus", "sonnet"). True in both arms (and when E3 is off, where it is Opus); S48's template is unchanged. The hint's `arms` hold no E3.
- decision (lf14): a node that outlives a switch to cloud-first (PRO-6) still draws and obeys E3 at its gate, but its lines carry no arms (S33: `arms`
  iff the session is local-first now), session arms included. The unit is lost to the analysis, unbiased (whether a node outlives a switch
  does not depend on the review's draw). Pinned by `lf-arms-shell` "stage 1: a node open after a switch to
  cloud-first …" (review lf14 L1; the alternative, no E3 draw once the session is cloud-first, was planted and seen to fail it).

#### LF14.T2 Docs `[x] done`
- Files: `docs/task-router.md` (running factors: enabling, weights, the owner's gate). Then release R2.

### LF20 — E0 v2: the cloud-only reference per triggered task chain (factor E0b; design §6, §5.8; spec MEAS-5…MEAS-13)

The owner's E0 v2 (2026-11-28, decisions D94–D111): E0's per-session draw collected almost nothing (the local server
was down for most planned local spawns), so from 0.5.0 a cloud-first spawn whose as-used plan starts on a local member
that is up (R3A's `triggered`, MEAS-4) draws its task chain's arm, `u = mainSid:rootTaskId`; a chain drawn cloud-only
stays cloud-only. In R3, after R3A, before LF15. Factors stay OFF; E0 v1 stays for sessions whose snapshot predates
0.5.0 (owner Q3, Q5). Keep green: KG-R; KG-S for the docs. No version bump: the shell's injectable `routerVersion`
(D108) lets the tests run v2 while `package.json` stays 0.4.0; R3's release bumps it.

0. Step 0 (done 2026-11-28): §1.1 of the E0 v2 delta (its R3A conformance table) re-checked against main `6bde7d2`:
   no change to the files it reads (only `core/api.ts` types moved since R3A); the `docs/task-router.md` anchors
   present; MEAS-5…13 and D94…D111 free; (A1) no session draws E0 today without a snapshot, so D108's "no snapshot
   → off" changes no current behaviour; (A2) `resolveLeg`'s unpinned failure is `no member for this leg: ${none}`.
   Both held. The trigger predicate is R3A's; LF20 changes none of MEAS-4's fields.

#### LF20.T1 `dryPlan` with a recorded live source (D97) `[x] done`
- Files: `core/pipeline.ts`; test `dry-plan` (R3A's, extended).
- RED: `dryPlan(d, i, [], src)` ignores `src` (spare hash) and returns no `used` → ∀ 500 random cards (`rand.ts`): its `plan` deep-equals `planSpawn` on a fresh clone with an identically seeded source, `used` = the values `planSpawn` consumed, `d.attempts` deep-equal before/after. R3A's `M3`, `N2` tests unchanged.
- GREEN: optional `live`, `used` in the result. `router-golden` unchanged.

#### LF20.T2 Trigger predicate as a pure function (MEAS-5 predicate) `[x] done`
- Files: `core/e0.ts` (new); test `lf-e0v2` (new).
- RED: `triggerOf` missing (import fails); then the 32-row truth table vs the formula; plant §11.
- GREEN: `triggerOf`.
- As built: the module is `core/e0.ts` (`triggerOf`, later `e0Mode`), not under `core/strategy/`: it is the mechanism's measurement, not a strategy part (`lf-seams` NR-6: the mechanism reaches `core/strategy/` only through `Strategy`, and a strategy file imports only `node:crypto` and `../types.ts`; the policy and the shell read E0 directly, and `e0Mode` uses `settings.ts`'s `atLeast`).

#### LF20.T2b `counterfactual` calls `triggerOf` (refactor) `[x] done`
- Files: `core/policy.ts`.
- Evidence: R3A's `lf-e0 › "MEAS-4 …"` tests (12) and `router-golden` green before and after, assertions unchanged; the diff replaces the inline `!x.chosen && up && x.cloudPlanOk` only.

#### LF20.T3 Chain store and unit (MEAS-8 pure, D109) `[x] done`
- Files: `core/chainstore.ts` (new), `core/e0.ts` (`rootOf`, `e0Unit`); test `lf-e0v2`.
- RED: chain a→b→c put into a store gives `sid:a` thrice; unknown `attemptOf` x → `sid:x`; no attemptOf → `sid:<taskId>`; `e0b` propagates from the previous entry; a store restored from the appended entries (a reload) gives the same roots and levels; foreign and malformed entries are ignored.
- GREEN: `createChainStore`, `rootOf`, `e0Unit`. `core/attempts.ts` unchanged (rev 2 put `root` there; D109 moves it to the store).
- As built: `createChainStore(append)` with `restore(branch)` (the tree store's pattern) instead of `createChainStore(entries, append)`; `rootOf` and `e0Unit` live in `core/chainstore.ts`. Every routed spawn of a v2 session appends its entry (chosen and local-first spawns too, `e0b` = the chain's prior level), so a chain stays linked through a chosen re-spawn (T6d case 4).

#### LF20.T4 Registry E0b (RND-1, RND-2 E0b) `[x] done`
- Files: `core/strategy/arms.ts`, `core/settings.ts` (`experiments.factors`, l.465–488); tests `lf-arms`, the settings test of `experiments.factors`.
- RED: RND-1's literal table gains the E0b row (`unit: "chain"`, levels `as-used`, `cloud-only`, from `0.5.0`) while E0's row stays byte-equal (the existing test grows by one row, none changes); `effective(x, "E0b")` = `{enabled: s > 0, weights: [1−s, s]}`; `armsOf(x, "chain", u)` lists no E0b; `experiments.factors.E0b` → the problem "E0b runs while experiments.cloudOnlyShare is above 0; ignored"; RND-2/3 over chain units.
- GREEN: `FactorId` += `"E0b"`, `FactorUnit` += `"chain"`, the row; `effective`, `armsOf` and the settings treat E0b as E0. `assign` unchanged. E0's weights stay `[0.9, 0.1]` (LOG-4); only its comment changes ("mirror the default of its releases, 0.1").

#### LF20.T4b Injectable router version (D108) `[x] done`
- Files: `core/shell.ts` (Deps `routerVersion?`), `core/armstore.ts` (`version()`), `core/settings.ts` (export `atLeast`), `test/harness.ts` (option `routerVersion`, passed as the dep; additive, consumer-visible: PE-3); test `lf-e0v2 › "D108 router version"`.
- RED: a harness session with `routerVersion: "9.9.9"` writes `routerVersion: "9.9.9"` on its `session` line and in its `task-router/arms` snapshot, and `arms.version()` returns it; without the option both are `ROUTER_VERSION`; `parseSettings` is untouched (an `experiments.factors.E12` entry keeps its "from 0.5.0" problem at `routerVersion: "0.5.0"`).
- GREEN: the dep, threaded into `arms.start` and the session line only.

#### LF20.T5a v1 tests pin `routerVersion: "0.4.0"` (test-only refactor) `[x] done`
- Files: `test/lf-e0.test.ts`, every test asserting a new cloud-first session's v1 line (`lf-session-log › "MEAS-1"`, `"MEAS-3"`, `lf-default › "NR-2 …"`; grep `localMembers` under `test/`).
- Evidence: green before and after (same assertions; only the harness option is added). Why: `package.json` stays 0.4.0 in LF20, but R3's release sets 0.5.0, from which an unpinned new session is v2 (D99); these tests state v1 behaviour, `lf-e0v2` states v2. R3A's `lf-e0 › "MEAS-4 a triggered spawn refused at the selection writes no spawn line"` is among them (C1's v1 pin).

#### LF20.T5 Session start selects v1/v2/off (MEAS-1 v2, MEAS-2 narrowed, D108, I4) `[x] done`
- Files: `core/shell.ts`, `core/e0.ts` (`e0Mode`); test `lf-e0v2`.
- RED: (1) `e0Mode` table (spec MEAS-2); (2) `routerVersion: "0.5.0"`, eligible cloud-first session, s = 0.1 → `session` line has `cloudOnlyShare: 0.1`, no `localMembers`, no `arms`, no other new key; (3) the same starting local-first → its line carries `cloudOnlyShare: 0.1` (I4); (4) `"0.4.0"` → today's line (`localMembers`, `cloudOnlyShare` when drawn); (5) a session started at `"0.4.0"` and resumed at `"0.5.0"` stays v1 (same line, same E0 arm; RND-5); (6) ineligible, or `routerVersion: ""` → no `cloudOnlyShare`, no `localMembers`, no E0 draw.
- GREEN: `e0Mode` from `arms.version()`; the v1 draw only when mode = v1; the share written when `e0drawn || mode === "v2"`; deps port `e0` (`mode`, `chain`, `record`; `refuse` in T6c) with the chain store restored at `session_start`, the unit on the captured `sid` (M8). Existing tests are not changed (T5a pinned them).

#### LF20.T5b Default share 0.5 (D104, RND-5 extended) `[x] done`
- Files: `core/settings.ts` (the `experiments` default, l.97); tests: the settings defaults test, `lf-e0 › "RND-5 v1 share"` (new).
- RED: the defaults test expects `cloudOnlyShare: 0.5` (an existing expectation changes: why = D104, owner Q1); then `RND-5 v1 share` as a guard (green at once; its plant §11 seen red).
- GREEN: default 0.5. Tests that rely on the default share (grep `cloudOnlyShare` under `test/`) pin 0.1 in their fixture rather than change their assertions; each states why (D104).
- As built: `RND-5 v1 share` draws over 3 000 fixed session ids (±2 % ≈ 3.6σ; deterministic) instead of 20 000, for the test's run time. Review M6 (main's decision): the 0.5 default is E0 v2's only: the parsed default leaves the share unset and the snapshot fills it by its design (`defaultShare`: 0.5 from 0.5.0, else 0.1), test `lf-e0v2` "D104 default by design" (red first: 0.5 for a 0.4.0 snapshot). Tests relying on the default pin 0.1 (`lf-arms-shell` RND-5, `lf-default` "NR-2 … at the v1 releases' default share"); `lf-session-log` "settings: experiments null …" reads `defaults()`.

#### LF20.T6a Cloud-only routing of a triggered root spawn (MEAS-7, NR-1) `[x] done`
- Files: `core/policy.ts`; test `lf-e0v2`. Depends T1–T5.
- RED: s = 1, `routerVersion: "0.5.0"`, local member up (fake probe), random root cards planned local → `workerMember` cloud, the child entry's `failover` holds no local member (M4), reasons name the cloud member, `planned` local; s = 0.5, a task id drawn as-used (found with `assign`) → its spawn line equals the s = 0 line of the same card (no `arms` yet; M2).
- GREEN: path C (as-used, counterfactual and run dry plans; the probe awaited before the selection; own-key commits before `resolveLeg`; `d = cloud` when triggered) and path A's `ch`/`record`. Re-spawn specifics wait for T6d.
- As built: the plan's plant ("use `base` deps for the selection") stayed green, vacuously: the selection's candidates are the running plan's, and the two deps differ only in blank local members; the plant "the triggered cloud-only spawn runs the as-used plan" replaced it and was seen red. `NR-1 as-used` also compares spawns that are not triggered at s = 0.5 (local down), so path C's not-triggered plant bites. `E0Port` gains `cloudFirst()` and `chain(...).level` (the shell draws `assign(snapshot, "E0b", u)`, so the policy needs no snapshot); `install()` returns `routing: {children, attempts}` (test-visible state, additive). A cloud plan's `NO_MEMBER` refusal reads "cloud-only task chain (E0b): local members are off" (`E0B_OFF`).

#### LF20.T6b The arm on the spawn line (MEAS-6) `[x] done`
- Files: `core/log.ts` (spawn builder takes `arms`, written whatever `armed()`), `core/policy.ts` (entry); test `lf-e0v2`.
- RED: a triggered spawn → `arms: ["E0b=<level>"]`, level = `assign(x,"E0b",u)` for 200 task ids; not triggered → no `arms` key.
- GREEN: pass `entry.arms` to the spawn line.

#### LF20.T6c `refuse` line (MEAS-11, D106) `[x] done`
- Files: `core/outcome.ts` (`refuseEvent`, `REFUSE_REASONS`, `EVENTS_V2` += `refuse`, `ENUMS_V2["refuse.reason"]`), `core/log.ts` (`refuse`), `core/policy.ts` (`resolveLeg`'s `none`; `e0.refuse` at the refusal sites of paths A and C), `core/shell.ts` (the port, main `sid`); tests `lf-e0v2`, `lf-outcome` (LINES gains `refuseEvent`, as its comment asks of each builder task).
- RED: (1) every cloud member at `dailyCap: 0`, s = 1, a triggered card → one `refuse` line with `arms: ["E0b=cloud-only"]`, D106's fields, `reason` = the selection's `none` mapped (capped members are not up: `no-member-up` expected), no `spawn` line; (2) the as-used arm (s = 0.5, a `u` drawn as-used): the local member's probe answers up to the counterfactual and down to the selection (a scripted fake probe; if the harness's probe cache makes the two reads one, the case runs at the policy level with a fake probe dep), every cloud member capped → one `refuse` with `E0b=as-used`; (3) s = 0 and the same caps → no line; (4) T5a's v1 pin stays green (no `spawn`, no `refuse` in a 0.4.0 session).
- GREEN: as listed. Plants §11.
- As built: case (2) runs in the harness, no policy-level probe: the local member up but busy (`/slots` 503) and every cloud member capped, so the as-used selection waits out `queueMaxSec` and refuses with `no-member-free`. `resolveLeg` returns a `LegResult` (a failure carries `none` for an unpinned leg); `E0Port.refuse(r, level)`; the shell writes the line with the main `sid`; `refuse.ability` = the plan's (`profile.ability ?? "write"`).

#### LF20.T6d Re-spawn lineage and stickiness (MEAS-12, D107) `[x] done`
- Files: `core/policy.ts` (path S; R3A's L2 fallback for it); test `lf-e0v2`.
- RED: (1) s = 1, a triggered root runs on cloud member C at level n and fails; its retry (`attemptOf`, planned on a cloud member, so not triggered) runs at ≥ n+1 from C, `escalate.from` = C, no local `workerMember` or `failover` member, `arms: ["E0b=cloud-only"]`; (2) a chain whose first triggered spawn is a re-spawn after an as-used attempt on L (s = 1 from the re-spawn on: the root is not triggered) escalates from L, `escalate.from` = L; (3) where the fixture table has a level only a local member reaches: a sticky re-spawn at it → `refuse` `no-plan`, `E0b=cloud-only`; (4) a forced or explicit-model re-spawn of a sticky chain takes R3A's chosen path (no `arms`).
- GREEN: path S. Case (2) may be green from T6a (path C plans the run on `d.attempts`): it is then a guard whose plant (§11, rev 2's lineage) is seen red.
- As built: (2) was green from T6a (a guard; its plant seen red). Fixtures: (2) a second local member one write level up (`qwen-big`) and a root with an explicit `model` (chosen, runs on L); (3) `lf-e0`'s table (local reaches write 2, the cloud members blank) with a critical retry (an escalation on the cloud table never targets a level no cloud member has). Path S's L2 fallback extends R3A's (`cloudOnly || e0Arm === "cloud-only"`).

#### LF20.T6e Force, await and concurrency (MEAS-13, D111) `[x] done`
- Files: test `lf-e0v2` (a deferred fake probe: the health response resolves when the test releases it, the probe cache cold); `core/policy.ts` only for R3A's `shadow = dry.attempts` → own-key write (refactor inside this task: `lf-e0 › MEAS-4*` and `router-golden` green before and after).
- RED (guards if T6a's GREEN already holds; each plant §11 seen red): (a) R3A L1's scenario (`force-policy › "L1: /force X next:1 and two spawns at once …"`) with triggered cards at s = 1: exactly one forced spawn, force lines `[set, used, expired]`; (b) `/force X next:1` issued while A awaits its probe: A unforced with `E0b=cloud-only`, the next spawn B forced; (c) two parallel spawns, one cloud-only and one as-used (or not triggered), released in both orders: both entries in `d.attempts` and in `shadow`.
- As built: (a) and (b) were guards, green from T6a; (c) red first (the shadow was private to `createPolicy`): `PolicyDeps.shadow?` (the shell owns it, `install().routing.shadow` exposes it; absent = a private map), R3A's `shadow = dry.attempts` → an own-key write. (a) uses R3A L1's off-table force `other/model` (a member force awaits its slot in `resolveLeg` before `used()`, outside D111); in (c) the first spawn's line is not asserted (the second selection sweeps it as a ghost: the harness lists no child), its answer and the force lines are.

#### LF20.T7 Exclusions (MEAS-10) `[x] done`
- Files: `core/policy.ts`; test `lf-e0v2`.
- RED: force onto/off local, ticket spawn, explicit local `model` (runs on it, not refused; owner Q6), `routing: false`, `/profile local-first` then a spawn, an ineligible session → `triggered` per predicate and no `arms`; a v2 session started local-first, then `/profile cloud-first`: a triggered spawn carries `E0b=…` (I4, D102).
- GREEN: the v2 path skips `E0_OFF` refusals (kept for v1 sessions).
- As built: green at once (a guard: a v2 session never sets v1's session-level `cloudOnly`, so `E0_OFF` cannot fire there); its plant seen red. GREEN: a comment only.

#### LF20.T8 Chain stickiness through the policy and across a reload (MEAS-8) `[x] done`
- Files: test `lf-e0v2` only (behaviour from T3, T5, T6; a guard, plants §11).
- RED (planted): key by `args.name` → a retry of a cloud-only root draws as-used for some ids; no restore at `session_start` → chain a→b, reload (a new shell over the same branch entries), c (`attemptOf: b`) draws on `sid:b` instead of `sid:a` and, for a cloud-only a, leaves the arm.
- As built: fixture `LADDER` (local members `qwen-big`, `qwen-huge`, each cheaper than the cloud members at its level: every attempt of a chain is planned local and triggered); the reload test alternates `reload` and `resume` (`begin()` in the test takes an optional `reason`).

#### LF20.T9 `estTokens` (D103) `[x] done`
- Files: `core/outcome.ts` (`KEYS` += `estTokens`: `finish` drops other keys; spawn and refuse builders), `core/policy.ts`; test `lf-e0v2`; key-inventory tests that change, each stating why (D103: a new optional key): `lf-default › "NR-2 …"`, `local-default › "default mode: outcome keys"`, `unrouted › "T4.1 routing=false: the unrouted line has none of the router's new spawn fields"` (its list gains `estTokens`).
- RED: every routed spawn line and every `refuse` line has `estTokens = round(verified.tokens)`; an unrouted or ticket spawn has none.
- GREEN: the field, optional, no `ENUMS` entry.
- As built: also `lf-e0v2` MEAS-11's exact refuse line and `lf-outcome` "refuse" (builder and LINES sample) gained `estTokens`.

#### LF20.T10 Arm-invariance property (MEAS-9) `[x] done`
- Files: test `lf-e0v2` only (guard; plant §11).
- RED (planted) → GREEN: ∀ 300 cards × {up, down, blocked} × {none, force, explicit}: `{planned, localUp, triggered, estTokens, kind, importance, ability}` equal at s = 0 and 1; lines of non-triggered spawns without a cloud-only ancestor equal.
- As built (review I2): a second case, "MEAS-9 randomized legs", runs with `randomize` on and every fifth card a re-spawn: the router's rng stream and every line outside a cloud-only chain are equal at s = 0 and 1 (D97); its fresh-rng plant seen red.
- As built: "blocked" is a `dailyCap: 0` local member (`memberState`'s `up` treats blocked and capped alike; the `blocks` map is not reachable from the harness). 300 cards × 3 × 3 at s = 0 and 1: 73 triggered, 2 082 untriggered lines compared whole (but `arms`), 545 explicit spawns refused alike in both arms.

#### LF20.T11 Docs `[x] done`
- Files: `docs/task-router.md` (at the E0 v2 delta's quoted anchors: E0 section rewrite, E0 v1 and E0b incl. stickiness and the `refuse` line; failure row: v1 sessions only; settings row: default 0.5, D104; gate lines: ≥ 30 E0b units per arm, waivable; snapshot paragraph: v1/v2/off by the snapshot's version, D108, and the chain entries, D109), `docs/outcome-log.md` (`spawn` `arms` with `E0b=…`; new `refuse` row; `session` rows: `cloudOnlyShare` on every E0 v2 session, the rule "E0 v1 session = cloud-first ∧ `localMembers`; any other line with `cloudOnlyShare` = E0 v2"; FACTORS: E0 = v1, E0b = v2, both weighted by the share), `docs/local-first/{design,spec,plan}.md` per the E0 v2 delta, `README.md` if it names E0's unit. KG-S.

Release R3's task gains: `package.json` 0.5.0 (then the full router loop: T5a's pins keep the v1 tests version-independent;
E12/E13's `from: "0.5.0"` open by the same bump, their own gate), `nix run .#render` in pi-economics at PE-3 (FACTORS
gains E0b, `EVENTS_V2` `refuse`, `ENUMS_V2` `refuse.reason`), the commit message names PE-3's E0 v2 additions.

### LF15 — Factors, stage 2: E12, E13 (after LF12)

#### LF15.T1 E12, E13 and E18 end to end `[x] done`
- Files: `core/local/package.ts`, `core/policy.ts` (the child's `entry.arms`); test `lf-arms-shell` "stage 2" and `lf-lean` "spawn line".
- RED: as LF14.T1 with E12, E13 enabled by settings; E13 drawn only for `E12=medium` children (unit = child),
  never on an xhigh child's lines. M1 (rv-lf13, option b): a package child's spawn line carries all its child arms
  (`E12=`, `E13=` where drawn, `E18=`), sorted, from `armsFor("child", "<session>:<node>")` (the same draw as the placement).
  Cases: a t2 cloud package child with `E18=lean` carries `E18=lean` on its line; a local one carries it too; `E18` absent
  (off) carries no `E18=` line.
- GREEN: `assign("E13", childId)` only inside the medium branch; the placement sets `entry.arms` from `childArms(node)`.
- As built (lf15): `Strategy.child(arms)` gains `arms: string[]` (`core/strategy/limits.ts`, NR-6: the rule is the strategy's): the child's
  own draws among E12, E13, E18, sorted, E13 only when the child is `medium` (RND-1: no draw, no arm). `placePackage` puts it in
  `Placement.arms`; `policy.ts` writes `entry.arms` from it, merged with E0b's (`c.arms` in `onCf` appends instead of replacing). The
  draw is the placement's own (`v.childArms(id)`, `armsFor("child", "<session>:<node>")`), so line and run agree; a `t2` cloud child and a
  local one carry the same arms; a child placed by kind (no package) has none. No `shell.ts`/`install.ts`/`outcome.ts` edit. `log.w` adds the
  session's arms and sorts, as for every line. Tests: `lf-arms-shell` "stage 2", `lf-lean` "spawn line", `lf-thinking` "LOC-3 child(arms).arms"
  (red seen: the line's `arms` were `[]`; `child` had no `arms`). The docs (`docs/task-router.md`, `docs/outcome-log.md`) say it. Nothing enabled in code (D63).

### LF16 — Factors, stage 3: E4, E5 (after LF8, LF11)

#### LF16.T1 The batch cap from E5 `[x] done`
- Files: `core/local/batch.ts`; test `lf-batching` "E5".
- RED: `{E5: "300"}` → the batch closes at 300 lines; default 150.

#### LF16.T2 E4 and E5 end to end `[x] done`
- Files: `core/local/batch.ts`; test `lf-arms-shell` "stage 3". As built: `core/local/merge.ts` too (a third production file: the
  two call sites hard-coded `BATCH_CAP`, the leaf's `joins` decision and the batch op's `cap`; both now take `batchCap(arms)`, the
  session's snapshot). Red seen: E5=300 batched 3+1 leaves (the cap stayed 150). Planted E5 drawn without its setting: 7 failures.
- RED: E4, E5 enabled by settings → E4 per session, E5 per session, both on the batch's `review` line; a batched
  leaf's `review` line has no `E17` arm (REV-5).
- GREEN: `batchCap(arms)` read from the snapshot. Then release R4 (with LF13, LF19).

### LF17 — Factors, stage 4: E6–E10 (after LF11)

#### LF17.T1 E6 flat `[x] done`
- Files: `core/strategy/local-first.ts` (`treeCaps`); test `lf-tree` "E6".
- RED: request arms `{E6: "flat"}` → `maxDepth 1`: a depth-1 node gets no `submit_split`; the ladder skips `split` at depth 1.

#### LF17.T2 E6–E10 end to end `[x] done`
- Files: `core/shell.ts`, `core/log.ts`, `core/local/{tree,branchtool,merge,splittool,ladderdrive,package}.ts`, `core/strategy/local-first.ts` (`treeCaps`, LF17.T1); tests `lf-arms-shell` "stage 4" (3 tests; review M2: + the E6, E10 and unit-arm cases), `lf-tree` "D131 unit keys".
- RED: E6–E10 enabled by settings → E6 per request, E7/E9 per request, E8 per node, E10 per package, each on
  its unit's lines; the drawn `off` level of E7 removes the root's plan-review ticket (LF8.T4b) and of E8 the
  integration ticket (LF11.T8b) — the contacts exist since LF8/LF11.
- GREEN: the units' ids passed to `assign`. Then release R5.

### LF18 — Factors, stage 5: E11, E14–E18 (after LF9, LF10, LF13)

#### LF18.T1 E11 variants end to end `[x] done`
- Files: `core/local/ladderdrive.ts`; test `lf-ladder-shell` "E11".
- RED: per ladder entry, `E11=steer` → a steer contact instead of corrective/hand-off; `corrective` → stop after it.
- As built (lf18): E11 is drawn per ladder entry by `createLadderDrive` through the new dep `ladderArms(unit)` (`NodeDeps.ladderArms`, required
  like `reviewArms`; the shell: `armsFor("ladder", "<session>:<node>:<n>")`), `n` = the steps the node had taken when the entry came (persisted
  by the tree's `ladder` ops, so a resume re-draws an entry's own unit; an entry that waits or takes no step keeps its unit), drawn once per
  entry, laid over the session's arms for `strategy.ladder`. The entry's arm is on its `ladder` lines, on the contact lines of its steps
  (`Contacts.record(c, arms)`, `log.contact(i, arms)`; the actions get `arms` as a fourth argument: corrective, hand-off, steer) and on the steer
  ticket's `review` line (`RunArgs.arms`). The `steer` step (`steerStep`, wired in `install.ts`): one ticket of role `steer` (the Opus member, no
  session cap, CON-11; the quota gate covers it, D124) reads the failures and the focal diff (the corrective's bounds), a fresh package child gets its
  summary and findings in its message (`respawn`). Tests: `lf-ladder-shell` "E11: per ladder entry …" (the driver; steer, corrective, default, mixed
  levels per entry), "E11: steer in the shell …", "E11: corrective in the shell …" (red seen: no draw, so the default's corrective and hand-off ran).
  Test rigs that build `NodeDeps` or the drive by hand gain `ladderArms: () => ({})` (`node-rig`, `lf-start-refusal`, `lf-integration`).
- decision (lf18 T1): the steer's contact is recorded as kind `corrective` (`shape: bounded`), the slot it replaces: spec §2.4's contact kinds have no
  steer and a new kind would grow `ENUMS_V2["contact.kind"]` (a consumer-visible enum) on a choice nobody decided; the `ladder` line's `step: steer`,
  the ticket's `steer` review line and the entry's `E11=steer` arm say which it was. Reversible: a `steer` kind later is one enum value and one line.
  The main session's own persistent-trip steer (`createSteer`'s `allowed`, CON-10) still reads the session's arms, which hold no E11 (its unit is the
  ladder entry): a local-first main never steers; the arm lives on the package ladder.
- Review rv-lf18 m3: the corrective ticket's `review` line (`role: corrective`) carries the entry's arm as the steer ticket's does (`correctiveStep` passes
  `arms` to `overseer.run`): the per-arm cost of both variants' tickets is attributable, not the steer's alone. Test `lf-ladder-shell` "E11: corrective in the
  shell …" and "E11: the corrective-handoff variant …" (red seen: `arms` empty).

#### LF18.T2 E14 levels `[x] done`
- Files: `core/strategy/local-first.ts` (`context`); test `lf-context` "E14".
- RED: each of E14c/m/f/b's second level changes exactly its value.
- As built (lf18): no production change: LF12 (T1–T8) already read E14c/m/f/b through `context(arms)` and the shell draws them per session (session
  arms), so the guard was green at once. Test `lf-context` "E14" (registry-driven: each factor's first level is the default, its second changes its
  own field alone, all four together). Plant seen red: `E14b=32k` also moving `childSoft` fails it (and "LOC-5 context(arms)").

#### LF18.T3 E15 plan budgets `[x] done`
- Files: `core/strategy/local-first.ts` (`treeCaps`); test `lf-tree` "E15".
- RED: `{E15: "3x80"}` → `maxChildren 3`, `planLines 80`.
- As built (lf18): `planBudget(level)` in `core/strategy/limits.ts` (`<n>x<n>`, both ≥ 1, else nothing) laid over the settings' caps in `treeCaps(a)`; every reader
  already goes through `strategy.treeCaps(arms)`, so the split's refusal, the crossing's `planLines`, the briefing's budgets line and the coordinator's section follow.
  `lf-tree` "E15": the strategy (`3x80`, the default level, an unparsable level, `0x80`, custom settings) and the shell (E15 enabled, weights [0, 1]: a split of four
  children is refused with `maxChildren 3`, three go through). Red seen: `treeCaps` ignored the arm. `treeCaps`'s line also holds LF17.T1's E6 (merge: both spreads).

#### LF18.T4 E16 Opus authors the top-level plan (TREE-12 b) `[x] done`
- Files: `core/local/planflow.ts`, `core/local/splittool.ts`; test `lf-top-plan` "TREE-12 opus".
- RED: request arms `{E16: "opus"}` → the root's plan comes from a `plan_request` ticket and is stored as the root split (op `split`, `reason: "choice"`) with no plan review (S49 runs on the `split` path only); the main's `split` of the root is refused with the reason.
- As built (lf18): `NodeDeps.requestArms(root)` (required; the shell: `armsFor("request", "<session>:<root node id>")`: E16's unit is the request, the
  root node's id) — LF17 reuses it for its request factors. `plan_request` gets a `top` flow (`planRequestTool(ports, ready, top)`; `topPlanFlow`
  in `splittool.ts`, wired in `install.ts`): when the active root's `E16` is `opus` it grounds the files and symbols on the root's worktree
  (`ground`, factored out of `planRequest`), runs one `plan-author` ticket (the Opus member; `TOP_PLAN_PROMPT`, `topPlanInput` in `planflow.ts`;
  `submit_split`, a new `SubmitSpec` name, checked by `validateSplit` as the main's `split` is, one re-ask as `overseer.resubmits`) and stores the plan
  through `splitNow(…, authored = true)`: the op `split` without the review mark, one `split` line `reason: choice`, the file on the root's branch,
  no plan-review ticket (S49). The ticket's `review` lines carry the request's arms (`E16=opus`). The main's `split` of the root (with or without
  `node`) is refused: "the root's plan comes from plan_request in this session…" (arm-neutral text). Any other case (E16 `local` or off, no active root,
  cloud-first) runs the legacy `plan_request`. Test `lf-top-plan` "TREE-12 opus" (a real E16-enabled session; red seen: the main's split of the root went through).
- decision (lf18 T4): the authoring ticket is not a counted `contact` (the contact kinds of spec §2.4 have no plan-author kind; `worker` is the `t2`
  package card): its cost is on its `review` lines (role `plan-author`, `arms` E16). A plan author that is unavailable (the spawn API or the policy not
  ready, the ticket failing) answers `error` `author-unavailable`. The grounding refusals are the legacy ones (`reason: grounding`).
- Review rv-lf18 m1, m2 (D133): E16 is inert, neither drawn nor listed, while the plans component is not active (`createArmStore(append, factors, inert)`; the
  shell's predicate; before: with `plans` off the root's `split` was refused for a tool the session did not have). An unavailable author **releases
  the root's `split` to the main** (`splittool.ts` `authorLost`, per tree in this process; the reply: "…the root's plan is yours to write this time: call
  split"); the arm stays (ITT), no new line or enum value. (The first text here, "the user retries or switches the arm off", was wrong too: the snapshot
  freezes E16, RND-5.) The author ticket is not a counted contact: a CON-2 exception, recorded in D133. Tests `lf-top-plan` "TREE-12 opus needs the plans
  component …" and "TREE-12 opus: an unavailable author …", and the assertion that a package's own split stays the main's (the line that announced it had none).
  Red seen: the arm drawn with plans off; the root's split still refused after the failure.
- Merge with LF17 (rv-lf18 m6; D134). `lf18` was rebased on main 0.7.0 (LF17: E6–E10, D130–D132, `unitArmLines`). Where the two sides touch one line, both stand:
  `NodeDeps` keeps `arms(node?)`, `caps(node?)`, `units`, `unitLines` and `ladderArms`, `requestArms`, `shadowShare?`; `treeCaps` spreads E6 (`maxDepth: 1`) and E15
  (`planBudget`), independent fields; the ladder drive reads `{ ...d.arms(n.id), ...unit }` (E6 of the request, E11 of the entry) for the step and for `treeCaps`;
  the `contact` and `ladder` lines take `unitLines(node)` and the entry's arms together; the root's author reads `caps(root.id)`; a split's plan review is
  `!authored && …arms(n.id)`; the shadow (also the failed advisory review's) carries the review's `lineArms`, E17 and the node's unit arms. `requestArms(root)` is the
  request-kind part of LF17's `units(root)`: one `armsFor("request", <sid>:<root>)`, kept as the call the author's lines make. Tests (each red when planted with the
  naive merge): `lf-spotcheck` "REV-11 m6" ×2 (shadow with E6/E8/E10/E16/E17; the failed advisory review's), `lf-ladder-shell` "E11 m6" ×2 (the ladder reads E6 under E11;
  the steer's contact and the ladder lines carry E10, E11, E16), `lf-tree` "E15" (both spreads), `lf-top-plan` "the author's caps are the root's request's",
  `lf-arms-shell` "E7 has no effect where E16 is opus" (D134).

#### LF18.T5 E17 strata (REV-5) `[x] done`
- Files: `core/strategy/reviewer.ts`; test `lf-reviewer` "REV-5".
- RED: property: qwen only for (small, binding) and (inert-like, advisory); never standard+, never elevated, never for whether a cloud contact happens; a batched unit (E4) is never in E17: no `E17` draw, no `E17` arm.
- As built (lf18): `byTier`'s small cell returns qwen (at the replaced strength: binding in the `small` stratum, advisory in `inert-like`) when the review's
  `E17` is `qwen`; the class's Opus (elevated) wins the max, the standard tier and above and the inert class never read it. `reviewLineArms(arms, choice)`
  (`strategy/reviewer.ts`, re-exported by `local-first.ts`: NR-6) drops E17 from a review's arms unless the choice has a stratum (RND-1: no draw, no
  arm outside); `merge.ts` applies it to the leaf and integration reviews' lines (a batch's review already filtered E17 out of its draw: LF16). Tests:
  `lf-reviewer` "REV-5" (a 600-case property + the strata by hand), `lf-reviewer-gate` "REV-5 the arm is in-stratum only" (small → qwen with the arm;
  standard and elevated → Opus, no E17 arm; plant seen: the filter off → red). Red seen: the table ignored E17. The qwen review's availability and bounds are T6, T7.

#### LF18.T5a E17 shadow reviews (REV-11, D87) `[x] done`
- Files: `core/local/spot.ts`; test `lf-spotcheck` "REV-11".
- RED: with `localFirst.e17ShadowShare = 0.5`, a review in an E17 stratum is shadowed with probability 0.5 in both arms
  (frequencies over 20 000 units within ±2 % per arm and stratum); the shadow = a fresh Opus reviewer (CON-8, both arms),
  after the merge, `review.sample = "shadow"`, `of` = the shadowed review id, the arm of the
  shadowed review on the line; outside E17 the shadow rate stays `spotCheckShare`.
- GREEN: `shadowShare(unit) = inE17(unit) ? s.e17ShadowShare : s.spotCheckShare` in `spotDue`.
- As built (lf18): `shadowShare(u, shares)` in `spot.ts` (a `shadow` sample whose `SpotUnit.arms` hold `E17=…`, either level: `e17ShadowShare`, else
  `spotCheckShare`), used by `spotCheck`; `SpotPorts.share()` became `shares(): {spotCheckShare, e17ShadowShare}` (the install passes the settings'
  `localFirst`). `merge.ts` puts the shadowed review's arms (`armsToLines(drawn)`, E17 only in-stratum: T5) on the `SpotUnit`, so the shadow's own line
  carries them (`RunArgs.arms`). The draw stays the CON-8 one per review id (D79), so both arms are shadowed at the same rate. Tests: `lf-spotcheck`
  "REV-11 the shadow rate …" (20 000 units per arm: qwen and cloud at 0.5 ± 2 %, outside at 0.1 ± 2 %; the edges; inert/ungated samples unaffected) and
  "REV-11 end to end …" (a small review with E17 → shadowed, `of` = its review id, arms `["E17=qwen"]`; a standard-tier one → none at `spotCheckShare` 0). Red seen:
  `shadowShare` missing. Plant seen red: `shadowShare` returning `spotCheckShare` (§11 row ticked).
- Review rv-lf18 M2: an advisory E17 review that ended without a verdict (`invalid`/`error`/`timeout`; the merge goes on, no approval) gets its shadow unit too
  (`merge.ts`: `shadowed` set also on a failed run whose arms hold `E17=…`; the draw's key `<branch>@<commit>`, `of` = the last attempt's review id from
  `onAttempt`'s new `reviewId`): the shadowed subset would otherwise exclude the failures, and qwen fails more often than Haiku (REV-11: equal rate per arm). A failed
  advisory review outside E17 keeps `spotCheckShare`/no shadow as before. Test `lf-spotcheck` "REV-11 a failed advisory E17 review is shadowed too". Red seen: no shadow line.

#### LF18.T6 qwen fallback, intention to treat (REV-6, RND-7) `[x] done`
- Files: `core/local/overseer.ts`; test `lf-reviewer-gate` "REV-6", "RND-7".
- RED: qwen ticket times out on the slot / serving says down → the stratum's cloud reviewer, `fallback: "local-unavailable"`, the line's arms keep `E17=qwen`.
- As built (lf18): `RunArgs.choice` is a variable of `run`: a qwen choice whose attempt is an outage (rv-lf18 M1: a refused spawn, i.e. its server
  down, no free slot, blocked or at its dailyCap; a provider `error` event of the child; a request that left the local queue by the actor's hook timeout, `holds.timedOut` → `OverseerDeps.slotTimedOut`: REV-6's slot timeout, rv-lf18m minor 1 below) falls to `cloudOf(choice)` (`core/strategy/reviewer.ts`, re-exported by `local-first.ts`:
  small → Sonnet binding, inert-like → Haiku advisory), the same step rerun (`waited += 1`: the attempt numbers go on); each attempt after it carries
  `fallback: "local-unavailable"` and `reviewer` naming who ran, `arms` (`E17=qwen`) and `binding` stay (RND-7). decisions (lf18 T6): a transient
  error on qwen is no retry (a failed local server is unavailable at once: REV-9's backoff is for provider limits); an `invalid` verdict is qwen's own
  result (attempt 2 on qwen, `error`, as for every chosen reviewer: no switch); an idle child that never submitted a verdict (idle twice), a run timeout outside the queue, a kill and a child gone from the list are qwen's own result
  as `invalid` is (rv-lf18 M1: attempt 2 on qwen, `error`; a cloud verdict must not replace a weaker model's quality failure, nor inflate the
  `local-unavailable` rate); a qwen member without a model counts as unavailable; the approval a
  fallen-back review records keeps the assigned reviewer (`qwen`: its strength equals the stratum's cloud reviewer's). Tests `lf-reviewer-gate`
  "REV-6 …" ×4 and "RND-7 …" (overseer rig, `h.health` down/busy, a silent qwen child → timeout). Red seen: the review failed after two attempts on qwen.
  Plant seen red: no `local-unavailable` on the fallback attempt. Consumers: pi-economics reads `fallback: "local-unavailable"` (already in `FALLBACKS`;
  now written, PE-6).

- Review rv-lf18 nits: n2 a steer ticket's quota ask is kind `corrective` (was `worker`; both are non-reviews in S43, no rule changes), n3 a qwen member without a
  model takes no attempt number (the cloud attempt is attempt 1, `local-unavailable`), n4 a fallen-back review keeps `local-unavailable` on its last retry's line (`transient`
  stays for a run that did not fall back; RND-7: the line says the unit fell back), tests `lf-reviewer-gate` "REV-6 a qwen member without a model …", "REV-6 the last line
  of a fallen-back review …", "the quota ask of a steer ticket …" (red seen each); n1 spec §2.8's E11 unit aligned with the built one; n5 `docs/task-router.md`: E15's
  first level `5x150` replaces the settings' tree caps once E15 is enabled.

- Review rv-lf18m (integration review of lf18 on 0.7.0, `lf18m-review.md`): minor 1 (REV-6's slot timeout, main's decision): an attempt's run clock stops while its request waits in the
  local queue (`OverseerDeps.queued` ← `holds.queued`: the wait is `held` as D125's quota holds are; the child's own time is `overseer.timeoutSec`), and a request that
  leaves the queue by the actor's hook timeout (`localQueue.hookTimeoutSec`, 600 s; `holds.timedOut(sid)`, kept until the session's kill or spawn) ends a qwen choice's attempt at
  the next poll as `timeout` with `slot` (an outage: the stratum's cloud reviewer, `local-unavailable`), not as qwen's own timeout; before, the run clock counted the
  queue (900 s) and the hook timeout (600 s) came first, so a starved qwen review ran on a busy server and was booked as qwen's quality failure twice, blocking the
  merge. The run timeout outside the queue stays qwen's own result. A non-qwen attempt is never cut at the slot timeout. Tests on the virtual clock (the fake actor's
  hook timer is injectable, `control.timer`, the harness's `virtualHookTimer`: no real-time timer): `lf-reviewer-gate` "REV-6 the shell: …" ×2 (a request that waits past the
  hook timeout falls back at 600 s; a wait of 1000 s with a hook timeout of 1500 s answers on qwen), "REV-6 qwen's request leaves the local queue …", "a wait in the local
  queue is off the run clock", "the run clock still runs outside the queue", "the slot timeout ends only a qwen choice's attempt"; `lf-lqueue` "`timedOut`". Red seen each
  (the first run: the fall-back came at 900 s or not at all). Minor 2: "REV-6 a kill …", "… gone from the actor's list …" (plants P10, P12 red). Minor 3 (D131): the ladder
  entry's lines (the steer and corrective tickets' review lines, the contacts, the hand-off) carry `{ ...d.arms(node), ...unit }`: the node's unit arms with the entry's E11
  (`ladderdrive.ts`); tests `lf-ladder-shell` "E11 m6" (the steer's review line `E10=1, E11=steer, E16=local`; the corrective's). Nit 5: the hand-off contact's E11 arm
  (`lf-ladder-shell` "corrective-handoff variant", plant P36 red). Nit 1: D133 b → E7/E9 on a released root plan in D134, spec E7, E9, CON-3 and the outcome log. Nit 2: D133 a
  (E16's inertness frozen at the start, `armstore.ts` `inert`; test `lf-arms-shell` "D133 (nit 2)"). Nit 3: the plan author's run passes `branch: root.branch` (`splittool.ts`;
  `lf-top-plan` "TREE-12 opus" ×2). Nit 4, decided: any provider error is an outage, a context-length overflow included (spec REV-6 says "provider error" without a
  distinction; an overflow is qwen's capability limit and a stricter reading would keep it on qwen as `invalid`): left as specified, noted for the owner (telling an overflow from a down server needs the provider's error text, which differs by server). Minor 4: PE-6 completed with its five points (a–e).

#### LF18.T7 qwen's review is bounded (REV-7) `[x] done`
- Files: `core/local/overseer.ts`; test `lf-reviewer-gate` "REV-7".
- RED: the qwen ticket gets the triad payload, read-only tools, the harness verdict tool, a fresh session (never the author's), and its requests pass the local queue.
- As built (lf18): a guard, green at once (like T2): LF6–LF10 already give every reviewer the triad payload (`reviewInput`), read-only tools
  (`overseer.tools` + `overseerGuard`), the harness' `submit_verdict` and a fresh `ovs-*` child, and D69/D114 (`hooked`, `holds`, role `review`) put a
  qwen ticket's requests in the local queue; no production change. Test `lf-reviewer-gate` "REV-7 …" pins them for a qwen choice: the same payload
  shape in both E17 arms (gate rig), the ticket's tools, `childTools`, `toolGuard` (bash/edit/write/spawn refused), the child's name and own system
  prompt (no `send` to another session), and one `lqueue` line (`waiter: review`, `holder: child`, 1000 ms) for a review that waits behind a local child.
  Plants seen red: the queue hook off for tickets (`hooked`), `tools` dropped from `ticketPolicy`, `toolGuard` dropped, the red-run line of `reviewInput` dropped.
  Consumers: none (no new field, value or line).

#### LF18.T8 Stage 5 end to end `[x] done`
- Files: `core/local/install.ts`; test `lf-arms-shell` "stage 5".
- RED: E11, E14c/m/f/b, E15, E16, E17, E18 enabled by settings → each drawn per its unit and on its lines; E17
  enabled with `localFirst.e17ShadowShare` outside (0, 1] → one settings problem
  `experiments.factors.E17 needs localFirst.e17ShadowShare in (0, 1]` and E17 stays at its default level.
- GREEN: the check in `validateLocal`'s local-first branch. Then release R6. E17 is enabled only by the owner
  (shadow share 0.5, δ 3/5 pp: Q25); the analysis rule is pi-economics' PA-4.
- As built (lf18): the settings check is in `validateLocal` (`core/local/settings.ts`, where the local rules live; `install.ts` needed no change: LF12–LF17
  and T1–T5a already wire every stage-5 draw). It runs before the local-only early return, so a session that turns local-first later reads the same
  settings; it sets `experiments.factors.E17.enabled = false` (weights kept) beside the one problem. Tests `lf-arms-shell` "stage 5: …" ×4: each factor drawn
  per its unit and on its lines (session: E14c/m/f/b and E15 on every line; E17 on the review's lines and its shadow's; E15 `3x80` refuses a 4-child
  split; E11, E16 by their own units: `armsFor("ladder"/"request", …)`), E18 on the child's spawn line with the session's arms, the problem for
  `e17ShadowShare` 0, -0.25 and 1.5 (one problem, E17 off, a small review goes to Sonnet without the arm), and the no-settings case (no arm on any line,
  the defaults). Red seen: the settings case (no problem). The first and E18 cases were green at once (a guard, like T2): their plants seen red (a
  factor enabled by code, `arms.ts` `effective`: all four fail; the check's `enabled = false` removed: the settings case fails; §11 row ticked).
  Review rv-lf18 m4: the check also needs the local reviewer member (`localFirst.reviewers.local`, default `qwen-local`) to be a live member of route
  `local`: a setup without it would run E17 cloud against cloud (every qwen review falls back, REV-6) and call it an experiment; one problem per cause
  (`experiments.factors.E17 needs localFirst.reviewers.local to name an enabled local member`), E17 off once. Test `lf-arms-shell` "stage 5: E17 enabled without a
  live local reviewer member …" (a blank member, a cloud member, an unknown one, both causes). Red seen: no problem.
  Review rv-lf18 m5 (RND-5): the shadow share is read from the session's snapshot with E17, not live: `task-router/arms` gets an optional `e17ShadowShare`
  (`createArmStore.start(…, e17ShadowShare)`, written once; `e17ShadowShare()`; an entry without it, or a malformed one, has none and the live setting is read),
  `NodeDeps.shadowShare?` (the shell: `arms.e17ShadowShare`) feeds `install.ts`'s `shares`. A resumed session whose settings now say 0 (E17 off in the settings,
  the share invalid) keeps drawing qwen from its snapshot and shadows at the share it began with. Tests `lf-arms-shell` "RND-5: the shadow share is in the session's
  snapshot with E17 (m5)" (and the entry's keys in "RND-5"), `lf-spotcheck` "REV-11 a resumed session shadows at its snapshot's share …". Red seen: `e17ShadowShare` not a
  function; no shadow after the resume.
  decisions (lf18 T8): E16's lines: the request-unit arm is on the root's plan-author `review` lines (T4); the `node`/`split`/`contact` lines of the
  request's nodes carry it through LF17's `unitLines` (D131; `armsFor("request", …)` lists every request-unit factor), so the merge of lf17 and lf18 gives
  them E16 without more code. A stage-5 test that listed exact arms of a node-bound line would break on that merge: these assert containment.
  Consumers: pi-economics reads the arm keys `E11` (ladder, contact, review role steer), `E14c`…`E14b`, `E15` (every line of the session), `E16` (the plan
  author's review lines; the request's node lines with LF17), `E17` (review lines of the small and inert-like strata; its shadows'), `E18` (spawn line):
  already in `FACTORS` (`router-lists.json` FACTORS); no new field or value.

### LF19 — Retire legacy local mode (D59; after LF13; Q24)

Each task rewrites the named superseded local-mode cases to the local-first expectation; the reason in each
commit: "local mode retired (D59); superseded by REQ-…".

#### LF19.T1 `mode: "local"` aliases local-first (RET-1 a) `[x] done`
- Files: `core/settings.ts`, `core/profile.ts`; tests `lf-settings` "RET-1", `local-settings` (X37c).
- RED: `{mode: "local"}` → profile `local-first` + the problem `mode is deprecated; use profile`.
- As built (after T6a, T6b, T2–T4: the alias first broke ~120 cases): `mode` "local" or "default" is read as `profile` and reported
  deprecated (an invalid value keeps the enum problem); `s.mode` stays "default"; `SessionProfile` loses `local-mode` (no
  `/profile` refusal, entries restore, nodes and arms in every session); the status line's legacy "local" part is gone. The legacy
  local-mode test rigs run at API 3 (`policyApi: 3`, XR-2); `pi-install-local` reads `{"mode":"local"}` as local-first.

#### LF19.T2 The gate (RET-1 b) `[x] done`
- Files: `core/local/merge.ts`; tests `local-merge-refuse`, `local-merge-plan` (size cases → SIZE-8 expectations).

#### LF19.T3 The section (RET-1 c) `[x] done`
- Files: `core/prompt.ts`; test `local-prompt` (`localSection` cases → S41).
- As built (rv-lf19 m3, AC-R3 kept): S41 names only the tools the session has: with `worktrees` off no tree sentences
  (start_branch, the split and its caps, the child's split: no node exists), with `mergeGate` off no merge sentence; both on =
  S41 as pinned (`coordinatorSection(b, budgets, tools)`, the shell passes the local session's components).

#### LF19.T4 Overseer budget and steer default (RET-1 d) `[x] done`
- Files: `core/local/overseer.ts`, `core/local/steer.ts`; tests `local-overseer`, `local-overseer-shell`, `local-steer` (→ CON-10, CON-11).

#### LF19.T5 Fixer → ladder (RET-1 e) `[x] done`
- Files: `core/local/merge.ts`, `core/local/ladderdrive.ts`; test `local-fixer` (→ CON-4 hand-off).
- As built (D129): no code change; T1 makes a local session's slug start a node, which has no gate fixer (CON-1 rounds, then the
  ladder). `local-fixer` keeps its fixer cases as plain-branch cases (a plan unit's, a hand-made branch's) and gains "RET-1 e" (a
  slug start in a `mode: "local"` session: no fixer, revise until the rounds are used up, the node enters the ladder); its RED was
  run against T4's tree (before the alias: a plain branch, no node).

#### LF19.T6a No `isLocal` in the shell and the policy (RET-1 f) `[x] done`
- Files: `core/shell.ts`, `core/policy.ts`; test `lf-seams` "RET-1 no isLocal" (scan of the two files).
- RED: the scan finds `isLocal(` in both; `local-default` and `policy` green.
- GREEN: read `profile.current()` (the per-session store) instead; the install-time `model_select` and section
  choice become per-session (PRO-7 already covers local-first).
- Also (LF3 review, open decision 2): the scan of `isLocal(` misses the callers of `componentOn(settings, c)` that take its
  default `local = isLocal(s)`. Two are named here: `activeWorktree` in `core/shell.ts:139` (`componentOn(settings, "worktrees")`)
  and the routed child's hint trips in `core/policy.ts:208` (`componentOn(s, "hints")`, next to its `isLocal`). Both read
  `profile.current() !== "cloud-first"` as the `local` argument; the scan also flags a `componentOn(` or `activeSet(` call without
  its `local` argument in the two files.
- Until then (interim, LF3 review): a local-first session that has used `start_branch` (active since LF3.T7) spawns its
  children without the branch's worktree as their `cwd` (`activeWorktree` reads the settings, not the profile), and the
  delegation nudge (`core/shell.ts:343`, `!isLocal(settings)`) keeps telling the coordinator to use task cards, which contradicts
  S41's coordinator section.

#### LF19.T6b No `isLocal` in the local install and settings (RET-1 f) `[x] done`
- Files: `core/local/install.ts`, `core/local/settings.ts`; test `lf-seams` "RET-1 no isLocal" (+ the two files).
- RED/GREEN: as T6a; `validateLocal` runs for `profile: local-first`.

#### LF19.T6c `isLocal` removed (RET-1 f) `[x] done`
- Files: `core/local/mode.ts`; test `lf-seams` "RET-1 no isLocal" (scan: no `isLocal` in `core/`).
- RED: the export still exists; GREEN: delete it and `LOCAL_COMPONENTS`' `mode` reads; KG-R.
- As built: `componentOn` and `activeSet` take `local` (no default); the dead `opusLeft` and statusText's Opus part go too
  (CON-11: only the legacy local mode showed it). The `mode` enum stays in `core/local/settings.ts` (the key is read for RET-1 a).

#### LF19.T7a Module `localMode.enable` (RET-1 g) `[x] done`
- Files: `modules/task-router.nix`, `checks/module-eval/cases/task-router.nix`.
- RED: `localMode.enable = true` → `settings.profile = "local-first"` (mkDefault) and the HM-1 b assertion
  applies: with `spawnPolicyApi = 2` the expected list is exactly HM-1 b's text; the old `>= 2` case changes
  with the reason "local mode retired (D59); superseded by HM-1 b".
- GREEN: the option sets `profile`; the `>= 2` assertion removed (HM-1 b covers it). A breaking module change:
  R4's commit message and the release note say so.
- As built: `settings.profile` is one `mkMerge` of the option's and HM-1 a's `mkDefault`s; the contradiction assertion checks
  the profile (rv-lf19 m1: `localMode.enable` with `settings.profile` other than `local-first` fails; a `settings.mode`
  beside the module's profile does not, since the profile wins at run time; `mode` stands in only for an unset profile); `home-files` reads
  `profile = "local-first"` from the rendered file; the plant (the option sets `mode = "local"`) failed the HM-1 b case.

#### LF19.T8 Docs and the migration note `[x] done`
- Files: `docs/task-router.md`, `docs/local-mode/limitations.md` (a pointer to local-first; historical plans
  untouched); README: a migration note "`localMode.enable` now selects `profile = "local-first"` and needs
  the actor's API 3 (or `settings.localFirst.experimental = true`); `mode: "local"` is deprecated"
  (`readme` green).
- As built: the module-eval case `readme-package` requires the migration note on one README line (and the
  actor row no longer names local mode: its "local mode needs the spawn API" sentence is superseded; the
  preview without the spawn API keeps it); `docs/task-router.md`: "Local mode" → "Local components" (a local
  session = local-first), the `localMode.enable` row, the deprecated `mode` key, no size refusal / session
  cap / default steer / gate fixer for a node in a local session, the assertions; `docs/outcome-log.md`:
  `local-mode` is no longer written.

## 15. Order, parallelism, cross-repository milestones, releases

### 15.1 Dependency graph

```
LF1 ─▶ LF2 ─▶ R1 (0.3.0: E0 from day one)
LF2 ─▶ LF3 ─┬─▶ LF4 ─┬─▶ LF5 (wiring) ─┬─▶ LF14 ─▶ R2 (0.4.0: local-first behind `experimental`)
            │        └─▶ LF6 (wiring) ─┘
            ├─▶ lane (b): LF5.T1–T2, LF6.T1–T6 (pure, new files), later LF8.T4–T6, LF8.T4a, LF9.T1, T6,
            │             LF10.T3, LF11.T1, LF11.T8a
            └─▶ LF7 (once PS-1 is published)
LF4–LF7 ─▶ LF8 ─┬─▶ LF11 ─┐
   LF8.T2 ─▶ LF9 ┤         ├─▶ LF12 (T10 lifts the gate) ─▶ LF15 ─▶ R3 (0.5.0: local-first selectable)
   R3A ─▶ LF20 (E0 v2) ─▶ LF15
   LF7 ─▶ LF10 ──┴─────────┘
R3 ─▶ LF13, LF16 ─▶ LF19 ─▶ R4 (0.6.0: local mode retired)
R3 ─▶ LF17 ─▶ R5 (0.7.0)          (LF17 may run beside LF13/LF16; it ships after R4)
R4, R5 ─▶ LF18 ─▶ R6 (0.8.0)
```

Parallel lanes (disjoint files): (a) LF4; (b) the pure parts listed above — each task commits only its new
`core/strategy/*.ts` (or single new `core/local/*.ts`) file and its test; its one-line hunk in the hot file
`core/strategy/local-first.ts` (the composition) is applied by the integrator in task order (D92); (c) LF7
(`core/api.ts`, `fake-api.ts`, the module); (d) LF9 beside LF8; (e) LF10 beside LF11. Serialise every task
touching the hot files `core/shell.ts`, `core/local/install.ts`, `core/local/merge.ts`, `core/outcome.ts`,
`core/settings.ts`/`core/types.ts`, `core/strategy/local-first.ts` (one integrator merges them in task order;
`EVENTS_V2`, `ENUMS_V2`, `FALLBACKS` and `ROLES`/`REASONS`/`TRIPS` additions are append-only to keep rebases
trivial).

### 15.2 Cross-repository milestones (contracts only; their internals are planned in their repositories)

Contract tasks (PE-n, D86). Each is a pi-economics task done before router release Rn is tagged: it extends
pi-economics' consumer copy (`packages/token-meter/core/contract.ts`: the `event` list, the enumerated
fields) and its `log-contract` fixtures (one line per new event or value), and runs `log-contract` with
`--override-input pi-task-router git+file://<the Rn commit>`. From PE-1 on the consumer reads the lists from
the router's exports (`EVENTS_V2`, `ENUMS_V2`, `FALLBACKS`, `ROLES`, `REASONS`, `TRIPS`, `FACTORS`), so a
later value is a fixture, not a code change. All within outcome log v2: new events and enum values are
additions (the versioning rule of `docs/outcome-log.md`), and the exports only grow (LOG-4). pi-economics
reads and reports; it never routes, gates or switches a factor.

| Id | First router version | Adds to the consumer contract |
|---|---|---|
| PE-1 | 0.3.0 (R1) | `v: 2` beside `v ≤ 1`; spawn lines without `arm`; the `session` event; `arms: string[]` (`F=level`, F ∈ `FACTORS`, level ∈ its levels); `merge` fields `base`, `target`, `repo`, `repoId`; the lists read from the exports above; drop `iface-experiments-task-router` |
| PE-2 | 0.4.0 (R2) | events `profile`, `node`, `split` (`reason` `choice`), `crossing`; `review` fields (`class`, `tier`, `actualTier`, `reviewer`, `binding`, `overCap`, `rereview`, `of`, `sample`, `batch`, `classBy`); `merge` fields (`class`, `classBy`, `tier`, `actualTier`, `node`); `sessionId` (the main session's, absent when unknown) on `review`, `merge`, `plan`, `gatebypass`, `node`, `split` and `crossing`; `ARRAY_FIELDS_V2` (`review.classBy`, `merge.classBy`: string[] fields whose `ENUMS_V2` values apply per element); `ROLES` += `spot`, `fit`, `corrective`, `integration`; `FALLBACKS` (`local-unavailable`, `transient`); `session.profile` incl. `local-first`. Meanings (review lf56): `merge.reviewId` may name an advisory `revise` (`review.binding: false`) or be absent (an inert merge, a failed advisory review); `review.attempt` reaches 3 in local-first (two transient retries); a local-first `fallback` `error` or `transient` means the same chosen member ran again; `review.overCap` ⇔ `actualTier: over`; `crossing.class` is the settings policy's and never `inert`, `merge.class` the policy file's at main's tip; `crossing.kind: plan` is only a split above `planLines`; `node.tier` is the session's drawn tier (`inert` for an inert estimate); `FALLBACKS` `local-unavailable`, `review.sample`, `rereview`, `of` and `batch` are exported but not written yet; a gate `review` line (every attempt) carries the review's own `E3=<level>` in `arms`, with the session's, sorted (LF14.T1): E3 decides the reviewer only for a standard-class `actualTier: standard` review, so filter on `review.class` and `review.actualTier`; E3's unit is (`sessionId`, `branch`, `commit`) of the line, not the line: the attempts and re-requests of one commit are several `review` lines with one draw, so analysis counts units and clusters by node (`branch`) and session, and `merge.reviewId` / `merge.commit` join a unit to its merge (the line already has all three fields: nothing added); a `merge` line carries the session's arms only; no new export, event or field |
| PE-3 | 0.5.0 (R3) | events `contact`, `ladder`, `quota`, `lqueue`, `mqueue` (`log-contract` gains a `LINE` template for each: `contact` with `node`, `kind`, `shape`, `member`, `model`, `class`, `tier`, `round`, `durationMs`, `outcome`, its `kind` one of the rendered `ENUMS_V2["contact.kind"]`, `worker` included (D116); `ladder` with `node`, `step`, `reason`, `trip?`, `outcome`; LF8.T1 Consumers); `review` fields `rereview`, `sample`, `of`, `batch` (LF8); `split.reason` += `review`; `TRIPS` += spec §2.4's; `REASONS` += `conflict`, `aborted-queue`; the harness' `fake-api` additions (X37f) replayed by `log-contract`; E0 v2 (LF20): `spawn` fields `planned`, `localUp`, `triggered` (R3A), `estTokens`; `arms` with `E0b=…` on spawn and refuse lines (no contract code: `armsOk` admits any `F=level` of `FACTORS` once the render carries E0b; `RouterFactor.unit` is a string, so `chain` passes); new v2 event `refuse` (its rule: `kind`, `sessionId` strings, `reason` one of the rendered `ENUMS_V2["refuse.reason"]`, `estTokens` int ≥ 0, `triggered` boolean; no `parentSessionId`, no worker fields); `session` field `cloudOnlyShare` (R3A); `FACTORS.E0b` added, `FACTORS.E0` unchanged, `EVENTS_V2` + `refuse`, `ENUMS_V2` + `refuse.reason` (render); the router's `test/harness.ts` gains the `routerVersion` option (D108); `log-contract` gains a triggered cloud-first spawn and a refused one (a local member with a fake health `up`, s = 1, `routerVersion: "0.5.0"`) and a `LINE` template for `refuse`, and keeps its E0 v1 lines by running its E0 block with `routerVersion: "0.4.0"` (owner Q5: kept while v1 code exists, dropped when v1 is retired) |
| PE-4 | 0.6.0 (R4) | no new event, enum value or export (`PROFILES` keeps `local-mode`; `router-lists.json` unchanged, `render-package` stays green). A `mode: "local"` session is a local-first one (RET-1 a), so its lines change (rv-lf19 M1): the `session` line says `profile: "local-first"` (no longer `local-mode`, which stays valid for old lines), has no `localMembers: "on"`, and carries `arms` and, in an E0 v2 session, `cloudOnlyShare`; no `profile` line has `from: "local-mode"`; no `merge` line has `reason: size` and no `over-budget` plan trigger opens in a local session; `review.overCap` can appear on a branch without a node; no `spawn` line has `ticket: steer` unless E11 = `steer`; `node`, `split`, `contact` and `ladder` lines appear, and a slug branch's rejections write `ladder` lines instead of a `ticket: fixer` spawn. Harness-visible (as X37f): `log-contract` (`checks/log-contract/contract.ts:150,263,301`) runs its hint/steer, merge-gate and plans blocks with `settings: {mode: "local"}` at the harness's default API (< 3), which XR-2 now keeps cloud-first with every component off (and at API 3 local-first spawns no steer, CON-10, and refuses `start_branch` without `estimate`), so it loses its ticket spawn line and its real-path `review`/`merge`/`gatebypass`/`plan` lines. Checklist: block 1 `{hints: {enabled: "on"}}` (cloud-first: the steer ticket spawn and its review line), block 2 `{worktrees: {enabled: "on"}, mergeGate: {enabled: "on"}}` (the plain-branch merge, refusal and gatebypass lines), block 3 the same plus `plans: {enabled: "on"}`, as the router's own `local-steer` and `local-overseer-shell` now run; optionally a `mode: "local"` session at `policyApi: 3` asserting `session.profile = "local-first"` and the `MODE_DEPRECATED` problem. token-meter needs no reader change; analysis: `mode: "local"` sessions from 0.6.0 are local-first, carry arms and enter the factor tables (`router-golden`'s "a local-mode session is in no table" holds for old lines) |
| PE-5 | 0.7.0 (R5) | no new event or value: fixtures with E6–E10 arms (a replay only) |
| PE-6 | 0.8.0 (R6) | `review.sample = "shadow"` with E17 arms (written from 0.8.0; E17's strata, both of `actualTier` `small`, are told, on the gate's own review lines, by `binding`: true `small`, false `inert-like`; a shadow line is always `binding: false` and takes its stratum from the review its `of` names); `fallback: "local-unavailable"` in use. No new event, field or enum value (`ENUMS_V2`, `EVENTS_V2`, `FALLBACKS`, `ROLES`, `REASONS`, `TRIGGERS`, `TRIPS`, `FACTORS` and `router-lists.json` unchanged; `render-package` stays green); what R6's lines carry (LF18): `arms` keys `E11` (the unit is a ladder entry: its `ladder` lines, its steps' `contact` lines and the `review` lines of its steer (`role: steer`) and corrective (`role: corrective`) tickets, all with the node's unit arms (E6–E10/E16) as R5's lines of a node: a review line carries no `branch`, so those arms are its only join to E6–E10/E16, and a failed ticket's contact has no `reviewId`; rv-lf18m minor 3), `E14c`, `E14m`, `E14f`, `E14b`, `E15` (the session: every line of a local-first session), `E16` (the request: the root's plan-author `review` lines, `role: plan-author`; with R5's `unitLines` also the `node`, `split`, `contact`, `ladder` lines of the request's nodes and their merge, integration, batch and round `review` lines (R5's `lineArms`); E7 has no effect where E16 = `opus` unless the author was unavailable (D134, D133 b: the author's root plan is never plan-reviewed, the main's is, per E7/E9): analyse E7 on E16 = `local` requests with E9 off (D130 + D134); **absent while the plans component is not active** (D133), and an unavailable author's request keeps `E16=opus` while the main wrote the root's plan: the author's `review` lines, outcome ≠ `approve`, tell it, attempt 2 `fallback: error`; the author's `review` lines carry `branch` = the root's branch, the join for who wrote its split; **the author writes no `contact` line** (D133 c, a CON-2 exception): a contact-based cost per request under E16 = `opus` must add the `plan-author` review lines), `E17` (the review: the `review` lines of the `small` and `inert-like` strata only, never a batch's; a shadow's line carries the shadowed review's arms: its E17 and the unit arms of its node, E6–E10/E16, also for the shadow of an advisory review that gave no verdict), `E18` (the child: its `spawn` line); a qwen review that fell back (REV-6) has `fallback: "local-unavailable"` on the line of the stratum's cloud reviewer that ran (`reviewer` `sonnet` or `haiku`, `member` that reviewer's) and `arms` still `E17=qwen` (analyse as assigned); the E11 steer contact is a `contact` of kind `corrective`, shape `bounded` (no new kind); `E17` shadow rate `localFirst.e17ShadowShare` is a setting, not logged. Semantics for the consumer (rv-lf18m): (a) qwen's own failures stay on qwen: an invalid verdict, an idle child, a run timeout, a kill, a child gone give attempt 2 `member: qwen-local`, `fallback: error` (not an outage, no `local-unavailable`); a fall-back (a refused spawn, a provider `error` event, or a request that left the local queue by the hook timeout) is a step of its own and every line after it is `local-unavailable`, the last retry's too (never `transient`), so `attempt` reaches 4 and, after qwen's own first failure, 5; pi-economics `packages/token-meter/LOGS.md` ("`attempt` reaches 3", "`sample`, `of`, … `local-unavailable` are exported but not written yet", lines 490–493, and line 1166) is stale with this release: update it at the input bump; (b) E16's author writes no `contact` line (above); (c) the shadow of a failed advisory E17 review has `of` = that review's last attempt, a line without a verdict (`invalid`/`error`/`timeout`): PA-4 counts any shadow finding there as an escape ("not flagged by the advisory verdict"), the failures are in the shadowed subset on purpose (REV-11); (d) E11's steer and corrective `review` lines carry the node's unit arms (above), as the ticket's contact and the entry's `ladder` lines do; (e) a binding qwen review's own failure blocks the merge (`merge` error `review-unavailable`), and the retry of the same commit redraws the same arm (unit `<node>:<commit>`): the per-arm `review-unavailable` rate is a treatment outcome, not noise |

Analysis milestones in pi-economics (measure only; their own plans):

| Id | From | Reports |
|---|---|---|
| PA-1 | R1 | arms per factor (curves, the frontier); a factor only from sessions whose `session` snapshot lists it enabled; E0 (v1): σ, clustering, the cloud-only reference (`E0=cloud-only`, `session.localMembers = "off"`), sessions whose snapshot predates 0.5.0; E0b (from R3, LF20): units per triggered task chain (refused units included, ITT), outcomes, covariates, the pre-specified estimators (D110), the SRM check per share block, trigger rate and local uptime, the gate readout (≥ 30 units per arm, D100); E1: re-prefill split by 2026-11-13 and `routerVersion`, "after another session's request" from `lqueue` (R3); cross-tabulates E14f/E14m with pi-economics' own fold-reminder experiment (R24) |
| PA-2 | R1 | quality from router-recorded verdicts (`review` incl. `role: spot`, `merge`); reverts within 7 days from `merge` (`commit`, `base`, `branch`, `target`, `repo`, `repoId`) against the repository's history |
| PA-3 | R3 | waits: `lqueue`, `mqueue`, quota waits from quota-wait's meter lines and the router's `quota` lines |
| PA-4 | R6 | E17's pre-registered harm rule (spec §2.7): per stratum, on the shadow-reviewed subset only; units counted once their 7 days have passed; batched units excluded (REV-5); first look at 50 shadow-reviewed units per arm, then every 25 (50, 75, 100 …); Beta(1,1) priors; report "stop" when P(p_qwen − p_cloud > δ) > 0.9 (δ = 3 pp binding, 5 pp advisory: Q25), each stop beside the cloud arm's shadow-vs-gate disagreement as its baseline; reverts compared by Fisher's exact test, one qwen-arm revert flagged "pause for owner review"; run at each meter analysis (the owner's cadence, at least weekly while E17 is enabled) |

Other repositories:

| Id | Repository | Contract | Needed by |
|---|---|---|---|
| PS-1 | pi-setup (patched actor-subagents) | spec §2.6, published once (D84): `beforeRequest(payload, {name, model, requestId, signal})` awaited, payload in/out; a hook pending longer than `hookTimeoutMs` → the request proceeds with its payload and a `hook` event `outcome: "timeout"`; Esc, kill, pause and shutdown abort `signal`, the request does not wait for the hook; a throwing hook → proceed + `hook` event `outcome: "error"`; `afterResponse({name, requestId, status, headers})`; `contextFiles: false`, `systemPrompt`; events `tool_result`, `usage` (both with `requestId`), `hook`; `policyApi: 3` on the API object; `passthru.spawnPolicyApi = 3`; feature detection by `policyApi` (absent = 1 or 2 by the existing checks) | LF7.T1, then LF8.T7, LF9.T3, LF10.T6, LF12.T4, LF12.T8, LF13.T2 |
| QW-1 | quota-wait (via pi-setup) | published v1 (D121; first router-proposed, D91), its `docs/events.md`: the process registry `globalThis.__quotaWait_v1 = {version: 1, waits(): ActiveWait[], subscribe(fn): () => void}`, present only while quota-wait is on and from its own `session_start` (load order not fixed: read lazily); `subscribe` delivers every session's events of channel `quota-wait:v1` (`start` with `waitId`, `window`, `resetAt`, `wakeAt`; `end` with `waitId`, `waitedMs`, `outcome`, `reason?`; `skip` with `reason`, the window fields optional; each with `v: 1`, `ts`, `sessionId`, `provider`, `model`); a session's own bus carries only its own events (a child's never reach the main's) | LF9.T4's live path only (tests use a fake; the router works without it, fallback on) |

### 15.3 Release points (AGENTS.md "Versions"; each: version constant, `packages/task-router/package.json`, README install line, `nix run .#render`, the full check loop, tag)

No release enables a factor (D63, orchestrator's call). "Available" = its mechanism ships and
`experiments.factors.<id>.enabled = true` in the owner's settings would run it.

| Release | Version | Contents | Becomes available | Precondition |
|---|---|---|---|---|
| R1 | 0.3.0 | LF1, LF2 | E0 runs from day one (`cloudOnlyShare` 0.1, D64; settable to 0); E1 passive; the factor framework | PE-1 |
| R2 | 0.4.0 | LF3–LF6, LF14 | local-first behind `localFirst.experimental` (D81); E2, E3 | PE-2; G1–G10 and G18 before any live experimental session |
| R3 | 0.5.0 | LF7–LF12, LF20, LF15 | local-first selectable (LF12.T10); E12, E13; E0 v2 (E0b per triggered task chain, `cloudOnlyShare` default 0.5, D104) | PS-1 published; PE-3; G11–G13, G16, G17 |
| R4 | 0.6.0 | LF13, LF16, LF19 | E4, E5; lean children (E18 from R6); legacy local mode retired (breaking module change: LF19.T7a, the README migration note; R4's commit message and release note name it and PE-4's consumer changes, the `log-contract` checklist included) | PE-4; G14, G15 |
| R5 | 0.7.0 | LF17 | E6–E10 | PE-5 |
| R6 | 0.8.0 | LF18 | E11, E14–E18 (E17 also needs Q25 and `localFirst.e17ShadowShare`) | PE-6 (with PA-4 before E17 is enabled) |

The owner's gate for enabling any factor (from 0.5.0, D100): PA-1 reports ≥ 30 E0b units per arm (forced spawns excluded, refused units included) and has reported E0b
and E1; the owner may waive it explicitly, recorded in this plan's decision log (before 0.5.0: E0 had run ≥ 2 weeks with a share > 0 and PA-1 had reported E0 and E1). Each release's commit message names the consumer changes (outcome log, exports, the harness) and
its PE-n.

## 16. Open questions (owner; only where the design is silent and a choice is costly to reverse)

None open: Q25 and Q26 are answered (§18).

## 17. Top risks

| # | Risk | Mitigation |
|---|---|---|
| R13 | Hot files (`shell.ts`, `install.ts`, `merge.ts`, `outcome.ts`, `strategy/local-first.ts`) collide across parallel lanes | §15.1 serialisation (D92); append-only registries |
| R14 | Each release's new events or values break pi-economics' closed `event` list | PE-n before every release, tested with `--override-input` against the release commit; the consumer reads the lists from the exports (D86) |
| R15 | PS-1 late: child breakers, the children's queue, the thinking budget and lean children wait | the experimental preview (XR-2); LF8's main-side parts, LF9, LF11 proceed; R3 waits for PS-1 |
| R16 | X33/X45: pi does not await `before_provider_request` on a transport, or gives it no signal | LF1.T0 (`pi-hooks`) finds out in R1; the alternative (the actor holds the main's request) is a PS-1 amendment before its publication; no signal → `mainHoldSec` |
| R17 | Local-queue deadlock or a stuck hold: a holder waiting on another local session, a killed child | release at the request's end + affinity; `signal` and `hookTimeoutMs` (D84, S51); LF10.T3 property; G17 |
| R18 | Experiment volume (≈ 15 merges a day): factors need months | every factor disabled until the owner enables it after E0/E1 (D63); few factors at once; session clustering from E0 |
| R19 | Classifier proxies (X41) misclass: elevated too often (cost) or too rarely (risk) | errors fail closed; the policy file per repository (D89) with `componentDepth`; `classBy` logged; spot-checks sample merges |
| R20 | Split commits disturb a worktree | D66's path-limited commit through the worktree; LF4.T5's staged-file case |
| R21 | Golden drift from default changes | local-first values under `localFirst.*`; D71; KG-R per task |
| R22 | Two local paths diverge (D59) | LF19 at R4; the legacy gate is not changed meanwhile (LF6.T12 local-first only) |
| R23 | E17 lets defects through binding small reviews | E17 shadows at `e17ShadowShare` (0.5) in both arms; PA-4's pre-registered rule; off until the owner enables it |
| R24 | Two randomizers on one mechanism: pi-economics' fold-reminder experiment and E14f/E14m (the main's fold point and hint) both vary per main session | PA-1 cross-tabulates them; the owner enables E14f/E14m only while the fold-reminder experiment is off (the router no longer reads pi-economics' assignments, NR-3) |
| R25 | X44: the child's report is not readable in the main's session as assumed | X44 is verified before LF8.T16; if not readable, sample (ii) is dropped with a notice and D90 is revisited |
| R26 | Package contract enforcement: the gate checks scope (TREE-14) but not forbidden actions that leave no diff (a push, a network call) | the child's tool set (whitelist) and the spawn policy's `toolGuard` refuse git push/remote commands in package children (LF4.T12b); anything else is caught only by review or spot-check |

## 18. Resolutions (parent)

| # | Resolution |
|---|---|
| Q24 | Answered by the orchestrator (revision 2): keep the built local mode untouched until LF19 (R4); LF2.T6 and LF6.T12 do not change it (D59). |
| Q25 | Owner, 2026-11-26: δ = 3 pp in the binding stratum (small) and 5 pp in the advisory one (inert-like); `localFirst.e17ShadowShare` = 0.5 (default), equal in both arms, the shadow = Opus (CON-8); other units keep `spotCheckShare` 0.1. E17 still ships off (D63). |
| Q26 | Owner, 2026-11-26: split plans do not reach the main branch; the router removes them in one commit on the root branch before its review (D85, LF11.T5a). |
| Review | Plan review `APPROVE-WITH-FIXES` (B1, M1–M6, minors 1–20) fixed in revision 2; the orchestrator's calls are marked in §3. |
