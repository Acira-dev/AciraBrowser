// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 3: MAGIC LINKS through the vault. Many sites e-mail a sign-in LINK instead of a code. Same rules as mail codes (the same matcher checks, the same reader, the same switch
// and per-site grant), and one more that is specific to a link: where it GOES. Pure apart from one injected step: `resolve(url)` follows redirects in the TRUSTED layer (no cookies, no
// referrer, nothing sent to a third party that the click would not send) and says where the link ends up. Facts in, one link or one refusal out; no model, no state.
//   1. the page: not a sensitive site, not a money / protection page.
//   2. the mail: from the page's own registrable domain (the same sender rule as codes), fresh (arrived after the page asked), not about money or an account change.
//   3. the link: exactly ONE candidate link; its own registrable domain is the site that is asking, or it is the mail provider's known click-tracking host and the redirect chain ENDS on
//      that site (verified by following it); a link we cannot follow or that ends anywhere else is handed over. Never a link that confirms a payment, transfer, password or e-mail
//      change, account deletion or a device approval.
//   4. once only.
// The link is a bearer token: whoever has it is signed in. It is returned only to the trusted opener; the model gets `maskLinkUrl(url)` (origin and path, query and fragment hidden).

import { sensitiveCategoryOfUrl } from '../../policy/sensitive-sites'
import { registrableDomain } from '../../policy/urls'
import { FOOTER_LINKS, LINK_INFRASTRUCTURE, addressHost, pageHost, senderServesPage, siteOfHost } from '../mail-code/domains'
import { classifyMailKind, classifyPageKind } from '../mail-code/kind'
import { DEFAULT_SKEW_MS, DEFAULT_WINDOW_MS, mailKeyOf, type MailFact, type MailRefusal } from '../mail-code/match'

export interface LinkMailFact extends Omit<MailFact, 'linkHosts'> {
  /** Every link of the mail as the reader saw it (full addresses; the reader hands them only to the trusted layer). */
  links: string[]
}

export type LinkRefusal = MailRefusal | 'no_link' | 'several_links' | 'link_site' | 'link_unresolved' | 'link_kind'

export interface LinkMatchInput {
  pageUrl: string
  pageContext?: string
  mails: readonly LinkMailFact[]
  askedAtMs: number
  nowMs: number
  skewMs?: number
  windowMs?: number
  used?: ReadonlySet<string>
  /** More click-tracking hosts (registrable domains), for a disposable test profile only: the product passes none. */
  extraInfra?: readonly string[]
  /** Follows redirects (trusted layer, no cookies). Returns the final address, or undefined when it cannot tell. Absent = a tracking link is handed over. */
  resolve?: (url: string) => Promise<string | undefined>
}

export type LinkMatch =
  | { ok: true; url: string; finalUrl: string; senderHost: string; mailKey: string }
  | { ok: false; reason: LinkRefusal }

// What a link that CHANGES something says in its own address.
const LINK_REFUSE = /(?:payments?|checkout|transfers?|payees?|withdraw|invoice|reset|forgot|recover|password|passwd|change[-_ ]?(?:e-?mail|phone|number)|e-?mail[-_ ]?change|delete|close[-_ ]?account|deactivate|authori[sz]e|approve|device|2fa|mfa|two[-_ ]?step|unsubscribe|optout|opt-out|preferences|privacy|terms|help|support)/i
const SIGN_IN_WORDS = /\b(?:sign[ -]?in|sign[ -]?up|log[ -]?in|verify|confirm your (?:e-?mail|address|account)|magic link|continue|welcome|get started|activate)\b/i
const IMAGE = /\.(?:png|jpe?g|gif|svg|webp|ico)(?:[?#]|$)/i

function parse(raw: string): URL | undefined {
  try {
    const u = new URL(raw.trim())
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : undefined
  } catch {
    return undefined
  }
}
const isInfra = (host: string, extra?: readonly string[]): boolean => {
  const site = siteOfHost(host) || registrableDomain(host)
  return LINK_INFRASTRUCTURE.has(site) || (!!extra && extra.includes(site))
}
/** True when the host is a mail click-tracking host the redirect follower may follow (the known sending services; `extra` is for a disposable test profile only). */
export const isLinkInfrastructureHost = (host: string, extra?: readonly string[]): boolean => isInfra(host, extra)
const isFooter = (host: string): boolean => FOOTER_LINKS.has(siteOfHost(host) || registrableDomain(host)) || FOOTER_LINKS.has(host)

/** Same registrable domain, no aliases (a link must go to THE site that is asking). */
export function linkIsPageSite(linkHost: string, page: string): boolean {
  const a = siteOfHost(linkHost) || registrableDomain(linkHost)
  const b = siteOfHost(page) || registrableDomain(page)
  return !!a && a === b
}

export async function decideMailLink(input: LinkMatchInput): Promise<LinkMatch> {
  const skew = input.skewMs ?? DEFAULT_SKEW_MS
  const window = input.windowMs ?? DEFAULT_WINDOW_MS
  const page = pageHost(input.pageUrl)
  if (!page || !siteOfHost(page)) return { ok: false, reason: 'bad_page' }
  if (sensitiveCategoryOfUrl(input.pageUrl)) return { ok: false, reason: 'sensitive_site' }
  const pageKind = classifyPageKind(input.pageUrl, input.pageContext ?? '')
  if (!pageKind.ok && pageKind.why !== 'not_a_signin_code') return { ok: false, reason: 'page_kind' }
  if (!Number.isFinite(input.askedAtMs) || input.nowMs - input.askedAtMs > window + skew) return { ok: false, reason: 'stale' }
  if (input.mails.length === 0) return { ok: false, reason: 'no_mail' }

  const aligned = input.mails.filter((m) => senderServesPage(addressHost(m.from), page))
  if (aligned.length === 0) return { ok: false, reason: 'wrong_sender' }
  const fresh = aligned.filter((m) => {
    if (typeof m.receivedAtMs === 'number') return m.receivedAtMs >= input.askedAtMs - skew && m.receivedAtMs <= input.nowMs + 60_000 && input.nowMs - m.receivedAtMs <= window + skew
    return m.afterRequest === true
  })
  if (fresh.length === 0) return { ok: false, reason: 'stale' }

  // the mails that carry a link that could be the sign-in link: not an image, not a store / social footer, not a page about the account's settings
  const candidates: Array<{ mail: LinkMailFact; url: URL }> = []
  for (const mail of fresh) {
    const kind = classifyMailKind(mail.subject, mail.text)
    if (!kind.ok && kind.why !== 'not_a_signin_code') return { ok: false, reason: 'mail_kind' }
    for (const raw of mail.links) {
      const u = parse(raw)
      if (!u || IMAGE.test(u.pathname) || isFooter(u.hostname)) continue
      candidates.push({ mail, url: u })
    }
  }
  if (candidates.length === 0) return { ok: false, reason: 'no_link' }
  // exactly one (the same address twice is one)
  const distinct = new Map<string, { mail: LinkMailFact; url: URL }>()
  for (const c of candidates) distinct.set(c.url.href, c)
  if (distinct.size > 1) return { ok: false, reason: 'several_links' }
  const chosen = [...distinct.values()][0]!
  if (!SIGN_IN_WORDS.test(`${chosen.mail.subject}\n${chosen.mail.text}`.slice(0, 6000))) return { ok: false, reason: 'mail_kind' }

  // where it goes: straight to the site, or through the mail provider's own click tracking and ending on the site
  let finalUrl = chosen.url
  if (!linkIsPageSite(chosen.url.hostname, page)) {
    if (!isInfra(chosen.url.hostname, input.extraInfra)) return { ok: false, reason: 'link_site' }
    if (!input.resolve) return { ok: false, reason: 'link_unresolved' }
    let end: string | undefined
    try {
      end = await input.resolve(chosen.url.href)
    } catch {
      end = undefined
    }
    const parsed = end ? parse(end) : undefined
    if (!parsed) return { ok: false, reason: 'link_unresolved' }
    if (!linkIsPageSite(parsed.hostname, page)) return { ok: false, reason: 'link_site' }
    finalUrl = parsed
  }
  if (LINK_REFUSE.test(decodeURIComponent(finalUrl.pathname)) || LINK_REFUSE.test(decodeURIComponent(chosen.url.pathname)) || LINK_REFUSE.test(finalUrl.search.replace(/token=[^&]*/gi, ''))) return { ok: false, reason: 'link_kind' }

  const senderHost = addressHost(chosen.mail.from)
  const mailKey = mailKeyOf(senderHost, chosen.mail.receivedAtMs, chosen.mail.subject, finalUrl.href)
  if (input.used?.has(mailKey)) return { ok: false, reason: 'already_used' }
  return { ok: true, url: chosen.url.href, finalUrl: finalUrl.href, senderHost, mailKey }
}

/** The plain sentence for a refusal (shown to the person, returned to the model). Never an address, a token or a sentence of the mail. */
export function linkRefusalText(reason: LinkRefusal, site: string): string {
  const where = site || 'this site'
  switch (reason) {
    case 'sensitive_site':
      return `${where} handles money, health or your identity, so the sign-in link stays with you. You can open it yourself from your mail.`
    case 'page_kind':
    case 'mail_kind':
    case 'link_kind':
      return 'That link is not a plain sign-in link, so it stays with you. You can open it yourself from your mail.'
    case 'no_mail':
    case 'stale':
    case 'no_link':
      return `No new sign-in link arrived from ${where}. You can open it yourself from your mail.`
    case 'wrong_sender':
      return `The mail that arrived is not from ${where}, so Acira did not use it. You can open the link yourself.`
    case 'several_links':
      return `The mail has more than one link, so Acira cannot tell which one signs you in to ${where}. You can open it yourself.`
    case 'link_site':
    case 'link_unresolved':
      return `Acira could not confirm that the link goes to ${where}, so it did not open it. You can open it yourself.`
    case 'already_used':
      return 'That link was already used. You can ask the site for a new one.'
    default:
      return 'Acira could not open the link from your mail. You can open it yourself.'
  }
}

const TOKEN_SEGMENT = /^[A-Za-z0-9_-]{16,}$/

/** What the model may see of a mailed link: origin and path, the query and the fragment hidden, a token-like path segment hidden too. */
export function maskLinkUrl(raw: string): string {
  const u = parse(raw)
  if (!u) return '[hidden address]'
  const path = u.pathname.split('/').map((seg) => (TOKEN_SEGMENT.test(seg) && /\d/.test(seg) ? '[hidden]' : seg)).join('/')
  return `${u.origin}${path}${u.search ? '?[hidden]' : ''}${u.hash ? '#[hidden]' : ''}`
}

/** The values of a mailed link to register with the tab's filled values, so wherever the model would see them (the address bar text, a tab list, history, a page that shows its own address) they are hidden. */
export function linkSecretsOf(raw: string): string[] {
  const u = parse(raw)
  if (!u) return []
  const out = new Set<string>([u.href])
  if (u.search.length > 1) {
    out.add(u.search.slice(1))
    out.add(u.search)
    for (const [, v] of u.searchParams) if (v.length >= 4) out.add(v)
  }
  if (u.hash.length > 1) out.add(u.hash.slice(1))
  for (const seg of u.pathname.split('/')) if (TOKEN_SEGMENT.test(seg) && /\d/.test(seg)) out.add(seg)
  // the registry keeps at most 256 characters of a value: a long link (a signed token is often 300+) is registered in overlapping pieces so no tail stays readable
  const pieces = new Set<string>()
  for (const v of out) for (const p of chunkSecret(v)) pieces.add(p)
  return [...pieces].filter((v) => v.length >= 4)
}

const CHUNK = 240
const CHUNK_STEP = 180
/** A value longer than the registry's limit, in overlapping pieces (each piece hides its own part wherever it shows; the overlap hides a part split by a mask). */
export function chunkSecret(value: string): string[] {
  if (value.length <= CHUNK) return [value]
  const out: string[] = []
  for (let i = 0; i < value.length; i += CHUNK_STEP) {
    out.push(value.slice(i, i + CHUNK))
    if (i + CHUNK >= value.length) break
  }
  return out
}
