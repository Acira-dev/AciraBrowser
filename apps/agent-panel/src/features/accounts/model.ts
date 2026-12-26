// SPDX-License-Identifier: AGPL-3.0-only
// Pure view-model for stream E's panel features (consent card, badge, Account access list). No React, no IPC.
// The panel imports agent-core types only; these four shapes mirror packages/agent-core/src/profiles/types.local.ts
// (GrantEdits, GrantAnswerResult, PendingGrantView, GrantView) and are what `grants.answer` / `grants.list` carry.
import type { Grant, GrantOp, GrantRequest, ProfileRef, RunEvent } from '@contracts'

import { tr, listFacts } from '../../ui/tr'
import { inWords, spanWords } from '../../ui/units'
export type GrantExpiry = 'task' | '1h' | '24h'

export interface StandingGrantInput {
  homeProfileId: string
  targetProfileId: string
  sites: string[]
  ops: GrantOp[]
  flowTargetToHome?: boolean
  flowHomeToTarget?: boolean
  expiry: '1h' | '24h' | 'schedule'
  /** expiry 'schedule' (XP-3): the schedule this access belongs to, and how many days it lasts (1-30). */
  scheduleId?: string
  days?: number
}

export interface GrantEdits {
  profileName?: string
  useProfileId?: string
  addAccount?: { email: string; name?: string }
  standing?: StandingGrantInput
  sites?: string[]
  ops?: GrantOp[]
  flowTargetToHome?: boolean
  flowHomeToTarget?: boolean
  expiry?: GrantExpiry
  maxTabs?: number
}

export type GrantAnswerResult =
  | { ok: true; decision: 'allowed' | 'denied'; grant?: Grant }
  | { ok: false; code: string; message: string }

/** The offer behind an add-account card (`request.target.profileId` starts with NEW_ACCOUNT_PREFIX). */
export interface AddAccountOffer {
  email: string
  suggestedName: string
  /** Host of the sign-in page Acira will open (shown before the person agrees). */
  signInHost?: string
  candidates: Array<{ profileId: string; name: string; emailMasked?: string }>
}

export const NEW_ACCOUNT_PREFIX = 'new-account:'

export const isAddAccountRequest = (r: Pick<GrantRequest, 'target'>): boolean => r.target.profileId.startsWith(NEW_ACCOUNT_PREFIX)

export interface PendingGrantView {
  request: GrantRequest
  home: ProfileRef
  addAccount?: AddAccountOffer
  /** Full emails for the trusted card only; events carry masked ones. */
  targetEmail?: string
  homeEmail?: string
  /** NEW-D: the request comes from an outside agent (MCP) or a scheduled run, not from the person's own chat: the card says who asks and offers "when this task ends" only. */
  requestedBy?: RequestedBy
  createdAt: number
}

export type RequestedBy = { kind: 'mcp'; client: string } | { kind: 'schedule'; scheduleId: string }

export interface GrantView {
  grant: Grant
  state: 'active' | 'expired' | 'revoked'
}

export interface ProfileSummary {
  profileId: string
  name: string
  color?: string
  email?: string
  emailMasked?: string
  /** PRO-1: accounts seen signed in on this profile's pages / tab titles (masked) that differ from the recorded e-mail. */
  detectedMasked?: string[]
  isActive: boolean
}

export interface MultiAccountNote {
  profileId: string
  profileName: string
  origin: string
  accounts: string[]
}

/** `grants.list`. `profiles` and `multiAccount` are absent in older mains: read them with `listing()`. */
export interface GrantList {
  pending: PendingGrantView[]
  grants: GrantView[]
  profiles?: ProfileSummary[]
  multiAccount?: MultiAccountNote[]
}

export function listing(raw: GrantList | undefined | null): Required<GrantList> {
  return { pending: raw?.pending ?? [], grants: raw?.grants ?? [], profiles: raw?.profiles ?? [], multiAccount: raw?.multiAccount ?? [] }
}

// ---- ops <-> the three checkboxes -------------------------------------------------------------------------------

export interface OpChoices {
  /** "Click and type (send, pay, delete still ask)": interact + commit, commits keep going through Ask. */
  interact: boolean
  /** "Sign in with saved password". */
  login: boolean
}

/** Reading is always part of a grant (nothing else works without it); the card shows it checked and locked. */
export function choicesFromOps(ops: readonly GrantOp[]): OpChoices {
  return { interact: ops.includes('interact') || ops.includes('commit'), login: ops.includes('login_fill') }
}

export function opsFromChoices(c: OpChoices): GrantOp[] {
  return ['read', ...(c.interact ? (['interact', 'commit'] as const) : []), ...(c.login ? (['login_fill'] as const) : [])]
}

// ---- sites -----------------------------------------------------------------------------------------------------

/** "mail.google.com, accounts.google.com" (hosts; wildcard kept as *.example.com). */
export function sitesToText(sites: readonly string[]): string {
  return listFacts(sites.map(displaySite))
}

export function displaySite(site: string): string {
  const w = /^https:\/\/\*\.(.+)$/.exec(site)
  if (w) return `*.${w[1]}`
  try {
    const u = new URL(site)
    // a clear-text site is shown WITH its scheme (the card used to show just the host, so "http://mail.example" read as https); this computer and dev hosts stay short
    const local = /^(localhost|.*\.localhost|.*\.test|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/i.test(u.hostname)
    return u.protocol === 'http:' && !local ? `http://${u.host}` : u.host || site
  } catch {
    return site
  }
}

/** Splits what the user typed. Validation is main's (the panel has no runtime agent-core code); empty entries are dropped. */
export function parseSites(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[\s,;]+/)) {
    const s = part.trim()
    if (s && !out.includes(s)) out.push(s)
  }
  return out.slice(0, 10)
}

// ---- expiry ----------------------------------------------------------------------------------------------------

export const EXPIRY_OPTIONS: ReadonlyArray<{ value: GrantExpiry; label: string; allow: string }> = [
  { value: 'task', label: tr("pn.accounts.model.whenThisTaskEnds"), allow: tr("pn.approvals.ApprovalCard.allowForThisTask") },
  { value: '1h', label: tr("pn.accounts.model.1Hour"), allow: tr("pn.accounts.model.allowFor1Hour") },
  { value: '24h', label: tr("pn.accounts.model.24Hours"), allow: tr("pn.accounts.model.allowFor24Hours") },
]

export const allowLabel = (e: GrantExpiry): string => EXPIRY_OPTIONS.find(o => o.value === e)?.allow ?? 'Allow'

// ---- provider disclosure ---------------------------------------------------------------------------------------

export interface ProviderLite {
  kind?: string
  model?: string
  label?: string
  local?: boolean
}

const PROVIDER_NAME: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', openrouter: 'OpenRouter' }

/** One plain sentence: where page text from the other account goes. Never claims more than it knows. */
export function providerDisclosure(accountName: string, provider: ProviderLite | undefined): string {
  if (!provider || !provider.kind) return tr("pn.accounts.model.pageTextFromWillBe2", { accountName: accountName })
  if (provider.kind === 'ollama' || provider.kind === 'lmstudio' || provider.local) {
    return tr("pn.accounts.model.pageTextFromStaysOn", { accountName: accountName, model: provider.label || provider.model || 'local model' })
  }
  const name = PROVIDER_NAME[provider.kind] ?? provider.label ?? tr("pn.accounts.model.yourAiProvider")
  return tr("pn.accounts.model.pageTextFromWillBe", { accountName: accountName, name: name, model: provider.model ? ` (${provider.model})` : '' })
}

// ---- consent card state ----------------------------------------------------------------------------------------

export type ConsentStatus = 'pending' | 'allowed' | 'denied' | 'closed'

/** Folds the run's later events into what happened to this card. `pending` = main still waits for the answer. */
export function consentStatus(request: GrantRequest, isPending: boolean, later: readonly RunEvent[]): ConsentStatus {
  // A later event for this request is authoritative even if the shell has not cleared its pending slot yet.
  for (const e of later) {
    if (e.type === 'grant.changed' && e.change === 'created' && e.grant.target.profileId === request.target.profileId) return 'allowed'
    if (e.type === 'notice' && e.tpl === 'profile.request_closed' && e.values?.requestId === request.requestId) {
      return e.values?.outcome === 'denied' ? 'denied' : 'closed'
    }
  }
  return isPending ? 'pending' : 'closed'
}

export const STATUS_TEXT: Record<Exclude<ConsentStatus, 'pending'>, string> = {
  allowed: tr("al.d.allowed"),
  denied: tr("pn.accounts.model.notAllowed"),
  closed: tr("pn.accounts.model.closedWithoutAnAnswer"),
}

/**
 * Audit 99 APQ-10: this request is a repeat of one the person already refused in the same run: an earlier `grant.requested` of the run for the same
 * account whose card was closed without a grant (denied, or closed unanswered). `events` is the run's events in order. Presentation only: it changes
 * a sentence on the card and the default focus (already Don't allow); nothing about what a grant is or how it is answered.
 */
export function isRepeatOfRefusal(request: GrantRequest, events: readonly RunEvent[]): boolean {
  const own = events.findIndex(x => x.type === 'grant.requested' && x.request.requestId === request.requestId)
  for (let i = 0; i < (own < 0 ? events.length : own); i++) {
    const e = events[i]!
    if (e.type !== 'grant.requested' || e.request.requestId === request.requestId || e.request.target.profileId !== request.target.profileId) continue
    const status = consentStatus(e.request, false, events.slice(i + 1))
    if (status === 'denied' || status === 'closed') return true
  }
  return false
}

/** The banner and default focus rule: the model asked and the account or site is not in what the user wrote. */
export function isNotInRequest(request: GrantRequest): boolean {
  return request.source === 'agent' && !request.inUserRequest
}

export function opsSummary(ops: readonly GrantOp[]): string {
  const c = choicesFromOps(ops)
  const parts = [tr("pn.accounts.AccountForms.readPages")]
  if (c.interact) parts.push(tr("pn.accounts.model.clickAndTypeSendPay"))
  if (c.login) parts.push('sign in with a saved password')
  if (ops.includes('card_fill')) parts.push('fill a saved card')
  return listFacts(parts)
}

export interface GrantRowModel {
  id: string
  target: ProfileRef
  sites: string
  ops: string
  expires: string
  state: GrantView['state']
  scopeText: string
  canRevoke: boolean
  flows: string[]
  /** Who may use it: "Tasks in Personal may use Work" (UX pass FC, U3-37). */
  who: string
}

export function grantRow(view: GrantView, now: number): GrantRowModel {
  const g = view.grant
  const left = g.expiresAt - now
  const expires =
    view.state === 'revoked'
      ? tr("pn.accounts.GrantsList.turnedOff")
      : view.state === 'expired' || left <= 0
        ? tr("pn.run.labels.expired")
        : g.scope === 'task'
          ? left < 60_000 ? tr('pn.accounts.model.untilThisTaskEndsUnderMinute') : tr("pn.accounts.model.untilThisTaskEndsAt", { left: spanWords(left) })
          : left < 60_000 ? tr('pn.accounts.model.expiresUnderMinute') : tr("pn.accounts.model.expiresIn", { left: inWords(left) })
  const flows = g.flows.map(f => tr("pn.accounts.model.copyingData", { name: f.from === g.target.profileId ? `${g.target.name} to ${g.home.name}` : `${g.home.name} to ${g.target.name}` }))
  return {
    id: g.id,
    target: g.target,
    sites: sitesToText(g.sites),
    ops: opsSummary(g.ops),
    expires,
    state: view.state,
    scopeText: g.scope === 'task' ? tr("pn.chat.Dock.thisTask") : 'Saved',
    who: tr("pn.accounts.model.tasksInMayUse", { name: g.home.name, name2: g.target.name }),
    canRevoke: view.state === 'active',
    flows,
  }
}

// ---- add-account card state ---------------------------------------------------------------------------------------

export type AddAccountState = 'pending' | 'creating' | 'sign_in' | 'added' | 'denied' | 'failed' | 'closed'

/** What happened to an add-account card, from the notices that followed it (main emits them; nothing is assumed). */
export function addAccountState(request: GrantRequest, isPending: boolean, later: readonly RunEvent[]): AddAccountState {
  let step: AddAccountState | undefined
  for (const e of later) {
    if (e.type !== 'notice' || e.values?.requestId !== request.requestId) continue
    if (e.tpl === 'profile.request_closed') {
      const o = e.values?.outcome
      return o === 'added' || o === 'existing' ? 'added' : o === 'denied' ? 'denied' : o === 'failed' ? 'failed' : 'closed'
    }
    if (e.tpl === 'profile.add_account_failed') return 'failed'
    if (e.tpl === 'profile.add_account_step') step = e.values?.step === 'sign_in' ? 'sign_in' : 'creating'
  }
  if (step) return step
  return isPending ? 'pending' : 'closed'
}

export const ADD_ACCOUNT_STATE_TEXT: Record<Exclude<AddAccountState, 'pending'>, string> = {
  creating: tr("pn.accounts.model.creatingTheAccount"),
  sign_in: tr("pn.accounts.model.signInInTheNew"),
  added: tr("pn.accounts.model.accountAdded"),
  denied: tr("extensionReinstall.notAdded"),
  failed: tr("pn.accounts.model.theAccountCouldNotBe"),
  closed: tr("pn.accounts.model.closedWithoutAnAnswer"),
}

// ---- Settings: per-account rules and forms -----------------------------------------------------------------------

/** The kinds of action a person may set a rule for in one account (plain words; main re-validates and refuses locked ones). */
export const ACCOUNT_RULE_CLASSES: ReadonlyArray<{ value: string; label: string }> = [
  { value: '*', label: tr("pn.accounts.model.anything") },
  { value: 'input_text', label: tr("pn.accounts.model.typeText") },
  { value: 'click', label: tr("al.g.click") },
  { value: 'submit_form', label: tr("say.act.submit_form.wanted") },
  { value: 'send_message', label: tr("say.act.send_message.wanted") },
  { value: 'post_public', label: tr("say.act.post_public.wanted") },
  { value: 'purchase', label: tr("pn.accounts.model.buySomething") },
  { value: 'delete', label: tr("workspaces.deleteShort") },
  { value: 'file_upload', label: tr("say.act.file_upload.wanted") },
  { value: 'file_download', label: tr("say.act.file_download.wanted") },
]

export const classWord = (c: string): string => ACCOUNT_RULE_CLASSES.find(x => x.value === c)?.label ?? c.replace(/_/g, ' ')

/** What `grants.answer` said, as a sentence for the person. */
export function answerProblem(r: GrantAnswerResult | undefined): string | undefined {
  if (!r || r.ok) return undefined
  switch (r.code) {
    case 'exists':
      return tr("pn.accounts.model.aProfileForThisAccount")
    case 'invalid_account':
      return tr("pn.accounts.model.enterTheEmailOfThe")
    case 'unavailable':
      return r.message || tr("pn.accounts.model.thisIsNotAvailableRight")
    case 'untrusted_sender':
      return tr("pn.accounts.model.onlyTheAciraPanelCan")
    default:
      return r.message || tr("pn.accounts.model.thatWasNotAccepted")
  }
}

/** Standing access always has an end: 1 hour or 24 hours. */
export const STANDING_EXPIRY: ReadonlyArray<{ value: '1h' | '24h' | 'schedule'; label: string }> = [
  { value: '1h', label: tr("pn.accounts.model.1Hour") },
  { value: '24h', label: tr("pn.accounts.model.24Hours") },
  { value: 'schedule', label: tr("pn.accounts.model.oneScheduledTaskUpTo") },
]
