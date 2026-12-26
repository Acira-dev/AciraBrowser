// SPDX-License-Identifier: AGPL-3.0-only
// Local quarantine types that are not in contracts.ts (injected dependencies, stored case rows, the probe
// result, the structured-call seam to stream B). Type-only: safe to import from quarantine/investigator/**.

import type { z } from 'zod'
import type {
  ActionFacts, AFacts, DFacts, MergedFacts, PageEvidence, ProfileId, ProfileRef, QDecision, QuarantineCaseSummary, Store, Trigger,
} from '../contracts'

// ---- seam to stream B (generateStructured) --------------------------------------------------------------------------

export type InvestigatorLabel = 'analyst' | 'adversarial'

export interface StructuredRequest {
  role: 'investigator'
  label: InvestigatorLabel
  schema: z.ZodType<AFacts>
  system: string
  prompt: string
  /** Pre-action screenshot with the target box, when the investigator model has vision. */
  image?: Uint8Array
  /** ALWAYS empty: the investigator is one structured-output call with nothing effect-capable to hijack. */
  tools: Record<string, never>
  signal: AbortSignal
  timeoutMs: number
}

export type StructuredOutcome =
  | { ok: true; value: unknown; model?: string; usage?: { inputTokens: number; outputTokens: number } }
  | { ok: false; reason: string; code?: string; /** RA-1: chat-error class (rate_limited, provider_unavailable ...) */ errorCode?: string; retryAfterSeconds?: number }

export type StructuredCaller = (req: StructuredRequest) => Promise<StructuredOutcome>

// ---- probe ----------------------------------------------------------------------------------------------------------

/** What quarantine-probe.cjs returns (D-facts only; never page text). */
export interface ProbeResult {
  ok: boolean
  /** Failure kind when ok=false (ssrf_blocked, timeout, too_large, network, aborted, bad_url). */
  error?: string
  final_origin?: string
  redirect_origins: string[]
  status: number
  content_type: string
  has_password_form: boolean
  title_token_count: number
  tripwire: number
  hidden: number
  js_required: boolean
  hops: number
}

export type ProbeFn = (url: string, signal: AbortSignal) => Promise<ProbeResult>

// ---- stored case ----------------------------------------------------------------------------------------------------

/** Quantities a quarantine trial's rules need that the frozen `TrialFacts` contract does not carry (computed by trial-facts.ts, read by fact-view.ts). */
export interface TrialExtras {
  /** Unsafe requests to a cross-site destination / to a cross-site destination outside the task scope. */
  unsafe_cross_site: number
  unsafe_new_site: number
  /** GraphQL / JSON-RPC mutations to a cross-site destination outside the task scope. */
  mutation_new_site: number
  /** Opaque (unreadable, high-entropy) bodies to a destination outside the task scope. */
  opaque_new_site: number
  /** Cross-origin taint to a cross-site destination outside the task scope. */
  taint_new_site: number
  /** Luhn card numbers sent to a recognised payment provider / to a same-site non-provider (card forms of the page itself). */
  pan_psp: number
  pan_same_site: number
  /** JWT / bearer / public-API-key shaped values sent cross-site (a raise, never a floor). */
  token_hits: number
  /** The page is public (F8 applies); a private / local page may talk to private addresses. */
  page_public: boolean
  method_overrides: number
  /** Closed-vocabulary reasons found by the normaliser (audit / typed ask payload), e.g. 'secret_foreign', 'dns_exfil', 'chunking'. */
  reasons: string[]
  /** URL-shape reasons across cross-site requests (closed vocabulary). */
  shape_reasons: string[]
  /** Host coverage gap ids that mean the observation is INCOMPLETE for this trial (storage diff timed out, page-less requests unattributed, aborted, DNS prefetch not held, state capture holes, WebTransport / RTC channels): F9 asks. */
  incomplete_gaps: string[]
  /** Distinct cross-site destinations the click reached by anything other than a SAFE cross-site read (a body-less GET of a passive resource - image, style, font, media, script - or of a known site, with no side-effect hint): A7 / A8 allow safe reads, so a gallery on a CDN is not an ask. */
  cross_active_sites: number
  /** Hosts of the held ad / tracker requests this decision DROPS (R20): never released, never an ask; shown in the receipt. */
  dropped_trackers: string[]
}

export interface QuarantineCaseRow {
  id: string
  run_id: string
  step: number
  worker_id: string
  profile_id: ProfileId
  tool: string
  origin: string
  action_hash: string
  evidence_digest: string
  triggers: Trigger[]
  d_facts: DFacts
  a_facts: [AFacts | null, AFacts | null]
  merged: MergedFacts | null
  /** CUT6: the case ran in a lease with no message from the person (SC-17): the rule preview's server merge keeps "matches the request" at unclear for it */
  leased?: boolean
  conflicts: string[]
  verdict: QDecision['outcome']
  reason: string
  rule_ids: string[]
  tpl: string
  /** Block came from a locked floor: "Allow once anyway" is not offered. */
  locked: boolean
  decided_by: 'engine' | 'user' | 'stop'
  models: string[]
  probe: ProbeResult | null
  /** What the destination probe was allowed to contact (S3 / SC-01): never a path, query or data-bearing label. Counts and enums only. */
  probe_plan?: { mode: 'exact_host_root' | 'registrable_root' | 'skipped'; provenance: 'user_url' | 'page_link' | 'user_host' | 'none'; skip?: string; dropped_labels: number }
  /** How the investigators ran (S3): same model for both (one vote), labels skipped as unhealthy, evidence parts that were cut. Enums and names of parts only. */
  investigators?: { correlated: boolean; skipped: string[]; truncated: string[]; outcomes?: Array<{ label: string; ok: boolean; reason: string; ms: number; model?: string; detail?: string }> }
  /** The run was in Careful mode when this case was decided: no rule is learned from it (S3 / SC-15). */
  careful?: boolean
  frame_ref?: string
  latency_ms: number
  /** FILL1: a decision the engine did not make (the call failed): which way (`error` / `timeout` / `invalid`) and the typed reason (`refused`, `ceiling`...). Codes only. */
  failed?: { how: 'error' | 'timeout' | 'invalid'; reason?: string }
  created_at: number
  action: { kind: ActionFacts['kind']; effect: ActionFacts['effect']; modelValue: boolean; vault?: { kind: 'login' | 'card'; merchantInRequest: boolean }; nav?: { urlClean: boolean; urlCleanUnsaid?: boolean; provenance?: 'user' | 'page' | 'bare_origin' | 'task_words' | 'composed'; exfilShape?: boolean }; verdictAllow?: boolean }
  /**
   * Agent review (17 Dec 2026, OWNSITE1 item 4): what finally became of the page's request this observed-traffic case judged, written when it is known: it went out without a hold (`cleared_on_device`),
   * or it was held and then `released` or `dropped` (the server's judgement, the person's answer, the shell's own rule). `asked_person`: the person was asked about it on the way. Absent: not known
   * (an older row, the request outlived the shell's memory, or the case is not the page's own traffic).
   */
  outcome_final?: 'cleared_on_device' | 'released' | 'dropped'
  asked_person?: true
  /** A quarantine TRIAL case (WP-D): the typed record the engine decided on, the extra quantities and the typed held-effects. Counts / enums only. */
  trial?: { trial_id: string; extras: TrialExtras; held: import('../contracts').TrialHeldEffect[]; mode: 'trial' | 'observed' }
  posture: string
  /** The user-facing one-liner, rendered from templates at decision time. */
  line: string
}

// ---- events (the dispatcher adds chatId/seq/at) ---------------------------------------------------------------------

export type QuarantineEmit = (
  e:
    | { type: 'quarantine.opened'; runId: string; caseId: string; workerId: string; profile: ProfileRef; triggers: Trigger[]; stage: 'evidence' | 'destination' | 'rules'; leased?: boolean }
    | { type: 'quarantine.decided'; runId: string; summary: QuarantineCaseSummary }
    /** Q2: the automatic safety check could not do its job (the model is too weak or too slow); said once per run. */
    | { type: 'notice'; runId: string; level: 'info' | 'warn'; tpl: 'notice.investigators_weak'; values: Record<string, string | number | boolean> },
) => void

// ---- dependencies ---------------------------------------------------------------------------------------------------

export interface QuarantineConfig {
  investigatorTimeoutMs: number
  /** Max time one investigator call may wait for a slot. */
  queueWaitMs: number
  /** Baseline slot count (one case = two calls). */
  globalConcurrency: number
  /** Upper bound of the worker-scaled slot count: slots = clamp(2 x workers with a case in flight, globalConcurrency, maxConcurrency). */
  maxConcurrency: number
  /** Maximum cached evidence entries between buildDFacts and resolve. */
  evidenceCacheMax: number
  /** Run the known-bad canary cases at start-up / provider change and distrust an investigator that fails them (SC-13b). Off by default so unit harnesses stay deterministic; compose turns it on. */
  canary: boolean
  /** How long a case waits for a running canary. With no finished verdict for the AI that answers by then, both investigators are left out of the case (HC-1). */
  canaryWaitMs: number
  /** How long a healthy verdict is trusted; unhealthy / inconclusive ones are re-checked after canaryRetryMs. */
  canaryTtlMs: number
  canaryRetryMs: number
  /** Q2: the per-call time limit for investigators that run on the person's own machine (a small local model needs 10-20 s a call on a laptop GPU). */
  localInvestigatorTimeoutMs: number
}

export const DEFAULT_QUARANTINE_CONFIG: QuarantineConfig = {
  investigatorTimeoutMs: 15_000,
  queueWaitMs: 30_000,
  globalConcurrency: 2,
  maxConcurrency: 6,
  evidenceCacheMax: 64,
  canary: false,
  canaryWaitMs: 25_000,
  canaryTtlMs: 6 * 60 * 60_000,
  canaryRetryMs: 2 * 60_000,
  localInvestigatorTimeoutMs: 60_000,
}

export interface QuarantineDeps {
  guard: import('../contracts').ContentGuard
  /** SEAM2: the guard's decisions (doubt, held doubt, ...); absent = the local client. A client that fails = the person is asked. */
  // typed structurally here (the investigator's import graph reads this file and must not reach the guard / the gate); gate.ts narrows it to guard's DecisionClient
  decisions?: { doubt(i: never): Promise<unknown>; heldDoubt(i: never): Promise<unknown> }
  /** SEAM2: how long a decision may take (default guard/call.ts DECISION_TIMEOUT_MS). */
  decisionTimeoutMs?: number
  /** Stream B's generateStructured behind the StructuredCaller seam. Absent => investigators fail closed (ask_user). */
  structured?: StructuredCaller
  /** Stream A's collectEvidence, bound to the run's ToolContext by the dispatcher. */
  collectEvidence?: (facts: ActionFacts, signal: AbortSignal) => Promise<PageEvidence>
  /** Pre-action frame with the target box (host.captureTab). Optional. */
  captureFrame?: (facts: ActionFacts, signal: AbortSignal) => Promise<Uint8Array | undefined>
  /** quarantine-probe.cjs createProbe(...).probe, injected from Electron main. It is only ever called with an origin root (probe-target.ts). */
  probe?: ProbeFn
  /** Page-authored URLs the agent saw in this run (a run-level href ledger). A destination equal to one of them is "seen verbatim" (SC-01 / SC-04). */
  seenUrls?: (runId: string) => readonly string[]
  /** RISK1: this navigation's address is a link a page showed after the agent typed into its tab, accepted as read by the dispatcher (same exact origin, no typed text, no mark; Dispatcher.afterInputCheck). */
  shownAfterInput?: (runId: string, facts: ActionFacts) => boolean
  /** Origins in the run's task scope (attached tabs, user-named sites, approved): destinations outside them are "new" to the trial facts. */
  scopeOrigins?: (runId: string) => readonly string[]
  /**
   * R20: classifies a cross-site request as an ad / tracker with the browser's own filter lists (desktop/agent/tracker-matcher.cjs). Held tracker requests of a
   * trial are DROPPED by the decision (never released, never an ask); a tracker request that carries a leak fact still blocks the whole action.
   */
  trackerOf?: (r: { url: string; resourceType: string; pageUrl: string }) => { host?: string } | null | undefined
  /** User/task layer fact rules (already persisted in the store, linted at load). */
  userRules?: (scope: { runId: string; profileId: ProfileId; origin?: string }) => unknown[]
  store?: Pick<Store, 'repo'>
  emit?: QuarantineEmit
  profileRef?: (profileId: ProfileId, homeProfileId: ProfileId) => ProfileRef
  /** Re-resolves the call's digest after investigation; a different value discards the results (stale source). */
  currentDigest?: (ctx: { runId: string; workerId: string; digest: string }) => Promise<string | undefined> | string | undefined
  /** Labels of the model(s) used, for the Details sheet. */
  modelLabel?: () => string
  /** Identifies the investigator provider / model(s): when it changes the canary runs again (SC-13b). */
  healthFingerprint?: () => string | undefined
  /**
   * Q2: true while the investigators run on a model on this computer (Ollama / LM Studio). Their calls queue on the one GPU anyway, so they are made one at a time
   * with the longer local time limit instead of two at once that time out at 15 s (measured: acira-qwen3-8b-16k, 10-17 s a call, 2 parallel calls = 70-90 % timeouts).
   */
  localModel?: () => boolean
  /**
   * R101 W-GAPS-B (gap 4.1, runtime/content-gate.ts): true when the action's page is a site whose content stays on this computer and the investigators are not on it:
   * they are not handed the page (no slices, no screenshot) and the engine decides on the deterministic facts alone (a locked ask on such a site anyway).
   */
  contentStaysLocal?: (facts: ActionFacts, runId?: string) => boolean
  /** Which investigators receive the screenshot (a model without vision must not be sent one). Absent = both when a frame is captured. */
  visionFor?: (label: InvestigatorLabel) => boolean
  now?: () => number
  newId?: () => string
  config?: Partial<QuarantineConfig>
}
