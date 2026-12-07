// The strategy seam (local-first design §5.9, D60, plan S31): the mechanism reaches the strategy parts only through
// `Strategy`, composed once in `local-first.ts` (NR-6). A later strategy layer swaps parts without touching the mechanism.
// Types only. The facts a part reads are defined here; each part's task refines its own (`Policy` D89, S40, S42, S43).
/** The session-level routing profile; the card-kind `Profile` (`core/types.ts`) is another type (D82). */
export type RoutingProfile = "cloud-first" | "local-first";
export type Tier = "small" | "standard" | "large" | "inert";
export type RiskClass = "inert" | "standard" | "elevated";
export type NodeKind = "leaf" | "plan" | "integration" | "fix";
export type ReviewerName = "haiku" | "sonnet" | "opus" | "qwen";
/** factorId → level (enabled factors only). */
export type Arms = Readonly<Record<string, string>>;
export interface ReviewerChoice { reviewer: ReviewerName | "none"; binding: boolean; fresh: true; orthogonal: boolean; stratum?: "small" | "inert-like" }
export type ContactKind = "review" | "plan-review" | "integration" | "corrective" | "handoff" | "spot" | "fit" | "worker";

/** A changed file of a diff (numstat). */
export interface FileFact { path: string; added: number; deleted: number }
/** The classifier's proxies (D89, S38): the policy file at the base commit, else the settings. */
export interface Policy { inertGlobs: string[]; testGlobs: string[]; ciGlobs: string[]; riskGlobs: string[]; configGlobs: string[]; publicApiGlobs: string[]; componentDepth: number }
/** What `classify` needs besides the files and the policy: settings-level constants, a call-time fact and the matcher (the
 *  composition passes `globMatch`, `core/glob.ts`: a strategy part imports nothing outside `core/strategy/`, NR-6). */
export interface ClassifyContext {
  /** `plans.dir`: its files are never inert (a plan rewrite goes through a code review, MGS §2.1). */
  plansDir: string;
  /** D85: a router-owned plan-split file (`<plans.dir>/split/**`): it never counts toward class, size or scope. The composition passes
   *  `isSplitFile(plansDir, path)` (`core/local/split.ts`), the one definition. */
  isSplit: (path: string) => boolean;
  /** `localFirst.policyFile`: an edit of it is `policy-edit`. */
  policyFile: string;
  /** CLS-3: a configured `mergeGate.extraChecks` entry exists and passes (the branch's own check does not count). */
  inertChecked: boolean;
  /** Anchored glob match: `**\/` any leading directories, `**` anything, `*` within a segment. */
  glob: (glob: string, path: string) => boolean;
}
/** The classifier's result: the class, whether the change is inert-like (CLS-4), every proxy that fired (`classBy`). */
export interface Classification { cls: RiskClass; inertLike: boolean; why: string[] }
/** What a node's contact points read (S49, S50); `lines`: the combined diff's size (added + deleted, `target..node tip`), read where the node has merged children (S45, S50). */
export interface NodeFacts { depth: number; kind: NodeKind; children: number; cls: RiskClass; lines: number }
export type LadderStep = "retry-xhigh" | "split" | "corrective" | "handoff" | "steer" | "stop";
export interface LadderState { effort: "xhigh" | "medium"; taken: readonly LadderStep[]; mergedChildren: number; state: string; depth: number; maxDepth: number; quotaWait: boolean }
/** A child node's breaker counters (S42) and their limits. */
export interface Counters { sameTest: number; diffApply: number; verify: number; turns: number; uncached: number }
export type BreakerLimits = Counters;
export type Trip = "same-test" | "diff-apply" | "verify" | "turns" | "uncached";
export type QuotaWindow = "5h" | "7d";
export interface ActiveWait { provider: string; window: QuotaWindow; resetAt: string }
/** D127: the one place that says which models a scoped reading binds (the seam's types file, so the rule and the gate's quota line read the
 *  same): `model` (`provider/id`) belongs to `family` (`opus`) when its id names it, in any case; the provider's name never does. */
export const inFamily = (model: string, family: string): boolean => model.slice(model.indexOf("/") + 1).toLowerCase().includes(family.toLowerCase());
/** D128: a model's provider (`provider/id` → `provider`): the key of its window readings (`quotaProvider` reads the same). */
export const modelProvider = (model: string): string => model.split("/")[0]!;
/** `util`: the latest reading per unified window, only while its `resetAt > now` (S43: a reading leaves the view at its reset).
 *  `scoped` (D127): the same for a model family's own weekly window (`opus`), which binds the models of that family alone. */
export interface QuotaView { active: ActiveWait[]; util: ReadonlyMap<QuotaWindow, number>; scoped: ReadonlyMap<string, number>; cloudInFlight: number; quotaWait: boolean }
/** `models` (D127, a review's ask): the models it may run on, the reviewer's own first, then each tier below it in the order a downgrade
 *  steps (`provider/id`); a scoped reading binds the reviewers of its family alone, and a downgrade lands on the first tier it does not
 *  bind. Each tier is bound by its own provider's view (D128). Absent or empty: no scoped reading applies. */
export interface ContactAsk { kind: ContactKind; open: boolean; cls: RiskClass; t2: boolean; models?: readonly string[] }
export type QuotaDecision = "go" | "queue" | "deny" | "wait" | "downgrade";

export interface Strategy {
  sessionTier(a: Arms): Exclude<Tier, "inert">;
  /** Infinity for inert. */
  tierBudget(t: Tier, c: RiskClass): number;
  tierOfLines(lines: number): Exclude<Tier, "inert"> | "over";
  treeCaps(a: Arms): { maxDepth: number; maxChildren: number; planLines: number };
  classify(files: readonly FileFact[], p: Policy, ctx: ClassifyContext): Classification;
  reviewer(i: { cls: RiskClass; actual: Tier | "over"; inertLike: boolean; review: Arms }): ReviewerChoice;
  points(n: NodeFacts, a: Arms): { planReview: boolean; integrationReview: boolean; rounds: number };
  ladder(s: LadderState, a: Arms): LadderStep | "wait";
  breaker(c: Counters, l: BreakerLimits): Trip | undefined;
  quota(q: QuotaView, ask: ContactAsk, peers: (provider: string) => QuotaView): QuotaDecision;
  child(a: Arms): { effort: "xhigh" | "medium"; budget?: number; brief: "full" | "lean"; arms: string[] };
  context(a: Arms): { childSoft: number; mainSoft: number; mainFold: number; uncached: number };
}
