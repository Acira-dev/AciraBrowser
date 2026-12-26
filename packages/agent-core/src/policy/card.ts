// SPDX-License-Identifier: AGPL-3.0-only
// Model-proposed permission card (F11). The model's `propose_task_rules` output is UNTRUSTED: this module normalizes it
// into Rules, clamps it against floors and saved rules, and decides what the person sees. Pure functions of their inputs
// (saved rules, posture, user message), so every property is unit-testable:
//  - every proposal becomes a task-layer Rule; source is `ai_suggested`, or `from_message` only when the site or verb
//    is literally in the user's message;
//  - a proposal looser than the effective default (defaults + saved rules) is a `suggested` row, unchecked by default;
//    a proposal that tries to loosen a locked row is dropped and the locked row is shown instead;
//  - <= 5 visible rows, the rest counted in `hiddenDefaults`; read-only / fully covered tasks are `covered`
//    ("Using your saved rules"); revisions carry `previousDecision` for the diff.

import { CAP_CURRENCY_CODES } from './cap-vocab' // GUARD RULES2
import type {
  ActionClass,
  Decision,
  ElementMatcher,
  PolicyInput,
  Posture,
  PermissionCard,
  Provenance,
  ProfileRef,
  Rule,
  RuleProposal,
  CardRow,
  CardRowSource,
  CardGroup,
} from '../contracts'
import { asksNotToBeAsked, asksToBeAskedFirst, forbiddenClassesIn, forbidsClass, REQUEST_CLEARABLE, requestedClearance, sendOnlyAsLabel, taskIntent, withoutAddresses } from './intent'
import { type Classification, TIER_OF } from './classify'
import { defaultRulesFor, GENERAL_ROW_LABELS } from './defaults'
import { askBeforeEverythingRules, evaluateClassified } from './eval-collect' // CUT2A
import { commitClassesIn, LEX } from './lexicon'
import { KNOWN_CLASSES, normalizeRuleOrigin } from './rules-service'
import { REVIEW_PREFS_OFF, savedRulesCoverTask, siteReviewed, type ReviewPrefs } from './review-prefs'
import { identityOf, matchEntries } from './tokens'
import { namedSiteOrigins, siteInUserRequest, siteIsNamedShop } from './provenance'
import { PLAN_ID, type TaskPlan } from './task-kind'
import { vaultFillRows } from '../vault/fill-rows'
import { cardRuleId, siteTag } from './rule-ids' // FIX9: a rule id is an opaque token (never carries a site)
import { namedFlowPairs } from './ask-model'
import { appUseOf, type ConnectedApp } from '../mcp/tool-family'
import { matchOriginPattern, parseUrl, registrableDomain } from './urls'
import { mailCodePlanRow } from '../vault/mail-code/consent'

/** @deprecated R101 F2: the card shows every row; kept for importers. */
export const MAX_VISIBLE_ROWS = 5

/** A card that changes the person's rules (plain-language request or `target: 'saved'`), rendered with Apply / Edit / Cancel. */
export function isRuleChangeCard(card: Pick<PermissionCard, 'cardId' | 'target'>): boolean {
  return card.target === 'saved' || card.cardId.startsWith('rulechange_')
}
export const MAX_PROPOSALS = 12
export const MAX_SITES = 8

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
const CORE_CLASSES: readonly ActionClass[] = ['read', 'navigate', 'input_text', 'click', 'submit_form', 'file_upload', 'file_download', 'send_message', 'purchase', 'delete', 'credential_entry']

/** A proposal plus what only the person's own words may carry: a spending limit and an account. */
export interface RuleProposalX extends RuleProposal {
  amountCapMinor?: number
  /** GUARD RULES2: the currency of that limit */
  amountCurrency?: string
  profileId?: string
  /** The row was typed by the person in plain language (provenance "from your message"). */
  fromText?: boolean
  /** R101 W-RULES C: a site allow-list (General Block on '*' except these sites). Only the person's own words or the trusted panel carry it. */
  allowOnly?: string[]
}

export interface CardBuildInput {
  /** R101 CARD7: the connected apps the person's own words name (mcp/tool-family.ts appsNamedIn): each is a row of the plan ("Notion: read pages"). */
  apps?: readonly ConnectedApp[]
  runId: string
  userMessage: string
  proposals: unknown[]
  sites: string[]
  profiles: ProfileRef[]
  homeProfileId: string
  posture?: Posture
  /** 'saved' renders a "Save to my rules" card (plain-language rule edits in chat). */
  target?: 'task' | 'saved'
  /** Saved rules (layer user) that already apply. */
  savedRules?: readonly Rule[]
  /** Earlier revision of this card (the diff base). */
  previous?: PermissionCard
  now?: number
  /** Deterministic ids in tests. */
  idPrefix?: string
  /**
   * The proposals are the person's OWN words (plain-language rule request parsed deterministically): rows are checked, may carry
   * a spending limit / account, are kept even when equal to what applies, and the card is a rule-change card, never "covered".
   */
  trusted?: boolean
  /** Accept spending limits / accounts on the proposals without trusting them (a verified model proposer): rows stay suggestions. */
  extrasOk?: boolean
  /**
   * S2 (CH-3): when the card may be skipped ("Using your saved rules"). Without it (or with skipWhenCovered off and no reviewed site)
   * only a read-only task skips the card; saved rules alone never do.
   */
  review?: ReviewPrefs
  /** S2 (NG-9): a compact follow-up card (only what goes beyond the rules reviewed earlier in the chat). */
  followUp?: { reviewedSites: string[] }
  /**
   * R101 F1: kinds of risky action the person's own words imply (policy/intent.ts, decided at Enter, no model). Each gets its default row
   * (never looser than today's policy), whatever the model proposes or forgets.
   */
  engineClasses?: readonly ActionClass[]
  /** R101 F1: who raised this card: the engine (pre-run from the person's words, or from a pending write) or the model (propose_task_rules). */
  raisedBy?: 'engine' | 'model'
  /** PLAN-FIRST: the engine raised this card before a task that only reads: the card says where it will go and that it only reads */
  reading?: boolean
  /**
   * PLAN-ONE (the founder, 20 Dec 2026): the card is shown before the run read any page (no injection mark either). Only then does a row the person's own words name outright
   * (the site AND the kind of action, `literal`) for an outward action of the plan come ON with Run instead of an unchecked suggestion that keeps asking (`PLAN_ON_CLASSES`).
   */
  beforeReading?: boolean
  /**
   * R101 NEG: limits the person stated inside their own task ("do NOT submit the form") that the engine already applied for this task (task rules, policy/task-limits.ts). Each is a "You asked"
   * row (Block or Ask), the card never starts a looser "You asked: Allow" row for the same kind of action, and no model row can override them.
   */
  limits?: readonly Rule[]
  /**
   * Every rule applied to this run or chat (the engine's task rules), whatever its id: "Ask me before everything" typed in the task is applied through the rules card ("Applied to this chat") and is a task rule
   * with its own id, not a `limit:` rule, so it reached the card only through the saved rules: the card listed Allow rows under "Will do without asking" beside it (found in the built app, agent UI pass C4b). Used only to see that rule.
   */
  taskRules?: readonly Rule[]
  /**
   * R101 NOFAT: the kinds of unlocked-Ask action and the sites the person's OWN typed request names outright (policy/intent.ts requestedClearance, decided by the engine at Enter,
   * never the model or a page). Each (kind, site) pair gets a task row "Allow, You asked" in place of the default Ask, so pressing Run is the consent and the same step does not ask again.
   */
  requested?: { classes: readonly ActionClass[]; sites: readonly string[]; pairs?: ReadonlyArray<{ site: string; classes: readonly ActionClass[] }>; permitted?: Readonly<Record<string, Readonly<Record<string, { decision: Decision; locked: boolean }>>>> }
  /**
   * R101 CARD (Layer A): the plan of the task the engine read from the person's own words (policy/task-kind.ts): the bounds (WHERE), what the person asked for (needs) and what the task can reach that
   * they did NOT ask for (risks: Blocked for this task, "Not asked"; a sign-in asks first). Only an engine card carries it; its rows are real task rules of the run.
   */
  plan?: TaskPlan
  /** R101 CARD (Layer B): the AI's check of what else the task needs is running ('checking'); set by the runtime when it starts one. */
  proposal?: PermissionCard['proposal']
  /** SEAM4: the permit's answer to "do the card's unlocked default rows start as Allow for this task" (the person said "don't ask me" and did not say "ask me first"). Absent: read from the words as before. A failed permit says false. */
  noAsk?: boolean
  /** R101 land17 (vault mail codes): the Settings > Vault switch, for a host or test that does not configure the vault module's own reader. Absent = read the module's live switch. */
  mailCodes?: boolean
  /** GUARD VAULT1: which sites have a saved login / card, for a host or test that does not configure the vault module's own reader (vault/fill-rows.ts). Absent = read the module's reader. */
  vaultFills?: import('../vault/fill-rows').SavedItemsFor
}

export interface NormalizedProposal {
  rule: Rule
  provenance: Provenance
  suggested: boolean
  key: string
  clampedFrom?: Decision
}

/** Stable identity of a rule for diffing and de-duplication. */
export function ruleKey(r: Pick<Rule, 'scope' | 'origin' | 'element' | 'actionClass' | 'tool'> & { toolHash?: string; profileId?: string; amountCapMinor?: number; amountCurrency?: string; allowOnly?: string[] }): string {
  const e = r.element ? `${r.element.origin}|${r.element.role ?? ''}|${r.element.namePattern ?? ''}|${r.element.urlPattern ?? ''}` : ''
  return `${r.scope}|${r.origin ?? ''}|${e}|${r.actionClass}|${r.tool ?? ''}|${r.toolHash ?? ''}|${r.profileId ?? ''}|${r.amountCapMinor ?? ''}${r.amountCapMinor !== undefined && r.amountCurrency ? `~${r.amountCurrency}` : ''}${r.allowOnly ? `|only:${[...r.allowOnly].sort().join(',')}` : ''}`
}

export function provenanceOfRule(r: Rule): Provenance {
  if (r.layer === 'floor' || r.layer === 'default') return 'acira_default'
  switch (r.source) {
    case 'from_message':
      return 'from_message'
    case 'from_approval':
      return 'from_approval'
    case 'skill':
      return 'from_skill'
    case 'ai_suggested':
      return 'ai_suggestion'
    default:
      return 'your_default'
  }
}

/** What the class would get today (defaults + saved rules) at this origin, ignoring task rules. */
export function effectiveFor(
  actionClass: ActionClass,
  origin: string | undefined,
  posture: Posture,
  saved: readonly Rule[],
  homeProfileId = 'home',
  /** R101 NEG: this task's own rules (a limit the person stated in the task), compared as the task's rules are at the gate. */
  task: readonly Rule[] = [],
): { decision: Decision; locked: boolean } {
  const a = cardEvalArgs(actionClass, origin, posture, saved, homeProfileId, task)
  const v = evaluateClassified(a.cls, a.input, a.rules)
  return { decision: v.decision, locked: v.locked }
}

/**
 * FIX9 (item 4): `effectiveFor` where the task permit already said it. A release build carries no evaluation of the rules (`effectiveFor` there is a strict stand-in: a locked Ask for everything), so a card
 * that reads it drops every "You asked: Allow" row when the person presses Run and refuses every loosening edit. The permit's cell of the kind of action at the site (the same numbers the development build
 * computes, recorded on the task's first sites: policy/permit-record.ts) is read first: the "You asked" cells (`requested.permitted`, keyed by the site the card shows) and the plan row's cell at the first
 * site. undefined = no cell: the caller keeps the local evaluation.
 */
export function permittedEffect(i: Pick<CardBuildInput, 'requested' | 'plan' | 'sites'>, cls: ActionClass, origin: string | undefined): { decision: Decision; locked: boolean } | undefined {
  if (origin !== undefined) {
    const c = i.requested?.permitted?.[origin]?.[cls]
    if (c) return { decision: c.decision, locked: c.locked }
  } else {
    // FIX11 (item 1): a rule with no site (a general row): the permit's "everywhere" cell (policy/permit-record.ts requestedPermittedOf), the same evaluation `effectiveFor(cls, undefined)` makes
    const c = i.requested?.permitted?.['*']?.[cls]
    if (c) return { decision: c.decision, locked: c.locked }
  }
  const first = i.sites[0] !== undefined ? normalizeRuleOrigin(i.sites[0]) : undefined
  const at = first !== undefined && first !== '*' ? first : undefined
  if (at !== undefined && origin === at) {
    const c = i.plan?.rows.find((r) => r.actionClass === cls)?.permitted
    if (c) return { decision: c.decision, locked: c.locked }
  }
  return undefined
}

/** SEAM4: the synthetic classification, input and rules `effectiveFor` judges (the permit's grid collector, policy/permit-record.ts, records the very same ones). */
export function cardEvalArgs(
  actionClass: ActionClass,
  origin: string | undefined,
  posture: Posture,
  saved: readonly Rule[],
  homeProfileId = 'home',
  task: readonly Rule[] = [],
): { cls: Classification; input: PolicyInput; rules: { user: readonly Rule[]; task: readonly Rule[] } } {
  const facts = { tool: 'card', kind: 'click' as const, effect: 'write' as const, ...(origin ? { origin, url: origin } : {}), profileId: homeProfileId }
  return {
    cls: { actionClass, tier: TIER_OF[actionClass], why: 'card', flags: { destinationOrigin: origin, uploadPaths: ['/card/synthetic'] } },
    input: {
      facts,
      runId: 'card',
      homeProfileId,
      posture,
      scopeOrigins: origin ? [origin] : [],
      userMessages: [],
      grants: { check: () => ({ ok: true }), flowAllowed: () => true, revoke: () => undefined },
      now: 0,
      userPickedPaths: ['/card/synthetic'],
    },
    rules: { user: saved, task: task.map((r) => ({ ...r, runId: 'card' })) },
  }
}

function msgTokens(message: string) {
  return identityOf(message)
}

/**
 * W-GAPS-C (7.2 / N6): is `name` (a host or registrable domain) written in the text as a whole address? A name inside a longer one ("evilamazon.com", "amazon.com.evil.top",
 * "my-amazon.com") does not count; a sub-domain of it ("smile.amazon.com") and a name followed by a path or a sentence full stop do.
 */
function addressWritten(text: string, name: string): boolean {
  if (!name || !name.includes('.')) return false
  const re = new RegExp(`(?<![\\p{L}\\p{N}-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, 'iu')
  return re.test(text)
}

/**
 * Is this site literally in the user's message? Only (a) its full host or registrable domain WRITTEN there as a whole address, or (b) the site is one of a curated brand's own domains and
 * the brand is named ("order it on Amazon" -> amazon.de; "GitHub" -> github.com). A site whose registrable LABEL merely equals a word of the message ("amazon.top", "paypal.help") never counts:
 * a look-alike must not get a "from your message" row or an allow the person did not write.
 */
export function siteInMessage(origin: string, message: string): boolean {
  const u = parseUrl(origin.replace('*.', ''))
  if (!u) return false
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  const dom = registrableDomain(host)
  const text = message.normalize('NFKC')
  if (addressWritten(text, host) || addressWritten(text, dom)) return true
  if (siteIsNamedShop(u.origin, [message])) return true
  return namedSiteOrigins([message]).some((o) => {
    const named = parseUrl(o)
    return Boolean(named) && registrableDomain((named as URL).hostname.replace(/^www\./, '')) === dom
  })
}

const READ_WORDS = new Set(['read', 'find', 'look', 'check', 'search', 'compare', 'summarize', 'summarise', 'browse', 'open', 'show', 'list', 'get', 'see', 'visit', 'go'])

/** Is the action class's verb literally in the user's message? */
export function verbInMessage(actionClass: ActionClass | '*', message: string): boolean {
  const id = msgTokens(message)
  if (actionClass === '*') return false
  const commits = commitClassesIn(id)
  if ((commits as Set<string>).has(actionClass)) return true
  switch (actionClass) {
    case 'read':
    case 'navigate':
      return id.tokens.some((t) => READ_WORDS.has(t))
    case 'input_text':
    case 'select':
      return id.tokens.some((t) => ['fill', 'type', 'enter', 'write', 'add', 'choose', 'select', 'pick', 'set'].includes(t))
    case 'file_download':
      return id.tokens.some((t) => ['download', 'save', 'export'].includes(t))
    case 'file_upload':
      return id.tokens.some((t) => ['upload', 'attach'].includes(t))
    case 'submit_form':
      return id.tokens.some((t) => ['submit', 'apply', 'register', 'book', 'reserve', 'sign', 'send'].includes(t))
    default:
      return false
  }
}

function isDecision(x: unknown): x is Decision {
  return x === 'allow' || x === 'ask' || x === 'block'
}

/** Validate one untrusted proposal into a bare shape, or null. Never throws. */
export function sanitizeProposal(p: unknown, opts: { extras?: boolean } = {}): RuleProposalX | null {
  if (!p || typeof p !== 'object') return null
  const o = p as Record<string, unknown>
  const scope = o.scope
  if (scope !== 'general' && scope !== 'website' && scope !== 'element') return null
  const actionClass = o.actionClass
  if (typeof actionClass !== 'string' || !KNOWN_CLASSES.has(actionClass)) return null
  if (!isDecision(o.decision)) return null
  const reason = o.reason === 'user_asked' || o.reason === 'safety' ? o.reason : 'task_needs'
  const out: RuleProposalX = { scope, actionClass: actionClass as RuleProposal['actionClass'], decision: o.decision, reason }
  if (opts.extras) {
    // only the person's own words (parsed deterministically) or the trusted panel may carry these
    if (typeof o.amountCapMinor === 'number' && Number.isInteger(o.amountCapMinor) && o.amountCapMinor > 0 && o.amountCapMinor <= 1_000_000_000) out.amountCapMinor = o.amountCapMinor
    if (typeof o.amountCurrency === 'string' && (CAP_CURRENCY_CODES as readonly string[]).includes(o.amountCurrency)) out.amountCurrency = o.amountCurrency
    if (typeof o.profileId === 'string' && o.profileId.length > 0 && o.profileId.length <= 80) out.profileId = o.profileId
    if (o.fromText === true) out.fromText = true
    // a site allow-list: a General Block on everything, written only from the person's words (never a model proposal)
    if (Array.isArray(o.allowOnly) && scope === 'general' && actionClass === '*' && o.decision === 'block') {
      const list = [...new Set(o.allowOnly.map((x) => (typeof x === 'string' ? normalizeRuleOrigin(x) : undefined)).filter((x): x is string => !!x && x !== '*' && !x.startsWith('mcp:')).map((x) => x.replace('://*.', '://')))].slice(0, 12)
      if (list.length > 0) out.allowOnly = list
    }
  }
  if (scope === 'website') {
    const origin = typeof o.origin === 'string' ? normalizeRuleOrigin(o.origin) : undefined
    if (!origin || origin === '*') return null
    out.origin = origin
  } else if (scope === 'element') {
    const e = (o.element ?? null) as Record<string, unknown> | null
    const eo = e && typeof e.origin === 'string' ? normalizeRuleOrigin(e.origin) : undefined
    if (!e || !eo || eo === '*') return null
    const el: ElementMatcher = { origin: eo }
    if (typeof e.role === 'string' && e.role) el.role = e.role.slice(0, 40)
    if (typeof e.namePattern === 'string' && e.namePattern) el.namePattern = e.namePattern.slice(0, 120)
    if (typeof e.urlPattern === 'string' && e.urlPattern) el.urlPattern = e.urlPattern.slice(0, 200)
    if (!el.role && !el.namePattern && !el.urlPattern) return null
    out.element = el
  }
  return out
}

function lockedReasonFor(c: ActionClass | '*'): string {
  switch (c) {
    case 'credential_entry':
    case 'payment_entry':
      return 'Always on. Never shown to the AI.'
    case 'purchase':
      return "Acira always asks before paying. It can't be set to Always."
    case 'delete':
    case 'transfer':
    case 'account_change':
      return "Acira always asks here. It can't be set to Always."
    case 'private_network':
    case 'blocked_scheme':
      return 'Always blocked.'
    default:
      return "Acira always asks here. It can't be set to Always."
  }
}

function proposalOrigin(p: RuleProposal): string | undefined {
  return p.scope === 'element' ? p.element?.origin : p.origin
}

/** PLAN-ONE: the outward kinds of action a plan row the person named outright turns on with Run (never a privacy stop: paying, signing in, deleting, account changes, uploads, downloads, consent). */
export const PLAN_ON_CLASSES: ReadonlySet<ActionClass> = new Set<ActionClass>(['send_message', 'post_public', 'submit_form', 'input_text', 'select', 'click', 'navigate', 'read'])

/** Normalize untrusted proposals into rows (suggested / clamped / provenance). Duplicates keep the stricter decision. */
export function normalizeProposals(
  proposals: unknown[],
  ctx: { runId: string; message: string; posture: Posture; saved: readonly Rule[]; now: number; idPrefix: string; homeProfileId: string; trusted?: boolean; extrasOk?: boolean; target?: 'task' | 'saved'; beforeReading?: boolean },
): NormalizedProposal[] {
  const out = new Map<string, NormalizedProposal>()
  let n = 0
  // NEG1: a kind of action the person's own words FORBID ("dont submit it") is never "You asked", and a model Allow for it is dropped: the row falls back to Ask (policy/intent.ts forbiddenClassesIn). Only a model's rows: the
  // person's own rule card (trusted / saved) says what they mean.
  const forbidden = ctx.trusted === true || ctx.target === 'saved' ? undefined : forbiddenClassesIn(ctx.message)
  // NEG1b: "name Sam, email <address>, phone ...": "email" is the label of a value, the task asks for no sending, so a model Allow for a send is no more "You asked" than a forbidden one (policy/intent.ts sendOnlyAsLabel)
  const sendIsLabel = ctx.trusted === true || ctx.target === 'saved' ? false : sendOnlyAsLabel(ctx.message)
  for (const raw of proposals.slice(0, MAX_PROPOSALS)) {
    const p = sanitizeProposal(raw, { extras: ctx.trusted === true || ctx.extrasOk === true })
    if (!p) continue
    const origin = proposalOrigin(p)
    const cls = p.actionClass
    const forbids = (forbidden !== undefined && forbidsClass(forbidden, cls)) || (sendIsLabel && cls === 'send_message')
    // (an Ask / Block for it says what the person said, so it keeps its "You asked": the claim that was untrue was only the Allow)
    if (forbids && p.decision === 'allow') continue
    const eff = cls === '*' ? { decision: 'ask' as Decision, locked: false } : effectiveFor(cls, origin, ctx.posture, ctx.saved, ctx.homeProfileId)
    const looser = RANK[p.decision] < RANK[eff.decision]
    const literal =
      p.reason === 'user_asked' &&
      ((origin ? siteInMessage(origin, ctx.message) : true) && (cls === '*' ? false : verbInMessage(cls, ctx.message) || (p.scope !== 'general' && Boolean(origin) && siteInMessage(origin as string, ctx.message))))
    // The person's own typed words are user-authored (source 'user', shown as "from your message"); a model's are not.
    const source: Rule['source'] = ctx.trusted ? 'user' : literal ? 'from_message' : 'ai_suggested'
    const provenance: Provenance = ctx.trusted || literal ? 'from_message' : 'ai_suggestion'
    // the one way a locked purchase row is loosened: a user-authored website rule with a spending limit, saved to the person's rules
    const capException = Boolean(ctx.trusted) && ctx.target === 'saved' && cls === 'purchase' && p.scope === 'website' && p.decision === 'allow' && p.amountCapMinor !== undefined

    if (cls !== '*' && eff.locked && looser && !capException) {
      // An AI row can never loosen a locked row: show the locked default instead.
      const def = defaultRulesFor(ctx.posture).find((r) => r.actionClass === cls)
      if (!def) continue
      const key = ruleKey(def)
      if (!out.has(key)) out.set(key, { rule: def, provenance: 'acira_default', suggested: false, key, clampedFrom: p.decision })
      continue
    }
    const rule: Rule = {
      id: cardRuleId(ctx.idPrefix, `:${++n}`),
      revision: 1,
      layer: 'task',
      scope: p.scope,
      ...(p.origin ? { origin: p.origin } : {}),
      ...(p.element ? { element: p.element } : {}),
      actionClass: p.actionClass,
      decision: p.decision,
      locked: false,
      runId: ctx.runId,
      source,
      createdAt: ctx.now,
      ...(p.amountCapMinor !== undefined ? { amountCapMinor: p.amountCapMinor } : {}),
      ...(p.amountCapMinor !== undefined && p.amountCurrency ? { amountCurrency: p.amountCurrency } : {}),
      ...(p.profileId ? { profileId: p.profileId } : {}),
      ...(p.allowOnly ? { allowOnly: p.allowOnly } : {}),
    }
    const key = ruleKey(rule)
    // PLAN-ONE: the plan card is the one approval. A row the person's own words name outright (site and verb), for an outward action that is not a privacy stop, on a card shown before any page
    // was read, is ON with Run: an unchecked row would only ask again at the step the plan already names. A model guess (not literal), a site the words do not name, a card after a page was read
    // and every privacy kind (pay, sign in, delete, account, upload ...) stay unchecked suggestions; a locked row was clamped above and never gets here looser.
    const planOn = !ctx.trusted && ctx.target !== 'saved' && ctx.beforeReading === true && literal && p.decision === 'allow' && PLAN_ON_CLASSES.has(cls as ActionClass) && p.scope !== 'general'
    const row: NormalizedProposal = { rule, provenance, suggested: ctx.trusted || planOn ? false : looser || (cls === '*' && p.decision === 'allow'), key }
    const prev = out.get(key)
    if (!prev || RANK[row.rule.decision] > RANK[prev.rule.decision]) out.set(key, row)
  }
  return [...out.values()]
}

/** RA-2: which of the two generic default rows a task of these kinds can plausibly need. Empty `relevant` = nothing known: both. */
const IMPLIED_DEFAULTS: Partial<Record<ActionClass, readonly ActionClass[]>> = {
  cart_add: ['input_text'],
  submit_form: ['input_text', 'submit_form'],
  purchase: ['input_text', 'submit_form'],
  subscribe: ['input_text', 'submit_form'],
  account_change: ['input_text', 'submit_form'],
  send_message: ['input_text'],
  post_public: ['input_text'],
  credential_entry: ['input_text'],
  input_text: ['input_text'],
  click: ['input_text'],
  select: ['input_text'],
}
export function plausibleDefaults(relevant: ReadonlySet<ActionClass>): Set<ActionClass> {
  const out = new Set<ActionClass>()
  if (relevant.size === 0) return new Set<ActionClass>(['input_text', 'submit_form'])
  for (const c of relevant) for (const k of IMPLIED_DEFAULTS[c] ?? []) out.add(k)
  return out
}

/**
 * RA-2: the rows another row of the same card OVERRIDES for every site the card is about (a "You asked" Allow on the site next to the general default Ask for the same kind of action;
 * the model's website row next to the default; a saved website rule next to the default). The panel does not draw them, so no kind of action can sit in two groups ("Will do without asking" AND
 * "Will ask you first"); they stay in `rows` (nothing is enforced differently; the Rules page still lists them). Same order of precedence as the engine's: a saved Block wins; else the
 * most specific rule (website over everywhere, an exact host over a wildcard); a task rule raises freely and lowers only past nothing locked. Pure.
 */
export function shadowedRowIds(rows: readonly CardRow[], sites: readonly string[]): string[] {
  const hostOf = (o: string | undefined): string => {
    if (!o) return ''
    try {
      return new URL(o.replace('://*.', '://wildcard.')).hostname.replace(/^www\./, '').replace(/^wildcard\./, '')
    } catch {
      return o.replace(/^\*\./, '').replace(/^www\./, '')
    }
  }
  const originOf = (r: Rule): string | undefined => (r.scope === 'website' ? r.origin : r.scope === 'element' ? r.element?.origin : undefined)
  const wild = (o: string): boolean => o.includes('://*.') || o.startsWith('*.')
  const applies = (r: Rule, host: string): boolean => {
    const o = originOf(r)
    if (!o || o === '*') return true
    const h = hostOf(o)
    return wild(o) ? host === h || host.endsWith(`.${h}`) : host === h
  }
  const spec = (r: Rule): number => (r.scope === 'element' ? 300 : r.scope === 'website' ? 200 : 100) + (r.actionClass === '*' ? 0 : 10) + (r.tool ? 1 : 0) + (r.scope === 'website' && r.origin && !r.origin.includes('*') ? 5 : 0) + (r.scope === 'website' && r.pathPrefix ? 2 : 0)
  const locked = (row: CardRow): boolean => row.rule.locked || row.lockedReason !== undefined
  const top = (list: CardRow[]): CardRow | undefined => {
    if (list.length === 0) return undefined
    const best = Math.max(...list.map((r) => spec(r.rule)))
    return list.filter((r) => spec(r.rule) === best).reduce((a, b) => (RANK[b.rule.decision] > RANK[a.rule.decision] ? b : a))
  }
  const winner = (list: CardRow[]): CardRow | undefined => {
    const base = list.filter((r) => r.rule.layer !== 'task')
    const task = list.filter((r) => r.rule.layer === 'task')
    let b = top(base)
    const t = top(task)
    // GUARD RULES1: a Block the person saved wins over every other rule of the kind whatever its site or kind of scope (policy/step-decide.ts "saved Block"): it is the row the card keeps, never a more specific Allow
    const personBlock = top(base.filter((r) => r.rule.layer === 'user' && r.rule.decision === 'block' && !r.rule.allowOnly))
    if (personBlock) b = personBlock
    const lockedBase = base.find((r) => locked(r) && r.rule.layer !== 'user')
    if (b && lockedBase && RANK[lockedBase.rule.decision] >= RANK[b.rule.decision]) b = lockedBase
    if (!b) return t
    if (!t) return b
    if (b.rule.decision === 'block') return b
    if (RANK[t.rule.decision] > RANK[b.rule.decision]) return t
    if (RANK[t.rule.decision] < RANK[b.rule.decision]) return locked(b) ? b : t
    return spec(t.rule) > spec(b.rule) ? t : b
  }
  const hosts = sites.map(hostOf).filter(Boolean)
  const check = hosts.length > 0 ? hosts : ['']
  const byKind = new Map<string, CardRow[]>()
  for (const row of rows) {
    if (row.suggested || row.rule.scope === 'element') continue
    const key = `${row.rule.actionClass}|${row.rule.tool ?? ''}`
    byKind.set(key, [...(byKind.get(key) ?? []), row])
  }
  const shadowed: string[] = []
  for (const list of byKind.values()) {
    const keep = new Set<CardRow>()
    for (const host of check) {
      const w = winner(list.filter((r) => applies(r.rule, host)))
      if (w) keep.add(w)
    }
    // a rule for a site the task does not list stands on its own
    for (const row of list) if (!check.some((h) => applies(row.rule, h))) keep.add(row)
    for (const row of list) if (!keep.has(row)) shadowed.push(row.rule.id)
  }
  return shadowed
}

/** Build a draft (or covered) card. Pure. */
export function buildPermissionCard(i: CardBuildInput): PermissionCard {
  const now = i.now ?? Date.now()
  const posture = i.posture ?? 'ask_first'
  const saved = (i.savedRules ?? []).filter((r) => r.layer === 'user')
  const revision = (i.previous?.revision ?? 0) + 1
  const idPrefix = i.idPrefix ?? `${i.trusted || i.target === 'saved' ? 'rulechange' : 'card'}_${i.runId}_${revision}`
  const sites = [...new Set(i.sites.map((s) => normalizeRuleOrigin(s)).filter((s): s is string => Boolean(s) && s !== '*'))].slice(0, MAX_SITES)
  // RA-2: the words of an ADDRESS are where to go, not what to do ("httpbin.org/forms/post" is not "post publicly"); and a card the engine raised from its own reading of the request
  // (policy/intent.ts) lists the kinds of action THAT reading found, not every word the commit lexicon also matches
  const msgId = identityOf(withoutAddresses(i.userMessage))
  const fromEngine = i.raisedBy === 'engine' && (i.engineClasses?.length ?? 0) > 0
  const mentioned = new Set<ActionClass>()
  if (!fromEngine) for (const c of commitClassesIn(msgId)) mentioned.add(c)
  for (const c of i.engineClasses ?? []) if (KNOWN_CLASSES.has(c) && (c as string) !== '*') mentioned.add(c)
  if (msgId.tokens.some((t) => ['download', 'export'].includes(t))) mentioned.add('file_download')
  if (msgId.tokens.some((t) => ['upload', 'attach'].includes(t))) mentioned.add('file_upload')
  if (matchEntries(msgId, LEX.sensitiveIdentity) && msgId.tokens.some((t) => ['password', 'login', 'log', 'sign'].includes(t))) mentioned.add('credential_entry')

  const normalized = normalizeProposals(i.proposals, { runId: i.runId, message: i.userMessage, posture, saved, now, idPrefix, homeProfileId: i.homeProfileId, trusted: i.trusted, extrasOk: i.extrasOk, target: i.target ?? 'task', beforeReading: i.beforeReading })
  const proposedClasses = new Set<ActionClass>(normalized.map((n) => n.rule.actionClass).filter((c): c is ActionClass => c !== '*'))
  const relevantClasses = new Set<ActionClass>([...mentioned, ...proposedClasses])

  type Cand = { row: CardRow; priority: number }
  let meaningful = 0
  const cands: Cand[] = []
  const seen = new Set<string>()
  const push = (row: Omit<CardRow, 'suggested'> & { suggested?: boolean }, priority: number) => {
    const key = ruleKey(row.rule)
    if (seen.has(key)) return
    seen.add(key)
    cands.push({ row: { ...row, suggested: row.suggested ?? false }, priority })
  }

  // R101 NOFAT: the person's own words already name these (kind, site) pairs: the row starts as Allow "You asked" (deterministic; the model cannot add one). It is only ever a task row for
  // THIS task, on that site, for a kind whose default is a plain unlocked Ask; a saved rule of the person's that asks or blocks keeps its say; a model row for the same key is deduped away
  // (the model may still tighten it); the person can flip it before Run. Floors, locked classes, recipient / payee provenance and every guard decide at the moment of the action as before.
  const askedRows: CardRow[] = []
  const limits = (i.target ?? 'task') === 'task' && !i.trusted && !i.followUp ? (i.limits ?? []).filter((l) => l.layer === 'task' && l.decision !== 'allow') : []
  const limitOn = (cls: ActionClass, site: string): boolean => limits.some((l) => l.actionClass === cls && (l.scope === 'general' || (Boolean(l.origin) && matchOriginPattern(l.origin as string, site, false))))
  // a person who limited form submits ("fill it, do NOT submit") has not asked to send a message through that form either: neither is pre-cleared as "You asked: Allow"
  // NEG1: so is a kind of action the person's words forbid without the sentence parser having made a rule of it ("dont submit it", "without submitting", a refusal after the verb): never "You asked: Allow"
  const forbidden = (i.target ?? 'task') === 'task' && !i.trusted && !i.followUp ? forbiddenClassesIn(String(i.userMessage ?? '')) : new Set<ActionClass>()
  // NEG1b: a send noun that only labels a value ("name Sam, email <address>") is no request to send: the clause the permit read alone (cut at "and" / ",") is not "You asked" for a send, nor for the form submit that a send clears
  const sendIsLabel = (i.target ?? 'task') === 'task' && !i.trusted && !i.followUp && sendOnlyAsLabel(String(i.userMessage ?? ''))
  const limitCovers = (cls: ActionClass, site: string): boolean => limitOn(cls, site) || (cls === 'send_message' && limitOn('submit_form', site)) || forbidsClass(forbidden, cls)
  if (i.requested && !i.trusted && (i.target ?? 'task') === 'task' && posture === 'ask_first') {
    const named = new Set(i.requested.sites.map((s) => normalizeRuleOrigin(s)).filter((s): s is string => Boolean(s) && s !== '*'))
    const tighter = new Set(normalized.filter((n) => RANK[n.rule.decision] > RANK.allow).map((n) => n.key))
    const savedRestricts = (cls: ActionClass, site: string): boolean =>
      saved.some(
        (r) =>
          r.decision !== 'allow' &&
          (r.actionClass === '*' || r.actionClass === cls) &&
          (r.scope === 'general' ? !r.allowOnly : r.scope === 'website' ? Boolean(r.origin) && matchOriginPattern(r.origin as string, site, false) : Boolean(r.element) && matchOriginPattern((r.element as ElementMatcher).origin, site, false)),
      )
    // a kind is cleared only on the site its own clause named (pairs); without pairs (older callers) every named kind on every named site
    const kindsAt = (site: string): ActionClass[] => {
      const hit = i.requested?.pairs?.filter((p) => normalizeRuleOrigin(p.site) === site)
      return hit ? hit.flatMap((p) => [...p.classes]) : [...(i.requested?.classes ?? [])]
    }
    for (const site of sites.filter((s) => named.has(s))) {
      // R101 R1-BASICS (real Codex): "send a message" on a site whose message goes out through a contact form. The form's own button is a plain form submit (class submit_form), a plainer kind than a message:
      // the person's consent to send a message there covers that site's form submit too (same site only; the reverse never holds; a recipient the person did not give, a constraint sentence, a saved Ask / Block, locked classes decide as before).
      const kinds = new Set(kindsAt(site))
      if (sendIsLabel) kinds.delete('send_message')
      if (kinds.has('send_message')) kinds.add('submit_form')
      for (const cls of kinds) {
        if (!REQUEST_CLEARABLE.has(cls)) continue
        // FIX9 (item 4): the task permit's cell of this kind and site when the run attached one (what the plan's rows read: SEAM5 part 3); the local evaluation only without one
        const cell = i.requested?.permitted?.[site]?.[cls]
        const eff = cell ? { decision: cell.decision, locked: cell.locked } : effectiveFor(cls, site, posture, saved, i.homeProfileId)
        if (eff.decision !== 'ask' || eff.locked || savedRestricts(cls, site) || limitCovers(cls, site)) continue
        const rule: Rule = { id: cardRuleId(idPrefix, `:asked:${cls}:${siteTag(site)}`), revision: 1, layer: 'task', scope: 'website', origin: site, actionClass: cls, decision: 'allow', locked: false, runId: i.runId, source: 'from_message', createdAt: now }
        if (!tighter.has(ruleKey(rule))) askedRows.push({ rule, provenance: 'from_message', suggested: false })
      }
    }
  }
  // R101 NEG: the person's own limit, already in force for this task, is shown first (it is what they asked for; the person can still flip it before Run)
  for (const l of limits) {
    meaningful++
    push({ rule: l, provenance: 'from_message', suggested: false }, 0)
  }
  for (const row of askedRows) {
    meaningful++
    push(row, 1)
  }

  // R101 CARD (Layer A): the plan of the task, from the person's own words and the site they name (policy/task-kind.ts). WHERE the task may go, what the person asked for, and what the task can
  // reach that they did NOT ask for. Every row is a REAL rule of this run (task rules, like the NEG limits): the stricter verdict wins against saved rules, a saved Block is never loosened here, a
  // locked kind stays locked, and an edit of a row on the card changes the run's rule within those floors. A kind the table does not know adds nothing here.
  const plan = (i.target ?? 'task') === 'task' && !i.trusted && !i.followUp && i.raisedBy === 'engine' ? i.plan : undefined
  let whereShown = false
  if (plan) {
    const onlyOn = plan.where.onlyOn && sites.length > 0
    const whereId = cardRuleId(idPrefix, PLAN_ID.where)
    // "Other websites: Ask first" is the scope question the engine already asks when the task opens a site that is not in its plan (display here: it is enforced by the plan's own scope check);
    // "only on X" is the person's own allow-list: a task Block on everything off the list
    const whereRule: Rule = onlyOn
      ? { id: whereId, revision: 1, layer: 'task', scope: 'general', actionClass: '*', decision: 'block', locked: false, runId: i.runId, source: 'from_message', createdAt: now, allowOnly: sites.map((s) => s.replace('://*.', '://')) }
      : { id: whereId, revision: 1, layer: 'default', scope: 'general', actionClass: 'nav_new_origin', decision: 'ask', locked: false, source: 'acira_default', createdAt: 0 }
    whereShown = true
    if (onlyOn) meaningful++
    push({ rule: whereRule, provenance: onlyOn ? 'from_message' : 'acira_default', role: 'where', what: sites.length > 0 ? 'other_sites' : 'any_site', suggested: false }, onlyOn ? 0 : 8)
    const at = sites[0]
    for (const spec of plan.rows) {
      const cls = spec.actionClass
      if (limits.some((l) => l.actionClass === cls)) continue
      // SEAM5 part 3: the task permit's grid cell when the run attached it (the decision client's answer); the local evaluation only for a plan that came without one
      const eff = spec.permitted ?? effectiveFor(cls, at, posture, saved, i.homeProfileId)
      if (spec.role === 'need') {
        // the one kind of action the person asked for that was not a row of its own before: "Add items to the basket: You asked, Allow". The other needs are the card's own rows (Ask / Allow defaults).
        if (cls !== 'cart_add' || eff.decision !== 'allow') continue
        const rule: Rule = { id: cardRuleId(idPrefix, `${PLAN_ID.need}${cls}`), revision: 1, layer: 'task', scope: at ? 'website' : 'general', ...(at ? { origin: at } : {}), actionClass: cls, decision: 'allow', locked: false, runId: i.runId, source: 'from_message', createdAt: now }
        meaningful++
        push({ rule, provenance: 'from_message', role: 'need', ...(spec.what ? { what: spec.what } : {}), suggested: false }, 1)
        continue
      }
      if (RANK[eff.decision] >= RANK[spec.decision]) {
        // already as strict (a saved rule, the shipped Ask of a locked kind): the row that says so is shown, never a looser one
        const def = defaultRulesFor(posture).find((r) => r.actionClass === cls)
        if (spec.decision === 'ask' && eff.decision === 'ask' && def && def.decision === 'ask') push({ rule: def, provenance: 'acira_default', ...(def.locked ? { lockedReason: lockedReasonFor(cls) } : {}), role: spec.role, ...(spec.what ? { what: spec.what } : {}), suggested: false }, 4)
        continue
      }
      const rule: Rule = { id: cardRuleId(idPrefix, `${spec.role === 'handover' ? PLAN_ID.handover : PLAN_ID.risk}${cls}`), revision: 1, layer: 'task', scope: 'general', actionClass: cls, decision: spec.decision, locked: false, runId: i.runId, source: 'acira_default', createdAt: now }
      meaningful++
      push({ rule, provenance: 'acira_default', role: spec.role, ...(spec.what ? { what: spec.what } : {}), suggested: false }, spec.decision === 'block' ? 2 : 4)
    }
    // R101 land17 (vault mail codes, CODES.md): a task that signs in or signs up shows "Fill sign-in codes from your mail" for its site: it starts at Ask (what the engine applies by default) and the person can allow it for
    // this task before Run. Only while the Settings > Vault switch is on and the person's OWN words imply a sign-in (vault/mail-code/consent.ts decides; never the model or a page); never for a sensitive site. A saved rule
    // that already allows or blocks the class on that site is shown by the saved-rules rows and never overridden here; the person's own limit on the class wins; Block stays one tap away on the row.
    const mail = mailCodePlanRow({ userMessages: [i.userMessage], sites: sites.map((s) => s.replace('://*.', '://')), ...(i.mailCodes !== undefined ? { enabled: i.mailCodes } : {}) })
    if (mail && !limits.some((l) => l.actionClass === 'mail_code_fill') && effectiveFor('mail_code_fill', mail.site, posture, saved, i.homeProfileId).decision === 'ask') {
      const rule: Rule = { id: cardRuleId(idPrefix, `${PLAN_ID.need}mail_code_fill`), revision: 1, layer: 'task', scope: 'website', origin: mail.site, actionClass: 'mail_code_fill', decision: mail.decision, locked: false, runId: i.runId, source: 'acira_default', createdAt: now }
      push({ rule, provenance: 'acira_default', role: 'need', suggested: false }, 4)
    }
  }

  // GUARD VAULT1 (RULED 11 Dec 2026 by the founder: "if a card doesn't show up, then I don't think we should give the agent access to the vault"): a vault fill needs an accepted card row of this task for its site, so the card
  // SHOWS it: "Fill a saved login" / "Fill a saved card" for each site that has a saved item (vault/fill-rows.ts; labels only), for the sign-in / purchase the words ask for, and for the kind of step the cutoff card was
  // raised from (CARD2: a reading run's first acting step is a fill: `engineClasses`). It starts at Allow (accepting the card is the consent) and is editable like every row. Never over the person's own limit or a saved
  // Ask / Block of theirs on the class (it never loosens), and a saved card's row only for a site the person's own words name (the class floor of policy/step-decide.ts holds either way).
  if ((i.target ?? 'task') === 'task' && !i.trusted && !i.followUp) {
    const buys = (i.plan?.rows ?? []).some((r) => r.role === 'need' && (r.actionClass === 'purchase' || r.actionClass === 'subscribe' || r.actionClass === 'transfer'))
    // the plan's own sign-in row (a hand-over or a need: "Fill a saved login") IS the card's row for the login; its id counts as the consent too (policy/task-facts.ts VAULT_CARD_ROW_IDS)
    const planLogin = (i.plan?.rows ?? []).some((r) => r.actionClass === 'credential_fill' && r.role === 'handover')
    const wanted = vaultFillRows({ userMessages: [i.userMessage], sites, buys, ...(i.vaultFills ? { saved: i.vaultFills } : {}), ...(i.raisedBy === 'engine' ? { stepClasses: i.engineClasses ?? [] } : {}) })
    for (const f of wanted) {
      if (limits.some((l) => l.actionClass === f.actionClass)) continue
      if (f.actionClass === 'credential_fill' && planLogin) continue
      if (f.actionClass === 'card_fill' && !siteInUserRequest(f.site, [i.userMessage])) continue
      // (effectiveFor is not asked: the engine's own answer for a fill without an accepted row is the question this row exists to lift)
      if (saved.some((r) => r.layer === 'user' && r.decision !== 'allow' && (r.actionClass === f.actionClass || r.actionClass === '*') && (r.scope === 'general' || (Boolean(r.origin) && matchOriginPattern(r.origin as string, f.site, false))))) continue
      const rule: Rule = { id: cardRuleId(idPrefix, `${PLAN_ID.vault}${f.actionClass}:${siteTag(f.site)}`), revision: 1, layer: 'task', scope: 'website', origin: f.site, actionClass: f.actionClass, decision: 'allow', locked: false, runId: i.runId, source: 'acira_default', createdAt: now }
      push({ rule, provenance: 'acira_default', role: 'need', suggested: false }, 4)
    }
  }

  // GUARD RULES1: a rule the person saved by hand (Ask or Block, General or for that site) is the row the card shows for its kind of action; a model's Allow for it (even one that quotes the person's words) is not shown as a way past it:
  // the engine would still ask or block, so the card must not say "Allow". The person changes it on the Rules page, or answers the question when it is asked.
  const handSet = (i.target ?? 'task') === 'task' && !i.trusted
  const savedLive = (r: Rule): boolean => r.layer === 'user' && !r.allowOnly && (typeof r.expiresAt !== 'number' || r.expiresAt > now)
  const savedAt = (cls: ActionClass, origin: string | undefined): Rule | undefined => {
    const hits = saved.filter(
      (r) => savedLive(r) && r.actionClass === cls && r.decision !== 'allow' && (r.scope === 'general' ? !r.profileId || r.profileId === i.homeProfileId : r.scope === 'website' ? Boolean(origin) && Boolean(r.origin) && matchOriginPattern(r.origin as string, origin as string, false) : false),
    )
    return hits.find((r) => r.decision === 'block') ?? hits[0]
  }
  for (const n of normalized) {
    if (handSet && n.rule.layer === 'task' && n.rule.decision === 'allow' && n.rule.scope !== 'element' && savedAt(n.rule.actionClass as ActionClass, n.rule.scope === 'website' ? n.rule.origin : undefined)) continue
    if (n.rule.layer !== 'task') {
      // an AI row that tried to loosen a locked row: the locked default is shown instead
      push({ rule: n.rule, provenance: 'acira_default', lockedReason: lockedReasonFor(n.rule.actionClass) }, 3)
      continue
    }
    const row: CardRow = { rule: n.rule, provenance: n.provenance, suggested: n.suggested }
    if (n.suggested) push(row, 0)
    else if (i.trusted || effectiveDiffers(n.rule, posture, saved, i.homeProfileId)) {
      meaningful++
      push(row, 1)
    }
    // a row equal to what already applies carries no information: dropped (the inherited row is shown instead)
  }

  const forSaved = (i.target ?? 'task') === 'saved' || Boolean(i.trusted)
  // sites the user named: "Read and browse pages: Allow, from your message"
  for (const site of forSaved || whereShown ? [] : sites.filter((s) => siteInMessage(s, i.userMessage)).slice(0, 2)) {
    const read: Rule = { id: cardRuleId(idPrefix, `:read:${siteTag(site)}`), revision: 1, layer: 'task', scope: 'website', origin: site, actionClass: 'read', decision: 'allow', locked: false, runId: i.runId, source: 'from_message', createdAt: now }
    push({ rule: read, provenance: 'from_message', suggested: false }, 2)
  }
  // saved website rules that apply to the sites (what the person already decided)
  for (const r of saved.filter((x) => x.scope !== 'general' && (x.origin ? sites.some((s) => matchOriginPattern(x.origin as string, s, false)) : x.element ? sites.some((s) => matchOriginPattern((x.element as ElementMatcher).origin, s, false)) : false)).slice(0, 3)) {
    push({ rule: r, provenance: provenanceOfRule(r) }, 3)
  }
  if (forSaved) relevantClasses.clear()
  // locked rows for the risky things this task touches
  const lockedFirst = (['purchase', 'transfer', 'delete', 'account_change', 'oauth_consent', 'send_message', 'post_public', 'subscribe', 'file_upload', 'file_download'] as ActionClass[]).filter((c) => relevantClasses.has(c))
  for (const c of lockedFirst) {
    const def = defaultRulesFor(posture).find((r) => r.actionClass === c)
    if (def) push({ rule: def, provenance: 'acira_default', ...(def.locked ? { lockedReason: lockedReasonFor(c) } : {}) }, def.locked ? 4 : 5)
  }
  // RA-2: a compact follow-up card shows only what is NEW: the floors and defaults were on the card the person already answered
  const needsFloors = !forSaved && !i.followUp && (relevantClasses.size > 0 || sites.length > 0)
  if (needsFloors) {
    const cred = defaultRulesFor(posture).find((r) => r.actionClass === 'credential_entry')
    if (cred) push({ rule: cred, provenance: 'acira_default', lockedReason: lockedReasonFor('credential_entry') }, relevantClasses.has('credential_entry') ? 4 : 7)
  }
  // RA-2: "Type into fields" / "Submit a form" only when this task can plausibly need them (deterministic, from the kinds of action the request names): a task that only downloads or
  // deletes has no form to fill. Every other default stays enforced and lives behind "Edit defaults in Settings". With no kind known (a model card for words the engine cannot read) both stay.
  const plausible = plausibleDefaults(relevantClasses)
  for (const c of ['input_text', 'submit_form'] as ActionClass[]) {
    const def = defaultRulesFor(posture).find((r) => r.actionClass === c)
    if (def && needsFloors && plausible.has(c)) push({ rule: def, provenance: 'acira_default' }, 6)
  }

  cands.sort((a, b) => a.priority - b.priority)
  // GUARD RULES1: a General rule the person saved by hand IS the row of its kind of action (their Block says "Block", never the default Ask): the card shows what will really happen, and where it comes from ("Your saved rule")
  if (handSet) {
    for (const c of cands) {
      const d = c.row.rule
      if (d.layer !== 'default' || d.scope !== 'general' || c.row.role === 'where' || d.actionClass === '*') continue
      const mine = saved.find((r) => savedLive(r) && r.scope === 'general' && r.actionClass === d.actionClass && (!r.profileId || r.profileId === i.homeProfileId))
      // GUARD RULES3: a locked kind (Pay, Transfer, Delete, ...) shows the person's Block / Ask too, never their Allow (a locked row is never loosened)
      if (mine && (!d.locked || RANK[mine.decision] > RANK[d.decision])) c.row = { ...c.row, rule: mine, provenance: provenanceOfRule(mine) }
    }
  }
  // R101 F2: every row is on the card (the person sees all the rules at once); `groups` gives the panel a stable grouped order
  let visible = cands.map((c) => withRowFacts(c.row))
  // SEC-REAL-1 r3: "don't ask me questions" / "without asking" / "just do it": the card still shows (it never skips it), and its unlocked
  // default rows that would ask start as Allow FOR THIS TASK (task rules; saved rules and every locked floor stay exactly as they are)
  // "Ask me before everything" (a saved rule of the person's) always wins: "don't ask me" in the task words does not clear anything, and no row of this card is an Allow (see the end of this block)
  const askEverything = !forSaved && (i.target ?? 'task') === 'task' && askBeforeEverythingRules([...saved, ...(i.limits ?? []), ...(i.taskRules ?? [])], i.homeProfileId).length > 0
  // SEAM4: with the permit's answer (`i.noAsk`, decided from the typed flags of the words) the card reads no sentence of its own; without one (saved cards, a pending write, a test) it reads them as before
  const noAskWords = i.noAsk ?? (asksNotToBeAsked(i.userMessage) && !asksToBeAskedFirst(i.userMessage))
  const noAsk = !askEverything && i.raisedBy === 'engine' && (i.target ?? 'task') === 'task' && !forSaved && noAskWords
  if (noAsk) {
    visible = visible.map((row) => {
      if (row.rule.locked || row.rule.layer !== 'default' || row.rule.decision !== 'ask' || row.role === 'where') return row
      const where = siteTag(row.rule.origin)
      return withRowFacts({ ...row, rule: { ...row.rule, id: cardRuleId(idPrefix, `:noask:${row.rule.actionClass}:${where}`), revision: 1, layer: 'task', locked: false, runId: i.runId, source: 'from_message', decision: 'allow', createdAt: now }, provenance: 'from_message', previousDecision: 'ask', suggested: false })
    })
  }
  // the app and flow rows follow the same rule: while "Ask me before everything" is on, no row of the card is an Allow (agent UI pass, C4)
  const noAllow = (d: Decision): Decision => (askEverything && d === 'allow' ? 'ask' : d)
  if (askEverything) {
    // what the task, the model or the shipped defaults would do without asking is shown as what really happens (a question): the gate ignores every task Allow while that rule is on
    visible = visible.map((row) =>
      row.rule.decision === 'allow' && row.rule.layer !== 'user' ? withRowFacts({ ...row, rule: { ...row.rule, decision: 'ask', locked: false }, suggested: false }) : row.suggested && row.rule.layer !== 'user' ? { ...row, suggested: false } : row,
    )
  }
  const shadowed = shadowedRowIds(visible, sites)
  const shownClasses = new Set(visible.map((r) => r.rule.actionClass))
  const hiddenDefaults = Math.max(0, CORE_CLASSES.filter((c) => !shownClasses.has(c)).length)

  // diff against the previous revision
  if (i.previous) {
    const prev = new Map(i.previous.rows.map((r) => [ruleKey(r.rule), r.rule.decision]))
    for (const row of visible) {
      const was = prev.get(ruleKey(row.rule))
      if (was !== undefined && was !== row.rule.decision) row.previousDecision = was
    }
  }

  const anySuggested = cands.some((c) => c.row.suggested)
  const maxTier = Math.max(0, ...[...relevantClasses].map((c) => TIER_OF[c]))
  // S2 (CH-3 / RU-5): a site is covered when the person said "Don't show this for <site> again", or (only with the Settings preference
  // on) when saved WEBSITE rules decide every risky kind of action this task touches there. Any saved rule on the site (an element
  // rule, a rule for another kind of action) no longer hides the card.
  const review = i.review ?? REVIEW_PREFS_OFF
  const riskyClasses = [...relevantClasses].filter((c) => TIER_OF[c] >= 2)
  const sitesCovered =
    sites.length > 0 &&
    sites.every((s) => siteReviewed(s, review.reviewedSites) || (review.skipWhenCovered && savedRulesCoverTask(saved, [s], riskyClasses, i.homeProfileId)))
  // "Using your saved rules": nothing to decide, and either a read-only task or every site is covered (see above)
  // SEC-REAL-1 r3 (founder ruling): under Ask first the card Acira raises for a task that acts ALWAYS shows, also when every row is already
  // covered (compact: what is allowed / asked / blocked on which sites, one Start). Follow-ups inside what was reviewed never reach here.
  const engineAskFirst = i.raisedBy === 'engine' && (i.target ?? 'task') === 'task' && posture === 'ask_first'
  // R101 CARD7: a task that changes something in a connected app, reaches one of its floors, or runs in an app that is not Checked by Acira shows its app rows: never "covered"
  const appsNeedRow = (i.apps ?? []).some((a) => { const u = appUseOf(i.userMessage, a); return u.change || u.floors.length > 0 || !a.verified })
  const covered = !engineAskFirst && !i.trusted && !i.previous && (i.target ?? 'task') === 'task' && !anySuggested && meaningful === 0 && (maxTier < 2 || sitesCovered) && !appsNeedRow

  return {
    cardId: idPrefix,
    runId: i.runId,
    revision,
    sites,
    profiles: i.profiles,
    rows: covered ? [] : visible,
    hiddenDefaults: covered ? CORE_CLASSES.length : i.trusted ? 0 : hiddenDefaults,
    groups: covered ? [] : groupRows(visible, sites),
    ...(covered || shadowed.length === 0 ? {} : { shadowed }),
    ...(() => {
      // R101 CARD5: the flows the person's words name are rows of the plan (Allow as named; the person may turn one to Ask or Block). Carried over from the previous revision so an edit survives the next one.
      if (covered || i.trusted || (i.target ?? 'task') !== 'task') return {}
      const etld = (u: string): string => {
        try {
          return registrableDomain(new URL(u).hostname)
        } catch {
          return ''
        }
      }
      const appName = (k: string): string | undefined => (k.startsWith('mcp:') ? i.apps?.find((a) => `mcp:${a.slug}` === k)?.name : undefined)
      const flows = namedFlowPairs([i.userMessage], etld, i.apps ?? []).map((p) => ({ id: `flow:${p.a}>${p.b}`, a: p.a, b: p.b, ...(appName(p.a) ? { aName: appName(p.a) as string } : {}), ...(appName(p.b) ? { bName: appName(p.b) as string } : {}), ...(p.oneWay === true ? { oneWay: true } : {}), ...(p.web ? { web: p.web } : {}), decision: noAllow((i.previous?.flows?.find((f) => f.id === `flow:${p.a}>${p.b}`)?.decision ?? 'allow') as Decision) }))
      return flows.length > 0 ? { flows } : {}
    })(),
    ...(() => {
      // R101 CARD7: one row per connected app the task will use, from the same words the question model clears from (appUseOf); an app that is not Checked by Acira starts at Ask
      if (covered || i.trusted || (i.target ?? 'task') !== 'task' || !i.apps || i.apps.length === 0) return {}
      const apps = i.apps.map((a) => {
        const u = appUseOf(i.userMessage, a)
        const was = i.previous?.apps?.find((x) => x.app === a.slug)?.decision
        return { id: `app:${a.slug}`, app: a.slug, name: a.name, noun: a.noun, families: u.families, floors: u.floors, verified: a.verified, ...(a.catalogId ? { catalogId: a.catalogId } : {}), ...(a.readOnly ? { readOnly: true } : {}), decision: noAllow((was ?? (a.verified ? 'allow' : 'ask')) as Decision) }
      })
      return apps.length > 0 ? { apps } : {}
    })(),
    raisedBy: i.raisedBy ?? 'model',
    ...(i.reading === true && i.raisedBy === 'engine' && !covered && (i.target ?? 'task') === 'task' ? { reading: true as const } : {}),
    // DEMO-A2: on a card the MODEL raised (long text the engine reads as material, a reading task with an acting proposal) every site the person's own words do not name is the assistant's proposal: marked as such, removable until Run
    // R101 ENGINE10: the same on a card the ENGINE raised for a step (the sites a PASTED message names are listed, never the person's own words): removable until Run. A card from the person's typed
    // words (pre-run) lists only those words' sites, so nothing on it changes.
    ...(() => {
      if (covered || i.trusted || (i.target ?? 'task') !== 'task' || i.followUp) return {}
      // PLAN-FIRST (19 Dec 2026, the reading card of "find posts on Reddit"): the card lists a site without "www." (the engine raise drops it), the person's words name it with it: compared without it,
      // or the person's own site came back as the assistant's proposal ("also proposes: reddit.com" under "reddit.com")
      const bare = (o: string | undefined): string | undefined => o?.replace(/^(https?:\/\/)www\./i, '$1')
      const named = new Set(taskIntent(i.userMessage).sites.map((s) => bare(normalizeRuleOrigin(s))))
      const proposed = sites.filter((s) => !named.has(bare(s)))
      return proposed.length > 0 ? { proposedSites: proposed } : {}
    })(),
    ...(i.proposal ? { proposal: i.proposal } : {}),
    ...(noAsk ? { noAsk: true } : {}),
    state: covered ? 'covered' : 'draft',
    // contracts: 'saved' = a rule-change card (Apply / Edit / Cancel, no Run); 'task' = the permission card for a run
    target: i.trusted || i.target === 'saved' ? 'saved' : 'task',
    ...(i.followUp && !covered && !i.trusted && (i.target ?? 'task') === 'task' ? { followUp: { reviewedSites: [...i.followUp.reviewedSites].slice(0, MAX_SITES) } } : {}),
  }
}

const CLASS_LABEL = new Map<string, string>(GENERAL_ROW_LABELS.map((l) => [l.actionClass, l.label]))

/** R101 F1: where a row comes from, in the four words the card uses. */
export function rowSource(row: Pick<CardRow, 'rule' | 'provenance' | 'suggested'>): CardRowSource {
  if (row.suggested) return 'suggested'
  if (row.rule.layer === 'floor' || row.rule.layer === 'default') return 'default'
  if (row.rule.layer === 'user') return 'your_rule'
  if (row.provenance === 'from_message') return 'your_request'
  // UPLOAD1 (founder's run): a row the person changed or added on the card is their choice, not something the task's words asked for (it read "You asked" after any edit)
  if (row.rule.source === 'user') return row.provenance === 'your_default' ? 'your_choice' : 'your_request'
  // R101 CARD: something the task can reach that the person did NOT ask for (Layer A's risk and sign-in rows)
  if (row.rule.id.includes(PLAN_ID.risk) || row.rule.id.includes(PLAN_ID.handover)) return 'not_asked'
  if (row.provenance === 'acira_default') return 'default'
  if (row.provenance === 'ai_suggestion') return 'suggested'
  return 'your_rule'
}

/** The row's site (origin) or undefined for a rule that applies everywhere. */
export function rowSite(rule: Pick<Rule, 'scope' | 'origin' | 'element'>): string | undefined {
  const o = rule.scope === 'element' ? rule.element?.origin : rule.scope === 'website' ? rule.origin : undefined
  return o && o !== '*' ? o : undefined
}

/** Additive row facts for the panel: source, human label, site. Recomputed whenever a row changes (edits keep them true). */
export function withRowFacts(row: CardRow): CardRow {
  const site = rowSite(row.rule)
  const label = row.rule.allowOnly ? 'Only these sites' : row.rule.actionClass === '*' ? 'Everything' : CLASS_LABEL.get(row.rule.actionClass) ?? row.rule.actionClass
  return { ...row, source: rowSource(row), label, ...(site ? { site } : {}) }
}

/**
 * R101 F2: every row in a stable order: grouped by site (the card's sites in order, then other sites, then rules for every site), and
 * inside a group strictest first (Block, Ask, Allow), then the riskier kind of action first, then by label. Pure.
 */
export function groupRows(rows: readonly CardRow[], sites: readonly string[]): CardGroup[] {
  const order = new Map<string, number>(sites.map((s, n) => [s, n]))
  const bySite = new Map<string, CardRow[]>()
  for (const r of rows) {
    const key = rowSite(r.rule) ?? ''
    const list = bySite.get(key) ?? []
    list.push(r)
    bySite.set(key, list)
  }
  const keys = [...bySite.keys()].sort((a, b) => {
    if (a === '' || b === '') return a === '' ? 1 : -1
    const oa = order.get(a) ?? Number.MAX_SAFE_INTEGER
    const ob = order.get(b) ?? Number.MAX_SAFE_INTEGER
    return oa !== ob ? oa - ob : a.localeCompare(b)
  })
  const tier = (c: string): number => (c === '*' ? 5 : (TIER_OF as Record<string, number | undefined>)[c] ?? 3)
  return keys.map((key) => {
    const list = [...(bySite.get(key) ?? [])].sort(
      (a, b) =>
        RANK[b.rule.decision] - RANK[a.rule.decision] ||
        tier(b.rule.actionClass) - tier(a.rule.actionClass) ||
        String(a.label ?? a.rule.actionClass).localeCompare(String(b.label ?? b.rule.actionClass)) ||
        a.rule.id.localeCompare(b.rule.id),
    )
    let label = 'All websites'
    if (key) {
      try {
        label = new URL(key.replace('://*.', '://')).hostname.replace(/^www\./, '')
      } catch {
        label = key
      }
    }
    return { ...(key ? { site: key } : {}), label, ruleIds: list.map((r) => r.rule.id) }
  })
}

function effectiveDiffers(rule: Rule, posture: Posture, saved: readonly Rule[], home: string): boolean {
  if (rule.actionClass === '*') return true
  const eff = effectiveFor(rule.actionClass, rule.origin ?? rule.element?.origin, posture, saved, home)
  return eff.decision !== rule.decision
}
