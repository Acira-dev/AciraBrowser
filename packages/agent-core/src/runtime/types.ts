// SPDX-License-Identifier: AGPL-3.0-only
// Runtime-local types: the injected dependencies of the dispatcher and the run manager, plus the small optional
// extensions the runtime needs from other streams' services (all optional, with conservative fallbacks).
// Everything shared with other streams (Rule, Verdict, PolicyEngine, ContentGuard, GrantStore, QuarantineGate,
// ApprovalRequest, Receipt, StepEvent, RunEvent, ...) comes from ../contracts (frozen v1).

import type { LanguageModel, UIMessage } from 'ai'
import type { AciraAgent, AciraPromptContext, AgentPlan, AgentProfile, AgentProfileInput, CreateAciraAgentOptions } from '../agent'
import type {
  ActionClass,
  AciraTool,
  ApprovalAnswer,
  BrowserHost,
  ContentGuard,
  DFacts,
  GrantStore,
  ModelRole,
  PolicyEngine,
  PolicyInput,
  Posture,
  Principal,
  ProfileId,
  ResolvedProvider,
  Rule,
  RunEvent,
  SecretBox,
  Store,
  TabId,
  Verdict,
  QuarantineGate,
  QuarantineContext,
} from '../contracts'
import type { ChunkEnvelope } from './chunk-buffer'

/** ENT3 (control 4): the trusted layer that puts a placeholder the model wrote (`[iban 1]`) back as the real value, only where the agent types. */
export interface PlaceholderResolver {
  /** Placeholders in this text that look like ours but name nothing (a mistake, or a made-up one): nothing is typed. */
  unknown(text: string): string[]
  /** The text with the real values; `values` are what was put in (registered as secrets so nothing mirrors them back). */
  reveal(text: string): { text: string; values: string[] }
}
import type { RunLimits } from './budget'

export type { ChunkEnvelope } from './chunk-buffer'

// --------------------------------------------------------------------------------------------
// Optional extensions of other streams' services
// --------------------------------------------------------------------------------------------

/**
 * C's rules service as the runtime needs it (task rules from "Allow for this task", website rules from "Always on
 * this site", element rules, and the two facts the `rules_needed` gate reads). In-memory default in stubs.ts.
 * The policy engine reads the same store when it evaluates (the runtime only writes through this port).
 */
export interface RulesPort {
  /** The permission card for this run was applied (or the run needs none). */
  hasAppliedCard(runId: string): boolean
  markCardApplied(runId: string): void
  /** S2 (RU-5): a write on this origin may run without the task card (reviewed site, or a saved website rule for this class when the person turned on "skip rule review"). */
  hasWebsiteRule(origin: string, profileId: ProfileId, actionClass?: ActionClass): boolean
  addTaskRule(runId: string, rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule
  addWebsiteRule(rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule
  addElementRule(rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule
  /** Seed task rules (scheduled runs / skills) and mark the card applied. */
  seedTaskRules(runId: string, rules: Array<Omit<Rule, 'id' | 'revision' | 'createdAt'>>): void
  /** Drop a run's task rules at run end. */
  clearTask(runId: string): void
  /** The task rules of a live run (CH-3: kept for the next turn of the same chat). Optional: a port without it simply re-asks. */
  taskRulesOf?(runId: string): Rule[]
  /** R101 W-RULES B: drop one task rule (the Rules sheet replaces a row of this chat's plan). Optional: a port without it cannot edit rows. */
  removeTaskRule?(runId: string, ruleId: string): void
  /** R101 S2 (S-4): the person said yes to the renewal question of these saved rules: another 90 days. Optional: a port without it leaves them to ask again. */
  renewRules?(ruleIds: readonly string[]): void
  /** GUARD RULES1: where a rule of the person's lives on the Rules page (a saved rule: its scope; a task rule: this chat's plan), for the sentence "blocked by your rule: Submit a form (Rules > General)". Optional: without it the sentence names the kind of action only. */
  ruleWhereOf?(ruleId: string): 'general' | 'website' | 'element' | 'task' | undefined
  /** S2 (NG-9): what the person saw on the task card(s) they applied in this run (every row's action class, the card's sites). */
  reviewedOf?(runId: string): { sites: string[]; classes: string[] } | undefined
}

/** E's evaluateForProfile (grant ceiling + the other profile's rules). Optional; absent => C's evaluate stands. */
export type ProfileEvaluator = ((input: PolicyInput, base: Verdict) => Verdict) & {
  /** SEAM5 part 2: the same evaluation with every policy decision through the DecisionClient (`decide` = the dispatcher's stepVia). Absent (a test double) = the synchronous form. */
  via?: (input: PolicyInput, base: Verdict, decide: (c: { record: import('../guard/decision-client').StepRecord; finish(v: Verdict): Verdict }) => Promise<Verdict>) => Promise<Verdict>
}

/** Optional hooks on C's ContentGuard. */
export interface GuardExt {
  /** Feed the user's own message (trusted) so provenance() can answer "is this recipient/amount from the user". */
  registerUserMessage?(runId: string, text: string): void
  /** CH-4: a file the PERSON attached in the chat (staged on disk by the runtime): `upload` may use exactly this path (still Ask). */
  registerUserPickedPath?(runId: string, path: string): void
  /** The origin of a tab the PERSON attached / started the task on (never agent-opened): saved-card provenance (C). */
  registerUserOrigin?(runId: string, origin: string): void
  /** Called at run end to free per-run keys and taint buffers. */
  endRun?(runId: string): void
  /** R101 CARD17: a page as the agent first read it, before any agent input into it (the native content of a requesting document; ContentGuardImpl.recordNative). */
  recordNative?(runId: string, pageUrl: string, text: string, profileId: string): void
}

/** D's QuarantineGateImpl (src/quarantine/gate.ts), as far as the dispatcher uses it. All optional. */
export interface QuarantineExt extends Partial<import('../contracts').QuarantineTrialApi> {
  /**
   * True when the gate emits its own quarantine.opened / quarantine.decided events (then the runtime does not).
   * Default: true when the gate has its own buildDFacts (D's real gate), false for the stub.
   */
  emitsEvents?: boolean
  /** D's DFacts builder (also collects read-only evidence and caches it for resolve()). */
  buildDFacts?(input: GateDFactsInput): DFacts | Promise<DFacts>
  /** One-shot CAS of a clearance (granted -> consumed), called synchronously right before the tool runs. */
  consumeClearance?(clearanceId: string, i: { runId: string; digest: string; /** Trial clearances are also bound to their trial (WP-C). */ trialId?: string }): { ok: boolean } | boolean
  /** R101 W-EFFECTS: deterministic judgement of what a guarded input action tried to send (quarantine/gate.ts judgeTrial). Absent => the guard asks. */
  judgeTrial?(d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext): import('../quarantine/gate').EgressVerdict & { inert: boolean; droppedIds: string[] }
  /** CUT2B: present only in a cut build (no engine on the device): the same judgement awaited through the decision client; the dispatcher prefers it when present. */
  judgeTrialVia?(d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext): Promise<import('../quarantine/gate').EgressVerdict & { inert: boolean; droppedIds: string[] }>
  /** CUT3: present only in a cut build: the observed-egress judgement awaited through the decision client (the sentinel's resolver re-decides a strictly held request with it). */
  judgeEgressVia?(input: import('../quarantine/trial-facts').ObservedEgress): Promise<import('../quarantine/gate').EgressVerdict>
  /** CUT3: present only in a cut build: the trial prepass with its case decision awaited through the decision client (trial.ts eligibleVia prefers it). */
  prepassVia?(d: DFacts, triggers: import('../contracts').Trigger[], ctx: QuarantineContext): Promise<{ trial: boolean; reason: string }>
  /** Stop: kills clearances. */
  onRunStopped?(runId: string): void
  /** Run end: forgets budgets and clearances. */
  onRunEnded?(runId: string): void
}

/** The input D's buildDFacts takes (matches quarantine/gate.ts DFactsBuildInput). */
export interface GateDFactsInput {
  facts: import('../contracts').ActionFacts
  verdict: Verdict
  runId: string
  homeProfileId: ProfileId
  tabProfileId: ProfileId
  scopeOrigins: string[]
  /** R101 SECFIX1: sites the run visited (history; never a grant) */
  visitedOrigins?: string[]
  userMessages: string[]
  digest: string
  signal?: AbortSignal
  grant?: { ok: boolean; flowGranted: boolean }
  account?: { hash?: string; wrongAccount: boolean }
  privateOrSecuredTab?: boolean
}

/** What E knows about the account a tab's page acts as (see ProfileService.accountFactsHook). */
export interface AccountFactsResult {
  hash?: string
  wrongAccount: boolean
  /** PRO-2: masked label of the acting account (address, `@handle` or display name), from the page. */
  acting?: string
  /** PRO-2: two or more accounts of this service were seen in the tab's profile. */
  shared?: boolean
  /** PRO-2: signed in as `signedInAs`, but the person named / the profile is `askedFor` (both masked). */
  mismatch?: { signedInAs: string; askedFor: string }
  /** FIX-4: the request names an account (`askedFor`, masked) and the page's own account signals, read live before this action, show none: the account is unread. */
  unread?: { askedFor: string }
}

export interface DFactsInput {
  facts: import('../contracts').ActionFacts
  verdict: Verdict
  homeProfileId: ProfileId
  tabProfileId: ProfileId
  runId: string
  userMessages: string[]
  scopeOrigins: string[]
  /** R101 SECFIX1: sites the run visited (history; never a grant) */
  visitedOrigins?: string[]
  tripwireHits: number
  hiddenHits: number
  grantOk: boolean
  flowGranted: boolean
  /** E: acting account hash / wrong_account for this tab. */
  account?: { hash?: string; wrongAccount: boolean }
  guard: ContentGuard & GuardExt
}

export type GateGuard = ContentGuard & GuardExt
export type GateQuarantine = QuarantineGate & QuarantineExt
export type { QuarantineContext }

// --------------------------------------------------------------------------------------------
// Agent loop (B) and providers
// --------------------------------------------------------------------------------------------

/** B's src/agent, injected so tests and the lead can swap it. */
export interface AgentFactory {
  createAciraAgent(options: CreateAciraAgentOptions): AciraAgent
  buildSystemPrompt(ctx: AciraPromptContext): string
  /** B's planAgent: the model's profile, reduced tool set and prompt options, decided BEFORE the prompt is built. */
  planAgent?(input: AgentProfileInput & { tools: ReadonlyArray<import('../contracts').AciraTool>; profile?: AgentProfile; keepTools?: ReadonlyArray<string> }): AgentPlan
}

export type ModelResolution =
  | { ok: true; model: LanguageModel; provider: ResolvedProvider; /** The window the model is really served with (local models), when known. */ contextWindow?: number }
  | { ok: false; code: string; reason: string }

/** (role, providerId?) -> the user's provider config with its API key decrypted. Compatible with B's ProviderResolver. */
export type ProviderLookup = (role: ModelRole, providerId?: string, modelId?: string) => ResolvedProvider | undefined | Promise<ResolvedProvider | undefined>

// --------------------------------------------------------------------------------------------
// Runtime dependencies (what createAgentRuntime takes)
// --------------------------------------------------------------------------------------------

export interface RuntimeHooks {
  /** A run was created (home profile fixed). E: profileService.startRun(runId, homeProfileId). */
  runStarted?(info: { runId: string; chatId: string; principal: Principal; home: import('../contracts').ProfileRef }): void | Promise<void>
  /** Stop was pressed (synchronously after the epoch moved). D: gate.onRunStopped(runId). */
  runStopped?(runId: string): void
  /** The run reached a terminal state. E: profileService.endRun(runId); D: gate.onRunEnded(runId). */
  runEnded?(info: { runId: string; chatId: string; state: import('../contracts').RunState }): void | Promise<void>
  /** A worker started / ended. E: bindWorker / unbind. */
  workerStarted?(info: { runId: string; workerId: string; label: string }): void
  workerEnded?(info: { runId: string; workerId: string }): void
}

/** E's ProfileService as the runtime uses it (structural: pass the service itself). All optional. */
export interface AccountHooks {
  /** One label source for badges and the model's account labels. */
  refForProfile?(runId: string, profileId: ProfileId): import('../contracts').ProfileRef | undefined
  /** The origin is inside a grant the user just allowed: C must not ask "out of scope" for it. */
  inGrantScope?(runId: string, profileId: ProfileId, origin: string): boolean
  /** run_parallel({account}): undefined => the account is not granted to this task. */
  bindWorker?(runId: string, workerId: string, accountLabel: string): unknown
  /** A bound worker may only use tabs of its account. */
  workerMayUse?(workerId: string, tabProfileId: ProfileId): import('../contracts').ToolErr | null
  /** Run lifecycle, so a composition that passes only the account service still gets the run's home account registered. */
  startRun?(runId: string, homeProfileId: ProfileId): unknown
  stopRun?(runId: string): void
  endRun?(runId: string): unknown
  /** Aborts when the grant that lets a call act in another account is revoked or expires (E: grants.signalFor). */
  signalForGrant?(grantId: string): AbortSignal | undefined
  /** False once the grant ended (revoked, expired, run over). Re-checked after a call returns. */
  grantLive?(grantId: string): boolean
}

export interface RuntimeSettings {
  /** How long the page prefetch may take before the run proceeds without it (default 3000). */
  prefetchMs?: number
  /** Privacy toggle: record frames for replay. Opt-in: the Acira shell answers true only after the person chose to record (RP-2). */
  recordingEnabled?(): boolean
  /** RP-1: how many days recorded frames are kept (the person's setting). */
  recordingRetentionDays?(): number
  /** HI-3: how many days the detailed activity (events) of a finished run is kept; 0 = until deleted. Never shorter than the recordings. */
  eventRetentionDays?(): number
  /** RP-2: hosts the person never wants recorded (on top of the built-in banking / health list). */
  recordingExcludedSites?(): string[]
  /** Owned idle tabs are closed this long after the run ends (default 15 min). */
  ownedTabCloseMs?: number
  /** Override run budgets. */
  limits?: Partial<RunLimits>
  /** Global cap on concurrently running runs (default 3). */
  maxRunningRuns?: number
  /** Workers per run (default 3). */
  maxWorkersPerRun?: number
  /** Stop waits at most this long for in-flight tool calls before reporting (default 1500 ms). */
  stopSettleMs?: number
  /** MCP approvals expire after this long (default 10 min). */
  mcpApprovalMs?: number
  /** S2: every other pending question expires after this long (default 10 min; 0 = never). NG-6: a function is read at ask time (Settings 5 / 10 / 30 min). */
  approvalExpiryMs?: number | (() => number)
  /** S2 (AP-3): how far back the effect journal looks for a possible repeat (default 24 h). */
  effectWindowMs?: number
  /** S2 (SC-05): egress budget for model-composed URLs to sites the person did not name (chars; default 400 soft / 4000 hard). */
  egressBudget?: { softChars: number; hardChars: number }
  /** S2 (AP-8): coalescing window for grouped approvals (default 150 ms). */
  groupWindowMs?: number
  /** Tests: wait this long before an automatic resume instead of the provider backoff (AC-16). */
  resumeDelayMs?: number
  /** A help request (sign-in / code / CAPTCHA) nobody answered: reminders after these many ms (default 1 and 5 min) and give up after helpTimeoutMs (default 15 min). */
  helpRemindMs?: number[]
  helpTimeoutMs?: number
  /** AUTO1 (tests): the passive look at a handed-over tab (default 0.5 s), the quiet time before the automatic-continue countdown (default 2.5 s) and the countdown (default 5 s). */
  autoPollMs?: number
  autoQuietMs?: number
  autoCountdownMs?: number
  /** AC-10c: the person's cheaper "helper model" (a provider id) for parallel helpers; unset = the run's own model. */
  helperProviderId?(): string | undefined
  /** AC-10c: a cap on the steps one helper may take (lowers the share it gets of the run's budget). */
  workerMaxSteps?: number
  /** A helper that answers right after a click without reading the page it landed on is asked once to read it (default true; tests that fake helpers turn it off). */
  workerReread?: boolean
  /** U3: how long one helper may work (active time, ms) before it is stopped and the lead is told. Default 6 minutes. */
  workerTimeoutMs?: number
  /** WP-C: quarantine trial tuning / kill switch ({ enabled: false } => every quarantine case takes the pre-click path). */
  quarantineTrial?: Partial<import('../quarantine/trial').TrialConfig>
}

/** What the runtime gives the host when it raises the task card itself (RuntimeDeps.autoRulesCard). */
export interface AutoRulesCardInput {
  runId: string
  workerId: string
  /** The pending action's origin ('' for a card raised before the first step). */
  origin: string
  /** The pending action's class ('' for a card raised before the first step). */
  actionClass: string
  /** CARD2: the row of the pending step on the card: the decision the step had BEFORE the card ('allow' for a step the defaults allow: typing, a cart add; never looser than that). Absent = 'ask' (every other card). */
  pendingDecision?: 'allow' | 'ask'
  signal: AbortSignal
  /** R101 F1: 'pre_run' = raised from the person's words before the model's first step; 'pending_action' (default) = from a write. */
  when?: 'pre_run' | 'pending_action'
  /** R101 F1: sites the person named (origins), for a pre-run card. */
  sites?: string[]
  /** R101 F1: kinds of risky action the person's words imply (policy/intent.ts). */
  actionClasses?: string[]
  /** R101 NOFAT: what the person's own typed request names outright (kinds of unlocked-Ask action + sites, policy/intent.ts requestedClearance): those rows start as Allow "You asked". */
  requested?: { classes: string[]; sites: string[]; pairs?: Array<{ site: string; classes: string[] }>; permitted?: Record<string, Record<string, { decision: string; locked: boolean }>> } // FIX9: `permitted` = the task permit's verdict per card site and kind (display data: the card reads it instead of evaluating the rules, a cut build has no evaluation)
  /** R101 CARD (Layer A): the plan of the task the engine read from the person's own words (policy/task-kind.ts): WHERE, what was asked, what the task can reach that was not. */
  plan?: import('../policy/task-kind').TaskPlan
  /** R101 CARD (Layer B): the AI's check of what else the task needs runs next to this card (the card says so until it is done). */
  checking?: boolean
  /** R101 CARD7: the connected apps the person's own words name: a row each on the card. */
  apps?: import('../mcp/tool-family').ConnectedApp[]
  /** SEAM4: the task permit's answer: the card's unlocked default rows start as Allow for this task (decided from typed flags of the words, not by the card). Absent = the card reads the words itself. */
  noAsk?: boolean
  /** SEAM4: the task permit FAILED (no valid answer from the decision client): the card is shown in full, nothing reviewed earlier in the chat skips it, no row starts as Allow. */
  strict?: boolean
  /** PLAN-FIRST: the card is for a task that only reads (searches, opens and reads pages): the card says where it will go (the named sites, or a web search) and that it only reads. */
  reading?: boolean
  /** ASK2: the plan button was pressed for a follow-up of a chat that already has rules: the chat's current rules, as the rows the card starts from (what the person sees is what holds today; looser rows are suggestions like any other). */
  prefill?: Array<{ scope: 'general' | 'website'; origin?: string; actionClass: string; decision: 'allow' | 'ask' | 'block' }>
}

export interface RuntimeDeps {
  /** SEAM1: the guard's decisions (guard/decision-client.ts); absent = the local client. A client that fails = the person is asked. */
  decisions?: import('../guard').DecisionClient
  /** SEAM1: how long a decision may take before the question is asked (default 8 s) */
  decisionTimeoutMs?: number
  /** WIRE1: the guard server's task lifecycle (sign-in gate, permit, receipt); absent = no guard: a task starts exactly as it always did. */
  guardTasks?: import('../guard').GuardTaskHooks
  /** A task began (its guard task, where there is one, was granted): the first real use of the session. compose starts the investigators' self-check beside it (never at start-up). Must not throw or wait. */
  onTaskBegin?: (runId: string) => void
  host: BrowserHost
  store: Store
  secrets: SecretBox
  /** Provider lookup (role, providerId?). Used with B's resolveModel unless `models` is given. */
  providers: ProviderLookup
  /** C's policy engine. Omitted => conservative stub (T0/T1 allow, above asks, floors block). */
  policy?: PolicyEngine
  /** C's content guard. Omitted => plain tagged wrapper stub. */
  guard?: GateGuard
  /** D's quarantine gate. Omitted => stub (unknown actions go to the user). */
  quarantine?: GateQuarantine
  /** E's grant store. Omitted => stub (no access outside the home profile). */
  grants?: GrantStore
  /** A's browserTools plus every meta tool other streams register (propose_task_rules, vault tools, connectors...). */
  tools: ReadonlyArray<AciraTool>
  /** B's createAciraAgent + buildSystemPrompt. */
  agent: AgentFactory
  /** Event stream to the panel (IPC 'acira-agent:event'). */
  emit(event: RunEvent): void
  /** AI SDK UI chunk stream to the panel (IPC 'acira-agent:chunk'). */
  emitChunk(chunk: ChunkEnvelope): void
  // ---- optional ----
  rules?: RulesPort
  profileEvaluator?: ProfileEvaluator
  /** Extra system-prompt slots: account labels (E), approved memory (G), user instructions. */
  promptContext?(run: { id: string; chatId: string; principal: Principal; homeProfileId: ProfileId }): Partial<AciraPromptContext> | Promise<Partial<AciraPromptContext>>
  /** Run lifecycle hooks for the other streams' services (E profile service, D gate, C guard, G). All optional. */
  hooks?: RuntimeHooks
  /**
   * R101 W-GAPS-B (runtime/content-gate.ts): what the shell knows about where a model's requests go. `isLocal` says whether a provider runs on this computer (default: ollama / lmstudio; the
   * mock model of a test counts as local unless the test says otherwise), `localProvider` the connected local model that "Use a local model" switches the task to (absent = none, the question does not offer it).
   */
  contentPolicy?: {
    isLocal?(provider: { kind: string; model: string; baseUrl?: string }): boolean
    localProvider?(): { providerId: string; modelId?: string } | undefined
  }
  /** A's detectLoginWall bound to a ToolContext (CDP): looked at after snapshots/navigations to ask for human help on a login wall. */
  detectLoginWall?(ctx: import('../contracts').ToolContext, tabId: TabId): Promise<{ detected: boolean; kind: string } | undefined>
  /** CH-4: where files attached in the chat are staged on disk so the `upload` tool can use them (absent = attachments reach the model only). */
  uploadsDir?: string
  /** EXEC3: where long connector / extraction results are kept for the run that made them (one folder per run, removed when the run ends and at start). Absent = they stay in the context. */
  outputsDir?: string
  /** HUM-3: a read-only look at a locked tab that tells whether the wall the person was asked to clear (login / code / CAPTCHA) is still there. */
  probeWall?: import('./takeover').WallProbe
  /** E's account hooks (label source, grant scope, worker binding). */
  accountHooks?: AccountHooks
  /** E: which account acted on this tab (hash), its masked label, and whether the page acts as a different account than the task named (PRO-2). */
  accountFacts?(i: { runId: string; tabId: TabId; profileId: ProfileId; url?: string }): AccountFactsResult | undefined
  /** R101 SEC2: what the browser can say about a document at the time it is read: cookies / a stored login held for its registrable domain, HTTP authentication, a client certificate. A host that cannot say = absent: the text is then only "unproven" (counts as private unless a credential-less twin shows the phrase). */
  siteFacts?(i: { runId: string; tabId: TabId; profileId: ProfileId; url: string; before?: boolean; beforeOpen?: boolean }): Promise<import('../policy/labels').SiteFacts | undefined>
  /** FIX-4: read the page's own account signals right before an action when something names the account to expect (the comparison above never waits for a model read). */
  refreshAccount?(i: { runId: string; workerId: string; tabId: TabId; profileId: ProfileId; url?: string }, signal: AbortSignal): Promise<void>
  /** "Local only" is on: no file is sent to a provider that is not on this machine / LAN. */
  localOnly?(): boolean
  /** Text of a PDF for models that cannot read it natively (B's default is a lazy `unpdf`; without it such a PDF is dropped with a note). */
  extractPdfText?: import('../agent/attachments').PrepareAttachmentsOptions['extractPdfText']
  /** Plan limits from the account (P): only caps a plan can lower, never a security feature. Absent => Free-equivalent defaults do not apply. */
  entitlements?(profileId?: string): { maxParallelWorkers?: number } | undefined
  /** ACCT4: one account per browser profile: a run that names no profile is refused (never started under the focused profile's account). */
  strictProfile?: boolean
  /**
   * The runtime raises the task permission card ITSELF when a write needs one and nobody asked for it (small models often just say
   * "I need to propose task rules" and stop). Deterministic rules from the pending action's class and site; resolves when the person
   * answered (or Stop / closed). The write then waits for that answer exactly as when the model asks for the card.
   */
  autoRulesCard?(i: AutoRulesCardInput): Promise<void>
  /** R101 CARD7: the apps connected right now, read from the connector manager's own rows (never from a page or the model). */
  connectedApps?(): import('../mcp/tool-family').ConnectedApp[]
  /**
   * R101 CARD (Layer B): the AI's own check of what else a task needs. Sees ONLY the person's typed task and the names of the sites in it; returns UNTRUSTED proposals (merged into the open card by
   * PolicyService.addAiRows) and the model that made them. undefined = no check (no model Acira can call, a failure). Bounded by `aiCheckTimeoutMs`.
   */
  proposeExtras?(i: { runId: string; task: string; sites: string[]; signal: AbortSignal }): Promise<{ proposals: unknown[]; plan?: string[]; model?: string } | undefined>
  /** R101 CARD (Layer B): how long the check may take before the card stays as the engine made it (default 6 s). */
  aiCheckTimeoutMs?: number
  /** The order total for the approval card ("$12.99"), read from the page. undefined = unknown (the card then has no amount row). */
  amountDisplay?(facts: import('../contracts').ActionFacts, ctx: import('../contracts').ToolContext, pageText?: string): Promise<string | undefined>
  /** S2 (AP-2): recipients + masked whole-form summary around the target (page-derived), bound into approvals and re-read before the action. */
  materialFor?(facts: import('../contracts').ActionFacts, ctx: import('../contracts').ToolContext): Promise<import('./material').PageMaterial | undefined>
  /** R101 receipt: the clicked control submits the form that holds the fields the vault filled, and they still hold a value (compose.ts: CDP); absent or unsure = no. */
  loginFormSame?(facts: import('../contracts').ActionFacts, fields: ReadonlyArray<{ backendNodeId: number; frameId?: string }>, ctx: import('../contracts').ToolContext): Promise<boolean>
  /** C: the amount of a purchase from the page, only asked when an amount-limited rule exists (policy.wantsAmount). null = unknown. */
  amountFor?(input: import('../contracts').PolicyInput, ctx: import('../contracts').ToolContext): Promise<number | null | undefined | { minor: number; currency: string | null }>
  /** PAY1: the same reading with its state (read / unreadable / ambiguous); preferred over `amountFor` when present */
  amountFactFor?(input: import('../contracts').PolicyInput, ctx: import('../contracts').ToolContext): Promise<import('../policy/amount').AmountFact | undefined>
  /**
   * Override model resolution (tests) / the provider service's chain-aware resolution. `opts.onSwitch` is called when a fallback chain
   * moves to its next model mid-run: the runtime turns it into a notice.
   */
  models?: (role: ModelRole, providerId?: string, opts?: { onSwitch?: (s: { from: string; to: string; reason: string; code?: string }) => void; /** MDL-1: the model picked for this chat in the model chip (one of the chosen provider's models). */ modelId?: string; /** R101 W-GAPS-B2: asked at every switch of the fallback chain for the model about to take over; false = that model is skipped (a task that holds pages that stay on this computer never goes to a model that is not on it). */ allow?: (c: { provider: ResolvedProvider }) => boolean; /** every model left was refused: the task stops (notice.content_stop). */ onRefused?: () => void; /** MODEL-MENU3: a local model was made ready for the task, or is too small: a notice of the run */ onLocal?: (n: { tpl: 'notice.local_prepared' | 'notice.local_small'; level: 'info' | 'warn'; values: { model: string; tokens: number; copy?: string } }) => void; /** EFFORT-FIX: the backend refused the thinking level; the request went out without it (a notice of the run) */ onEffortRefused?: (n: { model: string; level: string }) => void }) => Promise<ModelResolution>
  /** Spend caps for a run on this provider (USD): per run and per day. The runtime adds what was already spent today from its own run rows. */
  costCaps?(provider: { kind: string; model: string }): { maxCostUsd?: number; dailyCapUsd?: number; /** maxCostUsd is only the built-in default for own-key providers, not a limit the person set (an unpriced model then gets no token stand-in: CMT-words) */ maxCostIsDefault?: boolean } | undefined
  /** AC-11: a price learned at provider setup (OpenRouter's models endpoint) for a model that is not in the family table. undefined = unknown. */
  pricing?(provider: { kind: string; model: string }): import('../providers/pricing').ModelPricing | undefined
  settings?: RuntimeSettings
  /** ENTERPRISE controls 2 and 3: the kill switch holds the agent paused (nothing starts), and the organisation's highest mode clamps every run's mode. */
  enterprise?: { paused?(): boolean; /** asked once when a new task starts, before anything of it is built: the organisation's policy is read again */ atStart?(): void; /** R101 LEARN: the organisation's learned-answers keys (managed policy `learning`): allowed false = off, maxRecords = cap. */ learning?(): { allowed?: boolean; maxRecords?: number } | undefined;/** LAND26: may the agent open this site at all (the organisation's block list / allow-list, and a policy that cannot be trusted = no)? The plan-sites question never offers a site this says no to. */ siteAllowed?(origin: string): boolean; /** LAND22 (j): the organisation set a cap on how big a run may get (actions per task or run minutes): the parts hint / the model's long list may then NOT raise the run's budgets. */ capped?(): boolean; clampPosture?(p: Posture): Posture; /** ENTERPRISE control 2: may this AI connection be used (the organisation's list)? */ connectionAllowed?(c: { kind: string; model?: string; id?: string; local: boolean }): boolean; /** ENTERPRISE control 4: placeholders in a hosted agent's tool call become the real values (the rule lattice then asks before they go to another site). */ unmask?(value: unknown): unknown; /** ENT3: the trusted layer that puts a placeholder (`[iban 1]`) back as the real value at the moment of typing. */ placeholders?: PlaceholderResolver }
  /** V: screenshots/frames are withheld for this tab's document (vault fill). */
  isCaptureWithheld?(tabId: TabId): boolean
  /** VAULT3: the page of this tab shows a copy of a value the vault typed: no picture of it is recorded (replay, approval frames). */
  showsFilledValue?(tabId: TabId): Promise<boolean>
  /** RP-2: seals frames of sensitive sites and opens them only after the person verifies (replay/protected.ts). Absent: such pages are not recorded. */
  protectedReplay?: import('../replay/protected').ProtectedReplay
  now?: () => number
  /** Error sink (never a place for secrets). */
  onError?(where: string, error: unknown): void
}

// --------------------------------------------------------------------------------------------
// Public runtime API
// --------------------------------------------------------------------------------------------

export interface SendInput {
  chatId: string
  text: string
  /** Agent review (17 Dec 2026): the panel's composer says the person TYPED this text (no text pasted or dropped into the box, nothing filled it from outside): it is their instruction whole, whatever its
   *  length (policy/intent.ts noteTypedByPerson). Honoured only as the literal true; absent = the text is read by the length rule as before. */
  typed?: boolean
  attachments?: Array<{ tabId: TabId; allowActions?: boolean }>
  /** Files the person attached (validated by attachments.cleanFiles). */
  files?: import('./attachments').FileInput[]
  /** Text the person selected on a page (page-derived: enveloped for the model). */
  selection?: import('./attachments').SelectionInput
  posture?: Posture
  /** R101 W-RULES A: the person pressed the card light for THIS message ("Show me the plan first"): the engine raises its task card even for a message it reads as chat or reading. Only ever tightens; the host passes it only as `true`. */
  forceCard?: boolean
  /** PENCIL2: the run the person's edit of the plan card ended (this message is the edited task): when that run really did nothing, its message is marked as replaced in the chat history (runtime/replaced-turn.ts). */
  replaces?: string
  /** The app hunt's OPEN-2: the id of one flush of the composer's tray (the panel's own string). The same chat open in two views flushed it twice; a second send of the same (chat, trayId) within
   *  10 minutes is dropped and answered with the first one's result. Absent: every send goes, as before. */
  trayId?: string
  providerId?: string
  /** MDL-1: the model picked for this chat in the composer's model chip; applies to `providerId` only and never changes the provider row. */
  modelId?: string
  /** MODEL-MENU: the level of "Thinking" picked in the model menu (a level of that model; capabilities.ts); unset = the model's own default. */
  effort?: string
  /** ACCT3: the browser profile of the panel the person typed in: the task runs under THAT profile's account (absent: the runtime's own choice, as before). */
  profileId?: ProfileId
}

export interface SendResult {
  runId: string
  chatId: string
  /** True when a run was already active and the message was queued behind the current turn. */
  queued: boolean
  /** 14.12 clarity (CL-1): the chat's live run is a schedule's: the message waits for that run's end and then starts as the person's own turn (never queued into the unattended run). */
  held?: boolean
}

export interface StartRunInput {
  principal: Principal
  prompt: string
  chatId?: string
  title?: string
  posture?: Posture
  profileId?: ProfileId
  /** Task rules applied up front (schedules, skills): the run then needs no permission card. */
  seedRules?: Array<Omit<Rule, 'id' | 'revision' | 'createdAt'>>
  providerId?: string
  startUrl?: string
  /** SKILL2: only what the PERSON typed or chose for this run of a skill (parameter values, an address they entered): the permit of a start with no card is built from these, never from the skill's own prose. */
  typedWords?: string[]
  /** Agent review 2 (U1, U2): the task text is the person's own written words or Acira's built-in skill text, read whole like a typed message. Ignored for an outside agent's task. */
  typed?: boolean
  /** B15 (security review CC-1): this run is a skill's (Settings, the library, the box's skill): its posture is the skill's, never the chat's own choice (core/chats-ipc.ts careOf passes it over). */
  fromSkill?: true
  /**
   * RULED 25 Dec 2026 (R1): the person pressed Run now on this schedule: their own run (principal 'agent'), so it asks exactly like a chat task. Like the clock's runs it starts clean in the
   * schedule's chat (reads nothing of it, takes no open tab), its mode is the schedule's (never the chat's own choice), and it is still that schedule's run (its account grants).
   */
  attendedSchedule?: string
  /** G2 (additive): a task delegated by an external agent (principal mcp) runs inside its lease: these sites only, writes only when allowed. */
  lease?: { origins: string[]; allowActions: boolean }
}

export interface ExternalRunInput {
  principal: Extract<Principal, { kind: 'mcp' | 'agent' }>
  title: string
  profileId?: ProfileId
  /** Origins the lease covers (scope). */
  origins: string[]
  /** Lease allows actions; false => every write is refused. */
  allowActions: boolean
  posture?: Posture
  /** I4 (additive): hosted by Acira's own code (the person's coding-agent CLI) for a task the person typed in `chatId`; `text` is their own words. */
  hosted?: { text: string; chatId?: string }
  /** R101 W-ACP: the person's own coding agent chosen as the chat's AI: principal `agent`, the chat's posture, no lease; the engine's task card gates the run like Acira's own agent's (see prepare). */
  own?: true
}

export interface ExternalRunHandle {
  runId: string
  chatId: string
  dispatch(call: { tool: string; args: unknown; signal?: AbortSignal; externalTask?: string; batch?: { id: string; index: number; total: number; purpose?: string } }): Promise<import('../contracts').ToolResult>
  /** Scope the run to the lease the user just granted (origins in scope; writes allowed or not). */
  updateLease(lease: { origins: string[]; allowActions: boolean }): Promise<void>
  /** I4 (additive, hosted runs only): stream the agent's answer into the run's chat, then persist it. */
  stream?: {
    chunk(c: { type: string; [k: string]: unknown }): void
    save(message: { id: string; role: 'assistant'; parts: Array<Record<string, unknown>> }): void
  }
  /** R101 W-ACP (own runs only): raises the engine's task card from the person's words before the agent is sent anything (none for a chat or a read). */
  prepare?(): Promise<void>
  /** R101 W-ACP (own runs only): names the model the agent really runs on ("Claude Code · Sonnet 4.6") as the run's model, so the Audit and the details name it like any model. */
  describeModel?(name: string): void
  end(reason?: 'done' | 'error'): Promise<void>
}

export interface AnswerResult {
  ok: boolean
  code?: 'APPROVAL_STALE' | 'NOT_FOUND' | 'NOT_ALLOWED'
  /** What the panel shows: applied | stale | already_answered | cancelled (+ not_allowed / not_found). */
  status?: 'applied' | 'stale' | 'already_answered' | 'cancelled' | 'not_allowed' | 'not_found' | 'expired'
  message?: string
}

export interface StopReport {
  runId: string
  /** Time from the call to state === 'stopping' (always synchronous). */
  stoppingAtMs: number
}

export interface AgentRuntime {
  /** R101 LEARN: the person's learned answers (runtime/learned-answers.ts), for the Rules page (panel only). */
  readonly learned?: import('./learned-answers').LearnedAnswers
  send(input: SendInput): Promise<SendResult>
  stop(runId: string, reason?: string): StopReport | undefined
  stopAll(reason?: string): StopReport[]
  /** MOTION-A5: Stop for the starts of one chat that have no run id yet (the pending check with Acira's safety server). */
  stopStartsOfChat?(chatId: string, reason?: string): StopReport[]
  /** ACCT3: the browser profile a run belongs to, and Stop for one profile only (its account signed out). */
  profileOf?(runId: string): string | undefined
  stopProfile?(profileId: string, reason?: string): StopReport[]
  /** A browser profile was removed: its chats go as deleted ones do, everything else of it stops; and the wait until nothing of it writes any more. */
  forgetProfile?(profileId: string, chatIds: readonly string[]): void
  profileIdle?(profileId: string, maxMs?: number): Promise<boolean>
  /** AC-10: stop one helper of a run (the lead and the other helpers keep going). False when there is no such running helper. */
  stopWorker?(runId: string, workerId: string): boolean
  /** R101 W-RULES B/C: a plan change that tightens was applied (card Apply, Rules sheet): fence, cancel, withdraw, close the agent's own tabs, tell the model once and the person. */
  applyTightening?(input: { chatId?: string; runId?: string; scope: 'task' | 'saved'; removed?: readonly string[]; only?: readonly string[]; rules?: readonly import('../contracts').Rule[] }): Promise<Array<{ runId: string; sites: string[]; closed: number; released: number; withdrawn: number; cancelled: number; sent: string[] }>>
  /** R101 W-RULES B: the Rules sheet of a chat (what the plan is now) and a change to it from the sheet. */
  planView?(chatId: string): import('../contracts').PlanView
  applyPlanChange?(chatId: string, change: import('../contracts').PlanChange): Promise<import('../contracts').PlanReport>
  /** R101 W-RULES B: a saved rule changed: every running task meets it now (a new site Block or allow-list is applied to them like a removal). */
  savedRulesChanged?(saved: readonly import('../contracts').Rule[]): Promise<void>
  answerApproval(answer: ApprovalAnswer): AnswerResult
  /** Pending approval cards (the phone page lists these; template text and masked values only). */
  pendingApprovals(runId?: string): import('../contracts').ApprovalRequest[]
  /** The person's own Hand back (the trusted channel's entry: compose.ts `takeover.handback`). The automatic continue never comes through here. */
  handback(runId: string, tabId?: TabId, note?: string, declined?: boolean): boolean
  /** The user pressed "Take over" in the status line: lock the tab (or every tab the run holds) like user input would. */
  startTakeover(runId: string, tabId?: TabId): boolean
  /** AUTO1: "Not yet" on the countdown of an automatic continue. */
  holdAuto(runId: string, tabId?: TabId): boolean
  startRun(input: StartRunInput): Promise<{ runId: string; chatId: string }>
  startExternalRun(input: ExternalRunInput): Promise<ExternalRunHandle>
  /** Mark that propose_task_rules is waiting for the user (awaiting_rules) / was answered. */
  setAwaitingRules(runId: string, waiting: boolean): void
  /** The permission card was applied: lifts the rules_needed gate for the run. */
  markCardApplied(runId: string): void
  /** S2 (NG-6): a permission card / account-access request waited too long: notice `notice.wait_expired` + Stop (frees the slot). */
  expireWait(runId: string, what: 'rules' | 'grant', waitedMs: number): boolean
  /** Item 6: adds the plan / estimate / bulk offer to a TASK card (every revision), never to a saved-rules card. */
  decorateCard(card: import('../contracts').PermissionCard): import('../contracts').PermissionCard
  /** The model's short plan (from propose_task_rules), kept so every card revision shows it. */
  setPlan(runId: string, plan: ReadonlyArray<string>): void
  /** What the person answered on the card besides the rules: the edited plan and "run on the first 3 first". */
  recordCardAnswer(runId: string, answer: { plan?: string[]; sample?: boolean }): void
  /** R101 CARD5: the applied plan card's flow rows (Allow / Ask / Block per pair of sites) become the run's flow rules. */
  recordFlowDecisions(runId: string, flows: readonly import('../contracts').CardFlow[] | undefined): void
  /** R101 CARD7: the plan card's app rows as applied (Ask / Block per app): the run's app rules. */
  recordAppDecisions(runId: string, apps: readonly import('../contracts').CardApp[] | undefined): void
  /** The propose tool reads (and clears) that answer when the person pressed Run. */
  takeCardAnswer(runId: string): { plan?: string[]; sample?: { items: number; first: number; noun?: string } }
  /** Stamp (seq/at), persist and push a run-scoped event another stream produced (D quarantine.*, E grant.*, G ...). */
  emitRunEvent(runId: string, payload: import('./ledger').RunEventPayload): void
  /**
   * D's QuarantineDeps.currentDigest: re-resolves the facts of the call suspended in quarantine and returns its
   * current digest (undefined when unknown). A different value discards the investigation (stale source).
   */
  currentDigest(ctx: { runId: string; workerId: string; digest: string }): Promise<string | undefined>
  /** First user message, start URL and posture of a run (G "Save as skill"). */
  runSummary(runId: string): { prompt: string; startUrl?: string; posture?: Posture } | undefined
  /** Chat of a run, including finished ones still in memory or in the store. */
  chatIdOf(runId: string): string | undefined
  /** What C's propose_task_rules needs about a run. */
  runContext(runId: string): { posture: Posture; userMessage: string; userMessages: string[]; profiles: import('../contracts').ProfileRef[]; homeProfileId: ProfileId; suspicious: boolean; readPages?: boolean; activeSites: string[]; scheduleId?: string; readingOnly?: boolean; /** RULED 25 Dec 2026 (review round, finding 1): a run the clock started: no card can be answered */ nobodyToAsk?: boolean; carried?: import('../policy/review-prefs').ReviewedEnvelope; /** UPLOAD1: the task permit's cells, for every card of the run */ permitted?: Readonly<Record<string, Readonly<Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }>>>> } | undefined
  /** R101 CARD11 (B): show the sites the model's first proposal names (that the plan does not list) to the person once; what they allow joins this task's plan. */
  offerPlanSites(runId: string, sites: string[], signal: AbortSignal): Promise<void>
  /** ASK2: the model named sites that a limit of the person's own stops: the runtime shows the one small "change this rule" card for it and says what the person answered. */
  offerRuleChange?(runId: string, sites: string[], signal: AbortSignal): Promise<'allowed' | 'kept' | 'open' | 'none'>
  /** E's add-account flow: lock a tab so the person can sign in; resolves on hand-back or Stop. */
  requestSignIn(i: { runId: string; workerId: string; tabId: TabId; signal: AbortSignal }): Promise<'handed_back' | 'cancelled'>
  /** The chat whose run opened a tab (panel tabs.list: an agent's own leftover tab is not offered as the page of a NEW chat). */
  tabOpenedByChat?(tabId: TabId): string | undefined
  /** Which run/worker holds a tab (panel tabs.list). */
  tabClaim(tabId: TabId): { runId: string; workerId: string; mode: import('../contracts').TabClaimMode; readOnly: boolean } | undefined
  /** The origin is in the run's task scope (user message, attached tabs, navigations). */
  inScope(runId: string, origin: string): boolean
  /** Re-attach a panel: replay chunks after `afterSeq` and keep streaming. */
  attach(chatId: string, afterSeq: number, onChunk: (e: ChunkEnvelope) => void): () => void
  listRuns(): Array<{ runId: string; chatId: string; state: import('../contracts').RunState; principal: Principal; title: string }>
  getRun(runId: string): { state: import('../contracts').RunState; epoch: number; posture: Posture } | undefined
  setPosture(runId: string, posture: Posture): boolean
  /** Delete a chat's runtime state and frames. */
  deleteChat(chatId: string): void
  /** R101 SEC-L1: the sites that stay on this computer whose pages this worker of the run had read (what it writes afterwards is content of them). [] = none. */
  contentLabelsOf?(runId: string, workerId: string): string[]
  /** R101 SEC-L1: a fork of a chat starts with the same history, so it holds the same content that stays on this computer (runtime/content-held.ts). */
  forkChatContent?(fromChatId: string, toChatId: string): void
  /** Register another stream's meta tool later (connector reload). */
  registerTool(tool: AciraTool, opts?: { replace?: boolean }): void
  unregisterTool(name: string): void
  /** Wait until all runs finished (tests, shutdown). */
  idle(): Promise<void>
  dispose(): Promise<void>
}

export type { UIMessage }
