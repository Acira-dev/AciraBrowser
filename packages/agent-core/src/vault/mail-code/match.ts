// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: the deterministic decision "may the vault fill THIS code on THIS page". Pure: facts in, a code or a refusal out. No model, no network, no state.
// Order of the checks is the order of the safety argument: the page first (never a sensitive site, never a money or protection page), then the mail's SENDER (the registrable
// domain must be the page's, or one reviewed alias), then freshness (after the page asked, inside a few minutes), then the mail's kind and links, then exactly ONE code.
// The mail is untrusted text: only its sender address, its link hosts, its age and the digits of the code are used; no sentence of it is ever copied, returned or obeyed.

import { sensitiveCategoryOfUrl } from '../../policy/sensitive-sites'
import { registrableDomain } from '../../policy/urls'
import { FOOTER_LINKS, LINK_INFRASTRUCTURE, addressHost, pageHost, senderServesPage, siteOfHost } from './domains'
import { extractCodes } from './extract'
import { classifyMailKind, classifyPageKind } from './kind'

export interface MailFact {
  /** The From address as the mail client shows it ("Acme <no-reply@mail.acme.com>" or "no-reply@mail.acme.com"). */
  from: string
  /** When the mail arrived (epoch ms), when the client says so in a form the reader could parse. */
  receivedAtMs?: number
  /** The reader's own search bounded the mail to "after the request time" (a search operator): no readable timestamp is needed. Never true for a mail the reader did not search. */
  afterRequest?: boolean
  subject: string
  /** The body as plain text, already cut to a bounded size by the reader. */
  text: string
  /** Hosts of the links in the body. */
  linkHosts?: string[]
}

export type MailRefusal =
  | 'bad_page' | 'sensitive_site' | 'page_kind' | 'no_mail' | 'wrong_sender' | 'stale' | 'no_code'
  | 'several_mails' | 'several_codes' | 'mail_kind' | 'foreign_links' | 'already_used'

export interface MailMatchInput {
  pageUrl: string
  /** The page's own words that describe the code field and the screen: title, the field's label / placeholder. Optional. */
  pageContext?: string
  mails: readonly MailFact[]
  /** When the page asked for the code in this run (epoch ms). */
  askedAtMs: number
  nowMs: number
  /** A mail may be a little older than the moment the page asked (the mail leaves the site just before the page shows the field). Default 20 s. */
  skewMs?: number
  /** How long after the request a mail still counts, and how old it may be when used. Default 5 minutes. */
  windowMs?: number
  /** Keys of mails already used (once-only). */
  used?: ReadonlySet<string>
}

export type MailMatch =
  | { ok: true; code: string; senderHost: string; senderDomain: string; mailKey: string }
  | { ok: false; reason: MailRefusal }

export const DEFAULT_SKEW_MS = 20_000
export const DEFAULT_WINDOW_MS = 5 * 60_000

/** A short non-cryptographic key for the used-once list. It never contains the code. */
export function mailKeyOf(senderHost: string, receivedAtMs: number | undefined, subject: string, code: string): string {
  let h = 0x811c9dc5
  for (const ch of `${senderHost}|${receivedAtMs ?? ''}|${subject.slice(0, 200)}|${code}`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `m${h.toString(36)}`
}

function linkProblem(mail: MailFact, senderHost: string, page: string): boolean {
  const hosts = new Set<string>((mail.linkHosts ?? []).map((h) => h.toLowerCase().replace(/\.+$/, '')).filter(Boolean))
  // a web address written out in the text counts like a link
  for (const m of `${mail.subject}\n${mail.text}`.matchAll(/\b(?:https?:\/\/|www\.)([a-z0-9][a-z0-9.-]*[a-z0-9])/gi)) hosts.add(m[1]!.toLowerCase())
  for (const h of hosts) {
    const domain = siteOfHost(h) || registrableDomain(h)
    if (!domain) return true
    if (LINK_INFRASTRUCTURE.has(domain) || FOOTER_LINKS.has(domain) || FOOTER_LINKS.has(h)) continue
    if (senderServesPage(h, page) || senderServesPage(h, senderHost)) continue
    return true
  }
  return false
}

/** May the vault fill a code from one of these mails into this page? Returns the code (for the trusted filler only) or the first refusal. */
export function decideMailCode(input: MailMatchInput): MailMatch {
  const skew = input.skewMs ?? DEFAULT_SKEW_MS
  const window = input.windowMs ?? DEFAULT_WINDOW_MS
  const page = pageHost(input.pageUrl)
  if (!page || !siteOfHost(page)) return { ok: false, reason: 'bad_page' }
  if (sensitiveCategoryOfUrl(input.pageUrl)) return { ok: false, reason: 'sensitive_site' }
  if (!classifyPageKind(input.pageUrl, input.pageContext ?? '').ok) return { ok: false, reason: 'page_kind' }
  if (!Number.isFinite(input.askedAtMs) || input.nowMs - input.askedAtMs > window + skew) return { ok: false, reason: 'stale' }
  if (input.mails.length === 0) return { ok: false, reason: 'no_mail' }

  // 1. the sender: its registrable domain is the page's (or one reviewed alias). Everything else is a relay or a look-alike.
  const aligned = input.mails.filter((m) => senderServesPage(addressHost(m.from), page))
  if (aligned.length === 0) return { ok: false, reason: 'wrong_sender' }

  // 2. fresh: it arrived after the page asked (a little earlier is allowed), within the window, and is not from the future
  const fresh = aligned.filter((m) => {
    if (typeof m.receivedAtMs === 'number') return m.receivedAtMs >= input.askedAtMs - skew && m.receivedAtMs <= input.nowMs + 60_000 && input.nowMs - m.receivedAtMs <= window + skew
    return m.afterRequest === true
  })
  if (fresh.length === 0) return { ok: false, reason: 'stale' }

  // 3. mails that carry a code at all; other mails of the site in the same minutes (a welcome note) do not count
  const withCodes = fresh.map((mail) => ({ mail, codes: extractCodes(mail.subject, mail.text) })).filter((x) => x.codes.length > 0)
  if (withCodes.length === 0) return { ok: false, reason: 'no_code' }
  const distinct = new Set(withCodes.flatMap((x) => x.codes))
  if (distinct.size > 1) return { ok: false, reason: withCodes.length > 1 ? 'several_mails' : 'several_codes' }

  // the newest of the mails that carry the one code
  const chosen = [...withCodes].sort((a, b) => (b.mail.receivedAtMs ?? 0) - (a.mail.receivedAtMs ?? 0))[0]!
  const code = chosen.codes[0]!
  const senderHost = addressHost(chosen.mail.from)

  // 4. what kind of mail, and where its links go
  if (!classifyMailKind(chosen.mail.subject, chosen.mail.text).ok) return { ok: false, reason: 'mail_kind' }
  if (linkProblem(chosen.mail, senderHost, page)) return { ok: false, reason: 'foreign_links' }

  // 5. once only
  const mailKey = mailKeyOf(senderHost, chosen.mail.receivedAtMs, chosen.mail.subject, code)
  if (input.used?.has(mailKey)) return { ok: false, reason: 'already_used' }
  return { ok: true, code, senderHost, senderDomain: registrableDomain(senderHost), mailKey }
}

/** The plain sentence for a refusal: shown to the person and returned to the model. Never contains a code or a mail sentence. */
export function refusalText(reason: MailRefusal, site: string): string {
  const where = site || 'this site'
  switch (reason) {
    case 'sensitive_site':
      return `${where} handles money, health or your identity, so the code stays with you. You can enter it yourself.`
    case 'page_kind':
    case 'mail_kind':
      return `That code is not a plain sign-in or sign-up code, so it stays with you. You can enter it yourself.`
    case 'no_mail':
    case 'stale':
    case 'no_code':
      return `No new code arrived from ${where}. You can enter it yourself.`
    case 'wrong_sender':
      return `The mail that arrived is not from ${where}, so Acira did not use it. You can enter the code yourself.`
    case 'several_mails':
    case 'several_codes':
      return `More than one code arrived, so Acira cannot tell which one ${where} wants. You can enter it yourself.`
    case 'foreign_links':
      return `The mail links to another website, so Acira did not use its code. You can enter it yourself.`
    case 'already_used':
      return `That code was already used. You can enter a new one yourself.`
    default:
      return `Acira could not fill the code from your mail. You can enter it yourself.`
  }
}
