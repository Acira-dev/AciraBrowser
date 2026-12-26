// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FA (U3-28, U1-35, U2-09): a chat's title is the first words the person typed, made readable. It used to be the first 40 characters plus an ellipsis, so a task that
// named an address came out as "Press the Go button on" (the half-cut address was dropped later by the panel, leaving the preposition), and a question could end on "and".
// Now: an address reads as its host (the same rule as the panel's humanTitle), the text is cut at a word boundary, and a title never ends on a word that needs another one
// ("on", "at", "and", "the", "to" ...). The ellipsis is not part of the title: every list, tab and header cuts it by width (apps/agent-panel/src/chats/humanTitle.ts).
// R101 RA-4: a title is a phrase, not the first N letters: when the request has a first sentence or clause that fits, that is the title ("Summarise the article on the Suez Canal"
// instead of "... Suez Canal in 5"); a dangling quantity ("in 5", "top 3") goes with its preposition; the open words and the closing marks of the main right-to-left and Asian
// scripts count too (Arabic, Hebrew, Spanish, French, German, Italian, Portuguese, Russian, Turkish); text without spaces is cut at the limit.
import { sanitizeValue } from './util'
import { stripEnvelopeMarkers } from './envelope-strip'
import { registrableDomain } from '../policy/urls'

/** Longest title the core keeps (the lists cut by width on top of it). */
export const CHAT_TITLE_MAX = 56

/** An address with a scheme (any scheme with ://): its site, never the user name, password, path, query or fragment (a token or a code can sit in any of them). */
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@]*@)?(?:www\.)?(\[[^\]\s]+\]|[^\s/:?#@]+)(?::\d+)?[^\s]*/gi
/** Where a bare address may start: not after a letter, digit, underscore, dot, dash, slash or @ (an e-mail address, a longer word, a path). */
const NOT_AFTER = String.raw`(?<![\p{L}\p{N}_@./-])`
/** What makes a bare run an address: a path, a query, a fragment (with something after it) or a port. */
const ADDRESS_TAIL = String.raw`(?::\d{1,5}(?![\p{L}\p{N}])|(?=\/|\?\S|#\S))[^\s]*`
/** Scheme-less `user:password@` (a password is never a title). */
const BARE_USERINFO = String.raw`((?:(?!(?:mailto|tel|sms|xmpp):)[^\s:@/]+:[^\s@/]+@)?)`
/**
 * REVIEW (19 Dec 2026): an address typed WITHOUT its scheme ("docs.example/d/1AbC?token=...", "reset.example/?code=...", "share.example/f#key=...", "anna:pw@portal.example/x") keeps its token in the title the same way:
 * it reads as its site too, and so does a bare host with nothing after it (reduced to its registrable domain, so a token in a sub-domain never shows; a two-label name is unchanged). An e-mail address ("bob@example.com") and a sentence end ("the.house?") stay as typed.
 */
/** A host with nothing after it (a token can sit in a sub-domain label, and a host can carry user:password@): not followed by a longer name, an @ (an e-mail local part) or more labels. A trailing full stop is a sentence end. */
const NO_TAIL = String.raw`(?![\p{L}\p{N}_@-]|\.[\p{L}\p{N}])`
const BARE_ADDRESS = new RegExp(`${NOT_AFTER}${BARE_USERINFO}(?:www\\.)?((?:[\\p{L}\\p{N}-]+\\.)+[\\p{L}]{2,24})(${ADDRESS_TAIL}|${NO_TAIL})`, 'giu')
/** A scheme-less IPv4 address with a path, query, fragment or port, or a bracketed IPv6 one: the address only. */
const BARE_IP = new RegExp(`${NOT_AFTER}${BARE_USERINFO}((?:\\d{1,3}\\.){3}\\d{1,3}|\\[[0-9a-f:.]{2,45}\\])(?:${ADDRESS_TAIL}|${NO_TAIL})`, 'giu')
const IS_IP = /^(?:\d{1,3}\.){3}\d{1,3}$|^\[.*\]$/

/** The site a title may show for a host: an IP address as it is, anything else by its registrable domain (a token in a sub-domain label never shows: abc123.share.example -> share.example). */
function siteOfHost(host: string): string {
  if (IS_IP.test(host) || !host.includes('.')) return host
  try {
    return registrableDomain(host.toLowerCase()) || host
  } catch {
    return host
  }
}
const schemeHost = (_match: string, host: string): string => siteOfHost(host)
/** A label that looks like a key, not a name: ten or more letters, digits or hyphens holding a digit, or sixteen or more of them (the same rule as the desktop's tab name, desktop/agent/continue-strip.cjs). */
const tokenLabel = (label: string): boolean => /^[a-z0-9-]{10,}$/i.test(label) && (/\d/.test(label) || label.length >= 16)
/** A bare host: with a path, query, fragment or port it is cut to its registrable site; with nothing after it, as typed unless a sub-domain label looks like a key (then the registrable site). A user:password@ in front always goes. */
function bareHost(_match: string, _userinfo: string, host: string, tail: string): string {
  const site = siteOfHost(host)
  if (tail !== '') return site
  const kept = site.split('.').length
  const labels = host.split('.')
  return labels.slice(0, Math.max(0, labels.length - kept)).some(tokenLabel) ? site : host
}
const ipHost = (_match: string, _userinfo: string, ip: string): string => ip

/**
 * Before anything is cut: a break INSIDE an address ("…/d/abc?to⏎ken=Zx9…", "?token=⏎Zx9…") must not hide the rest of it. An address-shaped run (a scheme address, or host.tld with a path, query or fragment)
 * that is followed by a line break and then a run with no space in it is joined to that run, and the address rule then takes the whole. Cost: the first word after such a line break goes with it.
 */
export function joinBrokenAddress(text: string): string {
  return text.replace(/(\S*(?::\/\/|[\p{L}\p{N}-]\.[\p{L}]{2,24}[/?#:])\S*)[ \t]*\r?\n[ \t]*(\S+)(?=\s|$)/gu, '$1$2')
}

/** Words that cannot end a title: a preposition, article, conjunction or auxiliary leaves the phrase open. */
const OPEN_ENDING = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'of', 'on', 'in', 'at', 'to', 'for', 'from', 'with', 'by', 'about', 'as', 'into', 'onto', 'over', 'under', 'than', 'then',
  'if', 'so', 'is', 'are', 'was', 'were', 'be', 'that', 'this', 'these', 'those', 'my', 'your', 'our', 'their', 'its', 'his', 'her', 'via', 'per', 'whether', 'while', 'when',
  'top', 'first', 'last', 'next', 'best',
  // Arabic, Hebrew
  'في', 'من', 'إلى', 'على', 'عن', 'مع', 'و', 'أو', 'ثم', 'أن', 'التي', 'الذي', 'ل', 'ب', 'של', 'על', 'את', 'עם', 'או', 'גם', 'אל', 'מן',
  // Spanish, French, German, Italian, Portuguese
  'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'y', 'o', 'con', 'para', 'por', 'al', 'du', 'des', 'le', 'les', 'une', 'et', 'ou', 'à', 'au', 'aux', 'en', 'dans', 'pour', 'sur', 'avec', 'par',
  'der', 'die', 'das', 'und', 'oder', 'von', 'zu', 'mit', 'für', 'auf', 'an', 'im', 'dem', 'den', 'ein', 'eine', 'di', 'della', 'il', 'lo', 'gli', 'e', 'su', 'da', 'do', 'da', 'dos', 'os', 'as', 'um', 'uma', 'em', 'no', 'na',
  // Russian, Turkish
  'и', 'или', 'в', 'на', 'с', 'по', 'для', 'из', 'от', 'к', 'о', 'об', 've', 'veya', 'ile', 'için', 'bir', 'bu', 'şu',
])
/** Words after which a bare number is still waiting for what it counts ("in 5", "top 3", "first 10"). */
const NUMBER_LEADS = new Set(['in', 'top', 'first', 'last', 'next', 'best', 'about', 'of', 'for', 'to', 'with', 'every', 'each', 'all', 'at', 'by', 'than', 'over', 'under', 'only', 'just'])
const TRAILING_MARKS = /[\s,;:.\-–—(\[{"'“‘/\\،؛؟、。，：；！？]+$/
const WORD_LETTERS = /[^\p{L}']/gu

/** Drops words a title must not end on (keeping at least two words, or one when it is all there is), a number left without what it counts, and the punctuation left behind. */
export function closeTitle(text: string): string {
  let out = text.replace(TRAILING_MARKS, '')
  for (;;) {
    const words = out.split(' ')
    const raw = words[words.length - 1]!
    const last = raw.toLowerCase().replace(WORD_LETTERS, '')
    const before = (words[words.length - 2] ?? '').toLowerCase().replace(WORD_LETTERS, '')
    const dangling = words.length >= 3 && /^\d{1,3}$/.test(raw) && NUMBER_LEADS.has(before)
    if (words.length < 3 || !(dangling || OPEN_ENDING.has(last))) break
    out = words.slice(0, -1).join(' ').replace(TRAILING_MARKS, '')
  }
  return out
}

/** The first sentence or clause when it ends inside the limit (and is not a stub): a whole thought is a better title than the first N letters of a longer one. */
function firstClause(clean: string, max: number): string | undefined {
  const cut = /[.!?؟。！？]\s+|\s[—–]\s|:\s/g
  let best: string | undefined
  for (let m = cut.exec(clean); m && m.index <= max; m = cut.exec(clean)) {
    if (m.index >= 20) { best = clean.slice(0, m.index); break }
  }
  return best
}

/** The chat title for a first message: addresses as hosts, a whole first sentence when it fits, else cut at a word boundary within ${max}, never ending on an open word. A message that is short enough is the person's own and is kept as typed. */
export function chatTitleOf(input: unknown, max = CHAT_TITLE_MAX): string {
  const clean = stripEnvelopeMarkers(sanitizeValue(joinBrokenAddress(typeof input === 'string' ? input : input == null ? '' : String(input)), 4000)).replace(ADDRESS, schemeHost).replace(BARE_IP, ipHost).replace(BARE_ADDRESS, bareHost).replace(/\s{2,}/g, ' ').trim()
  if (clean.length <= max) return clean
  const clause = firstClause(clean, max)
  if (clause) return closeTitle(clause) || clause
  const cut = clean.slice(0, max + 1)
  const space = cut.lastIndexOf(' ')
  // no space to cut at (an unbroken script or one long token): a hard cut
  const head = space >= Math.floor(max / 2) ? cut.slice(0, space) : clean.slice(0, max)
  return closeTitle(head) || clean.slice(0, max)
}
