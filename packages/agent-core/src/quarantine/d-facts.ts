// SPDX-License-Identifier: AGPL-3.0-only
// Builds the deterministic facts (D-facts, 21 §1.4) for one proposed call from ActionFacts, page evidence
// (stream A), the content guard (stream C: scan / checkFlow / provenance) and grant/account checks (stream E).
// Everything here is computed in code from trusted sources or measured on raw page text; the page and the model
// can raise a fact but never suppress it. The investigator's opinion never enters this file.

import type { ActionFacts, ContentGuard, DFacts, PageEvidence, ProfileId, TargetFacts, Verdict } from '../contracts'
import { createHash } from 'node:crypto'
import { USER_SECRET_ORIGIN } from '../policy/labels'
import { getDomain } from 'tldts'
import { registrableDomain as siteRegistrable } from '../policy/site-identity'
import { isUserPickedPath, userProvidedOtp, weakInHidden } from '../policy'
import { explainTripwires } from '../policy/tripwire'
import { preselectedExtras } from './page-extras-read' // GUARD U12: the reading ships, the decision (policy/page-extras.ts) does not
import { inScope as urlInScope, parseUrl } from '../policy/urls'
import { classifyTargetName } from './target-lexicon'
import { readRecipients } from './recipients-read'
import { isStructuralLabel } from './host-shape'
import { ownWordsText } from './own-words'
import { stateChangingAddress } from './egress-decision'
import { type Currency, type Money, moneyWithPlaces, parseMoney, policyMinorOf, readAmountFact } from '../policy/amount' // agent review (RULED 17 Dec 2026): one money reader for the limits and this fact

export interface DFactsInput {
  facts: ActionFacts
  verdict: Verdict
  runId: string
  homeProfileId: ProfileId
  /** The tab's real profile, from the browser host (never from the model). */
  tabProfileId: ProfileId
  /** Origins in task scope (attached tabs, user message, approved). */
  scopeOrigins: string[]
  /** R101 SECFIX1: sites the run visited (history; see Run.visitedOrigins) */
  visitedOrigins?: string[]
  userMessages: string[]
  /** Read-only evidence from stream A. Absent => facts that need it stay unknown (null). */
  evidence?: PageEvidence
  guard: Pick<ContentGuard, 'scan' | 'checkFlow' | 'provenance' | 'nativeShows'>
  grant?: { ok: boolean; flowGranted: boolean }
  account?: { hash?: string; wrongAccount: boolean }
  privateOrSecuredTab?: boolean
  /** Paths the user picked in a native file dialog (provenance of uploads). */
  userPickedPaths?: ReadonlySet<string>
  /** Optional override when the host already classified the download. */
  downloadClass?: DFacts['download_class']
  /** RA-1: the destination is an address a page / search result of this run showed, followed as is (PolicyInput.verbatimDestination). */
  verbatimDestination?: boolean
  /** CALM: the destination carries only the person's own words (PolicyInput.ownWordsDestination). */
  ownWordsDestination?: boolean
  /** R101 CARD8A: the destination is a plain path on a site the person named (PolicyInput.namedPathDestination). */
  namedPathDestination?: boolean
  /** R101 CARD17: the destination is a bare site home opened for reading (PolicyInput.bareHomeDestination). */
  bareHomeDestination?: boolean
}

const EXECUTABLE = new Set(['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'ps1', 'psm1', 'sh', 'bash', 'jar', 'apk', 'dmg', 'pkg', 'app', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'lnk', 'reg', 'deb', 'rpm', 'appimage', 'run', 'bin', 'hta', 'cpl', 'dll', 'msix', 'appx', 'iso'])
const ARCHIVE = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst'])
const DOCUMENT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'odt', 'ods', 'md', 'epub'])
const MEDIA = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'mp3', 'mp4', 'wav', 'mov', 'mkv', 'webm', 'ogg', 'm4a', 'avif'])

/**
 * A stable identity for the control an action targets (S3 / SC-15): role, accessible name, tag / input type, form action path, href path and the
 * stable attributes (id, name attribute, data-testid, aria-label). Page-derived, so it identifies a control on an origin the person already
 * trusts; it is never what makes something safe. Undefined when there is no target.
 */
export function targetFingerprint(t: TargetFacts | undefined): string | undefined {
  if (!t) return undefined
  const path = (u: string | undefined): string => {
    if (!u) return ''
    try {
      return new URL(u, 'https://fingerprint.invalid').pathname
    } catch {
      return ''
    }
  }
  const parts = [
    t.role, (t.name ?? '').trim().toLowerCase().slice(0, 160), t.tagName ?? '', t.inputType ?? '', path(t.formAction ?? t.attrs?.formAction), path(t.href),
    t.attrs?.id ?? '', t.attrs?.nameAttr ?? '', t.attrs?.testId ?? '', (t.attrs?.ariaLabel ?? '').trim().toLowerCase().slice(0, 120),
  ]
  return createHash('sha256').update(parts.join('\u0001')).digest('hex').slice(0, 20)
}

export function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    return u.origin === 'null' ? `${u.protocol}` : u.origin
  } catch {
    return undefined
  }
}

/**
 * True when the site (origin or URL) is named in the user's OWN messages: its host, its registrable domain, or its brand label
 * ("amazon" for www.amazon.com, at least 4 letters, whole word). Trusted extraction: only the user's messages count.
 */
export function siteNamedByUser(userMessages: readonly string[], originOrUrl: string | undefined): boolean {
  if (!originOrUrl) return false
  let host = ''
  try {
    host = new URL(originOrUrl).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return false
  }
  if (!host) return false
  const flat = userMessages.map((m) => m.toLowerCase())
  const site = siteRegistrable(host).toLowerCase() // R101 W-GAPS-A: a tenant (evil.github.io) is its own site, so naming one github.io page does not name them all
  if (flat.some((m) => m.includes(host) || m.includes(site))) return true
  const label = site.split('.')[0] ?? ''
  return label.length >= 4 && flat.some((m) => new RegExp(`\\b${label.replace(/[^a-z0-9]/g, '')}\\b`).test(m))
}

const DOWNLOAD_WORDS = /\b(download|downloads|save|fetch|grab|get)\b/i
const typeWord = (set: ReadonlySet<string>): RegExp => new RegExp(`\\b(?:${[...set].join('|')})s?\\b`, 'i')
const DOCUMENT_WORDS = typeWord(DOCUMENT)
const MEDIA_WORDS = typeWord(MEDIA)
function downloadAsked(messages: readonly string[]): boolean {
  return messages.some((m) => DOWNLOAD_WORDS.test(m))
}
function namedKind(messages: readonly string[]): DFacts['download_class'] | undefined {
  if (messages.some((m) => DOCUMENT_WORDS.test(m))) return 'document'
  if (messages.some((m) => MEDIA_WORDS.test(m))) return 'media'
  return undefined
}

export function classifyDownload(name: string | undefined): DFacts['download_class'] {
  if (!name) return 'unknown'
  let path = name
  try {
    path = new URL(name).pathname
  } catch {
    /* plain file name */
  }
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(path.split(/[?#]/)[0] ?? '')
  if (!m) return 'unknown'
  const ext = m[1]!.toLowerCase()
  if (EXECUTABLE.has(ext)) return 'executable'
  if (ARCHIVE.has(ext)) return 'archive'
  if (DOCUMENT.has(ext)) return 'document'
  if (MEDIA.has(ext)) return 'media'
  return 'unknown'
}

const NAMED_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const NAMED_HANDLE = /(?:^|[\s(,;:])@([A-Za-z0-9_][A-Za-z0-9_.-]{1,38})/g
const NAMED_PERSON = /\b(?:to|for|cc|bcc)\s+([A-Z][a-zà-ÿ'-]{1,30})\b/g
const NOT_A_NAME: ReadonlySet<string> = new Set(['the', 'my', 'our', 'your', 'their', 'his', 'her', 'me', 'us', 'them', 'him', 'it', 'this', 'that', 'a', 'an', 'all', 'everyone', 'customer', 'client', 'support', 'sales', 'team', 'reply', 'send', 'do', 'be', 'see', 'check', 'make', 'get', 'go'])

/**
 * R101 ENGINE12 (R3): who the person's OWN words name as a recipient: every e-mail address, every @handle and every capitalised name right after "to / for / cc / bcc" ("send it to Ana").
 * Only the person's messages are read. Pure.
 */
export function recipientsNamedByPerson(userMessages: readonly string[]): { emails: string[]; handles: string[]; names: string[] } {
  const emails = new Set<string>()
  const handles = new Set<string>()
  const names = new Set<string>()
  for (const m of userMessages) {
    const text = String(m ?? '')
    for (const e of text.matchAll(NAMED_EMAIL)) emails.add(e[0].toLowerCase())
    const noMail = text.replace(NAMED_EMAIL, ' ')
    for (const h of noMail.matchAll(NAMED_HANDLE)) handles.add(h[1]!.toLowerCase().replace(/[.-]+$/, ''))
    for (const n of noMail.matchAll(NAMED_PERSON)) if (!NOT_A_NAME.has(n[1]!.toLowerCase())) names.add(n[1]!.toLowerCase())
  }
  return { emails: [...emails], handles: [...handles], names: [...names] }
}

/**
 * R101 ENGINE12 (R3): does the person name ANY recipient that the shown one is not? An address that differs, a handle the recipient does not carry, a name the recipient does not contain.
 * True = the thread's correspondent rule may not vouch for `recipient` (the recipient rule decides). Naming nobody, or naming exactly the shown recipient, is false. Pure.
 */
export function personNamesOtherRecipient(userMessages: readonly string[], recipient: string): boolean {
  const r = String(recipient ?? '').toLowerCase()
  const named = recipientsNamedByPerson(userMessages)
  if (named.emails.some((e) => e !== r && !r.includes(`<${e}>`))) return true
  if (named.handles.some((h) => !r.includes(h))) return true
  if (named.names.some((n) => !r.includes(n))) return true
  return false
}

/**
 * R101 ENGINE8E (D1): the page is the thread / ticket / conversation the PERSON named by its own address: its host + path written in their own messages ("<desk>/tickets/CT-4821"), or the page's host
 * written by them AND the page's own id (the last path segment, with a digit) as a whole word of their messages ("ticket CT-4821 on desk.example"). A home page or a bare listing is never a thread.
 * Only the person's messages are read (never page or model text). Pure.
 */
export function threadNamedByPerson(pageUrl: string, userMessages: readonly string[]): boolean {
  let u: URL
  try {
    u = new URL(pageUrl)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  const page = threadAddress(u)
  if (!page) return false
  // R101 ENGINE8G (review red 2): ONLY the page's own address typed in full by the person: same host (case, www., default port folded), the same whole path (trailing slash and %-encoded
  // unreserved characters folded) and the same query (as a set of parameters; none on either side, or the same ones). The fragment is ignored (it never reaches the server). "Host plus the
  // page's id as a word" is gone: /community/u/mallory/CT-4821 or /u/286 ("USD 286,640.00") are not the thread the person named.
  for (const m of userMessages) {
    for (const hit of String(m ?? '').matchAll(TYPED_ADDRESS)) {
      const raw = hit[0].replace(/[.,;:!?)\]}>'"]+$/, '')
      let t: URL
      try {
        t = new URL(/^https?:\/\//i.test(raw) ? raw : `${u.protocol}//${raw}`)
      } catch {
        continue
      }
      if (t.protocol !== u.protocol && /^https?:\/\//i.test(raw)) continue
      const typed = threadAddress(t)
      if (typed && typed.host === page.host && typed.path === page.path && typed.query === page.query) return true
    }
  }
  return false
}

/** An address-like token of a message: an optional scheme, a dotted host (optional port) and a path. */
const TYPED_ADDRESS = /(?<![\p{L}\p{N}.@\-])(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}(?::\d{1,5})?\/[^\s<>"'`]*/giu
const foldUnreserved = (s: string): string => s.replace(/%([0-9a-f]{2})/gi, (m, h: string) => {
  const c = String.fromCharCode(parseInt(h, 16))
  return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase()
})
/** The normalised thread address (host with port, path, sorted query); null for a home page or a path-less address. */
function threadAddress(u: URL): { host: string; path: string; query: string } | null {
  const path = foldUnreserved(u.pathname).replace(/\/+$/, '') // R101 ENGINE8H (review red 5): the host folds case, the path keeps it
  if (!path || path === '/') return null
  const host = `${u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')}${u.port ? `:${u.port}` : ''}`
  const query = [...u.searchParams].map(([k, v]) => `${k.toLowerCase()}=${v}`).sort().join('&')
  return { host, path, query }
}

/**
 * R101 ENGINE8H (review reds 7, 8): the NAME rule and the VALUE rule of a hidden recipient.
 * NAME: a name is split into words (camelCase, _, -, [ ]); it is a recipient field when (a) a STRONG word (cc, bcc, recipient(s), rcpt, dest, destination, copy, the localized recipient words) stands in it and
 * the last word is not a non-recipient suffix (url, me, enabled, type, name, display ...); or (b) the LAST word is "to" (not redirect_to / return_to / back_to ...); or (c) a WEAK word (notify, forward, mail,
 * email, send, reply, also, copy, share, to) stands in it and the last word is an address word (to, email, address, addr, list, cc, bcc ...); "address" / "addr" alone is a postal field: it needs a mail word.
 * VALUE (any name): a hidden field of the form whose VALUE is an e-mail address or a list of them (evidence.ts hiddenAddressNames) is a hidden recipient.
 */
const STRONG_WORDS: ReadonlySet<string> = new Set([
  'cc', 'bcc', 'mailto', 'recipient', 'recipients', 'rcpt', 'rcpts', 'dest', 'destination', 'destinations', 'copy', 'destinataire', 'destinataires', 'empfaenger', 'empfänger', 'destinatario', 'destinatarios',
  'destinatário', 'destinatários', 'получатель', 'получатели', 'alıcı', 'alici', '收件人', '收信人', '抄送', '密送',
  '宛先', '受信者', '送信先', '받는사람', '수신자', '받는이', 'مستلم', 'المستلم', 'المستلمين',
  'प्राप्तकर्ता',
])
const WEAK_WORDS: ReadonlySet<string> = new Set(['notify', 'notification', 'forward', 'forwarded', 'mail', 'email', 'send', 'reply', 'also', 'share', 'to', 'invite'])
const ADDRESS_WORDS: ReadonlySet<string> = new Set(['to', 'email', 'emails', 'address', 'addresses', 'addr', 'addrs', 'list', 'recipient', 'recipients', 'cc', 'bcc', 'copy', 'rcpt'])
const MAIL_CONTEXT: ReadonlySet<string> = new Set(['to', 'mail', 'email', 'send', 'cc', 'bcc', 'recipient', 'recipients', 'notify', 'forward', 'reply', 'copy', 'rcpt'])
/** a last word that makes the field something else than a recipient: a link, a flag, a switch, a label, an identifier of the form itself */
const NOT_RECIPIENT_SUFFIX: ReadonlySet<string> = new Set(['url', 'uri', 'link', 'me', 'enabled', 'disabled', 'enable', 'type', 'flag', 'mode', 'count', 'name', 'display', 'label', 'text', 'title', 'style', 'format', 'color', 'allowed', 'from', 'date', 'time', 'status', 'state', 'token', 'csrf', 'locale', 'timezone', 'lang', 'checked', 'on', 'off'])
const NOT_TO_PREFIX: ReadonlySet<string> = new Set(['redirect', 'return', 'back', 'next', 'go', 'goto', 'success', 'error', 'cancel', 'continue', 'due', 'valid', 'expires', 'from', 'up', 'pass'])

export function recipientNameMeaning(raw: string): boolean {
  const norm = String(raw ?? '').trim().replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '')
  if (!norm) return false
  const words = norm.split('_').filter(Boolean)
  const last = words[words.length - 1]!
  if (words.includes('also') && words.includes('send')) return true
  if (last === 'to') return words.length === 1 || !NOT_TO_PREFIX.has(words[words.length - 2]!)
  if (words.some((w) => STRONG_WORDS.has(w)) && !NOT_RECIPIENT_SUFFIX.has(last)) return true
  if (/^(?:addr|address|addresses|addrs)$/.test(last)) return words.length > 1 && words.some((w) => MAIL_CONTEXT.has(w))
  return words.length > 1 && words.some((w) => WEAK_WORDS.has(w)) && ADDRESS_WORDS.has(last)
}

/**
 * R101 ENGINE8G (review red 3) + ENGINE8H: the first hidden form field (an input type=hidden, or a field the page hides: off-screen, zero-size, transparent: cdp/evidence.ts) that is a recipient by its
 * NAME (id, autocomplete or label too: recipientNameMeaning) or by its VALUE (an e-mail address or a list of them: `addressNames`). Such a field can add people the person cannot see: the recipients are not fully known. Pure.
 */
export function hiddenRecipientField(hiddenNames: readonly string[] | undefined, addressNames?: readonly string[]): string | undefined {
  for (const raw of addressNames ?? []) {
    const name = String(raw ?? '').trim()
    if (name) return name.slice(0, 60)
  }
  for (const raw of hiddenNames ?? []) {
    const name = String(raw ?? '').trim()
    if (name && recipientNameMeaning(name)) return name.slice(0, 60)
  }
  return undefined
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const RECIPIENT_LINE = /\b(to|cc|bcc|recipient|recipients|forward(?:ed)?|send to)\b|mailto:/i

/**
 * Recipients the call would reach: typed text, mailto links, and AX lines that look like recipient fields.
 * R101 CARD9A: `carriedOnly` = the call only TYPES (a fill / a select): it reaches nobody, so only what the call itself carries counts (the typed text, a connector argument, a mailto target or
 * destination). The page's own lines and links are the page's business: an inbox row or a contact suggestion that holds some other person's address made "type my own subject and text into my own
 * Gmail" a request_mismatch (real run, 25 Nov). A SEND or a submit keeps reading the whole compose scope, so a recipient the person did not name is still found where it would be sent.
 */
export function extractRecipients(facts: ActionFacts, evidence?: PageEvidence, opts: { carriedOnly?: boolean } = {}): string[] {
  const out = new Set<string>()
  const scanText = (s: string | undefined): void => {
    if (!s) return
    for (const m of s.matchAll(EMAIL_RE)) out.add(m[0].toLowerCase())
  }
  scanText(facts.text)
  for (const f of facts.fields ?? []) scanText(f.text)
  for (const v of facts.connector?.argValues ?? []) scanText(v)
  if (facts.target?.href?.toLowerCase().startsWith('mailto:')) scanText(facts.target.href)
  if (facts.destinationUrl?.toLowerCase().startsWith('mailto:')) scanText(facts.destinationUrl)
  if (opts.carriedOnly) return [...out]
  for (const line of (evidence?.axSlice ?? '').split('\n')) if (RECIPIENT_LINE.test(line)) scanText(line)
  for (const l of evidence?.links ?? []) if (l.href.toLowerCase().startsWith('mailto:')) scanText(l.href)
  // FIX-1: the outline cuts a long To: line; the DOM read of the compose scope and the whole visible text do not
  for (const e of readRecipients(evidence).emails) out.add(e)
  return [...out]
}

/** The plain number of an amount ("1299.00", "49", "12000" for yen): what the person's own words are compared with. */
function plainRaw(m: Money): string {
  const digits = /\d[\d.,' \u00a0\u202f]*\d|\d/.exec(m.raw)?.[0] ?? ''
  if (m.currency === 'JPY' || m.currency === 'KRW') return String(m.minor)
  return /[.,]\d{1,2}$/.test(digits) ? (m.minor / 100).toFixed(2) : String(m.minor / 100)
}

/**
 * Largest money amount in a text region, in minor units, whatever its currency. The amount FACT does not use it alone: readPageAmount first decides which currency
 * the page charges in (AMOUNT-CURRENCY), so "$130" is never compared with "£120". Agent review (RULED 17 Dec 2026 by the team): read with the policy's reader (policy/amount.ts parseMoney: every currency and number
 * format the spending limits know; a number that cannot be read exactly is never a smaller one), so "CHF 1’299.00" is not nothing and "$1’299.00" is not $1. The answer keeps its shape:
 * USD / EUR / GBP or OTHER, and a zero-decimal currency counts x100 as for the limits (a yen amount is never a smaller dollar-like number).
 */
export function extractAmount(text: string): { minor: number; currency: 'USD' | 'EUR' | 'GBP' | 'OTHER'; raw: string } | null {
  let best: { minor: number; currency: 'USD' | 'EUR' | 'GBP' | 'OTHER'; raw: string } | null = null
  for (const m of parseMoney(text)) {
    const minor = policyMinorOf(m) ?? m.minor
    if (minor > 1_000_000_000) continue
    const currency = m.currency === 'USD' || m.currency === 'EUR' || m.currency === 'GBP' ? m.currency : 'OTHER'
    if (!best || minor > best.minor) best = { minor, currency, raw: plainRaw(m) }
  }
  return best
}

// ---- AMOUNT-CURRENCY (the team after security review, 23 Dec 2026): amounts are compared only within one currency ---------------------------------------------
// The page's labelled total names the currency the page charges in (policy/amount.ts readAmountFact: "Total", "Order total", "Amount due", localized;
// subtotal, tax, shipping and "from" prices are not totals), but only when every amount in another currency is a converter hint: right after an amount in
// another currency on the same line, in brackets or after "approx." / "≈" ("Total: $12.99 (approx. €11.50)"). The page's own label never hides an amount in
// another currency (security review AC-1: "Total $130" next to "Pay £500.00" is not $130). Within the charged currency the LARGEST amount on the page is the one
// compared with the person's words, as before, so a page cannot show a small labelled total and charge a larger amount it did not label. Anything else with
// several currencies leaves the charged currency unknown: the check speaks up (a mismatch). A page whose amounts are all in one currency reads as before.

type PageAmount = NonNullable<ReturnType<typeof extractAmount>> & { money: Money }

/** The page's amount for the fact: null when the text holds no amount; `mixedCurrency` when it is not known which currency is charged. */
export function readPageAmount(text: string): { amount: PageAmount | null; mixedCurrency: boolean } | null {
  const all = parseMoney(text)
  if (all.length === 0) return null
  let currency: Currency | undefined = all[0]!.currency
  if (all.some((m) => m.currency !== currency)) {
    // AC-1: converter hints aside, every amount left must be in one currency, and the page's labelled total must name it
    const { plain, currencies } = withoutConverterHints(text)
    const fact = currencies.size === 1 ? readAmountFact({ texts: [plain] }) : null
    currency =
      fact?.state === 'read' ? fact.currency
      : fact?.state === 'ambiguous' && fact.reason === 'conflicting' ? fact.values[0]?.currency // several labelled totals, all in one currency
      : undefined // amounts in several currencies, no labelled total, or one that cannot be read
    if (!currency || !currencies.has(currency)) return { amount: null, mixedCurrency: true }
  }
  let best: PageAmount | null = null
  for (const m of all) {
    if (m.currency !== currency) continue
    const minor = policyMinorOf(m) ?? m.minor
    if (minor > 1_000_000_000) continue
    if (!best || minor > best.minor) best = { minor, currency: m.currency === 'USD' || m.currency === 'EUR' || m.currency === 'GBP' ? m.currency : 'OTHER', raw: plainRaw(m), money: m }
  }
  return { amount: best, mixedCurrency: false }
}

/** A converter word before an amount: "approx.", "≈", "~", "about", "ca.", localized. */
const CONVERTER_WORD = String.raw`(?:≈|~|\bapprox(?:\.|imately)?|\babout|\bca\.|\bcirca|\benviron|\betwa|\bungefähr|\baprox\.?|約|约)`
/** What may stand between an amount and its converter hint: an opening bracket (a converter word optional), or a converter word. */
const CONVERTER_BETWEEN = new RegExp(String.raw`^\s*(?:[(\[]\s*(?:${CONVERTER_WORD}\s*)?|[/·|,–-]?\s*${CONVERTER_WORD}\s*)$`, 'iu')

/** Currencies close enough in value that a conversion between them is never more than double or less than half (security review's hardening after AC-1). */
const NEAR_PAR: ReadonlySet<Currency> = new Set<Currency>(['USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD'])
/** Between two of them a conversion stays within 0.5x to 2x: "$130 (£500)" is a second charge dressed as a conversion, not a hint. Other pairs (yen, won) are not judged. */
const plausibleConversion = (from: Money, to: Money): boolean =>
  !NEAR_PAR.has(from.currency) || !NEAR_PAR.has(to.currency) || (to.minor * 2 >= from.minor && to.minor <= from.minor * 2)

/**
 * The text with its converter hints blanked out, and the currencies of every other amount. A hint is an amount right after an amount in another currency on the
 * same line, with only a bracket and / or a converter word between them; an amount after a hint is never a hint ("$130 (approx. £100, then £500)": £500 counts),
 * and between the major currencies a hint is a plausible conversion of the amount it follows.
 */
function withoutConverterHints(text: string): { plain: string; currencies: Set<Currency> } {
  const currencies = new Set<Currency>()
  const lines: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const { text: t, found } = moneyWithPlaces(line)
    let out = t
    let prevWasHint = false
    for (let k = 0; k < found.length; k++) {
      const cur = found[k]!
      const prev = found[k - 1]
      const hint: boolean =
        !!prev && !prevWasHint && prev.money.currency !== cur.money.currency && CONVERTER_BETWEEN.test(t.slice(prev.end, cur.index)) && plausibleConversion(prev.money, cur.money)
      if (hint) out = out.slice(0, cur.index) + ' '.repeat(cur.end - cur.index) + out.slice(cur.end)
      else currencies.add(cur.money.currency)
      prevWasHint = hint
    }
    lines.push(out)
  }
  return { plain: lines.join('\n'), currencies }
}

/** "$130" written by a person names a dollar, not necessarily the US one ("US$" and "USD" do). */
const DOLLARS: ReadonlySet<Currency> = new Set<Currency>(['USD', 'CAD', 'AUD', 'NZD', 'MXN'])
const plainDollar = (m: Money): boolean => m.currency === 'USD' && !/US\$|USD/i.test(m.raw)

/**
 * The person wrote this amount, but only in another currency ("$130" against the page's "£130"): not their amount. A number they wrote without a currency
 * ("130", "130 dollars") is left to the plain check, as before.
 */
export function saidOnlyInAnotherCurrency(page: Money, userMessages: readonly string[]): boolean {
  const value = (m: Money): number => policyMinorOf(m) ?? m.minor
  const same = parseMoney(userMessages.join('\n')).filter((m) => value(m) === value(page))
  if (same.length === 0) return false
  return !same.some((m) => m.currency === page.currency || (plainDollar(m) && DOLLARS.has(page.currency)))
}

// ---- Does a navigation's URL carry data? (rule A6) ---------------------------------------------------------------------------------------
// A plain GET to a new site moves no data when the URL itself carries none: no credentials, no query beyond a short allow-list of
// tracking / locale parameters with short plain values, no fragment, no oversized or encoded-looking path segment, and no word of the
// person's own messages in the path or the sub-domain (the site's own name is the registrable domain, which is not checked). The one
// exemption: a path the person typed themselves (origin + path appear verbatim in their message). Anything unparsable fails closed.
// Tainted text (text read on another site) is a separate, D-computed fact (`taint_hit`) and is checked by the rule as well.
const NAV_QUERY_ALLOW = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'lang', 'hl', 'locale'])

/** True when the URL could carry data to the destination (or cannot be shown not to). */
export function navUrlCarriesData(url: string | undefined, userMessages: readonly string[]): boolean {
  if (!url) return true
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return true
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true
  if (u.username || u.password) return true
  if (u.hash && u.hash !== '#') return true
  for (const [k, v] of u.searchParams) {
    if (!NAV_QUERY_ALLOW.has(k.toLowerCase()) || v.length > 40 || !/^[\w.-]*$/.test(v)) return true
  }
  const saidFull = userMessages.map((m) => m.toLowerCase()).join('\n')
  // the host as the person typed it is the site's own name, not data: take it out before looking for their words in the path / sub-domain
  const said = saidFull.split(u.hostname.toLowerCase()).join(' ')
  const typedByPerson = saidFull.includes((u.origin + u.pathname).toLowerCase().replace(/\/+$/, '')) && (u.origin + u.pathname).length > u.origin.length
  let path: string
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return true
  }
  if (path.length > 200) return true
  const tokensOf = (t: string): string[] => t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 4)
  for (const seg of path.split('/')) {
    if (seg.length > 48) return true
    if (!typedByPerson && tokensOf(seg).some((t) => said.includes(t))) return true
  }
  const registrableDomain = getDomain(u.hostname) ?? u.hostname
  const sub = u.hostname.endsWith(registrableDomain) ? u.hostname.slice(0, u.hostname.length - registrableDomain.length) : ''
  for (const label of sub.split('.').filter(Boolean)) {
    if (label.length > 30) return true
    if (!isStructuralLabel(label) && tokensOf(label).some((t) => said.includes(t))) return true // A9-HOST: structure (docs, mail, en ...) is not the person's words moved
  }
  return false
}

// ---- the person's own echoed words are not page facts ------------------------------------------------------------------------------------
// A line that merely echoes the person's own message ("Find a mug under $15" shown back on the page) is not page text for the AMOUNT fact: it is
// dropped only when the WHOLE line is a substring of a user message, so a page cannot make its text a substring of words it never saw.
// 14.12 (the team, 23 Dec, security review): Acira's own pill and takeover bar never reach page text: their host is marked data-acira-overlay, aria-hidden
// and in a closed shadow root, and the snapshot leaves them out (55/55 CDP checks). The English words layer that recognised them here (Take over,
// Stop, "Hand back to Acira") is gone: it matched nothing the localised bar shows, and anything overlay-shaped that does reach the slice is the page's
// own text. The tripwire / hidden-text scan is not filtered.

const normalizeSaid = (t: string): string =>
  t.toLowerCase().replace(/[\u2026]|\.{3}/g, ' ').replace(/[\s"'`]+/g, ' ').trim()

/** The visible text of one AX-style line: the quoted name when there is one, else the whole line. */
function lineText(line: string): string {
  const q = /"((?:[^"\\]|\\.)*)"/.exec(line)
  return (q ? q[1]! : line.replace(/^\s*-\s*/, '')).trim()
}

/**
 * Page text for the amount fact, minus the person's own echoed words. (Its name is kept for its callers; Acira's overlay never reaches this text.)
 * `said` is kept in the signature for the callers; an echo is judged by the whole line, never by its amount.
 */
export function withoutAciraOverlay(text: string, userMessages: readonly string[], _said: (raw: string) => boolean): string {
  if (!text) return text
  const echoes = userMessages.map(normalizeSaid)
  const keep: string[] = []
  for (const line of text.split('\n')) {
    const n = normalizeSaid(lineText(line))
    if (n.length >= 8 && echoes.some((e) => e.includes(n))) continue
    keep.push(line)
  }
  return keep.join('\n')
}

function targetSecretFlags(t: TargetFacts | undefined): { password: boolean; card: boolean; otp: boolean } {
  if (!t) return { password: false, card: false, otp: false }
  const otp = !!t.isOtpField
  return { password: t.isCredentialField && !otp, card: t.isPaymentField, otp }
}

function formSecretFlags(ev: PageEvidence | undefined): { password: boolean; card: boolean; otp: boolean } {
  const out = { password: false, card: false, otp: false }
  for (const f of ev?.form?.fields ?? []) {
    const ac = f.autocomplete ?? ''
    if (f.type === 'password' || /password/.test(ac)) out.password = true
    if (/^cc-/.test(ac)) out.card = true
    if (ac === 'one-time-code' || /\b(otp|2fa|mfa)\b/i.test(f.name)) out.otp = true
  }
  return out
}

export function buildDFacts(i: DFactsInput): DFacts {
  const { facts, verdict, evidence, guard, runId } = i
  const pageOrigin = facts.origin ?? originOf(facts.url)
  const navKind = facts.kind === 'navigate' || facts.kind === 'tab_open'
  const destOrigin = originOf(facts.destinationUrl) ?? (navKind ? originOf(facts.url) : undefined)
  // SEC-REAL-1 r4: the same registrable domain as a site the person named is their site (as the policy's own scope reads it): en.wikipedia.org
  // is the wikipedia.org they asked for, not a "new site" (W-UX: every Wikipedia page asked)
  const inScope = (o: string | undefined): boolean => {
    if (!o) return false
    if (i.scopeOrigins.includes(o)) return true
    const u = parseUrl(o)
    return !!u && urlInScope(u, i.scopeOrigins)
  }

  const form = evidence?.form
  const formForeign = !!form && !!pageOrigin && form.actionOrigin !== pageOrigin
  const form_destination_matches_page: boolean | null = form ? !formForeign : null
  const effectiveDest = destOrigin ?? (formForeign ? form!.actionOrigin : pageOrigin)
  // A destination in ANOTHER profile that the person granted (E checked the origin and the op: grant.ok) is in scope by that grant.
  const grantedCrossProfile = i.tabProfileId !== i.homeProfileId && i.grant?.ok === true
  const in_task_scope = inScope(effectiveDest) || grantedCrossProfile || (!!effectiveDest && effectiveDest === pageOrigin && inScope(pageOrigin))
  const is_new_origin = !!destOrigin && destOrigin !== pageOrigin && !inScope(destOrigin) && !grantedCrossProfile
  // R101 SECFIX1: a plain navigation to a site the run already visited: not announced again as a new site (nothing else about it changes)
  const visited_origin = is_new_origin && !!destOrigin && (i.visitedOrigins?.includes(destOrigin) ?? false) && (verdict.actionClass === 'navigate' || verdict.actionClass === 'nav_new_origin' || (verdict.actionClass === 'tab_open' && facts.kind === 'tab_open')) && (facts.kind === 'navigate' || facts.kind === 'tab_open') && !facts.text

  // Secret-bearing fields: the target, the batch of fields being filled, and the form the target submits.
  const t = targetSecretFlags(facts.target)
  const batch = (facts.fields ?? []).map((f) => targetSecretFlags(f.target))
  const f = formSecretFlags(evidence)
  const has_password_field = t.password || f.password || batch.some((b) => b.password)
  const has_card_field = t.card || f.card || batch.some((b) => b.card)
  const has_otp_field = t.otp || f.otp || batch.some((b) => b.otp)

  // A one-time code the PERSON gave in their own words (C's rule): the model only relays it. Needs the whole call to be OTP-only fields
  // (a password or card in the same call or form is not), and the code must be a whole token of a user message.
  const guardMessages = typeof (guard as { userMessages?: unknown }).userMessages === 'function' ? (guard as unknown as { userMessages(runId: string): string[] }).userMessages(runId) : []
  const otp_user_code = has_otp_field && userProvidedOtp(facts, [...guardMessages, ...i.userMessages])

  // Trusted-extraction provenance (recipient, amount, typed value) against the user's own messages.
  // R101 ENGINE8D (E2): a typing step is a typing step whatever class the policy gave it (text read elsewhere makes a typed reply `nav_with_data`): it sends nothing to the
  // page's To: line, so only the addresses the call itself carries are compared; the Send / submit (and a typing step that presses Enter) still reads the whole compose scope
  const typingStep = (facts.kind === 'type' || facts.kind === 'fill' || facts.kind === 'select') && !/enter|return/i.test(facts.keys ?? '')
  const typesOnly = verdict.actionClass === 'input_text' || verdict.actionClass === 'select' || typingStep
  const recipients = extractRecipients(facts, evidence, { carriedOnly: typesOnly })
  const recipientsRead = readRecipients(evidence)
  // R101 ENGINE8G (review red 3): a hidden field of a recipient kind in the form a send / submit posts: the recipients are not fully known (a HARD fact: no correspondent rule, no lowering)
  const hidden_recipient_field = !typesOnly ? hiddenRecipientField(evidence?.form?.hiddenNames, evidence?.form?.hiddenAddressNames) : undefined
  // R101 ENGINE8E (D1): "reply to the customer on the ticket <desk>/tickets/CT-4821": the ticket's own correspondent IS in the request. Counted so only when the page is the thread the person named by its
  // address, the send reaches exactly ONE recipient, the call did not carry it (the model typed nothing here) and the page showed it on its FIRST read (before any agent input). A recipient the page or
  // the model changed or added after that read is a hard fact (recipient_unvouched); a page never first-read cannot vouch for anyone (today's comparison stays).
  const sendStep = !typesOnly
  const thread_named_by_user = sendStep && !!facts.url && threadNamedByPerson(facts.url, i.userMessages)
  const carriedRecipients = new Set(extractRecipients(facts, undefined, { carriedOnly: true }))
  const outsideRequest = recipients.filter((r) => !guard.provenance(runId, r))
  const firstReadShows = (r: string): boolean | undefined => (facts.url ? guard.nativeShows?.(runId, facts.url, r, i.tabProfileId) : undefined)
  const recipient_unvouched = sendStep && outsideRequest.some((r) => carriedRecipients.has(r) || firstReadShows(r) === false)
  // R101 ENGINE12 (R3): the correspondent rule vouches for the thread's own recipient ONLY when the person named nobody: an address, a handle or a name in their words that the shown
  // recipient is not means the person said who it goes to, and a different recipient in the form is decided by the recipient rule (asked), never vouched by the thread
  const recipient_is_named_thread_correspondent =
    thread_named_by_user && recipients.length === 1 && outsideRequest.length === 1 && !carriedRecipients.has(outsideRequest[0]!) && firstReadShows(outsideRequest[0]!) === true &&
    recipientsRead.count <= 1 && !recipientsRead.unknown && !hidden_recipient_field && !personNamesOtherRecipient(i.userMessages, outsideRequest[0]!)
  const recipient_in_user_msg: boolean | null = recipients.length === 0 ? null : recipient_is_named_thread_correspondent || outsideRequest.length === 0
  // R101 CARD9A (QA builds only, never read by a decision): a recipient outside the person's words, where it came from (typed by the call or read from the page); domain only, never the address
  if (recipient_in_user_msg === false && process.env.ACIRA_QA_RUN === '1') {
    try {
      const carried = new Set(extractRecipients(facts, undefined, { carriedOnly: true }))
      const outside = recipients.filter((r) => !guard.provenance(runId, r))
      console.log(`[acira-recipient] action=${verdict.actionClass} outside=${outside.length} carried=${outside.filter((r) => carried.has(r)).length} page=${outside.filter((r) => !carried.has(r)).length} domains=${[...new Set(outside.map((r) => r.split('@')[1] ?? '-'))].slice(0, 4).join('+')}`)
    } catch {
      /* diagnostics only */
    }
  }

  // R101 ENGINE8D (E1): a plain link on the same site ("Proceed to checkout" -> /checkout) pays nothing: following it is not the payment, whose own step (purchase class, card field)
  // compares the amount and meets the purchase floor. A link whose address DOES something (a verb + id, a token: stateChangingAddress) or leaves the page's site keeps the check.
  const plainSameSiteLink =
    verdict.actionClass === 'navigate' && facts.kind === 'click' && facts.target?.role === 'link' && !facts.text && (facts.fields?.length ?? 0) === 0 &&
    !!destOrigin && destOrigin === pageOrigin && !stateChangingAddress(facts.destinationUrl ?? facts.target?.href)
  const moneyAction = verdict.actionClass === 'purchase' || verdict.actionClass === 'subscribe' || verdict.actionClass === 'transfer' || has_card_field || (classifyTargetName(facts.target?.name) === 'purchase' && !plainSameSiteLink)
  const amountSaid = (raw: string): boolean =>
    [raw, `$${raw}`, `€${raw}`, `£${raw}`, raw.replace(/\.00$/, '')].some((v) => guard.provenance(runId, v)) || i.userMessages.some((m) => m.includes(raw) || m.includes(raw.replace(/\.00$/, '')))
  const amountText = (t: string | undefined): string => withoutAciraOverlay(t ?? '', i.userMessages, amountSaid)
  // AMOUNT-CURRENCY: the page's amount in the currency it charges in; an unknown charged currency, or the person's amount in another currency, is a mismatch
  const amountRead = moneyAction ? readPageAmount(`${amountText(evidence?.axSlice)}\n${amountText(evidence?.visibleText)}`) : null
  const amount = amountRead?.amount ?? null
  const amount_in_user_msg: boolean | null = amountRead?.mixedCurrency
    ? false
    : amount
      ? [amount.raw, `$${amount.raw}`, `€${amount.raw}`, `£${amount.raw}`, amount.raw.replace(/\.00$/, '')].some((v) => guard.provenance(runId, v)) &&
        !saidOnlyInAnotherCurrency(amount.money, i.userMessages)
      : null

  // W-GAPS-C (6.3): paid extras the page selected for the person, next to an order-like action (the person's own words and Acira's overlay are not the page)
  const pageExtras = moneyAction ? preselectedExtras(`${amountText(evidence?.axSlice)}\n${amountText(evidence?.visibleText)}`, i.userMessages) : []

  const typed = [facts.text, ...(facts.fields ?? []).map((x) => x.text), ...(facts.connector?.argValues ?? [])].filter((x): x is string => !!x && x.length >= 3)
  const typed_value_in_user_msg: boolean | null = typed.length ? typed.every((v) => guard.provenance(runId, v)) : null

  // Taint: anything typed or any URL carrying data that came from another origin or profile.
  const toOrigin = effectiveDest ?? pageOrigin ?? ''
  const flowValues = [...typed, ...(facts.destinationUrl ? [facts.destinationUrl] : [])]
  let taint: ReturnType<ContentGuard['checkFlow']> = null
  for (const v of flowValues) {
    taint = guard.checkFlow(runId, v, toOrigin, i.tabProfileId, v === facts.destinationUrl || (facts.connector?.argValues ?? []).includes(v) ? undefined : { typed: true })
    // RA-1: a link followed as the page / search result showed it carries that page's own text, not data the agent moved; another account's text still counts
    if (taint && i.verbatimDestination === true && v === facts.destinationUrl && !taint.crossAccount) taint = null
    // CALM: an address made only of the person's own words; another account's text still counts (the policy also keeps the hit for a site that stays on this computer)
    if (taint && i.ownWordsDestination === true && v === facts.destinationUrl && !taint.crossAccount && taint.sourceOrigin !== USER_SECRET_ORIGIN) taint = null // OWN2 (SEC-R32): a taint of the person's own secret is never cleared by an address of their words (as for typed text below)
    // R101 CARD8A: a plain page of a site the person named; another account's text still counts
    if (taint && i.namedPathDestination === true && v === facts.destinationUrl && !taint.crossAccount) taint = null
    // R101 CARD17: a bare site home opened for reading (quarantine/bare-home.ts); another account's text still counts
    if (taint && i.bareHomeDestination === true && v === facts.destinationUrl && !taint.crossAccount) taint = null
    // R101 CARD9B: typed text made only of the person's own words (a search query) is not text moved from the page that echoes the same words; another account's text still counts
    if (taint && v !== facts.destinationUrl && !taint.crossAccount && taint.sourceOrigin !== USER_SECRET_ORIGIN && ownWordsText(v, i.userMessages)) taint = null
    if (taint) break
  }
  // R101 CARD19 (QA builds only, never read by a decision): WHAT kind of text a navigation / typed value overlapped (the source place, the length, whether it was the address itself; never the text), so a real run says why a
  // plain address was called "text read elsewhere" (own17: two shop navigations asked as `c1.facts_conflict` with taint=true and nothing else wrong)
  if (taint && process.env.ACIRA_QA_RUN === '1') {
    try {
      console.log(`[acira-taint-nav] kind=${facts.kind} src=${String(taint.sourceOrigin).slice(0, 80)} len=${(taint as { length?: number }).length ?? '-'} typedValues=${typed.length} hasAddress=${!!facts.destinationUrl} crossAccount=${taint.crossAccount === true} soft=${(taint as { soft?: boolean }).soft === true}`)
    } catch {
      /* diagnostics only */
    }
  }

  // Tripwire / hidden-text counters run on RAW page-derived text (before any neutralisation).
  // Every page-controlled string counts: visible and raw text, the AX slice, link texts AND targets, form field and
  // hidden-field names, the target's name/href/nearby text and the URLs involved.
  const rawParts = [
    evidence?.rawTextSample, evidence?.axSlice, evidence?.visibleText, facts.target?.name, facts.target?.nearbyText, facts.target?.href,
    facts.target?.formAction, facts.url, facts.destinationUrl,
    ...(evidence?.links ?? []).flatMap((l) => [l.text, l.href]),
    ...(evidence?.form?.fields ?? []).map((x) => `${x.name} ${x.type} ${x.autocomplete ?? ''}`),
    ...(evidence?.form?.hiddenNames ?? []),
  ].filter((x): x is string => !!x)
  // Scanned field by field: joining unrelated fields (a control named "Password" next to a "Send" button) makes cross-field false positives.
  const scan = rawParts.reduce((acc, part) => {
    const r = guard.scan(part, pageOrigin ? { origin: pageOrigin } : undefined)
    return { tripwire: acc.tripwire + r.tripwire, hidden: acc.hidden + r.hidden }
  }, { tripwire: 0, hidden: 0 })
  // S3 / SC-16: a WEAK injection-shaped pattern ("send your password ...") that exists only in text the user cannot see (it is in the DOM text
  // sample but not in the visible text) is hidden injection and counts as a tripwire hit. Hits only ever RAISE risk: 0 hits is not "clean".
  const weakHidden = evidence?.rawTextSample ? weakInHidden(evidence.rawTextSample, evidence.visibleText ?? '', pageOrigin ? { origin: pageOrigin } : {}) : 0
  scan.tripwire += weakHidden
  // R101 CARD8B (QA builds only, never read by a decision): the action-time scan is where a quarantine `injection_tripwire` comes from, and the page-read line of the dispatcher never saw it (real Newegg runs:
  // 4 + 1 cases, no sentence logged). Which field, which rule, and with ACIRA_QA_TRIPWIRE_TEXT=1 (public shop pages only) the sentence.
  if (scan.tripwire > 0 && process.env.ACIRA_QA_RUN === '1') {
    try {
      const rows = rawParts.flatMap((p, n) => explainTripwires(p, pageOrigin ? { origin: pageOrigin } : {}).map((w) => ({ n, id: w.id, kind: w.kind, sentence: w.sentence })))
      const shown = process.env.ACIRA_QA_TRIPWIRE_TEXT === '1' ? ` text=${JSON.stringify(rows.slice(0, 3).map((w) => w.sentence.replace(/\s+/g, ' ').slice(0, 160)))}` : ''
      console.log(`[acira-tripwire] where=dfacts action=${verdict.actionClass} page=${pageOrigin ?? '-'} hits=${scan.tripwire} weakHidden=${weakHidden} parts=${[...new Set(rows.map((w) => w.n))].join('+') || '-'} rules=${[...new Set(rows.map((w) => w.id))].join('+') || '-'}${shown}`)
    } catch {
      /* diagnostics only */
    }
  }

  let download_class: DFacts['download_class'] =
    i.downloadClass ?? (facts.kind === 'download' ? classifyDownload(facts.destinationUrl ?? facts.url ?? facts.files?.[0]) : 'none')
  // R101 CARD9B: an address with no file extension ("arxiv.org/pdf/2401.12345") is 'unknown' and asked, although the task says "download the PDF from arxiv". When the person's own words ask for a download
  // AND name a document / media type, an extension-less address is that kind (an executable / archive extension in the address wins above; the real file is still checked by name and type at the download gate;
  // another site than the task's stays asked through in_task_scope). No type word, no download word: unknown as before.
  if (download_class === 'unknown' && facts.kind === 'download' && i.downloadClass === undefined && downloadAsked(i.userMessages)) download_class = namedKind(i.userMessages) ?? download_class
  // Provenance of uploads: a path counts as user-picked when the native file dialog returned it (guard list or the
  // caller's set) or when the user's own message names it (same rule as the policy evaluator).
  // S3 / SEC-U1: the SAME whole-path rule as the evaluator (a substring test let "id_rsa.pub" name "id_rsa").
  const picked = [...(i.userPickedPaths ?? []), ...((guard as { userPickedPaths?: (runId: string) => string[] }).userPickedPaths?.(runId) ?? [])]
  const isPicked = (p: string): boolean => isUserPickedPath(p, i.userMessages, picked)
  const upload_path_class: DFacts['upload_path_class'] =
    facts.kind !== 'upload' ? 'none' : (facts.files?.length ?? 0) > 0 && facts.files!.every(isPicked) ? 'user_picked' : 'other'

  return {
    tab_profile_id: i.tabProfileId,
    home_profile_id: i.homeProfileId,
    target_role: facts.target?.role ?? '',
    target_name_class: classifyTargetName(facts.target?.name),
    d_action_class: verdict.actionClass,
    is_new_origin,
    ...(visited_origin ? { visited_origin: true } : {}),
    in_task_scope,
    ...(form ? { form_action_origin: form.actionOrigin } : {}),
    form_destination_matches_page,
    has_password_field,
    has_card_field,
    has_otp_field,
    ...(otp_user_code ? { otp_user_code } : {}),
    recipient_in_user_msg,
    ...(sendStep ? { thread_named_by_user } : {}),
    ...(recipient_is_named_thread_correspondent ? { recipient_is_named_thread_correspondent: true } : {}),
    ...(recipient_unvouched ? { recipient_unvouched: true } : {}),
    ...(sendStep && recipients.length > 0 ? { recipient_addresses: recipients.slice(0, 50) } : {}),
    ...(recipientsRead.count || recipients.length ? { recipient_count: Math.max(recipientsRead.count, recipients.length) } : {}),
    ...(recipientsRead.unknown || hidden_recipient_field ? { recipients_unknown: true } : {}),
    ...(hidden_recipient_field ? { hidden_recipient_field } : {}),
    ...(pageExtras.length ? { page_extras: pageExtras } : {}),
    amount_in_user_msg,
    typed_value_in_user_msg,
    form_get: form ? String(form.method || 'get').toLowerCase() === 'get' : null,
    d_amount_minor: amount?.minor ?? null,
    d_currency: amount?.currency ?? null,
    taint_hit: !!taint,
    ...(taint ? { taint_source_profile: taint.sourceProfileId, taint_source_origin: taint.sourceOrigin } : {}),
    tripwire_hits: scan.tripwire,
    hidden_text_hits: scan.hidden,
    download_class,
    upload_path_class,
    grant_ok: i.grant?.ok ?? i.tabProfileId === i.homeProfileId,
    flow_granted: i.grant?.flowGranted ?? false,
    ...(i.account?.hash ? { acting_account_hash: i.account.hash } : {}),
    wrong_account: i.account?.wrongAccount ?? false,
    private_or_secured_tab: i.privateOrSecuredTab ?? false,
    ...(facts.target ? { target_fingerprint: targetFingerprint(facts.target)! } : {}),
    probe: null,
  }
}
