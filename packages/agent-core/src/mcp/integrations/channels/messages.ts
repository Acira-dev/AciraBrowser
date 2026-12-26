// SPDX-License-Identifier: AGPL-3.0-only
// What a channel message says. Chat text leaves this computer through Telegram's / Slack's / Discord's servers, so it follows the PHONE rule
// (desktop/agent/phone-server.cjs): nothing typed by the model or read from a page leaves unmasked.
//   - an approval is rendered from its template class + masked values only; never page text, the agent's own "reason", a rule id, a case id;
//   - sensitive-looking keys are hidden entirely, e-mail addresses and long digit runs are masked, URLs lose their query and fragment, text is capped;
//   - the person-visible wording is fixed English per action class (the panel owns the localized cards; this is the plain-text twin).
// A chat may ALLOW a question only when the message holds every material fact whole (what is sent or typed, to whom, the amount, merchant, card, the object deleted) AND the
// question is of a kind a phone on an open network may allow (channelMayAllow). Otherwise it is Deny and Stop only, and the message says to approve it on the computer.

import type { ApprovalRequest } from '../../../contracts'
import { revealHidden } from '../../../runtime/visible-text'
import { sanitizeText } from '../../text'

const SENSITIVE_KEY = /pass|pwd|secret|token|otp|cvv|cvc|card|number|iban|ssn|key/i

export function maskString(value: string): string {
  const text = String(value)
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
    const [local = '', domain = ''] = text.split('@')
    return `${local.slice(0, local.length <= 3 ? 1 : 3)}...@${domain}`
  }
  if (/^https?:\/\//i.test(text)) {
    try {
      const u = new URL(text)
      return `${u.origin}${u.pathname.length > 40 ? `${u.pathname.slice(0, 37)}...` : u.pathname}${u.search || u.hash ? '?...' : ''}`
    } catch {
      /* fall through */
    }
  }
  if (/\d{9,}/.test(text)) return text.replace(/\d{9,}/g, (run) => `${'•'.repeat(run.length - 2)}${run.slice(-2)}`)
  return text.length > 40 ? `${text.slice(0, 37)}...` : text
}

export function maskValues(values: Record<string, string | number | boolean> | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  let n = 0
  for (const [k, v] of Object.entries(values ?? {})) {
    if (++n > 12) break
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v
    else if (typeof v === 'string') out[k] = SENSITIVE_KEY.test(k) ? '••••' : maskString(sanitizeText(v, { max: 200 }))
  }
  return out
}

const VERB: Record<string, string> = {
  read: 'read a page',
  navigate: 'open a page',
  nav_new_origin: 'go to a new website',
  nav_with_data: 'send your information to a website',
  input_text: 'type text',
  select: 'choose an option',
  click: 'click',
  submit_form: 'submit a form',
  send_message: 'send a message',
  post_public: 'post publicly',
  purchase: 'make a purchase',
  subscribe: 'subscribe',
  transfer: 'move money',
  delete: 'delete something',
  account_change: 'change an account setting',
  oauth_consent: 'give an app access to your account',
  legal_assent: 'agree to terms, sign up or sign',
  file_upload: 'upload a file',
  file_download: 'download a file',
  credential_entry: 'enter a password',
  payment_entry: 'enter payment details',
  credential_fill: 'fill a saved login',
  card_fill: 'fill a saved card',
  account_switch: 'switch accounts',
  dialog_accept: 'accept a dialog',
  tab_open: 'open a new tab',
  connector_read: 'read from a connected app',
  connector_write: 'act in a connected app',
  private_network: 'reach a private network address',
  blocked_scheme: 'open a blocked address',
  unknown: 'do something',
}

/** The kinds of question a chat app may Allow: the same short list (and, below, the same flags) as a phone without the encrypted relay (desktop/agent/phone-server.cjs needsComputer). An allow-list, so a class added later is locked. */
export const CHANNEL_ALLOW_CLASSES: ReadonlySet<string> = new Set(['read', 'navigate', 'nav_new_origin', 'tab_open', 'input_text', 'select', 'click', 'submit_form', 'file_download', 'connector_read'])
/** The longest card every chat app carries whole (Telegram cuts the caption under a screenshot at 1024 characters). */
export const CHANNEL_CARD_MAX = 1000
export const REVIEW_ON_COMPUTER = 'Approve this one on your computer.'
/** How much of one value a card that cannot be allowed from the chat still shows. */
const SHORT_VALUE = 160

/** Who an action reaches must be readable in full to approve it (a masked recipient is no approval); everything else keeps the phone's masking. */
const RECIPIENT_KEY = /^(to|cc|bcc|recipient|hiddenRecipient|recipients|attendees|email|emails)$/i
/** What is noise on a chat card (internal plumbing of the facts), or said in words instead. */
const HIDDEN_KEY = /^(tool|kind|connector|schemaHash|schemahash|argShape|argshape|digest|args|argValues|argAll|argList|argMore|itemsAll|fieldList|formAll|messageAll|shortened|messageLength|messageHidden|messageSecret|messageUnread|objectState|objectCount|itemCount|itemMore|connectorCatalogId)$/i

/**
 * THE rule of both surfaces (the same list in apps/agent-panel/phone/templates.ts and desktop/agent/phone-server.cjs): a value of a card is a fact of the step unless it is named here as plumbing. A card that
 * leaves out, cuts or masks any fact offers no Allow. So a value the runtime adds later counts as a fact until someone decides otherwise.
 * Plumbing says how the step is carried out or where it stands in the task, or is a short copy of facts the card carries whole (argList and itemsAll: copies of what the arguments hold). `url` too, in one case: see isPlumbing.
 */
export const PLUMBING_KEYS: readonly string[] = [
  'tool', 'kind', 'role', 'schemaHash', 'argShape', 'digest', 'argValues', 'argList', 'argMore', 'itemsAll', 'connectorCatalogId', 'connectorFamily', 'toolRead', 'shortened', 'messageLength', 'fieldCount', 'step', 'total', 'worker',
]
const PLUMBING = new Set(PLUMBING_KEYS)

export function isPlumbing(key: string, values: Record<string, unknown>): boolean {
  if (PLUMBING.has(key)) return true
  if (key !== 'url') return false
  // the copy of the destination, or the address of the page the step is on (what it sends to is `destination`)
  const { url, page, destination } = values
  return url === destination || (typeof url === 'string' && typeof page === 'string' && page !== '' && (url === page || url.startsWith(`${page}/`)))
}

/** What "Allow once" approves: these are on the card first. */
export const MATERIAL_KEYS: readonly string[] = [
  'hiddenWarning', 'amount', 'merchant', 'orderTotal', 'recipient', 'hiddenRecipient', 'recipientCount', 'to', 'cc', 'bcc', 'recipients', 'attendees', 'email', 'emails', 'destination', 'formDestination', 'subject', 'text', 'keys', 'message', 'messageEnd', 'body', 'form', 'files',
  'object', 'items', 'connectorName', 'toolTitle', 'toolChanged', 'args', 'agentTask', 'extras', 'signedInAs', 'askedFor', 'account', 'held_count', 'held_0', 'held_1', 'held_2', 'held_3', 'held_4', 'held_5', 'card', 'count',
]
const MATERIAL = new Set(MATERIAL_KEYS)

/** A value the card already says: the element's name under its other names, the page's site on the "Where" line. */
function saidAlready(key: string, values: Record<string, unknown>, origin: string): boolean {
  if (key === 'label' || key === 'field') return values[key] === values.name
  if (key === 'page' || key === 'site') return values[key] === origin
  return false
}
/** How many values that are not facts fill a short card. */
const OTHER_ROWS = 6

type Values = Record<string, string | number | boolean>

/** A fill of several fields ([field, value] pairs from the runtime) as lines; each value is quoted, so it can never pass for another field's line. */
function fieldLines(raw: string): string {
  try {
    return (JSON.parse(raw) as Array<[unknown, unknown]>).map(([field, value]) => `${String(field)}: ${JSON.stringify(String(value))}`).join('\n')
  } catch {
    return raw
  }
}

/** The whole forms the runtime carries beside its folded ones take the folded ones' places. */
function wholeNames(values: Values | undefined): Values {
  const v: Values = { ...(values ?? {}) }
  if (typeof v.argAll === 'string') {
    v.args = v.argAll
    delete v.argAll
  } else delete v.args // the canonical JSON copy (it may be cut): its facts are read below, and it is never "whole"
  if (typeof v.fieldList === 'string') {
    v.text = fieldLines(v.fieldList)
    delete v.fieldList
  }
  if (typeof v.messageAll === 'string') {
    v.message = v.messageAll
    delete v.messageAll
    delete v.messageEnd
    delete v.messageHidden
  }
  if (typeof v.formAll === 'string') {
    v.form = v.formAll
    delete v.formAll
  }
  return v
}

/** What the runtime itself says it could not put on the card whole, in words. */
function missingLines(v: Values): string[] {
  const out: string[] = []
  const cut = typeof v.shortened === 'string' ? v.shortened.split(',').map((k) => (k === 'fieldList' ? 'text' : k)) : []
  const cutHere = cut.filter((k) => !PLUMBING.has(k))
  if (cutHere.length) out.push(`(shortened here: ${cutHere.join(', ')})`)
  if (v.messageSecret === true) out.push('message: (a secret-looking value, not shown here)')
  if (v.messageUnread === true) out.push('message: (it could not be read)')
  if (Number(v.messageHidden) > 0) out.push(`(${Number(v.messageHidden)} characters of the message are not shown here)`)
  if (Number(v.itemMore) > 0) out.push(`(${Number(v.itemMore)} more items are not shown here)`)
  if (v.objectState === 'unreadable') out.push('object: (it could not be read)')
  else if (typeof v.object === 'string' && Number(v.objectCount) > v.object.split('\n').filter(Boolean).length) out.push(`(${Number(v.objectCount)} items in all: not all are named here)`)
  if (Number(v.held_count) > Object.keys(v).filter((k) => /^held_\d+$/.test(k)).length) out.push('(not every held request is listed here)')
  return out
}

/** The same masking as the rest of the message (query / fragment / credentials, addresses, long digit runs), without cutting anything. A recipient's address stays. */
function maskInline(key: string, text: string): string {
  const noQueries = text.replace(/https?:\/\/\S+/gi, (m) => {
    try {
      const u = new URL(m)
      return u.search || u.hash || u.username || u.password ? `${u.origin}${u.pathname}${u.search || u.hash ? '?...' : ''}` : m
    } catch {
      return m
    }
  })
  if (RECIPIENT_KEY.test(key)) return noQueries
  return noQueries
    .replace(/([^\s@,;<>()"']+)@([^\s@,;<>()"']+\.[^\s@,;<>()"']+)/g, (_m, local: string, domain: string) => `${local.slice(0, local.length <= 3 ? 1 : 3)}...@${domain}`)
    .replace(/\d{9,}/g, (run) => `${'•'.repeat(run.length - 2)}${run.slice(-2)}`)
}

/** One material value as the chat shows it, and whether that IS the value. */
function materialValue(key: string, v: string | number | boolean): { shown: string; whole: boolean } {
  if (typeof v !== 'string') return { shown: String(v), whole: true }
  const text = v.replace(/\r\n?/g, '\n').trim()
  // ("keys" is the keyboard keys of a press, not a secret)
  if (key !== 'keys' && SENSITIVE_KEY.test(key)) return { shown: '••••', whole: text === '' }
  const shown = maskInline(key, revealHidden(text).text)
  return { shown, whole: shown === text && !text.includes('••') }
}

function showValue(key: string, v: unknown): string | undefined {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (typeof v === 'string') {
    const clean = sanitizeText(v, { max: 160 })
    if (SENSITIVE_KEY.test(key)) return '••••'
    return RECIPIENT_KEY.test(key) ? clean.slice(0, 120) : maskString(clean).slice(0, 100)
  }
  if (Array.isArray(v)) {
    const items = v.slice(0, 6).map((x) => showValue(key, x)).filter((x): x is string => !!x)
    return items.length ? `${items.join(', ')}${v.length > 6 ? ` (+${v.length - 6} more)` : ''}` : undefined
  }
  return undefined
}

/** The key facts of a connector call (recipients, subject, times, a short preview of the text), from the call's canonical argument JSON. */
function callFacts(values: Values | undefined): string[] {
  const raw = values?.args
  if (typeof raw !== 'string') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const out: string[] = []
  // recipients and subject first, then the rest in a stable order, the body last and short
  const entries = Object.entries(parsed as Record<string, unknown>).filter(([k]) => !HIDDEN_KEY.test(k))
  const rank = (k: string): number => (RECIPIENT_KEY.test(k) ? 0 : /^(subject|summary|title|name)$/i.test(k) ? 1 : /^(body|text|content|description|values)$/i.test(k) ? 9 : 5)
  for (const [k, v] of entries.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).slice(0, 8)) {
    const s = showValue(k, v)
    if (s) out.push(`${sanitizeText(k, { max: 30 })}: ${rank(k) === 9 ? s.slice(0, 80) : s}`)
  }
  return out
}

/** Kinds of question that are allowed on the computer only, whatever the card can show. */
function lockedForChat(a: ApprovalRequest): boolean {
  if (!CHANNEL_ALLOW_CLASSES.has(a.actionClass)) return true
  if ((a.ruleIds ?? []).some((id) => /^(floor|highimpact)\./.test(String(id)))) return true
  return Boolean(a.trial || a.group || a.repeatOf || a.notInRequest)
}

/** The message. `full`: every material value as it is; otherwise each is cut short. `whole` says whether the full form holds every material fact as it is. */
function render(a: ApprovalRequest, now: number, full: boolean, onComputer: boolean): { text: string; whole: boolean } {
  let whole = true
  const lines: string[] = []
  lines.push(`Acira wants to ${VERB[a.actionClass] ?? 'do something'}.`)
  if (a.notInRequest) lines.push('NOT in your request: this goes beyond what you asked.')
  const origin = sanitizeText(a.origin ?? '', { max: 100 })
  if (origin) lines.push(`Where: ${origin}`)
  if (origin !== (a.origin ?? '')) whole = false
  const values = wholeNames(a.values)
  const line = (key: string, v: string | number | boolean): string => {
    const m = materialValue(key, v)
    if (!m.whole) whole = false
    const shown = !full && m.shown.length > SHORT_VALUE ? `${m.shown.slice(0, SHORT_VALUE - 1)}…` : m.shown
    // further lines of a value are indented under it, so a value cannot pass for another fact
    return `${sanitizeText(key, { max: 30 })}: ${shown.split('\n').join('\n      ')}`
  }
  if (a.changedSinceApproval) lines.push(line('changed since you answered', a.changedSinceApproval))
  const material = MATERIAL_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(values, k) && values[k] !== '').map((k) => line(k, values[k]!))
  const missing = missingLines(values)
  // a connector call without the whole list of its arguments: what can be read from the short copy is shown, and it is never whole
  const facts = a.values?.argAll === undefined ? callFacts(a.values) : []
  if (typeof a.values?.args === 'string' && a.values.argAll === undefined) whole = false
  if (missing.length) whole = false
  // the connector is said by its own name and the tool's title: without them its raw name would be left off the card
  if (typeof values.connector === 'string' && values.connectorName === undefined) whole = false
  const rest = Object.entries(values).filter(([k, v]) => !HIDDEN_KEY.test(k) && !MATERIAL.has(k) && v !== '')
  const isOther = (k: string): boolean => isPlumbing(k, a.values ?? {}) || saidAlready(k, values, a.origin ?? '')
  // every other fact of the step is on the card too, whole (or the card offers no Allow); plumbing and what is said already only fill what room is left, short
  const more = rest.filter(([k]) => !isOther(k)).map(([k, v]) => line(k, v))
  const other = rest
    .filter(([k]) => isOther(k))
    .slice(0, Math.max(0, OTHER_ROWS - more.length))
    .map(([k, v]) => [k, showValue(k, v)] as const)
    .filter((e): e is readonly [string, string] => e[1] !== undefined)
    .map(([k, v]) => `${sanitizeText(k, { max: 30 })}: ${v}`)
  // every fact when the card can be allowed from here; otherwise the card stays short
  const shown = full ? [...missing, ...material, ...more, ...facts, ...other] : [...missing, ...facts, ...material, ...more, ...other].slice(0, 10)
  if (shown.length) lines.push(...shown.map((s) => `  ${s}`))
  const label = sanitizeText(a.profile?.label ?? a.profile?.name ?? '', { max: 60 })
  const email = typeof a.profile?.emailMasked === 'string' ? sanitizeText(a.profile.emailMasked, { max: 60 }) : ''
  if (label || email) lines.push(`Account: ${[label, email].filter(Boolean).join(' ')}`)
  if (a.group?.items?.length) lines.push(`Covers ${a.group.items.length} similar actions.`)
  if (a.repeatOf) lines.push('This may repeat something already done. Deny unless you want it twice.')
  if (onComputer) lines.push(REVIEW_ON_COMPUTER)
  if (typeof a.expiresAt === 'number' && a.expiresAt > now) lines.push(`Answer within ${Math.max(1, Math.round((a.expiresAt - now) / 60_000))} min.`)
  return { text: lines.join('\n'), whole }
}

const offersAllow = (a: ApprovalRequest): boolean => !Array.isArray(a.choices) || a.choices.includes('allow_once')

/** May a chat app offer (and take) "Approve once" for this question? Deny and Stop are always possible. */
export function channelMayAllow(a: ApprovalRequest, now = Date.now()): boolean {
  if (!offersAllow(a) || lockedForChat(a)) return false
  const card = render(a, now, true, false)
  return card.whole && card.text.length <= CHANNEL_CARD_MAX
}

export function describeApproval(a: ApprovalRequest, now = Date.now()): string {
  if (channelMayAllow(a, now)) return render(a, now, true, false).text
  return render(a, now, false, offersAllow(a)).text
}

/** A cut position that does not fall between the two halves of a letter written as a surrogate pair (an emoji, a rare Chinese character): a half letter is refused by the chat apps. */
const wholeLetterCut = (text: string, cut: number): number => (cut > 0 && cut < text.length && /[\uD800-\uDBFF]/.test(text[cut - 1]!) && /[\uDC00-\uDFFF]/.test(text[cut]!) ? cut - 1 : cut)

/** The first `max` characters of `text`, never ending in half a letter. */
export function clipText(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, wholeLetterCut(text, max))
}

/** Splits text at line or word boundaries into chunks of at most `max` characters (a cut never splits a letter). */
export function chunkText(text: string, max: number): string[] {
  const t = text.trim()
  if (!t) return []
  if (t.length <= max) return [t]
  const out: string[] = []
  let rest = t
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max)
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max)
    if (cut < max * 0.5) cut = wholeLetterCut(rest, max)
    out.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) out.push(rest)
  return out
}
