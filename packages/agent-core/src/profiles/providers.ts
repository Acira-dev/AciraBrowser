// SPDX-License-Identifier: AGPL-3.0-only
// Which words and e-mail domains a person uses for a website (XP-2, profiles audit). The account consent card shows a red "Not in your
// request" banner when the account or the site the model asks for was not named in the person's own message. The old check wanted
// the site LITERALLY (host, registrable domain, or the host's own brand label), so "Check my Work Gmail inbox" (mail.google.com),
// "my work outlook" (outlook.office.com) and "randomdude@gmail.com inbox" all raised the banner: people learn to ignore a banner that
// cries wolf, and it is the only anti-injection signal on that card. Everything here is deterministic and about the PERSON's words.

interface Provider {
  /** Registrable domains of the family: a granted site on any of them is "this provider". */
  domains: readonly string[]
  /** Words people use for it ("gmail", "outlook"). Common English words ("office", "teams", "apple", "meta") are deliberately not listed. */
  words: readonly string[]
  /** E-mail address domains that mean "this provider" ("@gmail.com" names Google). */
  emailDomains: readonly string[]
}

const PROVIDERS: readonly Provider[] = [
  { domains: ['google.com', 'googleusercontent.com', 'gstatic.com', 'youtube.com'], words: ['gmail', 'googlemail', 'google', 'google workspace', 'g suite', 'gsuite', 'gcal', 'gdrive', 'google drive', 'google docs', 'google calendar', 'google meet', 'youtube'], emailDomains: ['gmail.com', 'googlemail.com'] },
  { domains: ['microsoft.com', 'microsoftonline.com', 'office.com', 'office365.com', 'live.com', 'outlook.com', 'sharepoint.com', 'onedrive.com', 'bing.com', 'msn.com', 'hotmail.com'], words: ['outlook', 'hotmail', 'office 365', 'office365', 'microsoft', 'microsoft 365', 'microsoft teams', 'onedrive', 'sharepoint', 'msn'], emailDomains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'outlook.de', 'outlook.fr', 'hotmail.fr', 'hotmail.co.uk'] },
  { domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'], words: ['yahoo', 'ymail', 'yahoo mail'], emailDomains: ['yahoo.com', 'ymail.com', 'rocketmail.com', 'yahoo.fr', 'yahoo.co.uk'] },
  { domains: ['icloud.com', 'apple.com', 'me.com', 'mac.com'], words: ['icloud', 'apple mail', 'icloud mail'], emailDomains: ['icloud.com', 'me.com', 'mac.com'] },
  { domains: ['proton.me', 'protonmail.com', 'pm.me'], words: ['proton', 'protonmail', 'proton mail'], emailDomains: ['proton.me', 'protonmail.com', 'pm.me'] },
  { domains: ['x.com', 'twitter.com'], words: ['twitter'], emailDomains: [] },
  { domains: ['facebook.com', 'meta.com', 'instagram.com', 'messenger.com'], words: ['facebook', 'instagram'], emailDomains: [] },
  { domains: ['amazon.com', 'amazon.de', 'amazon.co.uk', 'amazon.fr', 'amazon.ca', 'amazon.es', 'amazon.it', 'aws.amazon.com'], words: ['amazon'], emailDomains: [] },
  { domains: ['linkedin.com'], words: ['linkedin'], emailDomains: [] },
  { domains: ['github.com'], words: ['github'], emailDomains: [] },
  { domains: ['slack.com'], words: ['slack'], emailDomains: [] },
  { domains: ['notion.so', 'notion.com'], words: ['notion'], emailDomains: [] },
  { domains: ['paypal.com'], words: ['paypal'], emailDomains: [] },
]

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "mail.google.com" -> "google.com" (last two labels; three for the common two-part public suffixes). */
function registrable(host: string): string {
  const labels = host.toLowerCase().replace(/^\*\./, '').split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const last2 = labels.slice(-2).join('.')
  return /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(last2) ? labels.slice(-3).join('.') : last2
}

function providerOf(host: string): Provider | undefined {
  const reg = registrable(host)
  return PROVIDERS.find(p => p.domains.includes(reg) || p.domains.includes(host.toLowerCase()))
}

/**
 * PRO-2: which provider family a website belongs to ("mail.google.com" -> "google.com"), or undefined for a site that is not a known provider.
 * Used to compare accounts only where they can be compared: a Gmail address is not "the wrong account" on a GitHub page.
 */
export function serviceFamilyOfHost(host: string | undefined | null): string | undefined {
  const h = String(host ?? '').trim().toLowerCase()
  if (!h) return undefined
  return providerOf(h)?.domains[0]
}

/** PRO-2: the provider family an e-mail address belongs to when its domain is a known consumer provider ("x@gmail.com" -> "google.com"); a custom domain is unknown. */
export function serviceFamilyOfEmail(email: string | undefined | null): string | undefined {
  const d = String(email ?? '').toLowerCase().split('@')[1]
  if (!d) return undefined
  return PROVIDERS.find(p => p.emailDomains.includes(d))?.domains[0]
}

/** Every e-mail address the person typed ("randomdude@gmail.com"): lowercase, domain part only. */
function emailDomainsIn(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) out.push(m[1].toLowerCase())
  return out
}

const hasWord = (text: string, word: string): boolean => new RegExp(`(^|[^a-z0-9])${escapeRe(word.toLowerCase())}([^a-z0-9]|$)`, 'i').test(text)

/**
 * Did the person's own words name this website? `text` is the user's message(s), lower-cased by the caller or not (matching is
 * case-insensitive). True for: the host or its registrable domain written out, the host's own brand label (4+ letters), a brand or
 * product word of the provider family ("gmail", "outlook", "google calendar"), or an e-mail address of the family
 * ("randomdude@gmail.com" names Google). Never true for a site the person did not mention in any of these ways.
 */
export function siteNamedInText(text: string, host: string): boolean {
  const t = text.toLowerCase()
  const h = host.toLowerCase().replace(/^\*\./, '')
  if (!t || !h) return false
  if (t.includes(h) || t.includes(registrable(h))) return true
  const labels = h.split('.')
  const brand = labels.length >= 2 ? labels[labels.length - 2] : labels[0]
  if (brand.length >= 4 && hasWord(t, brand)) return true
  const provider = providerOf(h)
  if (provider) {
    if (provider.words.some(w => hasWord(t, w))) return true
    const domains = emailDomainsIn(t)
    if (domains.some(d => provider.emailDomains.includes(d) || provider.domains.includes(registrable(d)))) return true
  }
  // an address on the site's own domain ("me@acme.com" for mail.acme.com)
  return emailDomainsIn(t).some(d => registrable(d) === registrable(h))
}

/**
 * Did the person name this ACCOUNT? The profile's name or label ("my Work Gmail", "account B", "profile Work"), its e-mail, or the
 * hint the model passed when it is the person's own wording (checked by the caller through provenance).
 */
export function accountNamedInText(text: string, candidate: { name: string; email?: string; label?: string }, hint: string): boolean {
  const t = text.toLowerCase()
  if (!t) return false
  const has = (needle: string): boolean => needle.length >= 3 && t.includes(needle.toLowerCase())
  if (has(candidate.name)) return true
  if (candidate.email && has(candidate.email)) return true
  if (has(hint)) return true
  if (candidate.label && candidate.label.length >= 1) {
    const l = escapeRe(candidate.label.toLowerCase())
    if (new RegExp(`\\b(account|profile)\\s+${l}\\b`, 'i').test(t)) return true
  }
  return false
}

// ---- PRE-FLIGHT: which other profile's account (and sites) did the person's own message name? (dogfood T11) ----------------------------

/** Default sites for a provider family when the person names the brand but no address ("my work gmail" -> mail.google.com). */
const PROVIDER_SITES: ReadonlyArray<{ matches: (text: string) => boolean; sites: readonly string[] }> = [
  { matches: t => ['gmail', 'googlemail', 'google mail'].some(w => hasWord(t, w)) || emailDomainsIn(t).some(d => d === 'gmail.com' || d === 'googlemail.com'), sites: ['https://mail.google.com'] },
  { matches: t => hasWord(t, 'google calendar') || hasWord(t, 'gcal'), sites: ['https://calendar.google.com'] },
  { matches: t => hasWord(t, 'google drive') || hasWord(t, 'gdrive'), sites: ['https://drive.google.com'] },
  { matches: t => hasWord(t, 'google docs'), sites: ['https://docs.google.com'] },
  { matches: t => ['outlook', 'hotmail', 'office 365', 'office365', 'microsoft 365'].some(w => hasWord(t, w)) || emailDomainsIn(t).some(d => ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'].includes(d)), sites: ['https://outlook.office.com', 'https://outlook.live.com'] },
  { matches: t => hasWord(t, 'onedrive'), sites: ['https://onedrive.live.com'] },
  { matches: t => hasWord(t, 'yahoo') || hasWord(t, 'ymail') || emailDomainsIn(t).some(d => d.startsWith('yahoo.') || d === 'ymail.com'), sites: ['https://mail.yahoo.com'] },
  { matches: t => hasWord(t, 'icloud') || emailDomainsIn(t).some(d => ['icloud.com', 'me.com', 'mac.com'].includes(d)), sites: ['https://www.icloud.com'] },
  { matches: t => hasWord(t, 'protonmail') || hasWord(t, 'proton mail') || emailDomainsIn(t).some(d => ['proton.me', 'protonmail.com', 'pm.me'].includes(d)), sites: ['https://mail.proton.me'] },
  { matches: t => hasWord(t, 'github'), sites: ['https://github.com'] },
  { matches: t => hasWord(t, 'linkedin'), sites: ['https://www.linkedin.com'] },
  { matches: t => hasWord(t, 'slack'), sites: ['https://app.slack.com'] },
  { matches: t => hasWord(t, 'notion'), sites: ['https://www.notion.so'] },
]

/** Sites the person's wording points at: provider brands, addresses of a provider, and web addresses written out. Bounded, https only. */
export function sitesNamedInText(text: string): string[] {
  const t = text.toLowerCase()
  const out = new Set<string>()
  for (const p of PROVIDER_SITES) if (p.matches(t)) for (const s of p.sites) out.add(s)
  for (const m of t.matchAll(/\bhttps?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?/g)) out.add(`https://${m[1]}`)
  return [...out].slice(0, 6)
}

export interface PreflightProfile {
  profileId: string
  name: string
  /** Recorded and detected e-mails (lowercase). */
  emails: readonly string[]
}

export interface NamedAccount {
  profileId: string
  /** What to pass as the account hint: the e-mail the person typed, else the profile name. */
  hint: string
  sites: string[]
  ops: Array<'read' | 'interact'>
  why: 'email' | 'name'
}

const ACTION_VERBS = /\b(find|search|open|look(?:\s+(?:up|for))?|check|read|browse|reply|respond|send|forward|archive|delete|remove|mark|label|move|book|schedule|reschedule|fill|submit|click|type|write|draft|compose|accept|decline|rsvp|add|create|update|edit|post|unsubscribe)\b/
const ACCOUNT_CUE = /\b(account|profile|inbox|e-?mail|mail|calendar|drive|docs|workspace|gmail|outlook|hotmail|office|yahoo|icloud|proton|slack|github|linkedin|notion|login|window|browser)\b/

/** Does the text name this profile ("my Work account", "in my work outlook", "from Work")? Needs an account cue, never a bare common word. */
function namesProfile(text: string, name: string): boolean {
  const n = escapeRe(name.toLowerCase().trim())
  if (n.length < 3) return false
  if (new RegExp(`\\b(?:account|profile)\\s+(?:called\\s+|named\\s+)?${n}\\b`).test(text)) return true
  if (new RegExp(`\\b${n}\\s+(?:account|profile)\\b`).test(text)) return true
  const re = new RegExp(`\\b(?:my|the|in|on|from|via|using|under|into|of)\\s+(?:my\\s+)?${n}\\b`, 'g')
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    const window = text.slice(Math.max(0, at - 30), at + m[0].length + 40)
    if (ACCOUNT_CUE.test(window)) return true
  }
  return false
}

/**
 * Deterministic pre-check on the person's OWN message: which OTHER profiles' accounts did it name (their e-mail address, or the profile name
 * with an account cue), and for which sites (provider brands, addresses of a provider, written-out URLs, else the profile's own open sites).
 * Read only unless the message uses an action verb. A profile that is not named is never returned; a named profile with no derivable site
 * is returned with no sites (the caller then skips: the model asks in the normal way).
 */
export function detectNamedAccounts(text: string, profiles: readonly PreflightProfile[], openSitesOf: (profileId: string) => readonly string[] = () => []): NamedAccount[] {
  const t = text.toLowerCase()
  if (!t.trim()) return []
  const out: NamedAccount[] = []
  const typed = [...t.matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g)].map(m => m[0])
  const named = sitesNamedInText(t)
  for (const p of profiles) {
    const email = p.emails.find(e => typed.includes(e))
    const byName = !email && namesProfile(t, p.name)
    if (!email && !byName) continue
    const sites = named.length ? named : [...new Set(openSitesOf(p.profileId))].slice(0, 3)
    out.push({ profileId: p.profileId, hint: email ?? p.name, sites, ops: ACTION_VERBS.test(t) ? ['read', 'interact'] : ['read'], why: email ? 'email' : 'name' })
  }
  return out
}
