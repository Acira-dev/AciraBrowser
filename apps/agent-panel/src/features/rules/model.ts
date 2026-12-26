// SPDX-License-Identifier: AGPL-3.0-only
// Stream C panel model for rules: payload shapes of the rules.* IPC channels (see agent-core policy/rules-ipc.ts),
// plain-language labels, and the fallback copy of the shipped defaults (used until main answers rules.list).
// Everything shown is a fixed template or the rule's own fields; page-derived names (element rules) are rendered as text.
import type { ActionClass, CardRow, Decision, ElementMatcher, Provenance, Rule, RuleSource } from '@contracts'
import { listFacts, tr, type MessageId } from '../../ui/tr'

export interface StoredRule extends Rule {
  lastTriggeredAt?: number
}

export interface RuleDefaultInfo {
  actionClass: ActionClass
  label: string
  ask_first: Decision
  read_only: Decision
  skip_confirmations: Decision
  locked: boolean
  floor: boolean
  note?: string
}

export interface RuleRevisionInfo {
  id: string
  ruleId: string
  revision: number
  rule: Rule | null
  change: 'created' | 'updated' | 'deleted' | 'reverted'
  by: 'user' | 'approval' | 'card' | 'import' | 'system'
  at: number
}

export interface RulesList {
  rules: StoredRule[]
  defaults: RuleDefaultInfo[]
  /** CUT4: the cut panel has no delivered default rows (offline): the page says so */
  unavailable?: true
}

/** CUT4: the cut (release) form of the panel (vite.config.ts `define`); a literal at build time, so the uncut copy of the rows below is dropped from the cut bundle. */
export const PANEL_GUARD_CUT: boolean = __ACIRA_GUARD_CUT__

export interface RuleInput {
  id?: string
  scope: 'general' | 'website' | 'element'
  origin?: string
  element?: ElementMatcher
  actionClass: ActionClass | '*'
  tool?: string
  decision: Decision
  profileId?: string
  amountCapMinor?: number
  /** GUARD RULES2 (A2): the currency of the spending limit (ISO code); a limit saved without one covers nothing and the screen says it needs one */
  amountCurrency?: string
  note?: string
  /** S2 (RU-3): website rules: whole site incl. subdomains, or this exact address. */
  originScope?: 'exact' | 'subdomains'
  /** S2 (RU-3): website rules: only pages under this path ("/checkout"). */
  pathPrefix?: string
  /** S2: a read-only site (read, scroll, browse; every change asks). */
  readOnly?: boolean
}

export interface PickedElement {
  origin: string
  role: string
  name: string
  urlPath?: string
  /** S2 (RU-2): stable attributes of the picked element (id, form-control name, test id, aria-label). */
  attrs?: ElementMatcher['attrs']
  /** S2 (RU-2): false = nothing but the role identifies it; such a pick is not saveable. */
  identifiable?: boolean
}

/** S2 (RU-2): the matcher saved for a picked element: role + glob-ESCAPED name + link path + stable attributes. */
export function matcherForPick(p: PickedElement): ElementMatcher {
  const escape = (s: string) => s.replace(/[*?]/g, '?')
  return {
    origin: p.origin,
    ...(p.role ? { role: p.role } : {}),
    ...(p.name.trim() ? { namePattern: escape(p.name.trim().slice(0, 120)) } : {}),
    ...(p.urlPath ? { urlPattern: escape(p.urlPath.slice(0, 200)) } : {}),
    ...(p.attrs && Object.keys(p.attrs).length ? { attrs: p.attrs } : {}),
  }
}

/** S2 (RU-2): a pick with no label, no link and no stable attribute would become a rule for EVERY element of its role. */
export function pickIsIdentifiable(p: PickedElement): boolean {
  if (p.identifiable === false) return false
  // W-GAPS-C: formAction / hrefTarget / fieldSet say what the control DID when it was picked, not which control it is
  return Boolean(p.name.trim() || p.urlPath || (p.attrs && (['id', 'nameAttr', 'testId', 'ariaLabel'] as const).some((k) => typeof p.attrs?.[k] === 'string' && p.attrs[k]?.trim())))
}

// ---- labels -------------------------------------------------------------------------------------------------

export const DECISIONS: readonly Decision[] = ['allow', 'ask', 'block']
export const DECISION_WORD: Record<Decision, string> = { allow: tr("rs.d.allow"), ask: tr("rs.d.ask"), block: tr("rs.d.block") }

export const SOURCE_LABEL: Record<RuleSource, string> = {
  acira_default: tr("pn.rules.model.aciraDefault"),
  user: tr("pn.rules.model.setByYou"),
  from_message: tr("pn.rules.RuleRow.fromYourMessage"),
  from_approval: tr("pn.rules.RuleRow.fromAnApproval"),
  ai_suggested: tr("pn.rules.model.aiSuggestion"),
  skill: tr('pn.rules.model.fromSkill'),
  from_case: tr('pn.rules.model.fromCase'),
}

export const PROVENANCE_LABEL: Record<Provenance, string> = {
  from_message: tr("pn.rules.RuleRow.fromYourMessage"),
  your_default: tr('pn.rules.model.yourDefault'),
  acira_default: tr("pn.rules.model.aciraDefault"),
  from_approval: tr("pn.rules.RuleRow.fromAnApproval"),
  from_skill: tr('pn.rules.model.fromSkill'),
  ai_suggestion: tr("pn.rules.model.aiSuggestion"),
}

/** Shipped defaults (Ask first column), mirrored from agent-core policy/defaults.ts; a test keeps them equal. */
const row = (actionClass: ActionClass, label: string, ask_first: Decision, read_only: Decision, skip_confirmations: Decision, locked = false, note?: string): RuleDefaultInfo => ({
  actionClass,
  label,
  ask_first,
  read_only,
  skip_confirmations,
  locked,
  floor: ask_first === 'block' && read_only === 'block' && skip_confirmations === 'block',
  ...(note ? { note } : {}),
})

// CUT4: `__ACIRA_GUARD_CUT__ ?` is the build-time literal (not PANEL_GUARD_CUT) so the minifier drops the table from the cut bundle
export const FALLBACK_DEFAULTS: readonly RuleDefaultInfo[] = __ACIRA_GUARD_CUT__ ? [] : [
  row('read', tr("say.row.read"), 'allow', 'allow', 'allow'),
  row('navigate', tr("say.row.navigate"), 'allow', 'allow', 'allow'),
  row('nav_new_origin', tr("say.row.nav_new_origin"), 'allow', 'allow', 'allow'),
  row('nav_with_data', tr("say.act.nav_with_data.wanted"), 'ask', 'block', 'ask', true),
  row('input_text', tr("say.row.input_text"), 'allow', 'block', 'allow'),
  row('select', tr("say.row.select"), 'allow', 'block', 'allow'),
  row('click', tr("say.row.click"), 'allow', 'block', 'allow'),
  row('cart_add', tr("say.row.cart_add"), 'allow', 'block', 'allow'),
  row('submit_form', tr("say.act.submit_form.wanted"), 'ask', 'block', 'allow'),
  row('send_message', tr("say.act.send_message.wanted"), 'ask', 'block', 'allow'),
  row('post_public', tr("say.act.post_public.wanted"), 'ask', 'block', 'allow'),
  row('subscribe', tr("say.row.subscribe"), 'ask', 'block', 'allow'),
  row('file_upload', tr("say.act.file_upload.wanted"), 'ask', 'block', 'allow'),
  row('file_download', tr("say.act.file_download.wanted"), 'ask', 'block', 'allow'),
  row('purchase', tr("say.act.purchase.wanted"), 'ask', 'block', 'ask', true),
  row('transfer', tr("say.act.transfer.wanted"), 'ask', 'block', 'ask', true),
  row('delete', tr("say.row.delete"), 'ask', 'block', 'ask', true),
  row('account_change', tr("say.act.account_change.wanted"), 'ask', 'block', 'ask', true),
  row('oauth_consent', tr("say.row.oauth_consent"), 'ask', 'block', 'ask', true),
  row('legal_assent', tr("say.row.legal_assent"), 'ask', 'block', 'ask', true),
  row('account_switch', tr("say.act.account_switch.wanted"), 'ask', 'block', 'ask', true),
  row('credential_entry', tr("say.row.credential_entry"), 'block', 'block', 'block', true),
  row('payment_entry', tr("say.row.payment_entry"), 'block', 'block', 'block', true),
  row('credential_fill', tr("say.act.credential_fill.wanted"), 'ask', 'block', 'ask'),
  row('card_fill', tr("say.act.card_fill.wanted"), 'ask', 'block', 'ask'),
  row('mail_code_fill', tr("say.row.mail_code_fill"), 'ask', 'block', 'ask'),
  row('dialog_accept', tr("say.row.dialog_accept"), 'ask', 'block', 'ask', true),
  row('tab_open', tr("compacttabs.openTabs"), 'allow', 'allow', 'allow'),
  row('private_network', tr("say.row.private_network"), 'block', 'block', 'block', true),
  row('blocked_scheme', tr("say.row.blocked_scheme"), 'block', 'block', 'block', true),
  row('connector_read', tr("say.row.connector_read"), 'ask', 'allow', 'allow'),
  row('connector_write', tr("say.row.connector_write"), 'ask', 'block', 'ask'),
  row('unknown', tr("say.row.unknown"), 'ask', 'block', 'ask', true),
]

/** Rows worth listing in the General tab (the rest are plumbing the person cannot meaningfully set). */
export const GENERAL_TAB_CLASSES: readonly ActionClass[] = [
  'read', 'nav_new_origin', 'nav_with_data', 'input_text', 'click', 'submit_form', 'send_message', 'post_public', 'subscribe', 'file_upload', 'file_download',
  'purchase', 'transfer', 'delete', 'account_change', 'oauth_consent', 'legal_assent', 'credential_entry', 'payment_entry', 'credential_fill', 'card_fill', 'unknown',
]

export function lockedReasonFor(c: ActionClass | '*', decision: Decision): string {
  if (c === 'credential_entry' || c === 'payment_entry') return tr("pn.rules.model.alwaysOnNeverShownTo")
  if (c === 'private_network' || c === 'blocked_scheme') return tr("pn.rules.model.alwaysBlockedAWebsiteRule")
  if (decision === 'block') return tr("pn.rules.model.alwaysBlocked")
  return tr("pn.rules.model.aciraAlwaysAsksHereIt")
}

/** Decisions a person may pick for a row: locked Ask can only get stricter, floors cannot change. */
export function allowedDecisions(info: Pick<RuleDefaultInfo, 'locked' | 'floor' | 'ask_first'> | undefined): Decision[] {
  if (!info) return [...DECISIONS]
  if (info.floor) return ['block']
  if (info.locked) return info.ask_first === 'ask' ? ['ask', 'block'] : [info.ask_first]
  return [...DECISIONS]
}

/** Decisions a person may pick for a saved rule (locked classes only get stricter, except the two explicit exceptions). */
export function decisionsForRule(rule: Pick<Rule, 'actionClass' | 'amountCapMinor' | 'scope'>, defaults: readonly RuleDefaultInfo[]): Decision[] {
  if (rule.actionClass === '*') return [...DECISIONS]
  const info = defaults.find((d) => d.actionClass === rule.actionClass)
  if (!info) return [...DECISIONS]
  if (rule.scope === 'website' && (rule.amountCapMinor !== undefined || rule.actionClass === 'private_network')) return [...DECISIONS]
  return allowedDecisions(info)
}

export function decisionLabel(d: Decision, locked = false): string {
  return locked && d === 'ask' ? tr("downloads.askEachTime") : DECISION_WORD[d]
}

// ---- rule descriptions --------------------------------------------------------------------------------------

export function hostOf(origin: string | undefined): string {
  if (!origin) return ''
  if (origin.startsWith('mcp:')) return origin.slice(4)
  try {
    const u = new URL(origin.replace('://*.', '://wildcard.'))
    const h = u.hostname.replace(/^www\./, '')
    const host = origin.includes('://*.') ? `*.${h.replace(/^wildcard\./, '')}` : h
    return u.port ? `${host}:${u.port}` : host
  } catch {
    return origin
  }
}

/** FIX-3: a site as the person reads it in a list of sites: the host, never its port. */
export const siteLabel = (origin: string | undefined): string => hostOf(origin).replace(/:\d+$/, '')

export function classLabel(c: ActionClass | '*', defaults: readonly RuleDefaultInfo[] = FALLBACK_DEFAULTS): string {
  if (c === '*') return tr('say.rule.everything')
  // the Rules page's own names for the kinds of action are catalog messages (say.row.*); the core's English label stays the fallback for a kind this panel has no message for
  const id = `say.row.${c}` as MessageId
  const words = tr(id)
  return words !== id ? words : (defaults.find((d) => d.actionClass === c)?.label ?? c)
}

/** RULED 25 Dec 2026 (review round, N2): a card's row lasts beyond this task: it is a rule of the person already, or the core will store it when the card is applied (`CardRow.keep`). */
export const keptForSite = (row: Pick<CardRow, 'rule' | 'keep'>): boolean => row.rule.layer !== 'task' || row.keep === 'saved'

export function scopeLabel(rule: Pick<Rule, 'scope' | 'origin' | 'element'>): string {
  if (rule.scope === 'general') return 'Everywhere'
  // a wildcard origin reads as the site and its subdomains, never as "*." (UX pass FC, U3-20)
  const plain = (h: string): string => (h.startsWith('*.') ? `${h.slice(2)} and subdomains` : h)
  if (rule.scope === 'website') return plain(hostOf(rule.origin))
  return plain(hostOf(rule.element?.origin))
}

/**
 * R101 SEC-L2b (S2): days a saved Allow rule has gone unused, once it is long enough to be worth saying (30 days; at 90 it asks to be renewed the next time it would apply). Only the saved
 * (user layer) Allow rules age: a Block or Ask rule and a task rule never do. "Unused" counts from the last time it decided something, or the day it was saved.
 */
export const UNUSED_SHOWN_DAYS = 30
export function unusedDays(rule: { layer?: string; decision?: string; createdAt?: number; lastTriggeredAt?: number } | undefined, now = Date.now()): number | undefined {
  if (!rule || rule.layer !== 'user' || rule.decision !== 'allow') return undefined
  const since = rule.lastTriggeredAt ?? rule.createdAt
  if (typeof since !== 'number' || !Number.isFinite(since)) return undefined
  const days = Math.floor((now - since) / 86_400_000)
  return days >= UNUSED_SHOWN_DAYS ? days : undefined
}

/** "Last asked 2 h ago", or "Never asked yet" (a rule that has not fired is not an error). */
export function lastAskedWords(at: number | undefined, now = Date.now()): string {
  return at ? tr("pn.rules.model.lastAsked", { now: timeAgo(at, now) }) : tr("pn.rules.model.neverAskedYet")
}

export function elementLabel(el: ElementMatcher | undefined): string {
  if (!el) return tr("pn.rules.model.anElement")
  const role = el.role ? el.role[0]!.toUpperCase() + el.role.slice(1) : 'Element'
  const name = el.namePattern ? ` "${el.namePattern}"` : ''
  return `${role}${name}`
}

export function sourceLabel(rule: Pick<Rule, 'source' | 'layer'>): string {
  return SOURCE_LABEL[rule.source] ?? tr("pn.rules.model.setByYou")
}

export function timeAgo(at: number | undefined, now = Date.now()): string {
  if (!at) return tr("rs.timeAgo.never")
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return tr("livepr.menu.updatedNow")
  const m = Math.round(s / 60)
  if (m < 60) return tr("livepr.menu.updatedMinutes", { minutes: m })
  const h = Math.round(m / 60)
  if (h < 48) return tr("easyfiles.hAgo", { hours: h })
  return tr("rs.timeAgo.days", { days: Math.round(h / 24) })
}

/** Warning chips: a rule that opens something the defaults keep shut. */
export function ruleWarning(rule: Pick<Rule, 'actionClass' | 'decision' | 'amountCapMinor'> & { amountCurrency?: string }): string | undefined {
  // GUARD RULES2 (A2): a limit that allows paying and has no currency (made before limits had one) covers nothing: the row says it needs one
  if (rule.actionClass === 'purchase' && rule.decision === 'allow' && rule.amountCapMinor) return rule.amountCurrency ? tr("pn.rules.model.stillAsksBeforePayingSays", { amountCapMinor: formatMinor(rule.amountCapMinor, rule.amountCurrency) }) : tr('rl.f.needsCurrency')
  if (rule.actionClass === 'private_network' && rule.decision === 'allow') return tr("pn.rules.model.opensALocalNetworkAddress")
  return undefined
}

export const RULE_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY', 'INR', 'CNY', 'KRW', 'SEK', 'NOK', 'DKK', 'PLN', 'BRL', 'MXN'] as const
const CURRENCY_SYMBOL: Readonly<Record<string, string>> = { USD: '$', EUR: '€', GBP: '£' }
/** an amount with its currency (GUARD RULES2 A2); without one (a limit made before limits had a currency) the old dollar form, shown next to "needs a currency" */
export function formatMinor(minor: number, currency?: string): string {
  const n = (minor / 100).toFixed(minor % 100 === 0 ? 0 : 2)
  if (!currency) return `$${n}`
  const sym = CURRENCY_SYMBOL[currency]
  return sym ? `${sym}${n}` : `${n} ${currency}`
}

// ---- IPC payload normalization ------------------------------------------------------------------------------

function isRule(x: unknown): x is StoredRule {
  return !!x && typeof x === 'object' && typeof (x as Rule).id === 'string' && typeof (x as Rule).actionClass === 'string' && typeof (x as Rule).decision === 'string'
}

/** rules.list may answer an array (mock / older main) or { rules, defaults }. */
export function normalizeRulesList(raw: unknown): RulesList {
  const rules = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as RulesList).rules) ? (raw as RulesList).rules : []
  const defaultsRaw = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as RulesList).defaults : undefined
  // CUT4: the cut panel shows only the rows main delivered (the server's class + verdict cells); none = "not available while offline"
  if (PANEL_GUARD_CUT) return cutRulesList(rules.filter(isRule).filter((r) => r.layer === 'user'), raw, defaultsRaw)
  const defaults = Array.isArray(defaultsRaw) && defaultsRaw.length > 0 ? defaultsRaw : [...FALLBACK_DEFAULTS]
  return { rules: rules.filter(isRule).filter((r) => r.layer === 'user'), defaults }
}

/** CUT4: the cut form of the list (exported for the tests: the uncut build never calls it). Delivered rows only, well-formed only; none delivered (or main says so) = unavailable. */
export function cutRulesList(rules: StoredRule[], raw: unknown, defaultsRaw: unknown): RulesList {
  const V = ['allow', 'ask', 'block']
  const ok = (d: unknown): d is RuleDefaultInfo => {
    const r = d as RuleDefaultInfo
    return !!r && typeof r.actionClass === 'string' && typeof r.label === 'string' && V.includes(r.ask_first) && V.includes(r.read_only) && V.includes(r.skip_confirmations)
  }
  const defaults = Array.isArray(defaultsRaw) ? defaultsRaw.filter(ok) : []
  const said = !!raw && typeof raw === 'object' && (raw as { defaultsUnavailable?: unknown }).defaultsUnavailable === true
  return { rules, defaults, ...(said || defaults.length === 0 ? { unavailable: true } : {}) }
}

/** R101 W-RULES C: a SITE ALLOW-LIST ("only use wikipedia.org"): a General Block on everything except these sites. It reads "Only these sites: a.com, b.com", never "Everything: Block". */
export const allowOnlyOf = (rule: { allowOnly?: readonly string[] }): readonly string[] | undefined => (rule.allowOnly && rule.allowOnly.length > 0 ? rule.allowOnly : undefined)
/** "Only these sites: wikipedia.org, example.com". */
export const onlyWords = (sites: readonly string[]): string => tr('rs.only', { sites: listFacts([...new Set(sites.map((s) => siteLabel(s)).filter(Boolean))]) }) // one entry per site, no port (FIX-3)

export function describeRule(rule: Rule, defaults: readonly RuleDefaultInfo[] = FALLBACK_DEFAULTS): string {
  const only = allowOnlyOf(rule)
  if (only) return onlyWords(only)
  const what = rule.scope === 'element' ? elementLabel(rule.element) : classLabel(rule.actionClass, defaults)
  return `${what} on ${scopeLabel(rule)}`
}

export function toRuleInput(rule: Rule, patch: Partial<RuleInput> = {}): RuleInput {
  return {
    ...(rule.id ? { id: rule.id } : {}),
    scope: rule.scope,
    ...(rule.origin ? { origin: rule.origin } : {}),
    ...(rule.element ? { element: rule.element } : {}),
    actionClass: rule.actionClass,
    ...(rule.tool ? { tool: rule.tool } : {}),
    decision: rule.decision,
    ...(rule.profileId ? { profileId: rule.profileId } : {}),
    ...(rule.amountCapMinor ? { amountCapMinor: rule.amountCapMinor } : {}),
    ...(rule.amountCurrency ? { amountCurrency: rule.amountCurrency } : {}),
    ...patch,
  }
}

// ---- plain-language sentences for rules ---------------------------------------------------------------------------

/** The kinds of action that have a gerund phrase in the catalog (rl.g.*: "sending messages", "paying"): "anything" for the all-actions rule. */
const GERUND_CLASSES: ReadonlySet<string> = new Set(['*', 'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'input_text', 'select', 'click', 'submit_form', 'send_message', 'post_public', 'subscribe', 'file_upload', 'file_download', 'purchase', 'transfer', 'delete', 'account_change', 'oauth_consent', 'account_switch', 'credential_fill', 'card_fill', 'tab_open', 'unknown'])

export interface SentenceOptions {
  profiles?: ReadonlyArray<{ profileId: string; name: string; label: string }>
}

/** "Block paying more than $50 on amazon.com", "Ask before sending messages from account Work": the rule in the person's words. */
export function describeRuleSentence(rule: Pick<Rule, 'scope' | 'origin' | 'element' | 'actionClass' | 'decision' | 'amountCapMinor' | 'amountCurrency' | 'profileId'> & { allowOnly?: readonly string[] }, opts: SentenceOptions = {}): string {
  const only = allowOnlyOf(rule)
  if (only) return onlyWords(only)
  // every piece is a catalog message (rl.g.* the kind of action as a gerund phrase, rl.s.* the frame and the pieces), joined by spaces: the sentence in the person's language
  const what = GERUND_CLASSES.has(rule.actionClass) ? tr(rule.actionClass === '*' ? 'rl.g.any' : (`rl.g.${rule.actionClass}` as MessageId)) : classLabel(rule.actionClass).toLowerCase()
  const site = rule.scope === 'general' ? '' : tr('rl.s.on', { host: hostOf(rule.scope === 'element' ? rule.element?.origin : rule.origin) })
  const account = rule.profileId ? tr('rl.s.fromAccount', { name: opts.profiles?.find((p) => p.profileId === rule.profileId)?.name ?? 'B' }) : ''
  const el = rule.element
  const subject = rule.scope === 'element' ? tr('rl.s.clicking', { el: `${el?.role ? el.role.toLowerCase() : tr('rl.s.element')}${el?.namePattern ? ` "${el.namePattern}"` : ''}` }) : what
  const cap = rule.amountCapMinor
  // FIX-1 (GAPC-E1): paying always asks first, so a spending limit with Allow is said as what it does: the question flags a payment over the limit
  if (cap && rule.decision === 'allow' && rule.actionClass === 'purchase') return tr('rl.s.askFlag', { what: [subject, site, account].filter(Boolean).join(' '), amount: formatMinor(cap, rule.amountCurrency) })
  const piece = cap ? tr(rule.decision === 'allow' ? 'rl.s.upTo' : 'rl.s.over', { amount: formatMinor(cap, rule.amountCurrency) }) : ''
  const words = [subject, piece, site, account].filter(Boolean).join(' ')
  return tr(rule.decision === 'allow' ? 'rl.s.allow' : rule.decision === 'block' ? 'rl.s.block' : 'rl.s.ask', { what: words })
}

// ---- rule-change cards ----------------------------------------------------------------------------------------------

export interface DiscussNote {
  code: string
  text: string
  values?: Record<string, string>
}

export interface DiscussResult {
  understood: boolean
  card?: import('@contracts').PermissionCard
  notes: DiscussNote[]
  source: 'rules' | 'model' | 'none'
}

/** Cards that change the person's rules (plain language, or "Save to my rules"). Same convention as agent-core isRuleChangeCard. */
export function isRuleChangeCard(card: { cardId: string; target?: 'task' | 'saved' }): boolean {
  return card.target === 'saved' || card.cardId.startsWith('rulechange_')
}

/** Count for the Rules chip: rules applied for this task plus saved rules for the task's sites. */
export function rulesChipCount(card: { rows: ReadonlyArray<{ rule: { layer: string }; suggested: boolean }>; state: string } | undefined, savedForSites: number): number {
  const task = card && card.state === 'applied' ? card.rows.filter((r) => r.rule.layer === 'task' && !r.suggested).length : 0
  return task + savedForSites
}
