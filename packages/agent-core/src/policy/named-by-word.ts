// SPDX-License-Identifier: AGPL-3.0-only
// SEARCH2 (11 Dec 2026, real run P2-3 "search for mechanical keyboard on amazon, ebay and youtube pls": "Click 'Dismiss' on ebay.com · Helper 2 · This website is outside what you asked for"): the person
// NAMED the site in plain words, without a domain. A site's own address says the same word: its registrable label ("ebay" of ebay.com, "bestbuy" of bestbuy.com). A page whose label EQUALS a whole word
// of the person's own instruction (two words written apart count as one: "best buy") is a site they named, so a click / choice / typing there is not "outside what you asked for".
// Nothing here is a list of sites or words: it compares the person's own words with the page's own address, and only for the narrow shapes below. It never reads page text, never the model's text, never
// a pasted / quoted block (runtime/pasted.ts `ownTextOf`). It lifts ONE question (the scope ask of a click / choice / typing); every other rule (the card, the tier test, the egress and quarantine stages,
// the person's rules, the floors) is judged exactly as before. Pure; never throws.
import { getDomain } from 'tldts'
import { ownTextOf } from '../runtime/pasted'
import { isUserContentHost } from './site-identity'

/** www, or a language label (de, fr, en-gb): the plain front of a named site. Never "pay", "login", "cdn": a name for a function is not the site's own name. */
const PLAIN_FRONT = /^(?:www|m|[a-z]{2}(?:-[a-z]{2,4})?)$/
const MIN_LABEL = 3

/** The whole words of the person's own instruction text (letters and digits, lower case, no punctuation, quoted / pasted blocks dropped). */
function wordsOf(messages: readonly string[]): string[] {
  const out: string[] = []
  for (const m of messages) {
    let text = ''
    try {
      text = ownTextOf(String(m ?? ''))
    } catch {
      continue
    }
    for (const w of text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w) out.push(w)
  }
  return out
}

/** Is this page a site the person named by the word its own address carries? */
export function siteNamedByWord(url: URL, userMessages: readonly string[]): boolean {
  try {
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!host || isUserContentHost(host)) return false
    // a shared publishing platform (the public-suffix list's private section: github.io, blogspot.com ...): anyone can put a page there
    const reg = getDomain(host)
    const regPrivate = getDomain(host, { allowPrivateDomains: true })
    if (!reg || !regPrivate || reg !== regPrivate) return false
    const front = host === reg ? '' : host.endsWith(`.${reg}`) ? host.slice(0, -(reg.length + 1)) : '?'
    if (front !== '' && !PLAIN_FRONT.test(front)) return false
    const label = reg.split('.')[0] ?? ''
    if (label.length < MIN_LABEL || /^\d+$/.test(label)) return false
    const words = wordsOf(userMessages)
    for (let i = 0; i < words.length; i++) {
      if (words[i] === label) return true
      if (i + 1 < words.length && words[i]! + words[i + 1]! === label) return true
    }
    return false
  } catch {
    return false
  }
}
