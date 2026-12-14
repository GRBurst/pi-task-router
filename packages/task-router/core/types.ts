// Shared types of the router core (plan S7). Types only: erased at load time.
import type { RoutingProfile } from "./strategy/types.ts";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export type Kind = string; // a profile name; built-ins: scout mechanical implement debug-design review plan spec lookup
export type Importance = "normal" | "high" | "critical";

/** A profile's requirement (spec §4.3): `ability` (default write), `table` (default the ability's), a pin `level` or a floor `minLevel`. */
export type Profile = {
  ability?: Ability;
  table?: string;
  level?: number | "top";
  minLevel?: number;
  tools: "all" | "read-only" | "read-only+files";
  skills: string[];
  report: "default" | "answer" | "plan" | "spec" | "review";
  /** Where a card of this kind runs in a local-first session (PRO-10, S34b); read only there (LF4.T12). */
  localFirst?: { placement: "local" | "cloud" };
  /** qf MP-1: the member this kind prefers in cloud-first: first among the candidates of its cost, never ahead of a cheaper one;
   *  ignored in a local-first session (MP-4). A built-in profile has none. */
  member?: string;
};

export type T0 = {
  bounded: boolean;
  specified: boolean;
  verifiable: boolean;
  lowRisk: boolean;
  small: boolean;
  linear: boolean;
};
export type T2 =
  | "open-design"
  | "interface-change"
  | "security"
  | "concurrency"
  | "migration-destructive"
  | "repo-wide"
  | "unknown-root-cause";

export type Card = {
  kind: Kind;
  files: string[];
  check?: string;
  acceptance: string[];
  t0: T0;
  t2: T2[];
  importance?: "high" | "critical";
  attemptOf?: string;
  failure?: string;
  skills?: string[];
  /** Working directory of the task: files and check resolve against it (absolute or `~/…`; default the caller's cwd). */
  cwd?: string;
  /** Task id this card reviews (a spot-check review, T5.22). */
  reviewOf?: string;
  /** Local-first (TREE-6): the package node this card works on; read only in a local-first session. */
  package?: string;
};

/** What a card needs (spec §4.3): a level on an ability's scale; `draft` = write 0 with one soft miss; `pinned` = the profile's `level`. */
export type Requirement = { ability: Ability; level: number; draft: boolean; pinned: boolean; reasons: string[] };
/** A leg of the importance table: a level on the ability's scale and a step on the member's effort ladder (spec §4.4). */
export type Leg = { level: number; step: number };
export type Cell = { worker: Leg; review?: Leg };
export type Rows = Record<string /* level */, Record<Importance, Cell>>;
/** A plan leg resolved to its planned member (labels for the log and the brief). */
export type PlanLeg = Leg & { member: string; model: string; tier: string; effort: ThinkingLevel };
/** A routed plan (spec §4.4): the requirement, its legs resolved to their planned members, the log's labels.
 *  `assigned`/`routeBase` (T5.21): who chose the worker and the tier the router computed before randomization. */
export type Plan = {
  ability: Ability; level: number; draft?: true; worker: PlanLeg; review?: PlanLeg;
  base: string; importance: Importance; reasons: string[]; assigned?: "router" | "random"; routeBase?: string;
  /** qf MP-5: the kind's preferred member, when the worker leg's candidates hold it and no explicit model was asked for. */
  preferred?: string;
};
/** What `spawnEvent` reads; a routed Plan and the unrouted stand-in both satisfy it. */
export type LoggedPlan = {
  worker: { tier: string; effort: ThinkingLevel; level?: number }; review?: { tier: string; effort: ThinkingLevel; level?: number };
  base: string; importance: Importance; reasons: string[]; assigned?: "router" | "random"; routeBase?: string;
  ability?: Ability; level?: number; draft?: true; preferred?: string;
};
/** What a routed child started on (spec §6.4, AC4): its member and model, the effort it started at, the time it waited. */
export type Start = { member: string; model: string; effort: ThinkingLevel; waitMs: number };

export type RouterSettings = {
  t0Limits: { files: number; tokens: number };
  models: Record<string, Member>;
  /** Importance table per name (a profile's `table`, else its ability): level → importance → cell (spec §4.4). */
  importanceTable: Record<string, Rows>;
  /** Read-only profiles at critical: "effort-step" raises the worker instead of adding a review (the default since T5.3, D1). */
  readOnlyReview: "effort-step" | "review";
  /** Share of a member's window the files may fill; 0 = the context filter is off (T5.6). */
  contextFit: number;
  queueMaxSec: number;
  checkTimeoutSec: number;
  runaway: { requests: number; usd: number };
  contextGuard: number;
  freshOnCold: { mode: string; minTokens: number };
  maxBurstTurns: number;
  riskGlobs: string[];
  riskKeywords: string[];
  t2Keywords: Partial<Record<T2, string[]>>;
  pathRules: { glob: string; level: Importance }[];
  profiles: Record<string, Profile>;
  /** nudge "off" also switches the handoff lever off (no backbrief waiver in child briefs). */
  /** rule "on" adds the orchestrator rule to the main session's card section (flag `delegationRule`). */
  delegation: { nudge: string; afterCalls: number; tools: string[]; rule: string };
  routing: boolean;
  verifyGate: boolean;
  autoEscalate: boolean;
  /** Task-level randomization (T5.21): a Qwen worker goes to T1 with probability `share`. */
  randomize: { enabled: boolean; share: number };
  /** Spot-check reviews (T5.22): an accepted verdict asks for a fresh review with probability `share`. */
  spotCheck: { enabled: boolean; share: number };
  experiments: ExperimentsSettings;
  /** The routing profile (local-first spec §2.1, PRO-1; D82: not the card-kind `profiles`). Absent: cloud-first; the deprecated
   *  `mode: "local"` sets it to local-first (RET-1 a), and a profile in the settings wins over `mode`. */
  profile?: RoutingProfile;
  localFirst: LocalFirstSettings;
  // The local components (design §3.0.1; local mode L1–L7). `mode` is deprecated (RET-1 a): parsed into `profile`, always "default".
  mode: "default" | "local";
  hints: HintSettings;
  overseer: OverseerSettings;
  worktrees: WorktreeSettings;
  mergeGate: MergeGateSettings;
  plans: PlanSettings;
  /** A settings force (design §3.6): every routed worker spawn runs on `model` (blank = none). */
  force: { model: string; thinkingLevel: "" | ThinkingLevel };
};

/** The router's own experiments (local-first spec §2.1, §6): the draw's seed, E0's share of cloud-only sessions, the
 *  factors' switches and weights (`factors`: known ids only, validated against the registry, `core/strategy/arms.ts`). */
export type ExperimentsSettings = {
  seed: string;
  /** Unset = the default of the design the session runs, filled when its snapshot is taken (`defaultShare`, D104 as amended by the
   *  LF20 review M6): 0.1 for E0 v1, 0.5 for E0 v2. */
  cloudOnlyShare?: number;
  factors: Record<string, { enabled?: boolean; weights?: number[] }>;
};

/** Local-first's settings (spec §2.1): read only in a local-first session; `experimental` only allows the API-2 preview (XR-2; it gated local-first before 0.5.0, PRO-9, D81). */
export type LocalFirstSettings = {
  experimental: boolean; startMember: string;
  tiers: { small: number; standard: number; large: number };
  tree: { maxDepth: number; maxChildren: number; planLines: number };
  reviewers: { haiku: string; sonnet: string; opus: string; local: string };
  spotCheckShare: number;
  context: { childSoftTokens: number; mainSoftTokens: number; mainFoldTokens: number; uncachedBreakerTokens: number };
  breakers: { sameTest: number; diffApply: number; verify: number; turns: number };
  localQueue: { enabled: boolean; affinitySec: number; mainHoldSec: number; hookTimeoutSec: number };
  policyFile: string; e17ShadowShare: number;
  quotaFallback: { maxCloud: number; q5hOpenEnded: number };
  overCapBytes: number;
};

/** A local component's switch (design §2.1): "auto" = on in a local session only (its profile not cloud-first). */
export type Toggle = "auto" | "on" | "off";
export type HintSettings = {
  enabled: Toggle; identicalCalls: number; noChangeWrites: number; alternations: number; repeatedErrors: number;
  errorSimilarity: number; churnEdits: number; churnTurns: number; checkFailures: number; contextPercent: number;
  stallTurns: number; contextSoftTokens: number; cooldownCalls: number; persistTrips: number; steer: "on" | "off";
};
export type OverseerSettings = {
  member: string; effort: ThinkingLevel; fallbackMember: string; fallbackEffort: ThinkingLevel;
  budget: number; steerBudget: number; timeoutSec: number; resubmits: number; tools: string[];
};
export type WorktreeSettings = { enabled: Toggle; root: string; branchPrefix: string; removeAfterMerge: boolean };
export type MergeGateSettings = {
  enabled: Toggle; mainBranches: string[]; maxDiffLines: number; maxDiffFiles: number; extraChecks: string[];
  /** Local-first CLS-3: the globs of an inert change (MGS §2.1); the classifier's fallback when the base holds no policy file. */
  inertGlobs: string[]; redRun: boolean;
  rejectionsBeforeFixer: number; fixerMember: string; fixerEffort: ThinkingLevel; fixerRounds: number; push: boolean; remote: string;
};
export type PlanSettings = {
  enabled: Toggle; dir: string; taskFiles: number; taskLines: number; splitFiles: number; splitLines: number;
  milestoneTasks: number; milestoneLines: number; taskTurns: number; rounds: number;
  /** Spot-check F1: the seconds one round of a plan's red runs may take together (each check has `checkTimeoutSec`). */
  redRunSec: number;
  regression: "milestone" | "plan" | "off"; publicApiGlobs: string[];
};

export type Ability = string; // built-in scales: "write", "read"
/** A routable model and its facts (spec §4.2). `model: ""` = empty: the member does not exist (MP2). */
export type Member = {
  model: string; tier: string; route: string; provider?: string;
  abilities: Record<Ability, number>; efforts: ThinkingLevel[]; contextWindow: number; cost: number;
  order?: number; slots?: number; health?: string; dailyCap?: number;
};
