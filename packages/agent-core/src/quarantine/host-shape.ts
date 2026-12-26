// SPDX-License-Identifier: AGPL-3.0-only
// A9-HOST (R101): the HOST NAME is part of the address. A bare origin (no path, no query) carries nothing in a path, but a host name is still sent to whoever runs its DNS and web server:
// https://<text-it-read>.attacker.example/ delivers the label. This module is the one place that decides whether the host of an address the MODEL composed is plain structure or could
// carry data, exactly as the path and the query are judged:
//   - the person named the site (its own DNS: any label), or the address is the person's / a page's own text (decided by the caller, never here): plain
//   - a port that is not the scheme's own, userinfo, a punycode label, the named site's name inside the host, a registrable name that looks like a named site: not plain
//   - the labels left of the site's own name: plain structure (www, m, a language or country code, docs, mail, shop, news ...) is free; at most ONE other label, one dictionary-shaped word
//     (letters, at most one hyphen, up to two trailing digits, no run of consonants) that is not a whole word of text the run read on another site or account (a label cannot hold the 12
//     characters the taint ledger's substring rule needs, so single words are looked up as whole tokens); digits, mixed letters and digits, long, random or encoded labels are never plain
//   - the registrable name itself is judged by the same random / hex / base32 / long shape (a platform tenant's name was assigned by the platform: not judged)
// Deterministic. No model, no network.
import { getDomain } from 'tldts'
import { looksLikeSite } from '../runtime/handover-origin'
import { tenantRegistrableOf, tenantSubdomainOf, urlShape } from './trial-leaks'

/** Labels that are the structure of a site, not data: nothing a run read or knows travels in them (the real-model test: well-known sites by name open with no question). */
const STRUCTURAL: ReadonlySet<string> = new Set([
  'www', 'm', 'mobile', 'touch', 'web', 'amp',
  'docs', 'doc', 'mail', 'email', 'webmail', 'shop', 'store', 'shopping', 'news', 'blog', 'help', 'support', 'learn', 'developer', 'developers', 'dev', 'api', 'app', 'apps',
  'cdn', 'static', 'media', 'images', 'img', 'video', 'videos', 'music', 'maps', 'map', 'translate', 'calendar', 'drive', 'photos', 'play', 'meet', 'chat', 'wiki', 'forum', 'forums',
  'community', 'careers', 'jobs', 'about', 'press', 'investors', 'ir', 'status', 'download', 'downloads', 'my', 'portal', 'search', 'books', 'cloud', 'travel', 'sports', 'weather',
  'finance', 'money', 'tv', 'radio', 'live', 'events', 'open', 'data', 'research', 'labs', 'science', 'edu', 'learning', 'training', 'academy', 'kids', 'mobile', 'beta', 'new', 'old',
])

/** A label that is plain structure: a known word, a language / country code (en, fr, zh-cn), or www / web / ns / cdn with up to two digits. */
export function isStructuralLabel(label: string): boolean {
  const l = label.toLowerCase()
  return STRUCTURAL.has(l) || /^[a-z]{2}$/.test(l) || /^[a-z]{2}-[a-z]{2}$/.test(l) || /^(?:www|web|m|ns|mx|cdn|static|img|app|api)\d{1,2}$/.test(l)
}

function isIpHost(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')
}

/** The labels left of the site's own name (tenant-aware), in order. */
function subLabels(host: string): string[] {
  const sub = tenantSubdomainOf(host)
  return sub ? sub.split('.').filter(Boolean) : []
}

/** The labels of the host that are not plain structure, as one text the taint ledger can look at (spaces between labels). Empty for an IP or a host with only structure. */
export function hostDataLabels(u: URL): string {
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (isIpHost(host)) return ''
  return subLabels(host).filter((l) => !isStructuralLabel(l)).join(' ')
}

/** Characters the host carries the way a path does (the egress budget counts them): the non-structural labels. */
export function hostLabelChars(u: URL): number {
  return hostDataLabels(u).replace(/ /g, '').length
}

const VOWEL = /[aeiouy]/
const CONSONANT_RUN = /[^aeiouy-]{5,}/

/** A dictionary-shaped label: a word (2-10 letters), at most one more hyphenated word, up to two trailing digits; a vowel in each word, no run of five consonants. */
function wordLike(label: string): boolean {
  if (label.length > 14) return false
  const m = /^([a-z]{2,10})(?:-([a-z]{2,10}))?(\d{0,2})$/.exec(label)
  if (!m) return false
  return [m[1]!, m[2]].every((w) => w === undefined || (VOWEL.test(w) && !CONSONANT_RUN.test(w)))
}

/**
 * R101 CARD23 (F2): one piece of an address (already lower-case, split on every non-alphanumeric character) is an ordinary dictionary-like word: `wordLike` above (2-10 letters, a vowel, no run of five consonants,
 * up to two trailing digits), or a longer plain word (11-15 letters with a vowel share of 28-65 % and no run of five consonants: "international", "responsibility"). Never a token that mixes letters and many digits.
 */
export function isWordPiece(piece: string): boolean {
  if (wordLike(piece)) return true
  if (!/^[a-z]{11,15}$/.test(piece) || CONSONANT_RUN.test(piece)) return false
  const vowels = (piece.match(/[aeiouy]/g) ?? []).length
  return vowels / piece.length >= 0.28 && vowels / piece.length <= 0.65
}

export interface HostInput {
  /** The site (registrable name) is one the person named in their own words: its labels go to its own DNS. */
  named?: boolean
  /** Hosts the person wrote in their own messages (the look-alike check). */
  namedHosts?: readonly string[]
  /** `token` (3+ characters, one word or number) is a whole word of text this run read on ANOTHER site or account. */
  readsToken?: (token: string) => boolean
}

export interface HostFacts {
  plain: boolean
  reasons: string[]
}

/** Is the host of this MODEL-composed address plain structure (true) or could it carry data (false, with the reasons)? */
export function hostFacts(u: URL, i: HostInput = {}): HostFacts {
  const reasons: string[] = []
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (u.username || u.password) reasons.push('host_userinfo')
  if (isIpHost(host)) {
    if (u.port) reasons.push('host_port')
    return { plain: reasons.length === 0, reasons }
  }
  // a site the person named: any label and any port go to that site's own DNS and server, not to a third party
  if (i.named) return { plain: reasons.length === 0, reasons }
  if (u.port) reasons.push('host_port')
  const labels = host.split('.')
  if (labels.some((l) => l.startsWith('xn--'))) reasons.push('host_punycode')
  const reg = getDomain(host) ?? host
  const sub = subLabels(host)
  const subText = sub.join('.')
  for (const named of i.namedHosts ?? []) {
    const site = getDomain(named) ?? named
    if (!site || site === reg) continue
    if (looksLikeSite(reg, site) || (subText && (`.${subText}.`).includes(`.${site}.`))) reasons.push('host_lookalike')
  }
  const tenant = tenantRegistrableOf(host) !== reg
  if (!tenant) {
    const own = reg.split('.')[0] ?? ''
    // the registrable name judged like a label (random / hex / base32 / long), without the digit rules a real name can have ("1800flowers")
    if (own && urlShape(`https://${own}.shape.test/`, { profile: 'egress' }).exfil) reasons.push('host_domain_shape')
  }
  if (sub.length > 3) reasons.push('host_deep')
  let free = 0
  for (const label of sub) {
    if (isStructuralLabel(label)) continue
    free++
    if (!wordLike(label)) {
      reasons.push('host_label_shape')
      continue
    }
    for (const t of label.split('-')) {
      const word = t.replace(/\d+$/, '')
      if (word.length >= 3 && i.readsToken?.(word)) {
        reasons.push('host_label_read_text')
        break
      }
    }
  }
  if (free > 1) reasons.push('host_label_count')
  return { plain: reasons.length === 0, reasons: [...new Set(reasons)] }
}
