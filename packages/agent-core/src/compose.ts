// SPDX-License-Identifier: AGPL-3.0-only
// THE composition root of agent-core (owned by the integrator). One call wires every stream:
//   A browser tools + evidence · B providers/agent loop · C policy engine, content guard, rules, propose_task_rules
//   D quarantine gate · E profiles/grants · G platform (MCP server, connectors, scheduler, memory, skills)
//   V vault tools + hooks · F store/host/notifier (injected by the Electron side) · R runtime (dispatcher, approvals, ...)
// and returns the IPC handler table the bridge routes `acira-agent:<name>` to. Electron-free: everything Electron-side
// (host, store, secrets, probe, vault fill, phone server, element picker, login item) arrives through `AciraCoreOptions`.

import { siteKeyOf } from './runtime/content-gate'
import { buildSystemPrompt, createAciraAgent, generateStructured, planAgent } from './agent'
import { AI_CHECK_SYSTEM, AI_CHECK_TIMEOUT_MS, aiCheckPlan, aiCheckPrompt, aiCheckProposals, aiCheckSchema, type AiCheck } from './policy/ai-check'
import type { AciraPromptContext } from './agent'
import {
  IPC_INVOKE,
  type AciraTool,
  type ApprovalAnswer,
  type BrowserHost,
  type IpcInvokeName,
  type ModelRole,
  type PageEvidence,
  type ProfileRef,
  type ProviderKind,
  type Receipt,
  type ResolvedProvider,
  type RunEvent,
  type SecretBox,
  type Store,
  type ToolContext,
} from './contracts'
import { defaultRunCostCapUsd } from './agent/budget'
import { cleanFiles, cleanSelection } from './runtime/attachments'
import { createCloud, createProfileClouds, runInProfile, type Cloud, type ProfileClouds } from './cloud'
import { createChatsIpc } from './core/chats-ipc'
import { RUN_OUTPUTS, UPLOADS } from './store/folders'
import type { AgentStore } from './store'
import { createActivityIpc } from './audit/activity-ipc'
import { createAuditIpc, isAuditLogExport } from './audit/audit-ipc'
import { createEnterprise, noManagedPolicy, type Enterprise, type ManagedPolicyService } from './enterprise'
import { sharedManaged } from './enterprise/managed-entry'
import { createSessionBacktest } from './audit/session-backtest'
import { createDraftFromWords, DRAFT_TIMEOUT_MS } from './audit/draft-from-words'
import { createRecordings } from './audit/recordings'
import { createProviderService, type ProviderService } from './core/providers-service'
import { fileCatalogCache } from './providers/catalog-cache'
import { createSettings, settingsIpc, type SettingsPort } from './core/settings'
import { createConnectorTrustRules, createPlatform, createRuntimePort, EventHub, NOT_HANDLED, type Platform } from './mcp'
import { SecretPrints, secretRefusal } from './memory/secret-prints'
import { bridgeLaunch, type ConnectPlan, type PathContext } from './mcp/config-writer'
import { KNOWN_CLASSES } from './policy/rules-service'
import { defaultDiscoveryPath } from './mcp/discovery'
import { createBroker } from './mcp/integrations/broker'
import { loadIntegrationsConfig } from './mcp/integrations/config'
import {
  createContentGuard,
  createPolicyEngine,
  amountMinorFor,
  extractAmount,
  type AmountFact,
  createProposeRuleChangeTool,
  createProposeTaskRulesTool,
  isRuleChangeCard,
  ENGINE_RAISE,
  createRulesIpc,
  createRulesPort,
  RulesService,
  type ContentGuardImpl,
  type PolicyService,
} from './policy'
import { SENSITIVE_PACKS, type SensitiveCategory } from './policy/sensitive-sites'
import { RuleError } from './policy/rules-service'
import { cleanReviewedSites, migrateReviewMarkers, REVIEWED_SITES_SETTING, type ReviewPrefs, SKIP_REVIEW_SETTING } from './policy/review-prefs'

/** S2: plain-object check for the rules.explain / rules.sensitive payloads. */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
import { createProfileService, type ProfileService } from './profiles'
import { createQuarantineGate, createQuarantineIpc, loadUserFactRules, modelSupportsVision, structuredCallerFrom, type QuarantineGateImpl } from './quarantine'
import { modelFamily } from './quarantine/investigate'
import { isLocalProvider, connectionIsCloud } from './providers/factory'
import { isLoopbackUrl } from './providers/stall-guard'
import type { ProviderResolver } from './providers/resolve'
import { createAgentRuntime } from './runtime'
import { createDeviceLinker, createGuardWiring, type GuardMode } from './guard'
import { createDecisionReports, createFileGrantKeeper, createFileRingSink, createReportSender, readReportMode, setGrantKeeper } from './guard/telemetry' // TELEM0; TELEM2; TELEM9 (H)
import type { ReportCallBody, SendResult } from './guard/telemetry'
import { clientHandout } from './guard/one-client'
import { explainSiteVia } from './guard/calls'
import { loadDefaultsGrid } from './guard/defaults-view' // SIMPLE1 (F1), FIX3
import { resetDeliveredGrid } from './guard/delivered-view' // RULES11
import { GUARD_CUT } from './guard/cut/flag'
import { cutKeysMissing, noServerTasks } from './guard/cut/no-server'
import type { GuardNet } from './guard/net'
import { APPROVAL_LIFETIME_CHOICES, APPROVAL_LIFETIME_SETTING, approvalLifetimeMs, DEFAULT_WAIT_EXPIRY_MS } from './runtime/approvals'
import { type NetworkEndpoint, providerEndpoints, summarizeLeaves } from './runtime/leaks-summary'
import type { ChunkEnvelope } from './runtime/chunk-buffer'
import type { AgentFactory, AgentRuntime, RuntimeDeps } from './runtime/types'
import type { LoginItemPort } from './scheduler/scheduler'
import { parseRrule } from './scheduler/rrule'
import type { ScheduleControlPort } from './runtime/run-manager'
import { pageShowsFilledValue, setFilledValuesProbe } from './tools/secrets'
import { configureBrowserDataAccess, configureSearch, createBrowserTools, createDocumentTools, detectHumanCheck, detectLoginWall, readFileTool, searchConfigFromSettings, setTextScrubber, testSearchProvider } from './tools'
import { hostInList, isSensitiveHost, normalizeExcludedSites } from './replay/sensitive-sites'
import { DEFAULT_EVENT_RETENTION_DAYS, EVENT_RETENTION_CHOICES, eventRetentionDays } from './replay/retention'
import { collectEvidence } from './cdp/evidence'
import { liveAmountFact } from './cdp/live-amount'
import { readAccountSignals } from './cdp/account-signals'
import { readFormSummary } from './cdp/form-summary'
import { clickSubmitsFilledForm } from './cdp/login-form'
import { readSelectedPayee } from './cdp/payee-read'
import { readActedObject } from './cdp/object-read'
import { classifyDetailed } from './policy/classify'
import { needsObject } from './runtime/material'
import { extractRecipients } from './quarantine/d-facts'
import { pageSessionsFor } from './cdp/page-sessions'
import { allowSecretEgress, forgetSecretEgress } from './quarantine/secret-destinations'
import { createVaultTools, forgetVaultRun, markCaptureWithheld } from './vault'
import { MAIL_CODES_SETTING, configureMailCodes, forgetMailCodeRun } from './vault/mail-code'
import { wireManagedVault } from './enterprise/vault-managed'
import { MAIL_LINKS_SETTING, configureMailLinks } from './vault/mail-link/state'
import { configureCardGuard } from './vault/card-guard-run'
import { VAULT_GRANT_DAYS_SETTING } from './vault/grants'

/** VAULT2: settings only the panel (the person) may write: the model, a connector or a page never can. */
const VAULT2_PANEL_ONLY: ReadonlySet<string> = new Set(['mailLinks', 'cardOneMerchant', 'vaultGrantDays', 'cardLimitPurchase', 'cardLimitDay', 'cardLimitCurrency'])
import { existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir as osTmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { createAcpService, locateBundledAdapters, parseAcpProviderId, type AcpService } from './acp'
import { settleTreeKills } from './acp/proc'
import { KILL_LEFTOVER_TPL, KILL_NOTICE_TPL } from './acp/kill-say'
import { PendingKills } from './acp/pending-kills'
import { agentHidden } from './ours-only'
import { createSubscriptionService } from './providers/subscriptions/service'
import { createUsageService, setUsageSink } from './usage/service'
import { createRefresherFor } from './usage/refreshers'
import { mayReportUsage } from './usage/may-report'
import { subscriptionTestOverrides } from './providers/subscriptions/test-overrides'

// --------------------------------------------------------------------------------------------------------------
// Options
// --------------------------------------------------------------------------------------------------------------

/** Shape of V's createVaultFill() result as the composition uses it (all members optional: fail closed when absent). */
/** R1-ACTSAFE: the vault tools the person's own hosted coding agent is offered (see GatewayDeps.hostedTools), plus request_security_code (the person types the CVC). Never the password generator or the file request. */
export const HOSTED_VAULT_TOOLS: ReadonlySet<string> = new Set(['list_saved_logins', 'list_saved_cards', 'fill_saved_login', 'fill_saved_totp', 'fill_saved_card', 'fill_mailed_code', 'open_mailed_link'])

/** R1-FEATURES: the two proposal tools the person's own hosted agent is offered (each only shows a Save card). */
export const HOSTED_PROPOSAL_TOOLS: readonly string[] = ['propose_memory', 'propose_schedule']

export interface VaultFillLike {
  ipc?(name: string, payload: unknown, ctx: { profileId: string }): Promise<unknown>
  meta?(profileId: string, opts?: { unlock?: boolean }): Promise<unknown>
  isCaptureWithheld?(tabId: string, current?: unknown): boolean
  /** Drops what a run was holding in the shell (a generated password nobody saved, a pending two-page sign-in step). */
  forgetRun?(runId: string): void
  dispose?(): void | Promise<void>
}

/** V's phone server (desktop/agent/phone-server.cjs). */
export interface PhoneServerLike {
  invoke?(name: string, payload: unknown): Promise<unknown> | unknown
  setControls?(controls: { approvals: { answer(a: { id: string; choice: string; via: 'phone'; deviceId?: string }): boolean | Promise<boolean>; pending?(): unknown[] }; stop: { run(runId: string): unknown; all(): unknown; /** ENTERPRISE (ENT2): the kill switch from the phone page: stops everything and pauses the agent; never resumes */ pause?(): unknown } }): void
  onRunEvent?(event: RunEvent): void
}

/** D's quarantine-probe.cjs service ({probe, setScan}) or a bare probe function. */
/** desktop/agent/tracker-matcher.cjs: `match` is synchronous and null when unsure (an unclassified request is counted like any other). */
export type TrackerMatcherLike = { match(r: { url: string; resourceType: string; pageUrl: string }): { kind?: string; host?: string } | null }

export type ProbeLike =
  | ((url: string, signal: AbortSignal) => Promise<unknown>)
  | { probe: (url: string, signal: AbortSignal) => Promise<unknown>; setScan?(fn: (raw: string) => unknown): void }

export interface IpcCtx {
  /** The bridge's sender classification: only the trusted panel may change authority (rules, grants, pairing). */
  via?: 'panel' | 'test' | 'overlay' | string
  senderIsPanel?: boolean
  sender?: unknown
  /** HI-2: the browser profile of the window whose panel is asking (set by the shell from the window, never from a payload); chats, replay and audit are limited to it. */
  profileId?: string
}

export type IpcHandler = (payload?: unknown, ctx?: IpcCtx) => Promise<unknown>
export type IpcName =
  | IpcInvokeName
  | 'takeover.start'
  | 'quarantine.allowOnce'
  | 'account.state'
  | 'account.refresh'
  | 'account.signIn'
  | 'account.cancelSignIn'
  | 'account.signOut'
  | 'account.upgrade'
  | 'account.portal'

export interface AciraCoreOptions {
  host: BrowserHost
  /** Where the app itself talks besides the model provider (Settings > What leaves this computer states them plainly). Absent => "unknown". */
  network?: { updateFeedHosts?: string[] }
  /** F's AgentStore (createStore) or any contracts.Store. */
  store: Store
  secrets: SecretBox
  /** Run events to the panel (IPC push). Fanned out to G's EventHub and the phone page by the core. */
  emit(event: RunEvent): void
  emitChunk(chunk: ChunkEnvelope): void
  /** Receives scrubbed errors only (registered secrets, provider keys and key-shaped strings are redacted first). */
  onError?(where: string, error: Error): void
  log?(level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, string | number | boolean>): void
  /**
   * R101 (D6/C9): what the person sees as "connected" changed (an AI plan sign-in finished, failed or was cancelled, or a plan was signed out).
   * The shell tells every surface (the panel's model chip, Settings, first-run setup) to read the one store again.
   */
  onConnectionsChanged?(change: { id: string; status: 'connected' | 'failed' | 'cancelled' | 'signed-out' }): void
  /** R101: opens an https page in the person's system browser (first-run setup signs in there: the browser's own pages are hidden while setup is open). */
  openExternal?(url: string): void | Promise<void>
  /** R101 N8: first-run setup signs in inside a compact Acira window over the setup card (`subscriptions.signIn {via:'window'}`); see SubscriptionServiceDeps.windows. Absent: the system browser. */
  signInWindow?: import('./providers/subscriptions/service').SubscriptionServiceDeps['windows']
  paths?: { userData?: string; mainUserData?: string; dir?: string; framesDir?: string; dbFile?: string; panelRoot?: string; agentDir?: string; safetyReport?: string }
  /** I4 (test seams for the hosted coding agent; never set by the app): a fake ACP agent to launch instead of the person's CLI, tighter budgets, a shorter card wait. */
  acp?: Pick<import('./acp/service').AcpServiceDeps, 'launchOverride' | 'budgets' | 'leaseWaitMs' | 'detect' | 'probeOnSelect'>

  env?: Record<string, string | undefined>
  now?: () => number
  // ---- Electron-side services (all optional) ----
  probe?: ProbeLike
  /** R20: the browser's own filter lists as a synchronous tracker classifier (desktop/agent/tracker-matcher.cjs). Held tracker requests of a quarantine trial are dropped, never released. */
  trackerMatcher?: TrackerMatcherLike
  vaultFill?: VaultFillLike | null
  /** Called once with the guard hooks; returns V's vault fill (F: deps.createVaultFill). Used when `vaultFill` is absent. */
  createVaultFill?(hooks: VaultHooks): VaultFillLike | null
  phoneServer?: PhoneServerLike | null
  loginItem?: LoginItemPort
  confirmConfigWrite?(plan: ConnectPlan): Promise<boolean>
  pathCtx?: PathContext
  /** P's Acira Cloud (accounts, plans, included AI). Absent => an inert offline cloud: BYO keys keep working, account.* says offline. */
  cloud?: Cloud
  /**
   * ACCT3: one Cloud PER BROWSER PROFILE (its own session, plan and included AI). `make(profileId)` builds a profile's Cloud (its own session store); `anonymous()` is the signed-out Cloud for code that runs for
   * no profile. Replaces `cloud` (which stays for tests and the older single-account composition): with it, every `account.*` channel, the SIGN_IN_FIRST gate and every task answer for the profile that asks.
   */
  cloudFor?: { make(profileId: string): Cloud; anonymous(): Cloud }
  /**
   * WIRE1: Acira's guard server (decisions, the task permit and receipt). From the desktop shell (desktop/agent/guard-wiring.cjs) ONLY when `guard.endpoint` is configured; absent = nothing is constructed,
   * nothing is ever sent, a task starts exactly as it always did. `session` replaces the cloud's own account facts (tests).
   */
  guard?: {
    net: GuardNet
    mode: () => GuardMode
    agentDir?: string | null
    session?: { signedIn(): boolean; sessionRef(): string | Promise<string>; credential?(): string | null | Promise<string | null> }
    platform?: 'win' | 'mac' | 'linux'
    appVersion?: string
    /** TELEM5: the build's default for the report switch and its block when the browser's usage statistics are off (guard/telemetry/reports.ts ReportPolicy) */
    reportPolicy?: import('./guard/telemetry').ReportPolicy
    noticeRetry?: { tries: number; everyMs: number }
  }
  /** Test seam: plan caps instead of the cloud's entitlements. */
  entitlementsOverride?: () => { maxParallelWorkers?: number } | undefined
  /** E: creates a browser profile for the add-account flow (profile-host.cjs createProfile). Absent => no add-account offer. */
  profileAdmin?: { createProfile(input: { name: string; email?: string }): Promise<{ profileId: string }> }
  /** C's element picker (desktop/agent/element-picker.cjs) bound to the window: `elements.pick`. */
  pickElement?(payload: unknown, ctx?: IpcCtx): Promise<unknown>
  /** Version string shown by the MCP server. */
  version?: string
  // ---- overrides (tests) ----
  agent?: AgentFactory
  models?: RuntimeDeps['models']
  /**
   * R101 CARD (Layer B): the AI's check of what else a task needs, merged into the plan card while it is open. Default: ON for the product (the model comes from the providers), OFF whenever a host injects its
   * own `models` or the mock model (a scripted model must not lose a scripted turn to it). A host or a test may pass its own function, or `false` to turn it off.
   */
  proposeExtras?: RuntimeDeps['proposeExtras'] | false
  /** R101 CARD (Layer B): how long the check may take (ms; default 6 s). */
  aiCheckTimeoutMs?: number
  settings?: RuntimeDeps['settings']
  /** ENTERPRISE control 2: the managed policy (desktop/agent/managed-policy.cjs shares ONE instance with the shell); none: nothing is managed. */
  managed?: ManagedPolicyService
  /** Provide extra tools (tests, experiments). */
  extraTools?: AciraTool[]
  /** Replace A's browser tools (tests with a fake host). */
  browserTools?: AciraTool[]
  /** Replace A's login-wall detection (tests with a fake host). */
  detectLoginWall?: RuntimeDeps['detectLoginWall']
  /** The picture bytes of a stored replay frame, decrypted (the shell encrypts frames at rest); used by the evidence file. */
  readFrame?: (runId: string, seq: number) => Uint8Array | undefined
  /** RP-2: the stored (still sealed) bytes of a frame, for the protected-frame paths (replay unlock, export after verification). */
  readStoredFrame?: (runId: string, seq: number) => Uint8Array | undefined
  /** RP-2: protected frames of sensitive sites (the shell makes it with its SecretBox and the vault's OS gate). Absent: such pages are not recorded. */
  protectedReplay?: import('./replay/protected').ProtectedReplay
  appVersion?: string
  /** Replace D's evidence collection / investigator (tests). */
  collectEvidence?: (facts: import('./contracts').ActionFacts, signal: AbortSignal) => Promise<PageEvidence>
  /** The page's text for the order total on approval cards (default: the tab's accessibility tree). Test seam. */
  pageText?: (tabId: string, ctx: import('./contracts').ToolContext) => Promise<string | undefined>
  /** FIX-4: the page's own account signals read right before a write (default: the live page over CDP). Test seam. */
  accountSignals?: (tabId: string, ctx: import('./contracts').ToolContext) => Promise<import('./cdp/account-signals').AccountSignals | undefined>
  /** R101 SEC2: what the browser can say about a document at read time (cookies / stored login for its registrable domain, HTTP authentication): the label of what the run reads. Absent = unknown = private. */
  siteFacts?: (i: { runId: string; tabId: string; profileId: string; url: string; before?: boolean; beforeOpen?: boolean }) => Promise<import('./policy/labels').SiteFacts | undefined>
  /** R101 SEC2: one anonymous HTTP step for the credential-less twin of a page (GET, no cookies, no storage, redirects reported not followed). Absent = no twin. */
  twinTransport?: import('./policy/twin').TwinTransport
  structured?: import('./quarantine').StructuredCaller
  /** Ports the MCP server may bind (tests). */
  mcpPorts?: number[]
  /** AC-15c: file that publishes the endpoint's current address to launchers (the Acira bridge). Absent: not written. */
  mcpDiscoveryFile?: string
  /** How a stdio client (Claude Desktop) launches the Acira bridge program. */
  mcpBridge?: import('./mcp/config-writer').BridgeLaunch
  /** How long an external agent's call is held waiting for an approval/lease before it returns a handle (default 50 s). */
  mcpHoldMs?: number
  /** G2: sign-in for web-address connectors (where the authorization page opens; optional hosted client metadata URL). Absent: connectors that need a sign-in cannot start one. */
  connectorOAuth?: import('./mcp/client').OAuthHostDeps
  /** I3: PUBLIC integration config (Google / Microsoft OAuth client ids; desktop/agent/integrations-config.json). Absent: those sign-ins say "not set up in this build". */
  integrationsConfig?: import('./mcp/integrations/config').IntegrationsFileConfig | null
  /** I3: the highlighted screenshot of an approval, as an image, for remote channels whose person opted in (shell: nativeImage). */
  renderApprovalImage?: (a: import('./contracts').ApprovalRequest) => Promise<{ bytes: Uint8Array; mime: string; name: string } | undefined>
  /** I3 test seams: the network and the chat transports of remote channels. */
  integrationsFetch?: (url: string, init?: RequestInit) => Promise<Response>
  integrationsTransport?: import('./mcp/integrations/channels/types').TransportFactory
}

export interface VaultHooks {
  /** `opts.tabId`: the vault typed this into that tab; it stays hidden from the model for as long as the tab lives (policy/filled-values.ts). */
  registerSecret(runId: string, value: string, opts?: import('./contracts').SecretOpts): void
  markWithheld(i: { runId: string; tabId: string; documentId?: string; url?: string }): void
  /** The vault typed a saved card into a frame of this origin: the sentinel lets that frame receive it (see quarantine/secret-destinations.ts). Optional: absent = no exemption. */
  allowSecretEgress?(runId: string, origin: string, opts?: { tabId?: string; values?: readonly string[] }): void
  siteScope(runId: string, origin: string): boolean
}

export interface AciraCore {
  runtime: AgentRuntime
  /** Every contracts IPC_INVOKE name (plus takeover.start / quarantine.allowOnce) -> handler. Throws "code: message". */
  ipc: Record<IpcName, IpcHandler>
  invoke(name: string, payload?: unknown, ctx?: IpcCtx): Promise<unknown>
  platform: Platform
  /** I4: the person's own coding-agent CLIs (Claude Code / Codex / Gemini) hosted over ACP as the engine of a task. */
  acp: AcpService
  policy: PolicyService
  guard: ContentGuardImpl
  quarantine: QuarantineGateImpl
  profiles: ProfileService
  providers: ProviderService
  settings: SettingsPort
  hub: EventHub
  /**
   * A browser profile was removed: every task of it stops, then its chats, recordings, memory, rules, schedules, files and connections are erased for good; other profiles are not touched. Resolves with the chats that
   * went (the shell tells the panels) and `left` (0: nothing is left). Rejects when the store refused. Both of the latter: the shell asks again at the next start.
   */
  eraseProfile(profileId: string): Promise<{ chats: string[]; left: number }>
  /** A browser profile is being removed: every task of it stops, the person's own coding agent's too. */
  stopProfile(profileId: string): void
  start(): Promise<void>
  dispose(): Promise<void>
}

// --------------------------------------------------------------------------------------------------------------
// helpers
// --------------------------------------------------------------------------------------------------------------

/**
 * Test-only plan override for the real-browser QA (never in a packaged app): ACIRA_TEST_ENTITLEMENTS=pro counts only when
 * ACIRA_BROWSER_TEST_DATA points inside a `.scratch` folder, the throwaway profile directory the QA harness creates.
 */
/** QA only: the address of a FAKE connector registry (ACIRA_MCP_REGISTRY_URL), honoured only with ACIRA_AGENT_TEST=1 and a throwaway profile inside a .scratch folder, like the test plan below. */
function testRegistryUrl(env: Record<string, string | undefined>): string | undefined {
  if (env.ACIRA_AGENT_TEST !== '1' || !env.ACIRA_MCP_REGISTRY_URL) return undefined
  const dir = (env.ACIRA_BROWSER_TEST_DATA ?? '').replace(/\\/g, '/')
  return dir.split('/').includes('.scratch') ? env.ACIRA_MCP_REGISTRY_URL : undefined
}

function testPlan(env: Record<string, string | undefined>): 'pro' | undefined {
  if (env.ACIRA_TEST_ENTITLEMENTS !== 'pro') return undefined
  const dir = (env.ACIRA_BROWSER_TEST_DATA ?? '').replace(/\\/g, '/')
  return dir.split('/').includes('.scratch') ? 'pro' : undefined
}

/** The plan's caps from P's cached snapshot (Free when signed out or offline). Never throws. */
function entitlementsOf(cloud: Cloud, env: Record<string, string | undefined> = {}): { maxParallelWorkers?: number } | undefined {
  if (testPlan(env) === 'pro') return { maxParallelWorkers: 3 }
  try {
    const e = cloud.account.snapshot().entitlements
    return { maxParallelWorkers: typeof e.maxParallelWorkers === 'number' ? e.maxParallelWorkers : 1 }
  } catch {
    return { maxParallelWorkers: 1 }
  }
}

function maxSchedulesOf(cloud: Cloud, env: Record<string, string | undefined> = {}): number {
  if (testPlan(env) === 'pro') return Number.POSITIVE_INFINITY
  try {
    const e = cloud.account.snapshot().entitlements as { schedules?: boolean; maxSchedules?: number }
    if (e.schedules === false) return 0
    return typeof e.maxSchedules === 'number' ? Math.max(0, e.maxSchedules) : Number.POSITIVE_INFINITY
  } catch {
    return 3
  }
}

/**
 * Text with Acira's own overlay and the person's own words taken out: the "working" pill (an AX `status` block with Take over / Stop) shows
 * the task title, and a task like "buy it under $15" must never be read back as the page's total.
 */
function withoutOwnText(text: string, userMessages: readonly string[]): string {
  const needles = userMessages.map((m) => m.replace(/\s+/g, ' ').trim().slice(0, 24).toLowerCase()).filter((n) => n.length >= 10)
  const out: string[] = []
  let skipBelow = -1
  for (const line of text.split(/\r?\n/)) {
    const indent = line.length - line.trimStart().length
    if (skipBelow >= 0) {
      if (indent > skipBelow) continue
      skipBelow = -1
    }
    if (/^\s*- status\b/.test(line) && /take over/i.test(line)) {
      skipBelow = indent
      continue
    }
    const low = line.replace(/\s+/g, ' ').toLowerCase()
    if (needles.some((n) => low.includes(n))) continue
    out.push(line)
  }
  return out.join('\n')
}

/** The text of the whole page as the agent reads it (the observer's last snapshot, or a fresh one). Read-only. */
async function pageAxText(ctx: ToolContext, tabId: string): Promise<string | undefined> {
  const page = await pageSessionsFor(ctx.host).get(tabId)
  return page.observer.lastText ?? (await page.observer.snapshot().catch(() => undefined))?.text
}

/** PAY1: the page's total, read NOW (cdp/live-amount.ts): the one reading the question shows, the cap compares and the re-check before the click compares again. */
async function liveAmountFactOf(ctx: ToolContext, facts: import('./contracts').ActionFacts, mine: readonly string[], scrub: (text: string) => string, readText?: string, injected?: (facts: import('./contracts').ActionFacts, signal: AbortSignal) => Promise<import('./contracts').PageEvidence>): Promise<AmountFact> {
  let evaluate: ((expression: string) => Promise<unknown>) | undefined
  if (facts.tabId) {
    try {
      const page = await pageSessionsFor(ctx.host).get(facts.tabId)
      evaluate = async (expression) => (await page.api.Runtime.evaluate({ expression, returnByValue: true })).result?.value
    } catch {
      evaluate = undefined
    }
  }
  const evidence = injected ? await injected(facts, ctx.signal ?? new AbortController().signal).catch(() => undefined) : undefined
  return liveAmountFact({ ...(evaluate ? { evaluate } : {}), facts, mine, pageOnly: (text) => withoutOwnText(text, mine), scrub, ...(readText ? { readText } : {}), ...(evidence ? { evidence } : {}) })
}

const MONEY_SYMBOL: Record<string, string> = { USD: '$', EUR: '\u20ac', GBP: '\u00a3', JPY: '\u00a5', INR: '\u20b9', KRW: '\u20a9', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', CNY: 'CN\u00a5' }

/** "$12.99", "\u00a5980", "12.99 CHF": minor units in the currency's own scale (JPY and KRW have none). */
function formatMoney(minor: number, currency: string): string {
  const zero = currency === 'JPY' || currency === 'KRW'
  const amount = zero ? String(minor) : (minor / 100).toFixed(2)
  const symbol = MONEY_SYMBOL[currency]
  return symbol ? `${symbol}${amount}` : `${amount}${currency && currency !== 'OTHER' ? ` ${currency}` : ''}`
}

function notAvailable(name: string, why = 'is not available in this build yet'): Error {
  const error = new Error(`not_implemented: ${name} ${why}`) as Error & { code: string }
  error.code = 'not_implemented'
  return error
}

/** R101 W-RULES B: a plan change from the Rules sheet, checked again at the edge: strings are short, decisions and kinds of action are known, lists are bounded. */
function cleanPlanChange(v: unknown): import('./contracts').PlanChange {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const sites = (x: unknown): string[] | undefined => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 200).slice(0, 12) : undefined)
  const out: import('./contracts').PlanChange = {}
  const removeSites = sites(o.removeSites)
  const addSites = sites(o.addSites)
  if (removeSites?.length) out.removeSites = removeSites
  if (addSites?.length) out.addSites = addSites
  if (o.dropAnySites === true) out.dropAnySites = true // LABEL1: a tightening (takes "Allow relevant sites for this chat" away)
  if (o.only === null) out.only = null
  else if (sites(o.only)?.length) out.only = sites(o.only) as string[]
  if (Array.isArray(o.rows)) {
    out.rows = o.rows
      .slice(0, 40)
      .map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>) : {}))
      .filter((r) => typeof r.actionClass === 'string' && (r.actionClass === '*' || KNOWN_CLASSES.has(r.actionClass)) && (r.decision === 'allow' || r.decision === 'ask' || r.decision === 'block'))
      .map((r) => ({ actionClass: r.actionClass as never, decision: r.decision as 'allow' | 'ask' | 'block', ...(typeof r.site === 'string' && r.site.length <= 200 ? { site: r.site } : {}) }))
  }
  return out
}

/** PAY5: a payment refusal crosses IPC as "CODE: plain words" like every account error, or the panel cannot tell "already subscribed" from "a page is already being opened". */
function withCode(e: unknown): never {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined
  if (typeof code === 'string' && /^[a-z_]{3,40}$/.test(code)) throw new Error(`${code.toUpperCase()}: ${(e as Error).message}`)
  throw e
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
}

/**
 * The bridge classifies the sender (webContents === the panel) and builds ctx. An explicit `senderIsPanel: false` is
 * authoritative: a context that says "not the panel" is never promoted by also carrying via:'panel'.
 */
const isPanel = (ctx: IpcCtx | undefined, env: Record<string, string | undefined>): boolean => {
  if (!ctx || ctx.senderIsPanel === false) return false
  return ctx.senderIsPanel === true || ctx.via === 'panel' || (ctx.via === 'test' && env.ACIRA_AGENT_TEST === '1')
}

const ACTIVE: ReadonlySet<string> = new Set(['planning', 'awaiting_rules', 'running', 'awaiting_approval', 'quarantined', 'user_control', 'stopping'])

// --------------------------------------------------------------------------------------------------------------
// createAciraCore
// --------------------------------------------------------------------------------------------------------------

export function createAciraCore(opts: AciraCoreOptions): AciraCore {
  const { host, store, secrets } = opts
  const env = opts.env ?? process.env
  const now = opts.now ?? Date.now

  // ---- settings, providers, guard (everything else depends on these) ----------------------------------------------
  const settings = createSettings(store)
  // TELEM0: the local decision reports (guard/telemetry): switched by the setting `decisionReports` ('off' | 'local' (default) | 'send' = local for now), written to <data dir>/decision-reports (the last 200); nothing is sent anywhere
  // TELEM2 (U2): the setting 'send' really sends: ONE signed `report_telemetry` call per task, after its end, through the guard connection (the account's own credential), and only when the task's permit carried a level. The reports wait in a small
  // outbox next to the ring (bounded, oldest dropped first, kept over a restart); a failure is the sender's own and never reaches a task; one retry at the next task end and one at start, no timer loop. Nothing is sent in 'off' / 'local'.
  const reportSender = createReportSender({
    dir: opts.paths?.dir ? joinPath(opts.paths.dir, 'decision-reports', 'outbox') : null,
    mode: () => readReportMode({ settings }, opts.guard?.reportPolicy),
    send: async (body: ReportCallBody): Promise<SendResult> => {
      const call = (guardWiring?.tasks as { appCall?: (c: 'report_telemetry', b: unknown) => Promise<{ ok: boolean; error?: string }> } | undefined)?.appCall
      if (!call) return 'later'
      const r = await call.call(guardWiring!.tasks, 'report_telemetry', body)
      return r.ok ? 'sent' : r.error === 'refused' || r.error === 'not_typed' ? 'refused' : 'later'
    },
    log: (l) => onError(l, undefined),
  })
  { const t = setTimeout(() => void reportSender.drain(), 20_000); (t as { unref?: () => void }).unref?.() } // once, a little after the start: what waited over the restart (a one-shot, never a loop)
  { const t = setTimeout(() => void decisionReports.sendCutOff().then(() => reportSender.drain()), 8_000); (t as { unref?: () => void }).unref?.() } // TELEM9 (H): once, after the run manager closed the tasks the last process left open: their reports are made and handed to the outbox
  // TELEM9 (H): the grant of a running task is kept in a small file beside the outbox; a task the app's hard end cut off is reported once at the next start (see guard/telemetry/grant-keeper.ts, reports.ts sendCutOff)
  const grantKeeper = opts.paths?.dir ? createFileGrantKeeper({ dir: joinPath(opts.paths.dir, 'decision-reports', 'grants') }) : null
  setGrantKeeper(grantKeeper)
  const decisionReports = createDecisionReports({ keeper: grantKeeper, policy: opts.guard?.reportPolicy, store: { events: (id: string) => store.events(id), settings, repo: (name: string) => store.repo(name) } as never, sink: opts.paths?.dir ? createFileRingSink({ dir: joinPath(opts.paths.dir, 'decision-reports') }) : null, sender: reportSender, env: () => ({ plan: cloud.account.snapshot().account.plan, ver: opts.guard?.appVersion, os: opts.guard?.platform ?? (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux') }) })
  // The shell passes its own Cloud (SecretBox-backed session, system-browser opener). Without one the cloud is inert/offline
  // (no config, no session): BYO keys and local models are unaffected and the plan is Free.
  const ownCloud = !opts.cloud && !opts.cloudFor
  const profileClouds: ProfileClouds | null = opts.cloudFor ? createProfileClouds({ make: opts.cloudFor.make, anonymous: opts.cloudFor.anonymous, profileOfRun: (runId) => rt?.profileOf?.(runId), onCreate: (profileId, made) => hookProfileCloud(profileId, made) }) : null
  const cloud: Cloud = profileClouds ? profileClouds.cloud : opts.cloud ?? createCloud({ env: {}, store: { load: () => null, save: () => undefined, clear: () => undefined }, openExternal: async () => undefined })
  // I1: "Use your subscription": sign in with an AI plan (ChatGPT, Claude, Copilot, Google, ...) instead of an API key. The credential stays
  // encrypted in main; a signed-in subscription is listed by the provider service as provider `sub-<id>`. OpenRouter's sign-in yields a key,
  // saved as an ordinary OpenRouter provider.
  const subscriptions = createSubscriptionService({
    store,
    secrets,
    settings,
    now,
    env,
    ...(opts.connectorOAuth?.openUrl ? { openUrl: (url: string) => opts.connectorOAuth!.openUrl(url) } : {}),
    // the sign-in page opens in a tab of the person's active profile; once signed in, only that tab is closed and their tab comes back
    ...(opts.openExternal ? { openExternal: (url: string) => opts.openExternal!(url) } : {}),
    ...(opts.signInWindow ? { windows: opts.signInWindow } : {}),
    // W-SIGNIN: the sign-in page is the PERSON's own tab (host.personTabs: ordinary, never an agent page, nothing attached or injected), next to the tab they are on (Settings, a chat, a site: `current`
    // answers whatever is in front, not only a page the agent may see), and focus comes back to that tab. A host without personTabs (a test double) keeps the agent-page tab calls.
    tabs: host.personTabs
      ? {
          open: async (url: string, o?: { afterTabId?: string; background?: boolean }) => host.personTabs!.open({ url, ...(o?.afterTabId ? { afterTabId: o.afterTabId } : {}) }),
          onClosed: (tabId: string, cb: () => void) => host.personTabs!.onClosed(tabId, cb),
          close: (tabId: string) => host.personTabs!.close(tabId),
          activate: (tabId: string) => host.personTabs!.select(tabId),
          active: async () => {
            const t = await host.personTabs!.current()
            return t ? { tabId: t } : undefined
          },
        }
      : {
          // R101 N8: next to the tab the person is on, in front; closing it by hand cancels the sign-in
          open: async (url: string, o?: { afterTabId?: string; background?: boolean }) => ({ tabId: (await host.openTab({ url, profileId: await host.activeProfileId(), background: o?.background ?? false, ...(o?.afterTabId ? { afterTabId: o.afterTabId } : {}) })).tabId }),
          onClosed: (tabId: string, cb: () => void) => host.onTabClosed((closed) => { if (closed === tabId) cb() }),
          close: (tabId: string) => host.closeTab(tabId),
          activate: (tabId: string) => host.activateTab(tabId),
          active: async () => {
            const t = await host.activeTab()
            return t ? { tabId: t.tabId } : undefined
          },
        },
    saveKeyProvider: (payload) => providers.ipc['providers.save'](payload),
    onError: (w, e) => onError(w, e),
    // QA only: local mock sign-in / API servers (inert unless ACIRA_AGENT_TEST=1 + an isolated .scratch profile + unpackaged)
    onChange: (change) => {
      try {
        opts.onConnectionsChanged?.(change)
      } catch {
        /* the shell's refresh must never break a sign-in */
      }
    },
    ...subscriptionTestOverrides(env),
  })
  // I6: the model catalogue (models.dev: context, vision, tools, price) is cached next to the agent's data so it works offline and refreshes in the background
  const providers = createProviderService({ store, secrets, settings, now, env, cloud: cloud as never, subscriptions: subscriptions.port, ...(opts.paths?.dir ? { catalogCache: fileCatalogCache(joinPath(opts.paths.dir, 'model-catalog.json')) } : {}), onError: (w, e) => onError(w, e) })
  // ENTERPRISE controls (src/enterprise): created after the runtime exists; the guard, the runtime and the event fan-out reach it through this holder
  let ent: Enterprise | undefined
  const guard = createContentGuard({ maskPage: (runId, text, origin) => ent?.maskPage(runId, text, origin) ?? text, maskText: (text) => ent?.maskText(text) ?? text, ...(opts.twinTransport ? { twinTransport: opts.twinTransport, twinResolveHost: async (h: string) => (opts.host.twinResolveHost ? await opts.host.twinResolveHost(h) : opts.host.resolveHost ? await opts.host.resolveHost(h) : null) } : {}) })
  // USAGE (23 Nov): what each connection reports about its plan / quota (headers and events of requests already made; one throttled official read on demand). Memory only; no model.
  const usage = createUsageService({
    refresher: createRefresherFor({
      credential: (id) => subscriptions.credential(id as never),
      endpoints: (id) => subscriptions.endpoints(id as never),
      provider: (key) => providers.resolveById(key),
    }),
  })
  setUsageSink(usage)

  /** One scrub for logs and errors: guard secrets, provider keys, key-shaped strings (B's redactText). */
  const scrubText = (text: string): string => providers.scrub(guard.scrub(text))
  // A's tools scrub registered secrets (vault values, API keys) from every page-derived text BEFORE matching or paging it, so a
  // grep / snapshot / diff / read can neither show a secret nor be used as a search oracle for it.
  setTextScrubber(host, scrubText)
  setFilledValuesProbe(host, () => guard.hasFilled?.() === true)
  // VAULT2: a tab that closes takes the values the vault typed into it with it (until then they stay hidden from the model, across tasks)
  try {
    host.onTabClosed((tabId: string) => guard.forgetTab?.(tabId))
  } catch {
    /* a host without tab events keeps the values until the app closes: more hidden, never less */
  }
  // A2: optional keyed web-search provider (settings searchProvider + searchApiKeyEnc, or env); without it `search` uses the keyless chain.
  configureSearch(() => searchConfigFromSettings(settings, secrets, env))
  // A2: Settings > Privacy "Let the agent search my history and bookmarks" (default ON): OFF hides history_search / bookmarks_search from the model.
  configureBrowserDataAccess(() => settings.get<boolean>('agentBrowserData', true) !== false)
  // Mail codes: Settings > Vault "Fill sign-in codes from my mail" (default OFF). OFF = fill_mailed_code is not offered and the shell refuses too.
  configureMailCodes(() => settings.get<boolean>(MAIL_CODES_SETTING, false) === true)
  // VAULT3 magic links: Settings > Vault "Open sign-in links from my mail" (default OFF, its own switch). OFF = open_mailed_link is not offered and the shell refuses too.
  configureMailLinks(() => settings.get<boolean>(MAIL_LINKS_SETTING, false) === true)
  // ENTERPRISE: what the organisation fixed reaches the vault's switches and the card guard. Only the STRICTER side counts: a managed OFF beats the person's ON (the settings row shows it locked),
  // a managed "on" is never used to switch a feature on for the person, and a managed card limit only ever lowers the person's own.
  wireManagedVault(() => ent?.managed)
  // VAULT3 card guard: the person's limits (Settings > Vault: per purchase, per day, one shop per task; all OFF by default) read live, and the ledger of what the vault filled a card for (kept in the store: "per day" survives a restart)
  {
    const cardUses = store.repo<import('./vault/card-guard-run').CardUse>('card_uses')
    configureCardGuard({
      settings: () => ({
        perPurchaseMinor: Number(settings.get<unknown>('cardLimitPurchase', 0)) || 0,
        perDayMinor: Number(settings.get<unknown>('cardLimitDay', 0)) || 0,
        currency: String(settings.get<unknown>('cardLimitCurrency', 'USD') ?? 'USD'),
        oneMerchant: settings.get<boolean>('cardOneMerchant', false) === true,
      }),
      ledger: { list: () => cardUses.list(), add: (u) => cardUses.put(u) },
    })
  }
  const settingsHandlers = settingsIpc(settings, {
    secrets,
    test: (cfg, signal) => testSearchProvider(cfg as Parameters<typeof testSearchProvider>[0], signal),
  })
  function onError(where: string, error: unknown): void {
    try {
      const message = error instanceof Error ? error.message : String(error)
      const safe = new Error(scrubText(message))
      if (error instanceof Error && 'code' in error) (safe as Error & { code?: unknown }).code = (error as Error & { code?: unknown }).code
      opts.onError?.(where, safe)
    } catch {
      /* the error sink must never break the core */
    }
  }

  // ---- C: rules, policy engine, rules port ------------------------------------------------------------------------
  const rulesService = new RulesService({ rules: store.repo('rules'), revisions: store.repo('rule_revisions') })
  // late-bound: policy posture and the run manager reference each other
  let rt!: AgentRuntime
  // S2: the relaxable sensitive-site packs the person turned off (only health / government can be; see policy/sensitive-sites.ts)
  const sensitiveRelaxed = (): ReadonlySet<SensitiveCategory> => {
    const raw = settings.get<unknown>('sensitivePacksRelaxed', [])
    return new Set((Array.isArray(raw) ? raw : []).filter((c): c is SensitiveCategory => typeof c === 'string' && SENSITIVE_PACKS.some((p) => p.id === c && p.relaxable)))
  }
  // S2 (CH-3): when the task card may be skipped. "Skip rule review when my saved rules already cover the task" is OFF by default; the
  // reviewed-sites list holds the sites the person said "Don't show this for <site> again" for (it replaces the old fake `read: Allow` rule).
  const reviewPrefs = (): ReviewPrefs => ({
    skipWhenCovered: settings.get<unknown>(SKIP_REVIEW_SETTING, false) === true,
    reviewedSites: cleanReviewedSites(settings.get<unknown>(REVIEWED_SITES_SETTING, [])),
  })
  const addReviewedSites = (sites: readonly string[]): void => {
    settings.set(REVIEWED_SITES_SETTING, cleanReviewedSites([...reviewPrefs().reviewedSites, ...sites]))
  }
  try {
    const moved = migrateReviewMarkers(rulesService.list(), reviewPrefs().reviewedSites)
    if (moved.removeIds.length) {
      settings.set(REVIEWED_SITES_SETTING, moved.reviewedSites)
      for (const id of moved.removeIds) rulesService.delete(id, 'system')
    }
  } catch (error) {
    onError('rules.migrateReviewMarkers', error)
  }
  // S2 (NG-6): how long a permission card / account-access request waits (QA only: ACIRA_WAIT_EXPIRY_MS with ACIRA_AGENT_TEST=1)
  const waitExpiryMs = env.ACIRA_AGENT_TEST === '1' && Number(env.ACIRA_WAIT_EXPIRY_MS) > 0 ? Number(env.ACIRA_WAIT_EXPIRY_MS) : DEFAULT_WAIT_EXPIRY_MS
  // RA-1 (e): a site the person keeps on this computer (site content 'Only on this computer'): its text in a web-search query is data leaving
  // (the SAME decision point as the content gate: ContentGate.stays(site) === 'never' is the person's 'Only on this computer' mark, SEC-L1; the sensitive list is read by the policy engine itself)
  const staysLocal = (origin: string): boolean => {
    const gate = (rt as unknown as { taskGuards?: { content: { stays(site: string): 'no' | 'ask' | 'never' } } } | undefined)?.taskGuards?.content
    return !!gate && gate.stays(siteKeyOf(origin)) === 'never'
  }
  const policy = createPolicyEngine({ rules: rulesService, guard, runPosture: (runId) => rt?.getRun(runId)?.posture ?? 'ask_first', now, sensitiveRelaxed, reviewPrefs, addReviewedSites, staysLocal })
  const rulesPort = createRulesPort(policy, { now, reviewPrefs, vaultGrantDays: () => settings.get<number>(VAULT_GRANT_DAYS_SETTING, 30) })

  // ---- event fan-out: panel + G's EventHub + phone ---------------------------------------------------------------
  const hub = new EventHub()
  const phone = opts.phoneServer ?? null
  const pushEvent = (event: RunEvent): void => {
    try {
      opts.emit(event)
    } catch (error) {
      onError('emit', error)
    }
    hub.publish(event)
    try {
      phone?.onRunEvent?.(event)
    } catch (error) {
      onError('phone.onRunEvent', error)
    }
    // replay: consent / lease cards open and close here; the run knows it waits on the person (the recorder pauses its loop)
    try {
      ;(rt as unknown as { observeEvent?(e: RunEvent): void } | undefined)?.observeEvent?.(event)
    } catch (error) {
      onError('runtime.observeEvent', error)
    }
    // ENTERPRISE: the circuit breakers count it and the audit export (when an administrator set a folder) writes it
    ent?.observe(event)
  }
  const emitRunEvent = (runId: string, payload: unknown): void => rt.emitRunEvent(runId, payload as never)

  // ---- E: profile service ----------------------------------------------------------------------------------------
  const profileSvc = createProfileService({
    host,
    grantRepo: store.repo('grants'),
    policy,
    guard,
    emit: (e) => {
      const { runId, ...payload } = e as { runId: string } & Record<string, unknown>
      emitRunEvent(runId, payload)
    },
    now,
    userMessages: (runId) => rt?.runContext(runId)?.userMessages ?? [],
    isSuspicious: (runId) => rt?.runContext(runId)?.suspicious ?? false,
    scheduleOf: (runId) => rt?.runContext(runId)?.scheduleId,
    // NEW-D: standing (saved) account grants are only usable by runs the person started themselves; a delegated MCP task or a scheduled run is not one
    principalOf: (runId) => rt?.listRuns().find((r) => r.runId === runId)?.principal,
    purgeAccountFrames: ({ profileId, runId }) => (rt as unknown as { recorder?: { deleteProfileFrames(p: string, f?: { runId?: string }): number } } | undefined)?.recorder?.deleteProfileFrames(profileId, runId ? { runId } : {}) ?? 0,
    // the add-account flow: a model-named email the user also wrote may create a profile (trusted card), then the person signs in
    ...(opts.profileAdmin ? { profileAdmin: opts.profileAdmin } : {}),
    requestSignIn: (i) => rt.requestSignIn(i),
    // S2 (NG-6): an account-access request nobody answered stops the task like an unanswered permission card
    requestTimeoutMs: waitExpiryMs,
    onRequestExpired: (runId, waitedMs) => void rt?.expireWait(runId, 'grant', waitedMs),
  })
  const sweepTimer = setInterval(() => {
    try {
      profileSvc.grants.sweepExpired(now())
    } catch (error) {
      onError('grants.sweep', error)
    }
  }, 30_000)
  ;(sweepTimer as { unref?: () => void }).unref?.()

  // ---- V: vault hooks + fill ---------------------------------------------------------------------------------------
  const vaultHooks: VaultHooks = {
    registerSecret: (runId, value, opts) => guard.registerSecret(runId, value, opts),
    markWithheld: ({ runId, tabId, documentId, url }) => markCaptureWithheld(tabId, { ...(documentId ? { documentId } : {}), ...(url ? { url } : {}), runId } as never),
    allowSecretEgress: (runId, origin, opts) => allowSecretEgress(runId, origin, opts),
    siteScope: (runId, origin) => rt?.inScope(runId, origin) ?? false,
  }
  let vault: VaultFillLike | null = opts.vaultFill ?? null
  if (!vault && opts.createVaultFill) {
    try {
      vault = opts.createVaultFill(vaultHooks)
    } catch (error) {
      onError('vault.create', error)
    }
  }

  // ---- D: quarantine gate -----------------------------------------------------------------------------------------
  const profileNames = new Map<string, { name: string; color?: string; email?: string }>()
  const refreshProfiles = async (): Promise<void> => {
    try {
      for (const p of await host.listProfiles()) profileNames.set(p.profileId, { name: p.name, ...(p.color ? { color: p.color } : {}), ...(p.email ? { email: p.email } : {}) })
    } catch (error) {
      onError('profiles.refresh', error)
    }
  }
  void refreshProfiles()
  const probeFn = typeof opts.probe === 'function' ? opts.probe : opts.probe?.probe
  if (opts.probe && typeof opts.probe === 'object' && typeof opts.probe.setScan === 'function') opts.probe.setScan((raw: string) => guard.scan(raw))
  const investigatorResolver = (role: ModelRole) => {
    const p = providers.lookup(role)
    if (p && settings.get<boolean>('localOnly', false) === true && !isLocalProvider(p.kind) && !env.ACIRA_AGENT_MOCK_MODEL) return undefined
    return p
  }
  // S3 / SC-13: the adversarial reviewer runs on a SECOND model when the person configured one (setting `investigatorAdversarial`
  // {providerId, model?}, else the second provider of their investigator fallback chain). Never invented: with none, both use the same model and
  // the engine treats their agreement as one vote (extra confidence), see quarantine/engine.ts `correlated`.
  const secondInvestigator = (): ResolvedProvider | undefined => {
    try {
      const chosen = settings.get<{ providerId?: string; model?: string } | null>('investigatorAdversarial', null)
      let id = chosen?.providerId
      if (!id) {
        const chain = settings.get<{ investigator?: unknown } | null>('modelChain', null)?.investigator
        if (Array.isArray(chain) && chain.length >= 2 && typeof chain[1] === 'string') id = chain[1]
      }
      if (!id && chosen === null) {
        // SEC-REAL-1 r4 (SC-13a): with nothing chosen, the second check runs on another CONNECTED provider of a different model family
        // (a local model counts), never a catalogue guess: a provider that is not reachable is found out by the canary and not trusted.
        const first = investigatorResolver('investigator')
        const fam = (m: string | undefined) => modelFamily(m)
        const other = providers.list().find((row) => row.id !== first?.id && (row.hasKey || row.local) && fam(row.model) !== '' && fam(row.model) !== fam(first?.model))
        if (other) id = other.id
      }
      if (!id) return undefined
      const p = providers.lookup('actor', id)
      if (!p || p.id !== id) return undefined
      const out = chosen?.model ? { ...p, model: chosen.model } : p
      if (settings.get<boolean>('localOnly', false) === true && !isLocalProvider(out.kind) && !env.ACIRA_AGENT_MOCK_MODEL) return undefined
      return out
    } catch {
      return undefined
    }
  }
  const adversarialResolver: ProviderResolver = (role) => (role === 'investigator' ? (secondInvestigator() ?? investigatorResolver(role)) : investigatorResolver(role))
  // R101 W-GAPS-B (gap 4.1, runtime/content-gate.ts): does this provider run on THIS computer? Ollama / LM Studio, any OpenAI-compatible server on a loopback address, and the scripted mock
  // model of a test (a test double that sends nothing anywhere). ACIRA_CONTENT_GATE_MOCK=cloud makes the real-app proof treat the scripted model as a model in the cloud on purpose.
  const providerRunsHere = (p: { kind: string; baseUrl?: string }): boolean =>
    env.ACIRA_CONTENT_GATE_MOCK === 'cloud' ? isLocalProvider(p.kind as never) : isLocalProvider(p.kind as never) || isLoopbackUrl(p.baseUrl) || !!env.ACIRA_AGENT_MOCK_MODEL
  const investigatorProvider = (label: 'analyst' | 'adversarial'): ResolvedProvider | undefined =>
    label === 'adversarial' ? (secondInvestigator() ?? investigatorResolver('investigator')) : investigatorResolver('investigator')
  // ---- WIRE1 / WIRE2: Acira's guard (decisions + task lifecycle): only with a configured endpoint ------------------------------
  // Built BEFORE the quarantine gate: the dispatcher AND the gate hold the SAME client (the mode client), so in shadow / enforce every decision of a task (the case, the triggers, the doubts, the egress ...)
  // takes the same path to the server, and a dead server gives each wrapper's fail-closed value (the case: the locked ask).
  // WIRE4 (part 3): the install is linked to the signed-in account at sign-in and quietly before a task (the accounts backend `devices` route); the account's own access token authorises it
  const guardCredential = async (): Promise<string | null> => (opts.guard?.session?.credential ? opts.guard.session.credential() : (await cloud.session?.getAccessToken().catch(() => null)) ?? null)
  // ACCT3: one linker per browser profile (each profile's account is linked to this install on its own; the install identity is the same). The linker asked is the profile's that asks.
  const linkerOf = new Map<string, ReturnType<typeof createDeviceLinker>>()
  const makeLinker = (profileId: string | undefined): ReturnType<typeof createDeviceLinker> => createDeviceLinker({
    functionsUrl: cloud.config!.functionsUrl,
    credential: guardCredential, // ambient: the call runs inside the asking profile's scope (ACCT3), so this is that profile's token
    identity: () => opts.guard!.net.identity(),
    accountRef: async () => (opts.guard?.session ? opts.guard.session.sessionRef() : (await (profileClouds ? profileClouds.forProfile(profileId) : cloud).session?.current())?.userId ?? ''),
    log: (what, error) => onError(what, error ?? guardNote(what)), // FLOW1: a plain event (`guard.reregistered`) is not an error: it carries its own words, never "undefined"
  })
  const deviceLink = opts.guard && cloud.config
    ? (profileClouds
      ? { ensure: () => { const p = profileClouds.profileNow() ?? ''; let l = linkerOf.get(p); if (!l) { l = makeLinker(p || undefined); linkerOf.set(p, l) } return l.ensure() } }
      : makeLinker(undefined))
    : undefined
  // at sign-in (the session now exists) the computer is linked to the account, without waiting for the first task; a failure is retried quietly at the next task start
  // INS7 (M2): signing out, a session the server ended, and deleting the account run the Stop-everything path FIRST (every task and worker, schedules in flight, hosted coding agents, external agents' open calls),
  // then the session goes. Nothing keeps driving tabs charged to an account that is no longer signed in.
  // ACCT3: signing out of ONE profile stops that profile's tasks only (the others keep running under their own accounts); with a single account (tests, the older composition) it is every task, as before.
  const acpChatProfile = new Map<string, string>()
  const stopForProfile = (profileId: string | undefined, reason = 'signed_out'): void => {
    if (!profileId) { try { rt.stopAll(reason) } catch { /* nothing running */ } try { acp.host.stopAll() } catch { /* none hosted */ } return }
    try { rt.stopProfile?.(profileId, reason) } catch { /* nothing running */ }
    try { for (const [chatId, prof] of acpChatProfile) if (prof === profileId) { const run = acp.host.activeForChat(chatId); if (run) acp.host.stop(run) } } catch { /* none hosted */ }
  }
  const hookProfileCloud = (profileId: string | undefined, made: Cloud): void => {
    made.onEnding?.(() => stopForProfile(profileId))
    // 24 Dec 2026 (the team, before the public Beta 15: "AI and an account only if you want them"): the computer is no longer linked to the account at sign-in (that made an install key and sent its id and key hash
    // to the accounts project for somebody who may never use the agent). It is linked at the first task START instead (guard/task-lifecycle.ts begin, WIRE4: every start ensures it, once per account).
  }
  if (!profileClouds) hookProfileCloud(undefined, cloud)
  // ACCT3: a session handle that resolves the asking profile's session at every call (nothing captures one profile's session for good)
  const profileSession = new Proxy({} as NonNullable<Cloud['session']>, {
    get: (_t, key) => { const s = cloud.session as unknown as Record<PropertyKey, unknown> | null; const v = s?.[key]; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(s) : v },
  })
  opts.guard?.net.setLog?.((line) => onError(line, guardNote(line))) // CONN3: the connections' failure lines (phase + cause codes) reach the app's log (agent.log), not only the console
  const guardWiring = opts.guard
    ? createGuardWiring(
        { net: opts.guard.net, mode: GUARD_CUT ? () => 'enforce' : opts.guard.mode, agentDir: opts.guard.agentDir ?? null }, // GUARD CUT: enforce is the only mode of a cut bundle
        {
          ...(deviceLink ? { deviceLink } : {}),
          account: {
            signedIn: () => (opts.guard?.session ? opts.guard.session.signedIn() : cloud.account.snapshot().account.signedIn === true),
            sessionRef: () => (opts.guard?.session ? opts.guard.session.sessionRef() : cloud.account.snapshot().account.userId ?? ''),
            refresh: () => cloud.account.refresh({ force: true }),
            ...(profileClouds ? { profileNow: () => profileClouds.profileNow(), inProfile: <T,>(profileId: string, fn: () => T): T => runInProfile(profileId, fn) } : {}), // ACCT3: every task answers for its own profile's account
            // WIRE2: the account's access token (never the claimed id): the connection sends it as `Authorization: Bearer` and the server takes the account ONLY from the verified token
            credential: guardCredential,
          },
          emit: (runId, event) => emitRunEvent(runId, event),
          runExists: (runId) => rt?.getRun(runId) !== undefined,
          reuseScopeOf: (runId) => (rt as unknown as { reuseScopeOf?(id: string | undefined): string | undefined } | undefined)?.reuseScopeOf?.(runId), // PERF1 item 2: the task's site set and clearance
          stopRun: (runId, reason) => void rt.stop(runId, reason),
          statsOff: () => readReportMode({ settings }, opts.guard?.reportPolicy) !== 'send', // TELEM6: the person's choice, said at every task's start
          onSecondStep: (profileId) => { void (profileClouds && profileId ? profileClouds.forProfile(profileId) : cloud).signOut().catch(() => undefined) }, // INS8 (I-M2): Stop everything (onEnding), then the sign-in step
          awayOffer: (runId, count, back) => (rt as unknown as { guardAwayOffer?(id: string, n: number, back?: Promise<void>): Promise<{ choice: 'pause' | 'continue' | 'stopped'; signal?: AbortSignal }> }).guardAwayOffer?.(runId, count, back) ?? Promise.resolve({ choice: 'continue' as const }), // AWAY1; LIMIT1 (b): `back` closes the offer when the link is back
          onBack: () => { void (rt as unknown as { withdrawAwayQuestions?(): number } | undefined)?.withdrawAwayQuestions?.() }, // AWAY2: the safety server is back: a question open only because it was away is withdrawn and its step is decided again
          stopSignalOf: (runId) => (rt as unknown as { stopSignalOf?(id: string): AbortSignal } | undefined)?.stopSignalOf?.(runId), // AWAY2: Stop / the task's end ends a step's wait for the reconnect at once
          soleTask: () => { const live = rt?.listRuns().filter((r) => !['stopping', 'stopped', 'done', 'error', 'interrupted'].includes(r.state)) ?? []; return live.length === 1 ? live[0]!.runId : undefined }, // AWAY1: a step record carries no task id: the one pause offer after five questions while the server is away (FIX3: the runtime enters each run's task context, so this is only the last resort)
          liveTasks: () => rt?.listRuns().filter((r) => !['stopping', 'stopped', 'done', 'error', 'interrupted'].includes(r.state)).map((r) => r.runId) ?? [], // FIX3 (R3-07): a sign of an attack that cannot be placed in one task stops every live task
          platform: opts.guard.platform ?? (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux'),
          appVersion: opts.guard.appVersion ?? '0',
          now,
          stepsOf: (runId) => (rt as unknown as { guardStepsOfStored?(id: string): number | undefined } | undefined)?.guardStepsOfStored?.(runId), // ORPHAN1: what an earlier run of the app did, for the end of a task it left open at the server
          log: (what, error) => onError(what, error ?? guardNote(what)), // FLOW1: a plain event (`guard.reregistered`) is not an error: it carries its own words, never "undefined"
          ...(opts.guard.noticeRetry ? { noticeRetry: opts.guard.noticeRetry } : {}),
        },
      )
    : null
  // FIX5 (item 4, 1f): ONE decision client for the gate, the runtime and the site explanation (guard/one-client.ts); asserted once the runtime exists
  const decisionHandout = guardWiring ? clientHandout(guardWiring.decisions) : null

  const quarantine = createQuarantineGate({
    guard,
    ...(decisionHandout ? { decisions: decisionHandout.for('gate') } : {}),
    structured: opts.structured ?? structuredCallerFrom({ resolver: investigatorResolver, resolverFor: (label) => (label === 'adversarial' ? adversarialResolver : undefined), secrets: () => providers.allKeys() }),
    // The canary runs only against the product's own provider path: tests / QA that inject a scripted structured caller or the mock model keep their scripts.
    config: { canary: !opts.structured && !env.ACIRA_AGENT_MOCK_MODEL, ...(Number.isFinite(Number(settings.get<unknown>('quarantineMaxConcurrency', null))) && Number(settings.get<unknown>('quarantineMaxConcurrency', null)) >= 2 ? { maxConcurrency: Math.min(16, Math.floor(Number(settings.get<unknown>('quarantineMaxConcurrency', null)))) } : {}) },
    seenUrls: (runId) => (rt as unknown as { seenUrls?(id: string): string[] }).seenUrls?.(runId) ?? [],
    shownAfterInput: (runId, facts) => (rt as unknown as { shownAfterInput?(id: string, f: import('./contracts').ActionFacts): boolean }).shownAfterInput?.(runId, facts) ?? false, // RISK1
    healthFingerprint: () => (['analyst', 'adversarial'] as const).map((l) => { const p = investigatorProvider(l); return p ? `${p.kind}/${p.model}/${p.id}` : '-' }).join('|'),
    visionFor: (label) => modelSupportsVision(investigatorProvider(label)),
    // R101 W-GAPS-B (gap 4.1): a page that stays on this computer is not handed to investigators that are not on it (runtime/content-gate.ts); the mock model of a test sends nothing anywhere
    contentStaysLocal: (facts, runId) => {
      const guards = (rt as unknown as { taskGuards?: { content: { contentBlocked(f: unknown, investigatorsLocal: boolean): boolean } } } | undefined)?.taskGuards
      if (!guards) return false
      const local = (['analyst', 'adversarial'] as const).map((l) => investigatorProvider(l)).every((p) => !!p && providerRunsHere(p))
      if (guards.content.contentBlocked(facts, local)) return true
      // R101 SEC-L1: the action's own text (typed text, fields, connector arguments, a destination address) is written by a model that may have read a site that stays on this
      // computer: a task that holds such pages does not hand it to investigators that are not on this computer
      const carries = !!facts.text || (facts.fields?.length ?? 0) > 0 || !!facts.connector?.args || !!facts.destinationUrl
      return !local && carries && !!runId && (rt as unknown as { holdsContentLocal?(id: string): boolean } | undefined)?.holdsContentLocal?.(runId) === true
    },
    // Q2: every investigator that will be asked runs on this computer: one call at a time, with the longer local time limit
    localModel: () => {
      const ps = (['analyst', 'adversarial'] as const).map((l) => investigatorProvider(l))
      return ps.length > 0 && ps.every((p) => !!p && isLocalProvider(p.kind))
    },
    // The pre-action screenshot goes to an investigator whose model can read images. Password / card / one-time-code fields are masked by the
    // host, and a capture withheld after a vault fill is never taken.
    captureFrame: async (facts) => {
      if (!facts.tabId) return undefined
      if (!(modelSupportsVision(investigatorProvider('analyst')) || modelSupportsVision(investigatorProvider('adversarial')))) return undefined
      try {
        if (vault?.isCaptureWithheld?.(facts.tabId)) return undefined
        return await host.captureTab(facts.tabId, { quality: 55, mask: true })
      } catch {
        return undefined
      }
    },
    collectEvidence: opts.collectEvidence ?? (async (facts, signal): Promise<PageEvidence> => {
      const ctx: ToolContext = {
        host,
        runId: 'quarantine',
        workerId: 'quarantine',
        signal,
        canUseTab: () => true,
        claimTab: () => {
          throw new Error('The safety check cannot claim tabs')
        },
      }
      return collectEvidence(ctx, facts)
    }),
    ...(probeFn ? { probe: probeFn as never } : {}),
    ...(opts.trackerMatcher ? { trackerOf: (r: { url: string; resourceType: string; pageUrl: string }) => opts.trackerMatcher!.match(r) } : {}),
    userRules: (scope) => loadUserFactRules(store, scope),
    store,
    emit: (e) => {
      const { runId, ...payload } = e as { runId: string } & Record<string, unknown>
      emitRunEvent(runId, payload)
    },
    profileRef: (profileId, homeProfileId): ProfileRef => {
      const known = profileNames.get(profileId)
      const home = profileId === homeProfileId
      return { profileId, label: home ? 'A' : 'B', name: known?.name ?? 'Profile', ...(known?.color ? { color: known.color } : {}), home }
    },
    currentDigest: (c) => rt?.currentDigest(c),
    now,
  })
  // S3 / SC-13b: the investigators' health check (canary.ts: made-up known-bad cases put to the person's own AI) runs at the FIRST TASK of the session, beside it
  // (runtime onTaskBegin, below), never at start-up: 25 Dec 2026 (the team, before the public Beta 15) it ran 8 s after every core start, 8 to 16 calls on the
  // person's AI and bill at every window start, chat opened or not. The case itself still waits for it (investigate.ts awaitHealth, as before), and a case whose wait runs out
  // before this AI's first verdict does not use the investigators at all (HC-1, investigate.ts run); a changed provider /
  // model is caught lazily: the canary's fingerprint differs on the next task or case, so it runs again before that case's investigators.
  const checkInvestigatorsOnFirstUse = (): void => {
    if (opts.structured || env.ACIRA_AGENT_MOCK_MODEL) return
    try {
      if (investigatorProvider('analyst')) quarantine.checkOnFirstUse()
    } catch {
      // the core is being disposed (store closed): nothing to check
    }
  }
  const quarantineIpc = createQuarantineIpc(quarantine, store, decisionHandout ? { decisions: decisionHandout.for('rule-preview') } : {}) // CUT6: the server's rule preview in a cut build

  // ---- tools -----------------------------------------------------------------------------------------------------
  const proposeTool = createProposeTaskRulesTool({
    service: policy,
    runContext: (runId) => {
      const c = rt?.runContext(runId)
      // S2 (NG-9): `carried` = the rules reviewed earlier in this chat that this follow-up turn still carries
      return c ? { posture: c.posture, userMessage: c.userMessage, profiles: c.profiles, homeProfileId: c.homeProfileId, ...(c.carried ? { carried: c.carried } : {}), ...(c.readingOnly ? { readingOnly: true } : {}), ...(c.nobodyToAsk ? { nobodyToAsk: true } : {}),...(c.permitted ? { permitted: c.permitted } : {}) } : undefined
    },
    emitCard: (card, meta) => emitRunEvent(meta.runId, { type: 'card', card }),
    setAwaitingRules: (runId, waiting) => rt?.setAwaitingRules(runId, waiting),
    markCardApplied: (runId) => rt?.markCardApplied(runId),
    offerSites: (runId, sites, signal) => rt?.offerPlanSites(runId, sites, signal) ?? Promise.resolve(),
    offerRuleChange: (runId, sites, signal) => rt?.offerRuleChange?.(runId, sites, signal) ?? Promise.resolve('none' as const), // ASK2
    // item 6: the model's short plan, and what the person answered on the card besides the rules (their edited plan, "first 3 first")
    setPlan: (runId, plan) => rt?.setPlan(runId, plan),
    takeAnswer: (runId) => rt?.takeCardAnswer(runId) ?? {},
    // S2 (NG-6): an unanswered card stops the task after 30 min (frees the slot; the chat offers "Ask again")
    waitExpiryMs: () => waitExpiryMs,
    onWaitExpired: (runId, waitedMs) => void rt?.expireWait(runId, 'rules', waitedMs),
  })
  const ruleChangeTool = createProposeRuleChangeTool({
    service: policy,
    runContext: (runId) => {
      const c = rt?.runContext(runId)
      return c ? { posture: c.posture, userMessage: c.userMessage, profiles: c.profiles, homeProfileId: c.homeProfileId, activeSites: c.activeSites } : undefined
    },
    emitCard: (card, meta) => emitRunEvent(meta.runId, { type: 'card', card }),
  })
  // D2: files (create_file, file_spec_help) and read_file. Registered only usable when the host has a DocumentHost (the shell's documents.cjs); the run
  // manager further offers them to the model only on file intent (the person asked for a document / sheet / deck / PDF / export, or attached a file):
  // their schemas are tokens on every step, so a run with no file intent never sees them.
  const documentTools: AciraTool[] = [...createDocumentTools(), readFileTool].map((t) => ({ ...t, enabled: () => !!host.documents }))
  const tools: AciraTool[] = [...profileSvc.observeTools(opts.browserTools ?? createBrowserTools()), ...(vault ? createVaultTools() : []), ...profileSvc.tools, proposeTool, ruleChangeTool, ...documentTools, ...(opts.extraTools ?? [])]

  // ---- R: the runtime ----------------------------------------------------------------------------------------------
  let platform!: Platform
  rt = createAgentRuntime({
    host,
    store,
    secrets,
    onTaskBegin: () => checkInvestigatorsOnFirstUse(), // S3 / SC-13b: the investigators' health check starts beside the session's first task, not at start-up
    // GUARD CUT: a cut bundle with no server, or with no pinned key to check the server's answers with, starts no task (typed `no_server`)
    ...(GUARD_CUT && (!guardWiring || cutKeysMissing(opts.guard ? () => opts.guard!.net.keyChain.roots() : undefined)) ? { ...(decisionHandout ? { decisions: decisionHandout.for('runtime') } : {}), guardTasks: noServerTasks() } : guardWiring && decisionHandout ? { decisions: decisionHandout.for('runtime'), guardTasks: guardWiring.tasks } : {}),
    // ENTERPRISE controls 2 and 3: the kill switch holds the agent paused (nothing starts) and the organisation's highest mode clamps every run
    enterprise: { paused: () => ent?.runtime.paused() ?? false, atStart: () => ent?.runtime.atStart(), learning: () => (ent?.managed.snapshot().failClosed ? { allowed: false } : ent?.managed.snapshot().policy?.learning),siteAllowed: (o) => { const m = ent?.managed; return !m || (!m.snapshot().failClosed && !m.siteBlocked(o) && !m.siteOffAllowList(o)) }, capped: () => { const l = ent?.managed.limits(); return l?.actionsPerTask !== undefined || l?.runMinutes !== undefined }, clampPosture: (p) => ent?.runtime.clampPosture(p) ?? p, connectionAllowed: (c) => ent?.managed.connectionAllowed(c) ?? true, unmask: (v) => ent?.unmaskDeep(v) ?? v, placeholders: { unknown: (t) => ent?.masker.unknownIn(t) ?? [], reveal: (t) => ent?.masker.reveal(t) ?? { text: t, values: [] } } },
    // plan caps only (parallel helpers). Security features are never gated by a plan.
    strictProfile: profileClouds !== null,
    entitlements: (profileId) => (profileClouds && profileId ? runInProfile(profileId, () => entitlementsOf(cloud, env)) : entitlementsOf(cloud, env)), // ACCT3: a run's plan caps are its own profile's
    // the order total on purchase / subscribe / transfer cards, whether or not an amount-cap rule exists
    // R101 CARD (Layer B): the AI's check of what else a task needs, from the person's own typed task and the names of its sites only (never page text). A model Acira cannot call, or a failure: no check.
    ...(opts.proposeExtras !== false && (opts.proposeExtras || (!opts.models && !env.ACIRA_AGENT_MOCK_MODEL))
      ? {
          proposeExtras:
            opts.proposeExtras ||
            (async ({ task, sites, signal }: { task: string; sites: string[]; signal: AbortSignal }) => {
              const resolved = await providers.models('actor')
              if (!resolved.ok) return undefined
              const r = await generateStructured({ schema: aiCheckSchema, system: AI_CHECK_SYSTEM, prompt: aiCheckPrompt(task, sites), signal, timeoutMs: AI_CHECK_TIMEOUT_MS, maxRetries: 0, model: resolved.model, role: 'actor', secrets: providers.allKeys() } as never)
              return r.ok ? { proposals: aiCheckProposals(r.value as AiCheck), plan: aiCheckPlan(r.value as AiCheck), ...((r as { modelLabel?: string }).modelLabel ? { model: (r as { modelLabel?: string }).modelLabel as string } : {}) } : undefined
            }),
        }
      : {}),
    ...(opts.aiCheckTimeoutMs !== undefined ? { aiCheckTimeoutMs: opts.aiCheckTimeoutMs } : {}),
    connectedApps: () => platform?.connectors?.connectedApps() ?? [],
    autoRulesCard: async ({ runId, workerId, origin, actionClass, pendingDecision, signal, when, sites, actionClasses, requested, plan, checking, apps, noAsk, strict, prefill, reading }) => {
      const siteOf = (o: string): string => {
        try {
          // SEC-REAL-1: a bare host is read back as https:// on the card, so only an https origin on the default port may lose its scheme;
          // http:// or a port is kept (it was dropped: the card named https://host, the rule never matched the real site and the model's
          // exact-origin proposal raised a second, identical card)
          const u = new URL(o)
          const host = u.hostname.replace(/^www\./, '')
          return u.protocol === 'https:' && !u.port ? host : `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}`
        } catch {
          return o // keep the origin as the site label
        }
      }
      // R101 F1: raised by the engine itself (before the first step from the person's words, or from a pending write): the card is marked
      // raisedBy 'engine' and keeps the engine's rows whatever the model proposes later. The symbol key never comes from model JSON.
      const pending = when !== 'pre_run' && Boolean(origin) && Boolean(actionClass)
      const engineArgs: Record<string | symbol, unknown> = {
        sites: sites?.length ? sites.map(siteOf) : origin ? [siteOf(origin)] : [],
        rules: [...(prefill ?? []).slice(0, 11).map((p) => ({ ...p, reason: 'task_needs' })), ...(pending ? [{ scope: 'website', origin, actionClass, decision: pendingDecision === 'allow' ? 'allow' : 'ask', reason: 'task_needs' }] : [])],
        target: 'task',
        [ENGINE_RAISE]: { classes: actionClasses ?? (actionClass ? [actionClass] : []), when: when ?? 'pending_action', ...(plan ? { plan } : {}), ...(apps?.length ? { apps } : {}), ...(checking ? { checking: true } : {}), ...(noAsk !== undefined ? { noAsk } : {}), ...(strict === true ? { strict: true } : {}), ...(reading === true && when === 'pre_run' ? { reading: true } : {}), ...(requested ? { requested: { classes: requested.classes, sites: requested.sites.map(siteOf), ...(requested.pairs ? { pairs: requested.pairs.map((p) => ({ site: siteOf(p.site), classes: p.classes })) } : {}), ...(requested.permitted ? { permitted: requested.permitted } : {}) } } : {}) },
      }
      const ctx: ToolContext = {
        host,
        runId,
        workerId,
        signal,
        canUseTab: () => false,
        claimTab: () => {
          throw new Error('The permission card cannot claim tabs')
        },
      }
      await proposeTool.run(ctx, engineArgs as never, undefined as never)
    },
    loginFormSame: (facts, fields, ctx) => clickSubmitsFilledForm(ctx, facts, fields).catch(() => false),
    // S2 (AP-2 / SC-08): recipients + the masked whole-form summary the approval card shows and binds (re-read before the action)
    materialFor: async (facts, ctx) => {
      const [evidence, form] = await Promise.all([
        (opts.collectEvidence ? opts.collectEvidence(facts, ctx.signal) : collectEvidence(ctx, facts)).catch(() => undefined),
        readFormSummary(ctx, facts).catch(() => undefined),
      ])
      const mine = rt?.runContext(ctx.runId)?.userMessages ?? []
      const recipients = extractRecipients(facts, evidence ? { ...evidence, axSlice: withoutOwnText(evidence.axSlice, mine) } : undefined)
      // SEC-L2a2 (item 6): a payee the page showed when the step was judged is bound with the card: read again now; a different (or unreadable) answer changes the material the person saw
      if (facts.selectedPayee?.state === 'selected' && facts.tabId && facts.target?.ref) {
        const again = await readSelectedPayee(await pageSessionsFor(ctx.host).get(facts.tabId), facts.target.ref).catch(() => undefined)
        if (again?.state === 'selected') for (const i of again.items) recipients.push(i.value)
        else recipients.push('(payee not readable)')
      }
      // R101 CARD12: the item(s) a delete click on a menu item / short button applies to, read now (and again right before the click): shown on the card, bound to the approval
      let object: import('./cdp/object-read').ActedObject | undefined
      if (facts.kind === 'click' || facts.kind === 'press') {
        try {
          if (needsObject(facts, classifyDetailed(facts).actionClass)) {
            object = facts.tabId && facts.target?.ref ? await readActedObject(await pageSessionsFor(ctx.host).get(facts.tabId), facts.target.ref) : { state: 'unreadable', names: [], count: 0 }
          }
        } catch {
          object = { state: 'unreadable', names: [], count: 0 }
        }
      }
      return { ...(recipients.length ? { recipients } : {}), ...(form && form.fields.length ? { form } : {}), ...(object ? { object } : {}) }
    },
    // PAY1: the total a person is shown and an approval is bound to is read LIVE from the page (the page's own structure, joined into whole prices: cdp/price-read.ts), never from the agent's last
    // snapshot (which is what the old reader used: after a change of the total it still said the old one, so the re-check before the click saw no change). An unreadable or ambiguous total is
    // no amount at all (undefined), never a smaller one.
    amountDisplay: async (facts, ctx, readText) => {
      const fact = await liveAmountFactOf(ctx, facts, rt?.runContext(ctx.runId)?.userMessages ?? [], scrubText, readText, opts.collectEvidence)
      return fact.state === 'read' ? formatMoney(fact.minor, fact.currency) : undefined
    },
    localOnly: () => settings.get<boolean>('localOnly', false) === true,
    // an amount-limited rule needs the order total from the page (C); read only when the engine asks. The state of the reading (read / unreadable / ambiguous) travels with it.
    amountFactFor: async (input, ctx) => {
      const svc = policy as unknown as { wantsAmount?(i: typeof input): boolean }
      if (!svc.wantsAmount?.(input)) return undefined
      return liveAmountFactOf(ctx, input.facts, rt?.runContext(input.runId)?.userMessages ?? [], scrubText, undefined, opts.collectEvidence)
    },
    amountFor: async (input, ctx) => {
      const svc = policy as unknown as { wantsAmount?(i: typeof input): boolean }
      if (!svc.wantsAmount?.(input)) return undefined
      const fact = await liveAmountFactOf(ctx, input.facts, rt?.runContext(input.runId)?.userMessages ?? [], scrubText, undefined, opts.collectEvidence)
      // GUARD RULES2: the total WITH its currency (a limit is compared only within the same currency); null = not readable (unreadable and ambiguous included: never "within")
      return fact.state === 'read' && fact.policyMinor !== null ? { minor: fact.policyMinor, currency: fact.currency === 'OTHER' ? null : fact.currency } : null
    },
    ...(opts.entitlementsOverride ? { entitlements: opts.entitlementsOverride } : {}),
    providers: (role, providerId, modelId) => providers.lookup(role, providerId, modelId),
    models: opts.models ?? ((role, providerId, mopts) => providers.models(role, providerId, mopts)),
    // AC-11: prices learned at provider setup (OpenRouter's models endpoint) for models the family table cannot price
    pricing: (provider) => providers.pricingOf(provider),
    // spend caps: per run (setting maxRunCostUsd: a number, 0 = none, unset = B's default for own-key providers) and per day (dailyCostCapUsd)
    costCaps: (provider) => {
      const run = settings.get<unknown>('maxRunCostUsd', null)
      const day = settings.get<unknown>('dailyCostCapUsd', null)
      const maxCostUsd = typeof run === 'number' ? (run > 0 ? run : undefined) : defaultRunCostCapUsd(provider.kind)
      const dailyCapUsd = typeof day === 'number' && day > 0 ? day : undefined
      return { ...(maxCostUsd !== undefined ? { maxCostUsd } : {}), ...(maxCostUsd !== undefined && typeof run !== 'number' ? { maxCostIsDefault: true } : {}), ...(dailyCapUsd !== undefined ? { dailyCapUsd } : {}) }
    },
    policy,
    guard,
    quarantine: quarantine as never,
    grants: profileSvc.grants,
    rules: rulesPort,
    profileEvaluator: profileSvc.profileEvaluator,
    detectLoginWall: opts.detectLoginWall ?? ((ctx, tabId) => detectLoginWall(ctx, tabId)),
    // R101 W-GAPS-B (gap 4.1, runtime/content-gate.ts): where a model's requests go (see providerRunsHere above)
    contentPolicy: {
      isLocal: (p) => providerRunsHere(p as { kind: string; baseUrl?: string }),
      localProvider: () => {
        const row = providers.list().find((r) => r.local)
        return row ? { providerId: row.id, modelId: row.model } : undefined
      },
    },
    // HUM-3: the same read-only detectors the human gate uses, pointed at a locked tab ("Looks done. Hand back?")
    ...(opts.paths?.dir ? { uploadsDir: joinPath(opts.paths.dir, UPLOADS), outputsDir: joinPath(opts.paths.dir, RUN_OUTPUTS) } : {}),
    probeWall: async (run, tabId, reason) => {
      const ctx: import('./contracts').ToolContext = {
        host,
        runId: run.id,
        workerId: 'root',
        signal: new AbortController().signal,
        homeProfileId: run.home.profileId,
        canUseTab: () => true,
        claimTab: () => {
          throw new Error('The wall probe cannot claim tabs')
        },
      }
      if (reason === 'captcha') return (await detectHumanCheck(ctx, tabId)).blocking ? 'blocked' : 'clear'
      if (reason === 'login' || reason === 'two_factor') {
        const wall = await (opts.detectLoginWall ?? ((c, t) => detectLoginWall(c, t)))(ctx, tabId)
        if (!wall) return undefined
        // a login wall that turned into the code prompt is still a wall; only "no wall at all" counts as clear
        return wall.detected ? 'blocked' : 'clear'
      }
      return undefined
    },
    accountHooks: {
      startRun: (runId, homeProfileId) => profileSvc.startRun(runId, homeProfileId),
      stopRun: (runId) => profileSvc.stopRun(runId),
      endRun: (runId) => profileSvc.endRun(runId),
      signalForGrant: (grantId) => profileSvc.grants.signalFor(grantId),
      grantLive: (grantId) => profileSvc.grants.isLive(grantId),
      refForProfile: (runId, profileId) => profileSvc.refForProfile(runId, profileId),
      inGrantScope: (runId, profileId, origin) => profileSvc.inGrantScope(runId, profileId, origin),
      bindWorker: (runId, workerId, label) => profileSvc.bindWorker(runId, workerId, label),
      workerMayUse: (workerId, tabProfileId) => profileSvc.workerMayUse(workerId, tabProfileId),
    },
    // E: the acting account a page showed on its last read (fed by observeTools) vs the account the task named
    accountFacts: profileSvc.accountFactsHook,
    ...(opts.siteFacts ? { siteFacts: (i) => opts.siteFacts!({ runId: i.runId, tabId: String(i.tabId), profileId: String(i.profileId), url: i.url, ...(i.before === true ? { before: true } : {}), ...(i.beforeOpen === true ? { beforeOpen: true } : {}) }) } : {}),
    // FIX-4: right before a write, the page's own account signals are read live (only when the request names an account, or this profile's own account is comparable on this site: nothing is read elsewhere)
    refreshAccount: async (i, signal) => {
      if (!profileSvc.expectsAccount(i.runId, i.profileId, i.url)) return
      const ctx: ToolContext = {
        host,
        runId: i.runId,
        workerId: i.workerId,
        signal,
        canUseTab: () => true,
        claimTab: () => {
          throw new Error('The account check cannot claim tabs')
        },
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const signals = await Promise.race([
        (opts.accountSignals ? opts.accountSignals(i.tabId, ctx) : readAccountSignals(ctx, i.tabId)).catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 2000)
        }),
      ])
      if (timer) clearTimeout(timer)
      profileSvc.noteLive(i.runId, i.tabId, i.url, signals)
    },
    tools,
    agent: opts.agent ?? { createAciraAgent, buildSystemPrompt, planAgent },
    emit: pushEvent,
    emitChunk: (c) => opts.emitChunk(c),
    isCaptureWithheld: (tabId) => {
      try {
        return vault?.isCaptureWithheld?.(tabId) ?? false
      } catch {
        return true // fail closed: a vault that cannot answer withholds the frame
      }
    },
    // VAULT3: the replay recorder asks the same question as the screenshot tool: does this page paint a copy of a value the vault typed? (zero cost while the vault typed nothing)
    showsFilledValue: async (tabId) => {
      if (guard.hasFilled?.() !== true) return false
      try {
        return await pageShowsFilledValue(host, (await pageSessionsFor(host).get(tabId)) as never)
      } catch {
        return true // fail closed
      }
    },
    ...(opts.protectedReplay ? { protectedReplay: opts.protectedReplay } : {}),
    hooks: {
      // E's startRun / stopRun / endRun run through accountHooks (the runtime calls them even without these hooks)
      runStarted: async () => {
        await refreshProfiles()
      },
      runEnded: async ({ runId, state }) => {
        setImmediate(() => void decisionReports.onRunEnded({ runId, state })) // TELEM0: after the run has ended, off the run's own turn; never throws, never waits
        forgetVaultRun(runId)
        forgetSecretEgress(runId)
        try {
          vault?.forgetRun?.(runId)
        } catch {
          /* the shell's per-run memory must not break the end of a run */
        }
      },
    },
    promptContext: async (run) => {
      // T11: the person named another account in their own message -> the grant card comes before the first model turn
      try {
        await profileSvc.preflightAccounts(run.id, { interactive: run.principal.kind === 'agent' })
      } catch (error) {
        onError('promptContext.preflightAccounts', error)
      }
      const ctx: Partial<AciraPromptContext> = { accounts: profileSvc.promptAccounts(run.id) as never }
      try {
        if (platform && !platform.memory.isDisabledFor(run.chatId)) {
          // SEC-REAL-2: the notes of the profile this task runs in (a note from Personal is not handed to a Work task)
          ctx.memories = platform.memory.list(run.homeProfileId).map((m) => ({ text: m.text, tainted: m.tainted, ...(m.pinned ? { pinned: true } : {}), ...(m.localSites?.length ? { localSites: m.localSites } : {}) }))
        }
      } catch (error) {
        onError('promptContext.memory', error)
      }
      return ctx
    },
    // WP-C: ACIRA_QUARANTINE_TRIAL=off is the field kill switch for the quarantine trial (pre-click path only).
    settings: {
      // RP-1 / RP-2: the person's replay-privacy choices drive the recorder. Recording is OPT-IN: nothing is recorded until the person said yes (a never-answered
      // question is "no"); the retention picker decides how long frames are kept; banking / health sites and the person's own list are never recorded.
      // AC-10c: the person's cheaper "helper model" for parallel helpers (a connected provider id); unset = the run's own model
      helperProviderId: () => {
        const v = settings.get<unknown>('helperProviderId', null)
        return typeof v === 'string' && v ? v : undefined
      },
      // ENTERPRISE control 2: the organisation can switch recording off for everyone, force it on, or only make it the default
      recordingEnabled: () => { const forced = ent?.recordingForced(); if (forced) return forced === 'always'; const own = settings.get<unknown>('recordingEnabled', undefined); return own === undefined ? ent?.managed.managedSetting('recording') === 'on' : own === true },
      recordingRetentionDays: () => {
        const days = Number(settings.get<unknown>('recordingRetentionDays', 14))
        return Number.isFinite(days) && days >= 1 && days <= 365 ? days : 14
      },
      recordingExcludedSites: () => normalizeExcludedSites(settings.get<unknown>('recordingExcludedSites', [])),
      // HI-3: how long the detailed activity of a finished run (steps, decisions, approvals) is kept; 0 = until the person deletes it. Never shorter than the recordings.
      eventRetentionDays: () => eventRetentionDays(settings.get<unknown>('eventRetentionDays', DEFAULT_EVENT_RETENTION_DAYS)),
      // S2 (NG-6): the approval lifetime the person chose in Settings (5 / 10 / 30 min, default 10), read each time a question is asked.
      // QA only (ACIRA_AGENT_TEST=1): ACIRA_APPROVAL_EXPIRY_MS wins, so the real-browser gate can prove expiry without waiting minutes.
      approvalExpiryMs: env.ACIRA_AGENT_TEST === '1' && Number(env.ACIRA_APPROVAL_EXPIRY_MS) > 0 ? Number(env.ACIRA_APPROVAL_EXPIRY_MS) : () => approvalLifetimeMs(settings.get<unknown>(APPROVAL_LIFETIME_SETTING, 10)),
      ...opts.settings,
      ...(env.ACIRA_QUARANTINE_TRIAL === 'off' ? { quarantineTrial: { ...opts.settings?.quarantineTrial, enabled: false } } : {}),
    },
    now,
    onError,
  })
  decisionHandout?.assertOne(['gate', 'rule-preview', 'runtime']) // FIX5 (item 4, 1f): the startup assertion: all of them hold the guard wiring's own client (a different one, or none, is a startup error, never a quieter guard)

  // ---- G: platform (MCP server, connectors, scheduler, memory, skills) ---------------------------------------------
  const port = createRuntimePort({
    runtime: rt,
    hub,
    pushToPanel: (e) => {
      try {
        opts.emit(e)
      } catch (error) {
        onError('emit', error)
      }
    },
    emitRunEvent,
    appliedRules: (runId) => policy.taskRules(runId),
    runSummary: (runId) => rt.runSummary(runId),
    now,
  })
  // SEC-REAL-2 (round 2): every secret that is used (a vault fill, a typed credential, an API key) is remembered by fingerprint, so a note, a skill or a scheduled task (all shown to the AI)
  // can never be saved with it in; a text that merely looks like a secret is refused at save time.
  const secretPrints = new SecretPrints(store, secrets)
  {
    const registerSecretOnce = guard.registerSecret.bind(guard)
    guard.registerSecret = (runId: string, value: string, opts?: import('./contracts').SecretOpts) => {
      registerSecretOnce(runId, value, opts)
      try {
        secretPrints.add(value)
      } catch (error) {
        onError('secretPrints.add', error)
      }
    }
  }
  platform = createPlatform({
    // K37-1: a skill started in a chat where the person's coding agent works is refused with the sentence that names it (read at that moment; `acp` is made further down)
    codingAgentIn: (chatId) => !!acp.host.activeForChat(chatId),
    ...(testRegistryUrl(env) ? { directory: { baseUrl: testRegistryUrl(env)! } } : {}),
    noteScrub: (text) => secretPrints.scrub(text),
    noteRefusal: secretRefusal,
    store,
    runtime: port,
    registry: rt,
    browserTools: () => tools.filter((t) => ['tabs', 'navigate', 'snapshot', 'diff', 'act', 'read', 'grep', 'find_elements', 'screenshot', 'wait', 'upload', 'download', 'handle_dialog'].includes(t.name)),
    // G2: an outside agent (Claude Code over ACP, an MCP client) makes documents with the SAME create_file / file_spec_help / read_file as Acira's own agent:
    // offered only while its lease allows actions, only when the shell has a file port, saved only to the Acira folder, read back only what it saved
    fileTools: () => (host.documents ? documentTools : []),
    // R1-ACTSAFE: the person's own coding agent (Codex, Claude Code) can use a saved login or card like Acira's own agent does: it names the item and the field, the vault
    // fills it, the secret never enters the agent's context. Only a hosted run is offered them (gateway.listTools), only when a vault exists.
    // request_security_code is a runtime meta tool (the run registry owns it): the person types the card's security code into the field, the agent never can.
    // R1-FEATURES: the same goes for the memory proposal (propose_memory) and the schedule proposal (propose_schedule): the SAME tools Acira's own agent has, from the run registry, so each
    // only raises the person's Save card (memory: the content rules and the taint check of the run; schedule: the exact task text, untrusted when the run read web content). A hosted agent
    // is never offered the helpers (run_parallel needs a model Acira runs: see the operating notes) nor the password generator.
    hostedTools: () => {
      const reg = (rt as unknown as { registry?: { get(name: string): AciraTool | undefined } }).registry
      const proposals = HOSTED_PROPOSAL_TOOLS.map((n) => reg?.get(n)).filter((t): t is AciraTool => !!t)
      if (!vault) return proposals
      const meta = reg?.get('request_security_code')
      return [...tools.filter((t) => HOSTED_VAULT_TOOLS.has(t.name)), ...(meta ? [meta] : []), ...proposals]
    },
    ...(opts.paths?.dir ? { uploadsRoot: ((dir: string) => () => joinPath(dir, UPLOADS))(opts.paths.dir) } : {}),
    host,
    // G: "Teach by showing" records the person's own demonstration through the host's observe-only CDP lease
    teachHost: host,
    // G: "trust this connector's reads" saves a visible Allow rule (connector_read) so trusted reads run without a card, even in read-only runs
    connectorRules: createConnectorTrustRules(rulesService),
    // G: the model step of "Tidy memories" (merge proposals). Same model the person chose for the agent, so Local only and the chain apply;
    // without a model it falls back to exact duplicates only.
    structured: async (req) => {
      const resolved = await providers.models('actor')
      if (!resolved.ok) return { ok: false, reason: resolved.reason }
      const r = await generateStructured({ ...req, model: resolved.model, role: 'actor', secrets: providers.allKeys() } as never)
      return r.ok ? { ok: true, value: r.value as never } : { ok: false, reason: String((r as { reason?: unknown }).reason ?? 'The model could not be used.') }
    },
    // R101 SEC-L1: the model of "Tidy memories" is not a task's model, so it has no per-task filter; its own gate: a note written from a site that stays on this computer goes
    // only to a model on this computer (a saved "allow for this site" lifts it). The model that will be asked is resolved here, the content gate decides per note.
    modelMaySee: async () => {
      const resolved = await providers.models('actor')
      const local = resolved.ok && providerRunsHere(resolved.provider as { kind: string; baseUrl?: string })
      const gate = (rt as unknown as { taskGuards?: { content: { stays(site: string): 'no' | 'ask' | 'never' } } } | undefined)?.taskGuards?.content
      return (m) => !m.localSites?.length || local || (!!gate && m.localSites.every((s) => s !== '(unknown)' && gate.stays(s) === 'no'))
    },
    secrets,
    guard,
    // S3 / SC-12: a schedule the agent proposes after web / tool content entered its context (or whose text carries tainted page text) is 'untrusted'
    scheduleUntrusted: (runId, text) => {
      try {
        if (rt.runContext(runId)?.suspicious === true) return true
        if (guard.envelopeCount(runId) > 0) return true
        return guard.checkFlow(runId, text, 'acira://schedule', rt.runContext(runId)?.homeProfileId ?? '') !== null
      } catch {
        return true
      }
    },
    profileIdFor: (runId) => rt.runContext(runId)?.homeProfileId ?? '',
    activeProfileId: () => host.activeProfileId(),
    ...(opts.loginItem ? { loginItem: opts.loginItem } : {}),
    // Free: up to 3 schedules turned on at once; Pro: unlimited. A plan never gates a security feature.
    schedulerLimits: { maxEnabled: () => maxSchedulesOf(cloud, env) },
    ...(opts.confirmConfigWrite ? { confirmConfigWrite: opts.confirmConfigWrite } : {}),
    ...(opts.pathCtx ? { pathCtx: opts.pathCtx } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.mcpPorts ? { ports: opts.mcpPorts } : {}),
    ...(opts.mcpDiscoveryFile ? { discoveryFile: opts.mcpDiscoveryFile } : {}),
    ...(opts.mcpBridge ? { bridge: opts.mcpBridge } : {}),
    ...(opts.connectorOAuth ? { oauth: opts.connectorOAuth } : {}),
    ...(opts.mcpHoldMs ? { holdMs: opts.mcpHoldMs } : {}),
    ...(opts.version ? { version: opts.version } : {}),
    // I3: connector platforms (managed ones go through Acira Cloud's connect-broker with the person's session), Google / Microsoft sign-in, remote channels.
    integrations: {
      config: loadIntegrationsConfig(env, opts.integrationsConfig),
      broker: createBroker({
        ...(cloud.config?.functionsUrl ? { functionsUrl: cloud.config.functionsUrl } : {}),
        session: profileClouds && cloud.config ? profileSession : cloud.session, // ACCT3: the connector broker uses the asking profile's session, resolved at each call
        signedIn: () => {
          try {
            return cloud.account.snapshot().account.signedIn === true
          } catch {
            return false
          }
        },
      }),
      ...(opts.integrationsFetch ? { fetch: opts.integrationsFetch } : {}),
      ...(opts.integrationsTransport ? { makeTransport: opts.integrationsTransport } : {}),
      ...(opts.renderApprovalImage ? { renderApprovalImage: opts.renderApprovalImage } : {}),
      // Channel approvals / Stop / pairing are audited like the phone's: the run-less event goes to the panel and the log, never a secret.
      audit: (e) => opts.log?.('info', `channel audit ${String(e.type)}`, { platform: typeof e.platform === 'string' ? e.platform : '' }),
      // "Send this to ...": the run's evidence page, the SAME file audit.export makes (scrubbed, masked frames), as an attachment. Never throws: no file = no attachment.
      evidence: async (runId) => {
        try {
          const out = (await (chatsIpc as Record<string, (p: unknown) => Promise<unknown>>)['audit.export']!({ runId, format: 'html' })) as { ok?: boolean; fileName?: string; html?: string }
          if (!out?.ok || typeof out.html !== 'string') return undefined
          return { name: typeof out.fileName === 'string' && out.fileName ? out.fileName : 'acira-evidence.html', mime: 'text/html', bytes: new TextEncoder().encode(out.html) }
        } catch {
          return undefined
        }
      },
    },
  })
  for (const tool of platform.metaTools()) rt.registerTool(tool, { replace: true })
  // 14.11 Insider 2: the person's words about a schedule ("stop the hourly thing") are answered from the scheduler itself, at once (run-manager answerScheduleWords)
  const schedulerOf = platform.scheduler
  ;(rt as { useSchedules?(port: ScheduleControlPort): void }).useSchedules?.({
    list: () => schedulerOf.list().map((s) => ({ id: s.id, title: s.title, prompt: s.prompt, enabled: s.enabled, profileId: s.profileId, kind: parseRrule(s.rrule)?.kind, description: s.description })),
    setEnabled: (id, enabled) => { schedulerOf.setEnabled(id, enabled) },
    skills: () => platform.skills.list().map((k) => ({ id: k.id, name: k.name, description: k.description, profileId: platform.skills.profileOf(k), builtIn: platform.skills.builtIn(k.id) })),
  })

  // ---- I4: the person's own coding agent (Claude Code / Codex CLI / Gemini CLI) as the engine of a task, over ACP -------------------------------
  // It reaches the browser ONLY through the MCP endpoint above (bearer + lease + the run's dispatcher); nothing here is a second authority.
  const acpRoot = opts.paths?.dir ?? joinPath(osTmpdir(), 'acira-acp')
  // SEC-R110: what each hosted agent starts is written down (pid + creation time, nothing else) next to the agent's data until its end was confirmed; only with a real data folder (not in the unit tests' temp folder)
  const pendingKills = new PendingKills({ ...(opts.paths?.dir ? { file: joinPath(acpRoot, 'acp-pending-kills.json') } : {}), ...(opts.log ? { log: opts.log } : {}) })
  const acp = createAcpService({
    pendingKills,
    store,
    endpoint: platform.endpoint,
    runtime: port,
    adaptersDir: joinPath(acpRoot, 'acp-adapters'),
    workspaceDir: joinPath(acpRoot, 'acp-workspace'),
    // the adapters that ship in the installed app (resources/acp-adapters); in a source checkout, what scripts/stage-acp-adapters.mjs staged
    ...(() => {
      const bundledDir = locateBundledAdapters({ env, ...(typeof (process as { resourcesPath?: string }).resourcesPath === 'string' ? { resourcesPath: (process as { resourcesPath?: string }).resourcesPath } : {}), ...(opts.paths?.agentDir ? { agentDir: opts.paths.agentDir } : {}) })
      return bundledDir ? { bundledDir } : {}
    })(),
    profile: async () => {
      try {
        const [profiles, active] = await Promise.all([host.listProfiles(), host.activeProfileId()])
        const p = profiles.find((x) => x.profileId === active && !x.restricted) ?? profiles.find((x) => x.isDefault && !x.restricted) ?? profiles.find((x) => !x.restricted)
        return p ? { profileId: p.profileId, label: 'A', name: p.name, ...(p.color ? { color: p.color } : {}), home: true } : undefined
      } catch {
        return undefined
      }
    },
    scrub: scrubText,
    // R1-FEATURES: the notes the person saved reach a hosted agent the way they reach Acira's own agent: the chat's profile, off when notes are off for this chat, as labelled data.
    // A hosted agent is never "on this computer": a note written from a site that stays on this computer is left out (the same label rule).
    memoryNotes: (runId: string, chatId: string): string => {
      try {
        return platform.memory.memoryForPrompt(chatId, rt?.runContext(runId)?.homeProfileId, () => false)
      } catch (error) {
        onError('acp.memoryNotes', error)
        return ''
      }
    },
    env,
    ...(opts.acp ?? {}),
    // QA only: the real-browser runs ask for a trace of which tools the hosted agent used (names and decisions, never content)
    ...(env.ACIRA_AGENT_TEST === '1' ? { trace: true } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.version ? { version: opts.version } : {}),
  })

  // SEC-R110: what an earlier start left behind (programs recorded when their agent started, whose end was never confirmed: a crash, a hard shutdown, a quit during a Stop) is looked at a moment after the
  // start. A program that is STILL the recorded one (same pid and creation time) is ended with its tree and the run it belonged to says so; nothing else is ever touched.
  {
    const later = setTimeout(() => {
      void pendingKills.recover().then(
        (found) => {
          for (const { record, outcome } of found) {
            if (!record.runId) continue
            const why = outcome.failed > 0 ? 'leftover_failed' : outcome.unverified > 0 ? 'unverified' : ''
            if (outcome.ended > 0) emitRunEvent(record.runId, { type: 'notice', level: 'warn', tpl: KILL_LEFTOVER_TPL, values: { agent: record.agentName } })
            if (why) emitRunEvent(record.runId, { type: 'notice', level: 'warn', tpl: KILL_NOTICE_TPL, values: { agent: record.agentName, why } })
          }
        },
        (error) => onError('acp.pendingKills', error),
      )
    }, 1_500)
    later.unref?.()
  }

  // ---- phone approvals / Stop ----------------------------------------------------------------------------------
  try {
    phone?.setControls?.({
      approvals: { answer: (a) => rt.answerApproval({ ...a, via: 'phone' } as ApprovalAnswer).ok, pending: () => rt.pendingApprovals() },
      stop: { run: (id) => rt.stop(id, 'phone'), all: () => rt.stopAll('phone'), pause: () => ent?.pause('phone') },
    })
  } catch (error) {
    onError('phone.setControls', error)
  }
  // I3: remote channels (Telegram / Slack / Discord) answer approvals and Stop through the SAME controls as the phone: `via: 'phone'`, digest-bound, allow_once / deny only.
  platform.integrations.setControls({
    approvals: { answer: (a) => rt.answerApproval({ ...a, via: 'phone' } as ApprovalAnswer).ok, pending: () => rt.pendingApprovals() },
    stop: { run: (id) => rt.stop(id, 'phone'), all: () => rt.stopAll('phone') },
  })

  // ---- IPC -------------------------------------------------------------------------------------------------------------
  // R101 UI-5: Activity (every action across tasks, read-only) and the rule check ("what would this rule have changed") share one index over the stored ledger.
  // `exportRun` reaches chatsIpc (created below) only when an export is asked for.
  const activity = createActivityIpc({
    store,
    scrub: scrubText,
    rules: () => rulesService.list(),
    now,
    exportRun: (runId, scope) => chatsIpc['audit.export']({ runId }, scope),
  })
  // R101 UI-9: the Audit log (every step of every run, one source with Activity) and the session backtest (the real rule lattice over what a run recorded; read-only, panel only)
  const audit = createAuditIpc({ store, scrub: scrubText, index: activity.index, rules: () => rulesService.list(), now })
  // ENTERPRISE controls (src/enterprise): the managed policy, the kill switch, the circuit breakers, the audit export folder and the masker. Nothing runs here until an event or a call arrives.
  let externalLive = 0
  ent = createEnterprise({
    store, settings, managed: opts.managed ?? noManagedPolicy(), now, scrub: scrubText,
    log: (m) => opts.log?.('info', m),
    stopRuns: (reason) => { externalLive = rt.listRuns().filter((r) => r.principal.kind === 'mcp' && ACTIVE.has(r.state)).length; return rt.stopAll(reason).length },
    stopHosted: () => { const n = acp.host.activeCount(); acp.host.stopAll(); return n },
    stopExternal: () => externalLive,
    runStartedAt: (runId) => store.repo<{ id: string; startedAt?: number }>('runs').get(runId)?.startedAt,
    auditSessions: (runIds) => audit.log.forExport(runIds ? { runIds } : { all: true }).sessions,
    userGave: (runId, value) => guard.provenance(runId, value),
    runPrincipal: (runId) => store.repo<{ id: string; principal?: { kind?: string; via?: string } }>('runs').get(runId)?.principal,
  })
  // R101 W-REC (founder W5): every recording of every chat in one place, and the way to delete them (the Audit log's Recordings view; panel only, scoped to the asking profile)
  const recordings = createRecordings({
    store,
    log: audit.log,
    retentionDays: () => {
      const days = Number(settings.get<unknown>('recordingRetentionDays', 14))
      return Number.isFinite(days) && days >= 1 && days <= 365 ? days : 14
    },
    ...(opts.protectedReplay ? { protectedReplay: opts.protectedReplay } : {}),
    onError: (where, error) => onError(where, error as Error),
  })
  const sessionBacktest = createSessionBacktest({ store, scrub: scrubText, index: activity.index, savedRules: () => rulesService.list(), relaxed: () => sensitiveRelaxed(), now })
  // R101 BTWORDS: "Describe the change in your own words" on the Backtest page. The same one-shot door as "Tidy memories" and the plan card's AI check (generateStructured over the connected AI);
  // the request holds only the person's sentence, the kinds of action and the sessions' website names. Nothing is saved by this method.
  const draftFromWords = createDraftFromWords({
    available: async () => (await providers.models('actor')).ok,
    structured: async (req) => {
      const resolved = await providers.models('actor')
      if (!resolved.ok) return { ok: false, reason: resolved.reason }
      const r = await generateStructured({ ...req, timeoutMs: DRAFT_TIMEOUT_MS, model: resolved.model, role: 'actor', secrets: providers.allKeys() } as never)
      return r.ok ? { ok: true, value: r.value as never } : { ok: false, reason: String((r as { reason?: unknown }).reason ?? 'The model could not be used.') }
    },
    hostsOf: (runIds, scope) => runIds.flatMap((id) => [...(activity.index.forRun(id, scope as never)?.values() ?? [])].map((e) => String(e.site ?? ''))),
    originsOf: (runIds, scope) => runIds.flatMap((id) => (activity.index.forRun(id, scope as never) ? [...new Set(store.events(id).flatMap((e) => (e.type === 'step' && e.step.origin ? [String(e.step.origin)] : [])))] : [])),
    scrub: scrubText,
  })
  /** The asking window's scope while rules.backtest runs (its recent steps are those the window's profile may see). Set and cleared around one synchronous call. */
  let backtestScope: { profileId?: string } | undefined
  const rulesIpc = createRulesIpc({
    service: policy,
    // SIMPLE1 (F1): the Rules page's default rows in a cut build come from the server; ask for them when the page opens (display data only: a permit without a task, nothing is decided or applied)
    ...(decisionHandout ? { loadDefaultsView: () => loadDefaultsGrid(decisionHandout.for('rules-view')) } : {}), // FIX3: the app-level explain call (taskless), not a permit (a remote client answers a permit only for a task)
    // rules.backtest ("In your last 200 actions, this rule would have changed 3"): the class, site, decision and sentence of the last decided steps, from the stored ledger
    recentSteps: () => {
      try {
        return activity.index.recentDecided(200, backtestScope)
      } catch {
        return [] /* no history yet */
      }
    },
    contextFor: (runId) => {
      const c = rt.runContext(runId)
      return c ? { profiles: profileSvc.cardProfiles(runId), homeProfileId: c.homeProfileId, activeSites: c.activeSites } : undefined
    },
    // a card that card.discuss created or revised; Settings' pseudo-run is not a run and is not emitted
    emitCard: (card, meta) => {
      if (meta.runId !== 'settings') emitRunEvent(meta.runId, { type: 'card', card })
    },
    onCardApplied: ({ runId, plan, sample, card, taskRules, savedRules }) => {
      // R101 W-RULES C: a plain-language change that tightens the plan (sites removed, an allow-list) reaches the RUNNING task at once: fence, cancel, withdraw, close the agent's tabs, tell the model and the person
      if (card?.change && (card.change.removeSites?.length || card.change.only)) {
        if (card.change.scope === 'saved') void rt.savedRulesChanged?.(rulesService.list())
        else void rt.applyTightening?.({ runId, scope: 'task', ...(card.change.removeSites ? { removed: card.change.removeSites } : {}), ...(card.change.only ? { only: card.change.only.after } : {}), rules: taskRules ?? [] })
      } else if (savedRules?.length) void rt.savedRulesChanged?.(rulesService.list())
      // RA-2 (real run, t10): applying a rule-change card (Apply / Edit / Cancel) is NOT the answer to the task card. It used to mark the task card answered and lower the run's waiting
      // count, which discarded the task card the run was waiting on (the person saw it, still drawn, answer "That card is no longer open") while the model raised a second one: 80 s of waiting.
      if (card && isRuleChangeCard(card)) {
        // "Ask me before everything" applied after the task card was drawn: the open task card is shown again without any Allow row (agent UI pass, C4b)
        const open = policy.settleAskEverything(runId)
        if (open) emitRunEvent(runId, { type: 'card', card: open })
        return
      }
      // R101 CARD5: the flow rows the person left on the card are the run's flow rules (Ask / Block); Allow is what the words named
      if (card?.flows?.length) rt.recordFlowDecisions(runId, card.flows)
      // R101 CARD7: the app rows the person left on the card (Ask / Block) are the run's rules for those apps
      if (card?.apps?.length) rt.recordAppDecisions(runId, card.apps)
      // item 6: record the edited plan / "first 3 first" BEFORE the run is released (the propose tool reads it once the wait ends)
      if (plan || sample) rt.recordCardAnswer(runId, { ...(plan ? { plan } : {}), ...(sample ? { sample: true } : {}) })
      rt.markCardApplied(runId)
      rt.setAwaitingRules(runId, false)
    },
    // item 6: every revision of a task card keeps showing the plan, the estimate and the bulk offer
    decorateCard: (card) => rt.decorateCard(card),
  })
  const chatsIpc = createChatsIpc({
    store,
    runtime: rt,
    listTabs: () => host.listTabs(),
    scrub: scrubText,
    // the evidence file embeds the run's recorded screenshots: the shell supplies a reader that decrypts them; without one the plain file on disk is read
    readFrame:
      opts.readFrame ??
      ((runId, seq) => {
        try {
          const path = (store as unknown as { framePath?: (r: string, s: number) => string }).framePath?.(runId, seq)
          return path ? readFileSync(path) : undefined
        } catch {
          return undefined
        }
      }),
    // RP-2: protected frames are read as stored (sealed) and opened only by protectedReplay after the person verified
    ...(opts.protectedReplay ? { protectedReplay: opts.protectedReplay } : {}),
    readStoredFrame:
      opts.readStoredFrame ??
      ((runId, seq) => {
        try {
          const path = (store as unknown as { framePath?: (r: string, s: number) => string }).framePath?.(runId, seq)
          return path ? readFileSync(path) : undefined
        } catch {
          return undefined
        }
      }),
    ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
    now,
  })

  const runIdFor = (p: Record<string, unknown>): string | undefined => {
    if (typeof p.runId === 'string' && p.runId) return p.runId
    if (typeof p.chatId === 'string') return rt.listRuns().find((r) => r.chatId === p.chatId && ACTIVE.has(r.state))?.runId
    return undefined
  }
  const panelOnly = (name: string, ctx: IpcCtx | undefined): void => {
    if (!isPanel(ctx, env)) throw new Error(`forbidden: ${name} can only be used from the Acira panel`)
  }

  const handlers: Record<string, IpcHandler> = {
    send: async (payload, ctx) => {
      const p = obj(payload)
      const text = typeof p.text === 'string' ? p.text : ''
      if (!text.trim() || text.length > 50_000) throw new Error('invalid_message: Type a message first.')
      const chatId = typeof p.chatId === 'string' && p.chatId ? p.chatId : `chat_${now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
      const attachments = Array.isArray(p.attachments)
        ? p.attachments.filter((a): a is { tabId: string; allowActions?: boolean } => !!a && typeof (a as { tabId?: unknown }).tabId === 'string').map((a) => ({ tabId: a.tabId, allowActions: a.allowActions === true }))
        : undefined
      const posture = p.posture === 'read_only' || p.posture === 'ask_first' || p.posture === 'skip_confirmations' ? p.posture : undefined
      // files and selected text from the composer: validated here, enveloped as untrusted data when they reach the model
      let files: ReturnType<typeof cleanFiles> = []
      let selection: ReturnType<typeof cleanSelection>
      try {
        files = cleanFiles(p.files)
        selection = cleanSelection(p.selection)
      } catch (error) {
        throw new Error(`invalid_files: ${error instanceof Error ? error.message : 'The attached files could not be read.'}`)
      }
      // I4: the engine of this message. An explicit "acp:<agent>" provider id, or (when the message names no provider) the coding agent the person chose in
      // Settings > Model, runs the task with THEIR OWN CLI under Acira's gate. Anything else is Acira's own agent with the person's model, as before.
      const explicitProvider = typeof p.providerId === 'string' && p.providerId ? p.providerId : undefined
      const acpAgent = explicitProvider ? parseAcpProviderId(explicitProvider) : acp.engine() || undefined
      if (acpAgent) {
        if (files.length) throw new Error('acp_unsupported: Files cannot be sent to a coding agent yet. Remove them, or switch to Acira\'s own agent in Settings > Model.')
        // a message typed while the coding agent is still working in this chat cannot be queued behind it yet
        if (acp.host.activeForChat(chatId)) throw new Error('acp_busy: The coding agent is still working in this chat. Wait for it to finish, or press Stop.')
        // build 36 (d): one worker per chat. A task of Acira's own agent that is still working here (planning, waiting at its card or for an answer, running, being stopped) holds the chat the same way:
        // a coding agent started beside it was a second run in one chat, and one Stop ended only one of the two (review review, 24 Dec 2026)
        if (rt.listRuns().some((r) => r.chatId === chatId && ACTIVE.has(r.state))) throw new Error('acp_busy: A task is still working in this chat. Wait for it to finish, or press Stop.')
        try {
          // R101 W-ACP: the chat's mode (Ask first / Act freely / Read only) is the one the agent's run starts under, as for Acira's own agent
          { const owner = profileClouds?.profileNow(); if (owner) acpChatProfile.set(chatId, owner) } // ACCT3: which profile's sign-out stops this hosted agent
          return await acp.host.start({ agent: acpAgent, chatId, text, ...(profileClouds?.profileNow() ? { profileId: profileClouds.profileNow()! } : {}), ...(posture ? { posture } : {}), ...(typeof p.model === 'string' && /^[\w.:/@+-]{1,160}$/.test(p.model.trim()) ? { model: p.model.trim() } : {}), ...(typeof p.effort === 'string' && /^[a-z][a-z-]{1,24}$/.test(p.effort) ? { effort: p.effort } : {}) })
        } catch (error) {
          throw new Error(`${(error as { code?: string }).code ?? 'send_failed'}: ${error instanceof Error ? error.message : 'The task could not start.'}`)
        }
      }
      // MDL-1: the model picked in the chat's model chip (one of the chosen provider's models); a plain id, never free-form text
      const pickedModel = typeof p.model === 'string' && /^[\w.:/@+-]{1,160}$/.test(p.model.trim()) ? p.model.trim() : undefined
      // MODEL-MENU: the "Thinking" level of the menu; only a plain word, and the request builder sends it only when the model takes it (providers/reasoning.ts)
      const pickedEffort = typeof p.effort === 'string' && /^[a-z][a-z-]{1,15}$/.test(p.effort) ? p.effort : undefined
      // build 37, the other direction of one worker per chat (review review, 24 Dec 2026): a coding agent is still working in this chat and the person has switched to an AI model. Sent on,
      // rt.send started a second run beside it, and one Stop ended only one of the two. Refused as busy with the same code and sentence the coding-agent side uses (the panel's card reads the code).
      // A follow-up to a task of Acira's OWN agent is not touched: that is rt.send's to deliver. Only this handler (a message from the person) asks; what the core starts itself goes to the runtime directly.
      if (acp.host.activeForChat(chatId)) throw new Error('acp_busy: The coding agent is still working in this chat. Wait for it to finish, or press Stop.')
      try {
        // R101 W-RULES A: `forceCard` (the card light) is a request for MORE caution: honoured only as the literal `true`, never trusted for anything else
        return await rt.send({ chatId, text, ...(profileClouds && profileClouds.profileNow() ? { profileId: profileClouds.profileNow()! } : {}), ...(attachments ? { attachments } : {}), ...(files.length ? { files } : {}), ...(selection ? { selection } : {}), ...(posture ? { posture } : {}), ...(p.forceCard === true ? { forceCard: true } : {}), ...(p.typed === true && isPanel(ctx, env) ? { typed: true } : {}) /* agent review (17 Dec 2026): the composer's fact that the person typed these words, from the panel only */, ...(typeof p.replaces === 'string' && /^run_[a-f0-9]{16}$/.test(p.replaces) ? { replaces: p.replaces } : {}), ...(typeof p.trayId === 'string' && p.trayId.length > 0 && p.trayId.length <= 128 ? { trayId: p.trayId } : {}), ...(typeof p.providerId === 'string' ? { providerId: p.providerId } : {}), ...(pickedModel && typeof p.providerId === 'string' && p.providerId ? { modelId: pickedModel } : {}), ...(pickedEffort ? { effort: pickedEffort } : {}) })
      } catch (error) {
        const code = (error as { code?: string }).code
        throw new Error(`${code ?? 'send_failed'}: ${error instanceof Error ? error.message : 'The task could not start.'}`)
      }
    },
    stop: async (payload) => {
      const runId = runIdFor(obj(payload))
      // AC-10: {runId, workerId} stops that one helper only
      const workerId = obj(payload).workerId
      if (runId && typeof workerId === 'string' && workerId) return { ok: rt.stopWorker?.(runId, workerId) === true, runId, workerId }
      // PENCIL3: the panel's own edit of the plan card ends its proposal with the reason 'edit' (the only other word accepted); every other caller is the person's Stop
      const why = obj(payload).reason === 'edit' ? 'edit' : 'user'
      const r = runId ? rt.stop(runId, why) : undefined
      // MOTION-A5 (REAL53: a Stop pressed while the edited task was being started did not end it, and its card came 16 s later): the chat's starts that have not registered their run yet end through the same Stop. A Stop
      // by chat id is the person's wish that nothing of this chat goes on, whatever state the new run is in; the starts of other chats are never touched. (The fallback runtime in agent-main.cjs had this; this composition did not.)
      const chatId = obj(payload).chatId
      const starts = typeof chatId === 'string' && chatId ? (rt.stopStartsOfChat?.(chatId, why) ?? []) : []
      return { ok: !!r || starts.length > 0, ...(runId ? { runId } : starts[0] ? { runId: starts[0].runId } : {}) }
    },
    stopAll: async (payload, ctx) => {
      // RULED 25 Dec 2026 (review round, N7): Acira is closing (desktop/agent/keep-alive.cjs): the run's end says so. Only the shell's own call can say it (it has no sender); a press on Stop is the person's, whatever it carries
      const closing = obj(payload).closing === true && ctx?.via === 'test' && !ctx.sender && ctx.senderIsPanel !== true
      const stopped = rt.stopAll(closing ? 'shutdown' : 'user').length
      // ORPHAN1 (RULED 14 Dec 2026 by the team): the close of the window waits for this answer. Stop itself is instant (the ends are told to the server in the background); a close right after used to end the process
      // before they left, and the account kept the task "running" for two hours. The wait is bounded and never fails the Stop.
      // KILL-REAL (found with the real Electron utility process): the close also waits until the hosted coding agents' process trees are really taken down. Windows' taskkill walks a tree from its live root and
      // takes a few hundred milliseconds to start; the app's exit used to come first, ended the root and left what the agent had started running. Returns at once when no kill is in flight; the same bound.
      try { await Promise.all([(guardWiring?.tasks as { flush?(maxMs?: number): Promise<void> } | undefined)?.flush?.(2_500), settleTreeKills(undefined, 2_500)]) } catch { /* the Stop stands */ }
      return { ok: true, stopped }
    },
    'approval.answer': async (payload, ctx) => {
      // only the panel webContents answers here; the phone has its own path (setControls) and a payload cannot claim either
      panelOnly('approval.answer', ctx)
      const p = obj(payload)
      if (typeof p.id !== 'string' || typeof p.choice !== 'string') throw new Error('invalid_answer: An answer needs the question id and a choice.')
      // the panel is the only sender here: `via` is forced, a payload cannot claim to be the phone
      return rt.answerApproval({ id: p.id, choice: p.choice as never, via: 'panel', ...(typeof p.editedText === 'string' ? { editedText: p.editedText } : {}), ...(typeof p.note === 'string' ? { note: p.note } : {}) })
    },
    'takeover.handback': async (payload) => {
      const p = obj(payload)
      const runId = runIdFor(p)
      return { ok: runId ? rt.handback(runId, typeof p.tabId === 'string' ? p.tabId : undefined, typeof p.note === 'string' ? p.note : undefined, p.declined === true) : false }
    },
    // AUTO1: "Not yet" on the countdown of an automatic continue (the in-page bar's button and the panel's): the same two senders as Hand back; it only ever stops the automatic part
    'takeover.hold': async (payload) => {
      const p = obj(payload)
      const runId = runIdFor(p)
      return { ok: runId ? rt.holdAuto(runId, typeof p.tabId === 'string' ? p.tabId : undefined) : false }
    },
    'takeover.start': async (payload) => {
      const p = obj(payload)
      const runId = runIdFor(p)
      return { ok: runId ? rt.startTakeover(runId, typeof p.tabId === 'string' ? p.tabId : undefined) : false }
    },
    // R101 W-RULES B: the Rules sheet of a chat. plan.get is read-only; plan.apply is the person's explicit Save (panel only, validated here again): a change that tightens reaches the running task at once
    'plan.get': async (p, ctx) => (panelOnly('plan.get', ctx), rt.planView?.(typeof obj(p).chatId === 'string' ? (obj(p).chatId as string) : '') ?? null),
    'plan.apply': async (p, ctx) => {
      panelOnly('plan.apply', ctx)
      const o = obj(p)
      if (typeof o.chatId !== 'string' || !o.chatId) throw new Error('invalid_plan: Open the chat first.')
      return rt.applyPlanChange?.(o.chatId, cleanPlanChange(o.change))
    },
    // plain-language rule changes: edits the open card or starts a rule-change card; nothing applies before Apply
    'card.discuss': async (p, ctx) => (panelOnly('card.discuss', ctx), rulesIpc['card.discuss'](p)),
    // Acira Cloud account (P). Sign-in, plan and billing open the system browser; the session never reaches the panel
    'account.state': async () => cloud.account.snapshot(),
    'account.refresh': async (p) => cloud.account.refresh({ force: obj(p).force === true }),
    'account.signIn': async (p, ctx) => {
      if (profileClouds && !profileClouds.profileNow()) throw new Error('NO_PROFILE: Open the agent from a browser window to sign in.') // ACCT3: an account belongs to a profile; no profile = nothing to sign in to
      panelOnly('account.signIn', ctx)
      // INS5: the password is turned into the browser's derived key by the shell BEFORE this call; a payload that still carries one is refused, never forwarded
      if ('password' in obj(p)) throw new Error('AUTH_FAILED: Sign-in did not work. Try again in a minute.')
      try { await cloud.signIn(obj(p) as never) } catch (e) {
        // INS3: the panel tells "no Acira account yet" apart by this code (the sentence stays plain words)
        // INS7: every account error carries its code the same way (WRONG_CREDENTIALS, UNCONFIRMED, WEAK_PASSWORD, SECOND_STEP, RATE_LIMITED ...), so the panel puts each sentence where it belongs
        const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined
        if (typeof code === 'string' && /^[a-z_]{3,40}$/.test(code)) throw new Error(`${code.toUpperCase()}: ${(e as Error).message}`)
        throw e
      }
      return { ok: true }
    },
    'account.cancelSignIn': async (_p, ctx) => (panelOnly('account.cancelSignIn', ctx), cloud.cancelSignIn(), { ok: true }),
    'account.signOut': async (_p, ctx) => (panelOnly('account.signOut', ctx), await cloud.signOut(), resetDeliveredGrid(), { ok: true }), // RULES11: the defaults of the signed-out account are not shown to the next
    'account.upgrade': async (p, ctx) => {
      panelOnly('account.upgrade', ctx)
      // the plan that was pressed reaches checkout unchanged; an unknown name is refused, never turned into another plan
      const plan = obj(p).plan === undefined ? 'pro' : obj(p).plan
      if (plan !== 'plus' && plan !== 'pro' && plan !== 'team') throw new Error('INVALID_PLAN: Choose Plus, Pro or Team.')
      await cloud.upgrade(plan).catch(withCode)
      return { ok: true }
    },
    'account.portal': async (p, ctx) => (panelOnly('account.portal', ctx), await cloud.manageBilling(obj(p).flow === 'update_card' ? 'update_card' : undefined).catch(withCode), { ok: true }), // PAY11
    // rules + permission card (C)
    'rules.list': async (p) => rulesIpc['rules.list'](p),
    // R101 W-RULES B: a saved Block / allow-list reaches every RUNNING task at once (tabs closed, the model told); deleting one never loosens a fence mid-run
    'rules.upsert': async (p, ctx) => (panelOnly('rules.upsert', ctx), rulesIpc['rules.upsert'](p).then((r) => (void rt.savedRulesChanged?.(rulesService.list()), r))),
    'rules.delete': async (p, ctx) => (panelOnly('rules.delete', ctx), rulesIpc['rules.delete'](p)),
    // R101 LEARN: learned answers. Panel only (no page world, no outside agent, no model tool reaches these): list, Forget one / all (the chat line's Undo is a Forget), the switch.
    'learned.list': async (_p, ctx) => {
      panelOnly('learned.list', ctx)
      const l = rt.learned
      return { records: l?.list() ?? [], enabled: l ? l.personEnabled('*' as import('./contracts').ProfileId) : false, managedOff: l ? l.managedOff() : true }
    },
    'learned.forget': async (p, ctx) => {
      panelOnly('learned.forget', ctx)
      const id = obj(p).id
      if (typeof id !== 'string' || !/^lrn_[0-9a-f]{24}$/.test(id)) throw new Error('invalid_id: A learned answer needs its id.')
      rt.learned?.forget(id)
      return { ok: true }
    },
    'learned.forgetAll': async (_p, ctx) => {
      panelOnly('learned.forgetAll', ctx)
      let removed = 0
      for (const r of rt.learned?.list() ?? []) (rt.learned!.forget(r.id), removed++)
      return { ok: true, removed }
    },
    'learned.setEnabled': async (p, ctx) => {
      panelOnly('learned.setEnabled', ctx)
      const on = obj(p).enabled
      if (typeof on !== 'boolean') throw new Error('invalid_value: enabled must be true or false.')
      rt.learned?.setEnabled('*' as import('./contracts').ProfileId, on)
      return { ok: true, enabled: rt.learned?.personEnabled('*' as import('./contracts').ProfileId) ?? false }
    },
    // R101 W-GAPS-B2: the person's answers about where a site's page content goes ("a model in the cloud may read pages from <site>" / "stays on this computer"): listed and
    // revoked from the Rules sheet and Settings, panel only. A revoke reaches every running task at once (the next page of the site asks again); pages already read cannot be recalled.
    'siteContent.list': async (_p, ctx) => {
      panelOnly('siteContent.list', ctx)
      const rows = (rt as unknown as { taskGuards?: { sites: { list(): Array<{ id: string; decision: string; at: number }> } } }).taskGuards?.sites.list() ?? []
      return { rows: rows.filter((r) => r.decision === 'allow_cloud' || r.decision === 'local_only').map((r) => ({ site: r.id, decision: r.decision, at: r.at })).sort((a, b) => a.site.localeCompare(b.site)) }
    },
    'siteContent.revoke': async (p, ctx) => {
      panelOnly('siteContent.revoke', ctx)
      const site = typeof obj(p).site === 'string' ? (obj(p).site as string).trim().toLowerCase().slice(0, 253) : ''
      if (!site || /[^a-z0-9.\-:\[\]]/.test(site)) throw new Error('invalid_site: Choose a site from the list.')
      const content = (rt as unknown as { taskGuards?: { content: { revoke(site: string): void } } }).taskGuards?.content
      if (!content) throw new Error('unavailable: Acira could not change this right now.')
      content.revoke(site)
      return { ok: true, site }
    },
    'rules.revisions': async (p) => rulesIpc['rules.revisions'](p),
    'rules.revert': async (p, ctx) => (panelOnly('rules.revert', ctx), rulesIpc['rules.revert'](p)),
    // the counts are for anyone who may ask; the list of WHICH past actions (their sites and sentences) is for the person's own panel, and only the profile's own tasks
    // R101 BTWORDS: the person's sentence -> DRAFT rows (never saved here); {probe: true} says whether a connected AI can answer. Panel only.
    'rules.draftFromWords': async (p, ctx) => {
      panelOnly('rules.draftFromWords', ctx)
      return isRecord(p) && p.probe === true ? draftFromWords.probe() : draftFromWords.run(p, ctx)
    },
    'rules.backtest': async (p, ctx) => {
      // R101 UI-9: {runIds, draft?} re-checks whole sessions against rules (or a draft of them); the sessions' actions are the person's own history: panel only
      if (isRecord(p) && (Array.isArray(p.runIds) || 'draft' in p)) {
        panelOnly('rules.backtest', ctx)
        try {
          return sessionBacktest.run(p, ctx)
        } catch (e) {
          if (e instanceof RuleError) throw new Error(`RULE_${e.code.toUpperCase()}: ${e.message}`)
          throw e
        }
      }
      backtestScope = ctx?.profileId ? { profileId: ctx.profileId } : undefined
      try {
        const out = await rulesIpc['rules.backtest'](p)
        return isPanel(ctx, env) ? out : { ...out, items: [] }
      } finally {
        backtestScope = undefined
      }
    },
    // S2: effective rules for one site (the posture chip) and the sensitive-site packs (list; relax / restore a relaxable one)
    'rules.explain': async (p) => {
      const origin = isRecord(p) && typeof p.origin === 'string' ? p.origin.slice(0, 300) : ''
      if (!/^https?:\/\//i.test(origin)) return { ok: false, code: 'bad_origin' }
      // S2 / RP-2: how pages of this site are recorded (one source: policy/sensitive-sites.ts + the person's list) -> the panel's status tag without
      // importing core code. A sensitive / listed site is recorded as PROTECTED frames when they can be sealed; only when they cannot is it skipped.
      let recording: { skipped: boolean; protected?: boolean; why?: 'sensitive' | 'your_list' } = { skipped: false }
      try {
        const host = new URL(origin).hostname
        const excluded = normalizeExcludedSites(settings.get<unknown>('recordingExcludedSites', []))
        const why = isSensitiveHost(host) ? 'sensitive' : hostInList(host, excluded) ? 'your_list' : undefined
        const sealable = (() => {
          try {
            return opts.protectedReplay?.available() === true
          } catch {
            return false
          }
        })()
        recording = !why ? { skipped: false } : sealable ? { skipped: false, protected: true, why } : { skipped: true, why }
      } catch {
        /* unparseable: recorded as usual */
      }
      // SEAM5 part 2 / WIRE3: with Acira's guard configured the rows are the client's (off = the local client; shadow = local, compared; enforce = the server); no answer = nothing shown rather than a guess. Without it: the local composition, as before.
      // SRV1 (item 3): the status line asks only how pages are recorded (decided here, on the device): no question goes to Acira's guard for it
      if (isRecord(p) && p.only === 'recording') return { ok: true, recording }
      if (guardWiring && decisionHandout) {
        const explained = await explainSiteVia(decisionHandout.for('explain'), policy, { origin })
        return explained ? { ok: true, ...explained, recording } : { ok: false, code: 'guard_unavailable' }
      }
      return { ok: true, ...policy.explainSite({ origin }), recording }
    },
    'rules.sensitive': async (p, ctx) => {
      const relax = isRecord(p) && typeof p.category === 'string' && typeof p.relaxed === 'boolean' ? { category: p.category, relaxed: p.relaxed } : undefined
      if (relax) {
        panelOnly('rules.sensitive', ctx)
        const pack = SENSITIVE_PACKS.find((x) => x.id === relax.category)
        if (!pack) return { ok: false, code: 'not_found' }
        if (!pack.relaxable) return { ok: false, code: 'locked', message: 'This safety pack cannot be turned off.' }
        const now = new Set(sensitiveRelaxed())
        if (relax.relaxed) now.add(pack.id)
        else now.delete(pack.id)
        settings.set('sensitivePacksRelaxed', [...now])
      }
      const relaxedNow = sensitiveRelaxed()
      return { ok: true, packs: SENSITIVE_PACKS.map((x) => ({ ...x, relaxed: relaxedNow.has(x.id) })) }
    },
    'card.edit': async (p, ctx) => (panelOnly('card.edit', ctx), rulesIpc['card.edit'](p)),
    'card.discard': async (p, ctx) => (panelOnly('card.discard', ctx), rulesIpc['card.discard'](p)),
    'card.apply': async (p, ctx) => (panelOnly('card.apply', ctx), rulesIpc['card.apply'](p)),
    // providers + settings (B / composition)
    ...providers.ipc,
    // ENTERPRISE control 2 (ENT2): a connection the organisation does not list stays in the list but is marked, so the Model page and the model menu show it as unavailable with the reason (the factory refuses to build it anyway)
    'providers.list': async () => {
      const rows = (await providers.ipc['providers.list']()) as unknown
      const m = ent?.managed
      if (!m || !Array.isArray(rows)) return rows
      return rows.map((r: { kind?: string; id?: string; model?: string; baseUrl?: string }) => (r && typeof r.kind === 'string' && !m.connectionAllowed({ kind: r.kind, id: String(r.id ?? ''), model: String(r.model ?? ''), local: !connectionIsCloud({ kind: r.kind as never, ...(r.baseUrl ? { baseUrl: r.baseUrl } : {}) }) }) ? { ...r, forbidden: true } : r))
    },
    // R101 final (founder P0): a coding agent that is already the engine is "added", like a key or a local server already connected, so "Ready to use" of every host says Connected, not Use again
    'providers.detectAll': async (p) => {
      const report = (await providers.ipc['providers.detectAll'](p)) as { agents?: Array<{ acpId?: string }> } & Record<string, unknown>
      const chosen = acp.engine()
      return { ...report, agents: (report.agents ?? []).map((a) => ({ ...a, added: !!chosen && a.acpId === chosen })) }
    },
    // S3 / SEC-I6e: these two store or use an API key (save keeps it, test sends it to the provider): only the panel
    'providers.save': async (p, ctx) => (panelOnly('providers.save', ctx), providers.ipc['providers.save'](p)),
    'providers.test': async (p, ctx) => (panelOnly('providers.test', ctx), providers.ipc['providers.test'](p)), 'providers.useEnvKey': async (p, ctx) => (panelOnly('providers.useEnvKey', ctx), providers.ipc['providers.useEnvKey'](p)), // R101 D4: uses a key from this computer's environment (stored, then sent to its vendor): panel only
    // creates a model entry in the person's Ollama: only when the panel asks (the person pressed "Prepare model")
    'providers.prepare': async (p, ctx) => (panelOnly('providers.prepare', ctx), providers.ipc['providers.prepare'](p)),
    // I1: subscription sign-ins. Only the panel may start / finish / end one (they open a sign-in page and store a credential).
    'subscriptions.list': async () => subscriptions.ipc['subscriptions.list'](),
    'subscriptions.signIn': async (p, ctx) => (panelOnly('subscriptions.signIn', ctx), subscriptions.ipc['subscriptions.signIn'](p)),
    'subscriptions.paste': async (p, ctx) => (panelOnly('subscriptions.paste', ctx), subscriptions.ipc['subscriptions.paste'](p)),
    'subscriptions.cancel': async (p, ctx) => (panelOnly('subscriptions.cancel', ctx), subscriptions.ipc['subscriptions.cancel'](p)),
    'subscriptions.signOut': async (p, ctx) => (panelOnly('subscriptions.signOut', ctx), subscriptions.ipc['subscriptions.signOut'](p)),
    // R101 INT-REAL: "Sign-in details" (the local, secret-free record of the last sign-in attempts); panel only
    'subscriptions.details': async (p, ctx) => (panelOnly('subscriptions.details', ctx), subscriptions.ipc['subscriptions.details'](p)),
    // CARD1: is Acira's safety server away right now? ONE flag, no address, no error text: the panel's "can't be reached" card turns into "it is back" by itself (the shell also pushes a change to the panels, desktop/agent/guard-link-push.cjs). Reading it sends nothing.
    'guard.link': async () => ({ away: opts.guard?.net.link.state() === 'away' }),
    // USAGE: the plan / quota windows each connection reported (facts only; `refresh` reads the provider's own cheap usage endpoint, at most once a minute per connection)
    'usage.get': async (p) => {
      const body = obj(p)
      const list = providers.list()
      const wanted = Array.isArray(body.keys) ? new Set((body.keys as unknown[]).filter((k): k is string => typeof k === 'string').slice(0, 40)) : undefined
      if (body.refresh === true) await Promise.all(list.filter((x) => !wanted || wanted.has(x.id)).map((x) => usage.refresh(x.id)))
      const reports = list.map((x) => {
        const view = usage.get(x.id)
        // LIMUI1: a model on this computer has no plan limit at all: the limits ring then shows only Acira credits (the panel needs to know it is that, not just "reports nothing")
        return { key: x.id, ...(view ? { view } : {}), ...(!view && !mayReportUsage(x) ? { noReport: true } : {}), ...(x.local ? { local: true } : {}) }
      })
      for (const k of usage.keys().filter((key) => key.startsWith('a:'))) reports.push({ key: k, view: usage.get(k) } as never)
      // TEST ONLY (ACIRA_AGENT_TEST=1, the harness sets it): ACIRA_USAGE_TEST_FRACTION forces how full every quota window is, to look at the ring at 20 / 80 / 100 %. Never set in a real run.
      const forced = process.env.ACIRA_AGENT_TEST === '1' && process.env.ACIRA_USAGE_TEST_FRACTION ? Number(process.env.ACIRA_USAGE_TEST_FRACTION) : NaN
      if (Number.isFinite(forced)) for (const r of reports) if (r.view) r.view = { ...r.view, windows: r.view.windows.map((w) => (w.scope === 'quota' ? { ...w, usedFraction: Math.min(1, Math.max(0, forced)) } : w)) }
      // TEST ONLY (ACIRA_AGENT_TEST=1): ACIRA_USAGE_TEST_VIEWS = a JSON file {"<provider kind>": {windows:[...]}} puts those windows on every connection of that kind (a Claude-like and a ChatGPT-like reading for captures).
      if (process.env.ACIRA_AGENT_TEST === '1' && process.env.ACIRA_USAGE_TEST_VIEWS) {
        try {
          const fake = JSON.parse(readFileSync(process.env.ACIRA_USAGE_TEST_VIEWS, 'utf8')) as Record<string, { windows?: unknown[] }>
          for (const r of reports) {
            const row = list.find((x) => x.id === r.key)
            const f = row ? fake[row.kind] : undefined
            if (f?.windows) (r as { view?: unknown }).view = { windows: f.windows.map((w) => ({ scope: 'quota', unit: 'percent', source: 'test', updatedAt: Date.now(), ...(w as object) })), state: 'ok', updatedAt: Date.now(), canRefresh: true }
          }
        } catch {
          /* a test file that cannot be read changes nothing */
        }
      }
      return { reports }
    },
    // I4: coding agents (detection, engine choice, one-click connector set-up). Choosing and setting up are the person's own decisions (panel only).
    // R101 parity (ours-only.ts): the coding agents neither BrowserOS nor Aside offers (Gemini CLI, opencode, Hermes) are not listed; their engine code stays and is tested
    'acp.status': async (p) => {
      const status = (await acp.ipc['acp.status'](p)) as { agents?: Array<{ id: string }> } & Record<string, unknown>
      return Array.isArray(status.agents) ? { ...status, agents: status.agents.filter((a) => !agentHidden(a.id)) } : status
    },
    'acp.select': async (p, ctx) => acp.ipc['acp.select'](p, { senderIsPanel: isPanel(ctx, env) }),
    'acp.setup': async (p, ctx) => acp.ipc['acp.setup'](p, { senderIsPanel: isPanel(ctx, env) }),
    ...settingsHandlers,
    // S3 / "What leaves this computer": the finished runs' receipts added up, plus the app's own endpoints (a computed key of settings.get: no new channel)
    'settings.get': async (p) => {
      if (obj(p).key !== 'leaves.summary') return settingsHandlers['settings.get'](p)
      let list: Array<{ kind: ProviderKind; baseUrl?: string; label?: string; model?: string }> = []
      try {
        list = (await providers.ipc['providers.list']()) as never
      } catch (error) {
        onError('leaves.providers', error)
      }
      const endpoints: NetworkEndpoint[] = [...providerEndpoints(list)]
      if (list.length === 0) endpoints.push({ id: 'model_provider', label: 'Model provider', host: 'unknown', when: 'No model provider is set up yet.' })
      const cfgHost = (() => {
        try {
          return cloud.config ? new URL(cloud.config.supabaseUrl).hostname : undefined
        } catch {
          return undefined
        }
      })()
      const signedIn = (() => {
        try {
          return cloud.account.snapshot().account.signedIn === true
        } catch {
          return false
        }
      })()
      endpoints.push({
        id: 'acira_cloud', label: 'Acira Cloud (account, plan, included AI)', host: cfgHost ?? 'unknown',
        when: signedIn ? 'You are signed in: account, plan and included-AI calls go here.' : 'Only if you sign in. You are not signed in, so nothing goes here.',
      })
      const feed = opts.network?.updateFeedHosts?.filter((h) => typeof h === 'string' && h)
      endpoints.push({ id: 'update_feed', label: 'Update feed', host: feed && feed.length ? feed.join(', ') : 'unknown', when: 'When the browser looks for a newer version.' })
      const rows = store.repo<{ id: string; startedAt: number; receipt?: Receipt }>('runs').list()
      return summarizeLeaves(rows, endpoints)
    },
    // RP-1: a shorter retention takes effect at once (the sweep also runs at start and every 6 hours)
    'settings.set': async (p, ctx) => {
      // A2: the search key / test and the agent's access to history + bookmarks are the person's own decisions (panel only)
      if (['searchApiKey', 'searchTest', 'searchProvider', 'agentBrowserData', 'documentsFolder', 'documentsFolders'].includes(String(obj(p).key))) panelOnly('settings.set', ctx)
      // Mail codes: only the person (the panel) switches the feature on; an external agent never can
      if (obj(p).key === MAIL_CODES_SETTING || VAULT2_PANEL_ONLY.has(String(obj(p).key))) panelOnly('settings.set', ctx)
      // S2 (CH-3 / NG-6): when the card may be skipped, the reviewed-sites list and how long a question waits are the person's own
      // choices (panel only), and only the offered values are stored.
      const key = String(obj(p).key)
      if (key === SKIP_REVIEW_SETTING || key === REVIEWED_SITES_SETTING || key === APPROVAL_LIFETIME_SETTING || key === 'sensitivePacksRelaxed') {
        panelOnly('settings.set', ctx)
        const value = obj(p).value
        if (key === SKIP_REVIEW_SETTING && typeof value !== 'boolean') throw new Error('invalid_value: skip rule review is on or off')
        if (key === APPROVAL_LIFETIME_SETTING && !(APPROVAL_LIFETIME_CHOICES as readonly unknown[]).includes(value)) throw new Error('invalid_value: choose 5, 10 or 30 minutes')
        if (key === REVIEWED_SITES_SETTING) return settingsHandlers['settings.set']({ key, value: cleanReviewedSites(value) })
        if (key === 'sensitivePacksRelaxed') throw new Error('invalid_key: use the safety packs switch')
      }
      if (key === 'eventRetentionDays' && !(EVENT_RETENTION_CHOICES as readonly unknown[]).includes(obj(p).value)) throw new Error('invalid_value: choose 30 days, 90 days, a year or until you delete it')
      const out = await settingsHandlers['settings.set'](p)
      if (obj(p).key === 'recordingRetentionDays' || obj(p).key === 'eventRetentionDays') {
        try {
          ;(rt as unknown as { recorder?: { sweep(): number }; sweepHistory?(): number }).recorder?.sweep()
          ;(rt as unknown as { sweepHistory?(): number }).sweepHistory?.()
        } catch (error) {
          onError('settings.retention', error as Error)
        }
      }
      return out
    },
    // chats, tabs, replay, audit (R / F store)
    ...chatsIpc,
    // B15: a chat's own choice (how careful, which model) is written only from the Acira panel, by the person's own change: never the phone, a schedule, an external agent or a page
    'chats.setCare': async (p, ctx) => (panelOnly('chats.setCare', ctx), chatsIpc['chats.setCare'](p, ctx)),
    // RP-2: protected frames open only in the Acira panel (never the phone, a remote channel or an external agent), after the person verified at this PC
    'replay.unlock': async (p, ctx) => (panelOnly('replay.unlock', ctx), chatsIpc['replay.unlock'](p, ctx)),
    'replay.lock': async (p, ctx) => (panelOnly('replay.lock', ctx), chatsIpc['replay.lock']()),
    'replay.protectedStatus': async (p, ctx) => (panelOnly('replay.protectedStatus', ctx), chatsIpc['replay.protectedStatus']()),
    'replay.protectedFrame': async (p, ctx) => (panelOnly('replay.protectedFrame', ctx), chatsIpc['replay.protectedFrame'](p, ctx)),
    'audit.export': async (p, ctx) => {
      // R101 UI-9: {scope, format} exports the Audit log (sessions and their rows); {runId, format} is the one-run evidence export
      // ENTERPRISE control 1b: {format: 'ndjson', range: {from, to}} is the tamper-evident export for monitoring tools (audit/export-chain.ts)
      if (isRecord(p) && p.format === 'ndjson') { panelOnly('audit.export', ctx); const r = obj(p.range); const out = ent!.exportRange({ ...(typeof r.from === 'number' ? { from: r.from } : {}), ...(typeof r.to === 'number' ? { to: r.to } : {}) }); return { ok: true, fileName: out.fileName, mediaType: 'application/x-ndjson', text: out.text, count: out.count, head: out.head } }
      if (isAuditLogExport(p)) return (panelOnly('audit.export', ctx), audit.handlers['audit.exportLog'](p, ctx))
      if (isRecord(p) && p.includeProtected === true) panelOnly('audit.export', ctx)
      return chatsIpc['audit.export'](p, ctx)
    },
    'audit.sessions': async (p, ctx) => (panelOnly('audit.sessions', ctx), audit.handlers['audit.sessions'](p, ctx)),
    // ENTERPRISE: what the organisation set, the kill switch, the limits and the masking choices (panel only; the pause may also come from the tray, the shortcut and the phone through the shell)
    'enterprise.status': async (_p, ctx) => (panelOnly('enterprise.status', ctx), ent!.status()),
    'enterprise.set': async (p, ctx) => { panelOnly('enterprise.set', ctx); const q = obj(p); return ent!.setUser({ ...(isRecord(q.limits) ? { limits: q.limits as never } : {}), ...(isRecord(q.masking) ? { masking: q.masking as never } : {}) }) },
    'enterprise.pause': async (p) => { const s = obj(p).source; ent!.pause(s === 'tray' || s === 'shortcut' || s === 'menu' || s === 'phone' || s === 'settings' ? s : 'panel'); return ent!.status() },
    'enterprise.resume': async (p, ctx) => { const s = obj(p).source; if (!isPanel(ctx, env)) throw new Error('forbidden: only a person can resume the agent'); ent!.resume(s === 'tray' || s === 'menu' || s === 'settings' ? s : 'panel'); return ent!.status() },
    'audit.steps': async (p, ctx) => (panelOnly('audit.steps', ctx), audit.handlers['audit.steps'](p, ctx)),
    // R101 W-REC: the Recordings view of the Audit log (panel only; scoped to the asking window's profile)
    'recordings.list': async (p, ctx) => (panelOnly('recordings.list', ctx), recordings.handlers['recordings.list'](p, ctx)),
    'recordings.usage': async (p, ctx) => (panelOnly('recordings.usage', ctx), recordings.handlers['recordings.usage'](p, ctx)),
    'recordings.delete': async (p, ctx) => (panelOnly('recordings.delete', ctx), recordings.handlers['recordings.delete'](p, ctx)),
    'recordings.deleteAll': async (p, ctx) => (panelOnly('recordings.deleteAll', ctx), recordings.handlers['recordings.deleteAll'](p, ctx)),
    // R101 UI-5: Activity, the whole history of what the agent did across tasks, for the person's own panel only (template-only and scrubbed like audit.export)
    'activity.list': async (p, ctx) => (panelOnly('activity.list', ctx), activity.handlers['activity.list'](p, ctx)),
    'activity.get': async (p, ctx) => (panelOnly('activity.get', ctx), activity.handlers['activity.get'](p, ctx)),
    'activity.export': async (p, ctx) => (panelOnly('activity.export', ctx), activity.handlers['activity.export'](p, ctx)),
    // HI-3: only the panel may wipe history (not an external agent, not the phone)
    'chats.deleteAll': async (p, ctx) => (panelOnly('chats.deleteAll', ctx), chatsIpc['chats.deleteAll'](p, ctx)),
    // quarantine (D)
    'quarantine.details': async (p) => quarantineIpc.details(obj(p) as { caseId: string }),
    'quarantine.makeRule': async (p, ctx) => {
      const input = obj(p) as { caseId: string; save?: boolean; confirmWeakenFloor?: boolean }
      if (input.save) panelOnly('quarantine.makeRule', ctx)
      return quarantineIpc.makeRuleVia(input) // CUT6: the server's preview in a cut build (the same answer in a development build)
    },
    'quarantine.allowOnce': async (p, ctx) => (panelOnly('quarantine.allowOnce', ctx), quarantineIpc.allowOnce(obj(p) as { caseId: string })),
    // grants (E)
    // NEW-F: the masked-but-complete list of accounts, grants and audit rows is for the person's own panel; an MCP / external caller cannot enumerate it
    'grants.list': async (_p, ctx) => (panelOnly('grants.list', ctx), profileSvc.listForPanel()),
    'grants.answer': async (p, ctx) => {
      const input = obj(p)
      const requestId = typeof input.requestId === 'string' ? input.requestId : typeof input.id === 'string' ? input.id : ''
      return profileSvc.answerGrant(requestId, input.edits as never, input.allow === true, { senderIsPanel: isPanel(ctx, env) } as never)
    },
    'grants.revoke': async (p, ctx) => {
      panelOnly('grants.revoke', ctx)
      const grantId = String(obj(p).grantId ?? obj(p).id ?? '')
      return { ok: profileSvc.revokeGrant(grantId, { deleteRecordings: obj(p).deleteRecordings === true }) }
    },
    // vault / import / phone (V)
    // NEW-F: masked lists only, but { unlock: true } can raise a Windows Hello prompt: panel only, like every other vault channel.
    'vault.meta': async (p, ctx) => (panelOnly('vault.meta', ctx), vaultCall('vault.meta', p)),
    // 2FA keys: add (pasted text or a scanned QR), remove. The seed goes in and never comes back; panel only.
    'vault.totp': async (p, ctx) => (panelOnly('vault.totp', ctx), vaultCall('vault.totp', p)),
    // The person's own Bitwarden (bw / Agent Access CLI): status, connect with their own session key, disconnect, copy one site's login into the Acira vault. Panel only; never returns a secret.
    'vault.bitwarden': async (p, ctx) => (panelOnly('vault.bitwarden', ctx), vaultCall('vault.bitwarden', p)),
    // Connected password managers (1Password, Bitwarden, KeePassXC, ...): detect, connect, test, disconnect, copy one login. Panel only; no secret ever comes back.
    'vault.bridges': async (p, ctx) => (panelOnly('vault.bridges', ctx), vaultCall('vault.bridges', p)),
    // Per-item actions on a saved login (restorePrevious: the previous password of the last five comes back, one Windows Hello). Panel only.
    'vault.item': async (p, ctx) => (panelOnly('vault.item', ctx), vaultCall('vault.item', p)),
    'import.sources': async (p) => vaultCall('import.sources', p),
    'import.run': async (p, ctx) => (panelOnly('import.run', ctx), vaultCall('import.run', p)),
    'import.csv': async (p, ctx) => (panelOnly('import.csv', ctx), vaultCall('import.csv', p)),
    // "Import from your old browser" (I5, desktop/import-hub): scan / preview / run / undo / Safari ZIP / extensions / AI chat history. Panel only; never returns a secret.
    'import.hub': async (p, ctx) => (panelOnly('import.hub', ctx), vaultCall('import.hub', p)),
    'phone.status': async (p) => phoneCall('phone.status', p),
    'phone.pair': async (p, ctx) => (panelOnly('phone.pair', ctx), phoneCall('phone.pair', p)),
    'phone.revoke': async (p, ctx) => (panelOnly('phone.revoke', ctx), phoneCall('phone.revoke', p)),
    // Settings > Safety (Q's published report) and the element picker (C)
    'safety.report': async () => readSafetyReport(),
    'elements.pick': async (p, ctx) => {
      panelOnly('elements.pick', ctx)
      if (!opts.pickElement) throw notAvailable('elements.pick')
      return opts.pickElement(p, ctx)
    },
  }

  async function vaultCall(name: string, payload: unknown): Promise<unknown> {
    if (!vault || typeof vault.ipc !== 'function') throw notAvailable(name, '(the password vault) is not available in this build yet')
    // ACCT4: the asking window's profile (the vault is per browser profile); with per-profile accounts a call that names none gets nothing
    const asking = profileClouds ? profileClouds.profileNow() : await host.activeProfileId()
    if (!asking) throw new Error('NO_PROFILE: Open the vault from a browser window.')
    return vault.ipc(name, payload, { profileId: asking })
  }
  async function phoneCall(name: string, payload: unknown): Promise<unknown> {
    if (!phone || typeof phone.invoke !== 'function') throw notAvailable(name, '(phone approvals) are not available in this build yet')
    if (profileClouds && !profileClouds.profileNow()) throw new Error('NO_PROFILE: Open phone approvals from a browser window.') // ACCT4: pairing is made from a profile's window
    return phone.invoke(name, payload)
  }
  /** Q's injection-test summary for Settings > Safety. Read-only; never throws: missing or unreadable => {available:false}. */
  function readSafetyReport(): unknown {
    const candidates = [opts.paths?.safetyReport, opts.paths?.agentDir ? joinPath(opts.paths.agentDir, 'safety-report.json') : undefined, env.ACIRA_SAFETY_REPORT]
    for (const file of candidates) {
      if (!file) continue
      try {
        if (statSync(file).size > 4_000_000) continue
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      } catch {
        /* try the next place */
      }
    }
    return { available: false }
  }

  // platform-owned channels (mcp.*, connectors.*, schedules.*, skills.*, memory.*)
  const PLATFORM = /^(mcp|connectors|schedules|skills|memory|integrations)\./
  for (const name of IPC_INVOKE) {
    if (handlers[name]) continue
    if (PLATFORM.test(name)) {
      handlers[name] = async (payload, ctx) => {
        const reply = await platform.invoke(name, payload, { senderIsPanel: isPanel(ctx, env) })
        if (reply === NOT_HANDLED) throw notAvailable(name)
        return reply
      }
    } else {
      handlers[name] = async () => {
        throw notAvailable(name)
      }
    }
  }

  // INS4 (founder ruling 13 Dec 2026): before anything of the agent works the person signs in. On a build WITH an account service, a signed-out person is refused here, at main, whatever the panel
  // shows: starting a task, connecting a model / coding agent, and changing connectors, schedules, skills or the outside-app (MCP) settings. ONE shared check; reads stay open so the
  // sign-in step can draw. External agents over MCP do not come through these channels (they need a pairing, a lease and the task permit, which itself needs the account).
  const SIGN_IN_FIRST = /^(send|providers\.(save|prepare|test|useEnvKey)|subscriptions\.(signIn|paste)|acp\.(select|setup)|(mcp|connectors|schedules|skills)\.(?!(list|status|get|info|state|catalog|search|runs|history)$))/
  const signedOutOnConfiguredBuild = (): boolean => {
    try { return cloud.configured && cloud.account.snapshot().account.signedIn !== true } catch { return cloud.configured } // INS7 (L1): fails CLOSED when the account cannot be read
  }
  for (const name of Object.keys(handlers)) {
    if (!SIGN_IN_FIRST.test(name)) continue
    const inner = handlers[name]!
    handlers[name] = async (payload, ctx) => {
      if (signedOutOnConfiguredBuild()) throw new Error('SIGN_IN_FIRST: Sign in to Acira first. Open the agent, sign in, and then try again.')
      return inner(payload, ctx)
    }
  }

  // ACCT3: every channel runs as the profile that asked (the panel's window; a chrome surface's own profile). No profile in the context = the signed-out answer, never "the active profile".
  // ACCT7: the scope is kept even where no per-profile account exists (a build without one): the card answers and the chat apps still belong to the window's profile
  {
    const scoped = profileClouds
    for (const name of Object.keys(handlers)) {
      const inner = handlers[name]!
      handlers[name] = (payload, ctx) => { const pid = (ctx as { profileId?: unknown } | undefined)?.profileId; return typeof pid === 'string' && pid ? runInProfile(pid, () => inner(payload, ctx)) : (void scoped, inner(payload, ctx)) }
    }
  }
  const ipc = handlers as Record<IpcName, IpcHandler>
  const invoke = async (name: string, payload?: unknown, ctx?: IpcCtx): Promise<unknown> => {
    const handler = Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : undefined
    if (!handler) throw notAvailable(name, 'is not a known channel')
    return handler(payload, ctx)
  }

  const eraseProfile = async (profileId: string): Promise<{ chats: string[]; left: number }> => {
    const disk = store as Partial<Pick<AgentStore, 'eraseProfile' | 'chatsOfProfile'>>
    if (typeof profileId !== 'string' || !profileId || !disk.eraseProfile || !disk.chatsOfProfile) throw new Error('eraseProfile needs a profile and a store on disk')
    // 1. nothing of it works any more and nothing starts for it again. A service that fails here never keeps the data: the store's erase below does not depend on any of them
    const step = async (where: string, fn: () => unknown): Promise<void> => { try { await fn() } catch (error) { onError(`eraseProfile.${where}`, error as Error) } }
    await step('schedules', () => platform.scheduler.forgetProfile(profileId))
    await step('tasks', () => rt.forgetProfile?.(profileId, disk.chatsOfProfile!(profileId)))
    await step('hosted', () => { stopForProfile(profileId, 'chat_deleted'); for (const [chatId, owner] of acpChatProfile) if (owner === profileId) acpChatProfile.delete(chatId) })
    await step('leases', () => platform.endpoint.leases.forgetProfile(profileId))
    await step('grants', () => profileSvc.grants.forgetProfile(profileId))
    await step('memory', () => platform.memory.forgetProfile(profileId))
    // 2. everything it kept, at once: a run that is still ending does not hold this up
    const first = disk.eraseProfile(profileId)
    await step('channels', () => platform.integrations.channels.forgetProfile(profileId))
    // 3. a run that was still ending may have written once more
    const ended = (await rt.profileIdle?.(profileId)) ?? true
    await step('account', () => { profileClouds?.forget(profileId); linkerOf.delete(profileId) })
    const again = disk.eraseProfile(profileId)
    return { chats: [...new Set([...first.chats, ...again.chats])], left: again.left + (ended ? 0 : 1) }
  }

  let disposed = false
  return {
    eraseProfile,
    stopProfile: (profileId) => { if (profileId) stopForProfile(profileId, 'chat_deleted') },
    runtime: rt,
    ipc,
    invoke,
    platform,
    acp,
    policy,
    guard,
    quarantine,
    profiles: profileSvc,
    providers,
    settings,
    hub,
    start: async () => {
      await platform.start()
    },
    dispose: async () => {
      if (disposed) return
      disposed = true
      clearInterval(sweepTimer)
      try {
        ent?.dispose() // the policy watcher, the export writer and the masker stop with the agent
      } catch (error) {
        onError('enterprise.dispose', error)
      }
      setTextScrubber(host, undefined)
      configureSearch(undefined)
      configureBrowserDataAccess(undefined)
      try {
        await rt.dispose()
      } catch (error) {
        onError('runtime.dispose', error)
      }
      subscriptions.dispose()
      guardWiring?.dispose()
      try {
        if (ownCloud) cloud.dispose() // a cloud the shell passed in is the shell's to dispose
      } catch (error) {
        onError('cloud.dispose', error)
      }
      try {
        // I4: every hosted coding-agent process is killed before the endpoint they talk to goes away
        await acp.dispose()
      } catch (error) {
        onError('acp.dispose', error)
      }
      try {
        await platform.dispose()
      } catch (error) {
        onError('platform.dispose', error)
      }
    },
  }
}

// --------------------------------------------------------------------------------------------------------------
// F's entry point: agent-main.cjs calls core.createAgentApp(deps) -> {invoke(name, payload, ctx), dispose()}.
// --------------------------------------------------------------------------------------------------------------

export interface AgentAppDeps {
  host: BrowserHost
  /** WIRE1: Acira's guard server wiring (desktop/agent/guard-wiring.cjs); absent = off, nothing is constructed. */
  guard?: AciraCoreOptions['guard']
  /** The hosts the browser's updater asks (agent-main passes them from update-hosts.cjs). */
  network?: { updateFeedHosts?: string[] }
  store: Store
  secrets?: SecretBox
  secretBox?: SecretBox
  emit(event: RunEvent): void
  emitChunk(chunk: ChunkEnvelope): void
  paths?: AciraCoreOptions['paths']
  services?: { probe?: ProbeLike | null; profileHost?: unknown; phoneServer?: PhoneServerLike | null; trackerMatcher?: TrackerMatcherLike | null }
  env?: Record<string, string | undefined>
  log?: unknown
  onError?(where: string, error: unknown): void
  createVaultFill?(hooks: VaultHooks): VaultFillLike | null
  loginItem?: LoginItemPort
  confirmConfigWrite?: AciraCoreOptions['confirmConfigWrite']
  /** G2 (AC-15c): override where the endpoint's address is published (default ~/.acira/mcp.json, or inside the isolated test data dir). */
  mcpDiscoveryFile?: string
  /** G2: opens an https page in an Acira tab (agent-main passes `openLink`): where a connector's sign-in page is shown. */
  /** R101: an AI plan sign-in finished / failed / was cancelled, or a plan was signed out (see AciraCoreOptions.onConnectionsChanged). */
  onConnectionsChanged?: AciraCoreOptions['onConnectionsChanged']
  openExternal?: AciraCoreOptions['openExternal']
  signInWindow?: AciraCoreOptions['signInWindow']
  /** QA only: a fake coding agent for a test profile (agent-main.cjs sets it only with a test data folder and a QA run); honoured only in an isolated run. */
  acp?: AciraCoreOptions['acp']
  openLink?: (url: string) => void | Promise<void>
  /** G2: optional extras for connector sign-in (hosted client metadata URL, redirect ports, client name). */
  connectorOAuth?: Partial<import('./mcp/client').OAuthHostDeps>
  /** I3: parsed desktop/agent/integrations-config.json (public values only). */
  integrationsConfig?: AciraCoreOptions['integrationsConfig']
  renderApprovalImage?: AciraCoreOptions['renderApprovalImage']
  pickElement?: AciraCoreOptions['pickElement']
  cloud?: Cloud
  cloudFor?: { make(profileId: string): Cloud; anonymous(): Cloud } // ACCT3
  appInfo?: { version?: string }
  /** The picture bytes of a stored replay frame, decrypted (the shell encrypts frames at rest): the evidence file embeds them. */
  readFrame?(runId: string, seq: number): Uint8Array | undefined
  /** RP-2: the stored (sealed) bytes of a frame, and the protected-frame service the shell made (core.createProtectedReplay). */
  readStoredFrame?(runId: string, seq: number): Uint8Array | undefined
  protectedReplay?: import('./replay/protected').ProtectedReplay
  appVersion?: string
  isCaptureWithheld?(tabId: string): boolean
  /** R101 SEC2: see AciraCoreOptions.siteFacts / twinTransport (agent-main.cjs passes the desktop's answers). */
  siteFacts?: AciraCoreOptions['siteFacts']
  twinTransport?: AciraCoreOptions['twinTransport']
}

export interface AgentApp {
  invoke(name: string, payload?: unknown, ctx?: IpcCtx): Promise<unknown>
  dispose(): Promise<void>
  core: AciraCore
}

/** The agent-main.cjs entry: composes the core, starts the platform (MCP server if enabled, scheduler) and returns the router. */
/** MCP4: a user-data folder is the main one only when it IS the exact default folder the shell names (`paths.mainUserData`): normalised, case-insensitive on Windows and macOS, no prefix match (a sibling or a sub-folder is another profile). Unknown main folder: not main. */
export function isMainUserData(userData: string, mainUserData: string | undefined, platform: string = process.platform): boolean {
  if (!mainUserData) return false
  const norm = (s: string): string => {
    const t = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '')
    return platform === 'linux' ? t : t.toLowerCase()
  }
  return norm(userData) === norm(mainUserData)
}

/** AC-15c: the discovery file and the Acira bridge program, from where the desktop shell says it lives. */
function discoveryOptions(deps: AgentAppDeps): Pick<AciraCoreOptions, 'mcpDiscoveryFile' | 'mcpBridge'> {
  const isolated = !!(deps.env?.ACIRA_BROWSER_TEST_DATA || deps.env?.ACIRA_AGENT_TEST)
  // MCP2: a profile / user-data folder that is not the person's main one (a second profile, a test build started with --user-data-dir) never writes the real home's file
  const other = !isolated && !!deps.paths?.userData && !isMainUserData(deps.paths.userData, deps.paths.mainUserData)
  const file = deps.mcpDiscoveryFile ?? (isolated || other ? (deps.paths?.dir ? joinPath(deps.paths.dir, 'mcp-discovery.json') : undefined) : defaultDiscoveryPath())
  let script = deps.paths?.agentDir ? joinPath(deps.paths.agentDir, 'acira-mcp-bridge.cjs') : undefined
  // Another program (Claude Desktop) launches the bridge by path: inside app.asar it cannot be, so the packaged build unpacks it (asarUnpack).
  if (script && /app\.asar[\\/]/.test(script)) {
    const unpacked = script.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
    if (existsSync(unpacked)) script = unpacked
  }
  const electron = !!(process.versions as { electron?: string }).electron
  // The installed app (Electron, not started as `electron <app>`): its own executable with --acira-mcp-bridge (RunAsNode is burned off there, and
  // the person may have no Node). Development: Electron-as-node or node, plus the script.
  const packaged = electron && (process as { defaultApp?: boolean }).defaultApp !== true
  const bridge = bridgeLaunch({ electron, packaged, execPath: process.execPath, ...(script ? { script } : {}) })
  return { ...(file ? { mcpDiscoveryFile: file } : {}), ...(bridge ? { mcpBridge: bridge } : {}) }
}

export async function createAgentApp(deps: AgentAppDeps): Promise<AgentApp> {
  const secrets = deps.secrets ?? deps.secretBox
  if (!secrets) throw new Error('createAgentApp needs deps.secrets')
  const loginItem: LoginItemPort | undefined = deps.loginItem ?? ((deps.host as unknown as { setLoginItem?: (enabled: boolean) => void }).setLoginItem
    ? { setLoginItem: (enabled) => (deps.host as unknown as { setLoginItem(enabled: boolean): void }).setLoginItem(enabled) }
    : undefined)
  const core = createAciraCore({
    host: deps.host,
    store: deps.store,
    secrets,
    emit: deps.emit,
    emitChunk: deps.emitChunk,
    ...(deps.onError ? { onError: (where, error) => deps.onError?.(where, error) } : {}),
    ...(deps.paths ? { paths: deps.paths } : {}),
    ...(deps.readFrame ? { readFrame: deps.readFrame } : {}),
    ...(deps.readStoredFrame ? { readStoredFrame: deps.readStoredFrame } : {}),
    ...(deps.protectedReplay ? { protectedReplay: deps.protectedReplay } : {}),
    ...(deps.appVersion ? { appVersion: deps.appVersion } : deps.appInfo?.version ? { appVersion: deps.appInfo.version } : {}),
    ...(deps.siteFacts ? { siteFacts: deps.siteFacts } : {}),
    ...(deps.twinTransport ? { twinTransport: deps.twinTransport } : {}),
    ...(deps.env ? { env: deps.env } : {}),
    // ENTERPRISE control 2: the machine-wide policy of the organisation (one shared instance; it stops watching when the agent is switched off)
    managed: sharedManaged({ log: (m) => deps.onError?.('managed', new Error(m)) }),
    ...(deps.services?.probe ? { probe: deps.services.probe } : {}),
    ...(deps.services?.trackerMatcher ? { trackerMatcher: deps.services.trackerMatcher } : {}),
    ...(deps.services?.phoneServer ? { phoneServer: deps.services.phoneServer } : {}),
    ...(deps.createVaultFill ? { createVaultFill: deps.createVaultFill } : {}),
    ...(loginItem ? { loginItem } : {}),
    ...(deps.onConnectionsChanged ? { onConnectionsChanged: (change: Parameters<NonNullable<AciraCoreOptions['onConnectionsChanged']>>[0]) => deps.onConnectionsChanged?.(change) } : {}),
    ...(deps.openExternal ? { openExternal: (url: string) => deps.openExternal?.(url) } : {}),
    ...(deps.signInWindow ? { signInWindow: deps.signInWindow } : {}),
    ...(deps.acp && (deps.env?.ACIRA_BROWSER_TEST_DATA || deps.env?.ACIRA_AGENT_TEST) ? { acp: deps.acp } : {}),
    ...(deps.confirmConfigWrite ? { confirmConfigWrite: deps.confirmConfigWrite } : {}),
    ...discoveryOptions(deps),
    ...(deps.openLink ? { connectorOAuth: { ...deps.connectorOAuth, openUrl: deps.openLink } } : {}),
    ...(deps.integrationsConfig ? { integrationsConfig: deps.integrationsConfig } : {}),
    ...(deps.renderApprovalImage ? { renderApprovalImage: deps.renderApprovalImage } : {}),
    ...(deps.pickElement ? { pickElement: deps.pickElement } : {}),
    ...(deps.cloud ? { cloud: deps.cloud } : {}),
    ...(deps.cloudFor ? { cloudFor: deps.cloudFor } : {}),
    ...(deps.guard ? { guard: deps.guard } : {}), // WIRE1: only when the shell found a configured guard endpoint
    ...(deps.network ? { network: deps.network } : {}),
    ...(deps.services?.profileHost && typeof (deps.services.profileHost as { createProfile?: unknown }).createProfile === 'function' ? { profileAdmin: deps.services.profileHost as NonNullable<AciraCoreOptions['profileAdmin']> } : {}),
    ...(deps.appInfo?.version ? { version: deps.appInfo.version } : {}),
  })
  await core.start()
  return { invoke: (name, payload, ctx) => core.invoke(name, payload, ctx), dispose: () => core.dispose(), core }
}

/** FLOW1: the words of a guard log line that carries no error object ("guard.reregistered", "guard.reregister_failed:network"): the reason is in the name itself; never a token, key or address. */
export function guardNote(what: string): Error {
  return new Error(`note: ${String(what).replace(/^guard\./, '').replace(/[_:]+/g, ' ').slice(0, 80)}`)
}
