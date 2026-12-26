// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: which sender may serve which page. Deterministic and conservative: the registrable domain of the sender's address must be the page's registrable domain
// (sub-domains of it are fine: "no-reply@mail.example.com" serves "app.example.com"), or both must sit in one group of the small reviewed alias table below. A look-alike
// ("example.com.evil.test", "examp1e.com", "example.co") never matches because only whole registrable domains are compared. Anything else is "no fill, hand over".

import { registrableDomain } from '../../policy/urls'

/**
 * Reviewed alias groups: big providers whose sign-in mail comes from a registrable domain other than the site's. A group lists registrable domains that may serve each
 * other's pages. Adding a row is a security review (a sender in a group can fill codes on every page of the group). Never put a mail-sending service here.
 */
export const ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ['google.com', 'youtube.com', 'gmail.com', 'googlemail.com'],
  ['microsoft.com', 'live.com', 'microsoftonline.com', 'office.com', 'outlook.com', 'xbox.com', 'msn.com', 'bing.com', 'skype.com'],
  ['facebook.com', 'facebookmail.com', 'fb.com', 'meta.com', 'messenger.com'],
  ['x.com', 'twitter.com'],
  ['apple.com', 'icloud.com'],
  ['openai.com', 'chatgpt.com'],
  ['anthropic.com', 'claude.ai'],
  ['reddit.com', 'redditmail.com'],
  ['notion.so', 'makenotion.com'],
  ['atlassian.com', 'atlassian.net', 'bitbucket.org'],
  ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazon.es', 'amazon.ca', 'amazon.co.jp', 'amazon.in'],
]

const ALIAS_OF = new Map<string, number>()
ALIAS_GROUPS.forEach((group, i) => group.forEach((d) => ALIAS_OF.set(d, i)))

/** Mail-sending services and trackers whose links in a mail are infrastructure, not a destination (a click-tracking link in an otherwise aligned mail). */
export const LINK_INFRASTRUCTURE: ReadonlySet<string> = new Set([
  'sendgrid.net', 'sendgrid.com', 'mandrillapp.com', 'mailchimp.com', 'list-manage.com', 'mcusercontent.com', 'amazonses.com', 'sparkpostmail.com', 'mailgun.org', 'mailgun.com',
  'postmarkapp.com', 'customeriomail.com', 'customer.io', 'mailjet.com', 'mlsend.com', 'sailthru.com', 'iterable.com', 'braze.com', 'hubspotemail.net', 'hs-sites.com', 'rs6.net',
  'klaviyomail.com', 'exacttarget.com', 'e2ma.net', 'sendinblue.com', 'brevo.com', 'cmail19.com', 'cmail20.com', 'createsend.com', 'eml-sg.com',
])

/** Footer links a transactional mail may carry (stores, social networks). They never make a mail unsafe; they also never make a foreign mail safe (the SENDER decides). */
export const FOOTER_LINKS: ReadonlySet<string> = new Set([
  'apps.apple.com', 'play.google.com', 'itunes.apple.com', 'facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'linkedin.com', 'youtube.com', 'w3.org',
])

/** The host of an e-mail address ("Ann <ann@Mail.Example.com>" -> "mail.example.com"), or '' when it is not one address. */
export function addressHost(raw: string | undefined): string {
  const text = String(raw ?? '').trim()
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(text)
  const address = angle ? angle[1]! : text
  const m = /^[^@\s<>"']{1,64}@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/i.exec(address)
  return m ? m[1]!.toLowerCase().replace(/\.+$/, '') : ''
}

/** The host of a page address, lower case, or ''. */
export function pageHost(url: string | undefined): string {
  try {
    const u = new URL(String(url ?? ''))
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.toLowerCase().replace(/\.+$/, '') : ''
  } catch {
    return ''
  }
}

/** True for a name that is an IP address or has no dot (localhost): those have no registrable domain to compare. */
function bare(host: string): boolean {
  return !host.includes('.') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')
}

/** Does a sender host serve a page host? Exact registrable domain, or the same reviewed alias group. */
export function senderServesPage(senderHost: string, pageHostName: string): boolean {
  if (!senderHost || !pageHostName) return false
  if (bare(senderHost) || bare(pageHostName)) return false
  const s = registrableDomain(senderHost)
  const p = registrableDomain(pageHostName)
  if (!s || !p || !s.includes('.') || !p.includes('.')) return false
  if (s === p) return true
  const gs = ALIAS_OF.get(s)
  return gs !== undefined && gs === ALIAS_OF.get(p)
}

/**
 * The domains a reader should look for when the page is `pageHostName`: its registrable domain plus its alias group. The reader searches the mailbox for these senders only;
 * the matcher then checks every message again (never trust the search).
 */
export function senderDomainsFor(pageHostName: string): string[] {
  if (!pageHostName || bare(pageHostName)) return []
  const p = registrableDomain(pageHostName)
  if (!p || !p.includes('.')) return []
  const g = ALIAS_OF.get(p)
  return g === undefined ? [p] : [p, ...ALIAS_GROUPS[g]!.filter((d) => d !== p)]
}

/** Registrable domain of a host ('' for bare names). */
export function siteOfHost(host: string): string {
  return bare(host) ? '' : registrableDomain(host)
}
