// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD2 (founder: "our goal is to reduce asking as much as possible so it only asks maybe 10% of the time, without compromising security"). Found on real shops: the page's OWN request after a
// search typed or an item added to the basket often goes to ANOTHER registrable domain of the same company (ikea.com -> cdtapps.com / ingka.com, ebay.com -> an anti-bot vendor), and the sentinel / the
// trial asked about it every time ("new site, unsafe method").
//
// What is decided here (pure, deterministic, no model, no domain list):
//   quietContext   what the agent just did is a SEARCH (typed in a field the page itself calls a search box, a travel place box, or the Search button pressed) or an "Add to cart" press.
//   ownRequestShape  a request is the page's OWN call for that action when it was sent by the page's own document (the initiator is the page's registrable site or one of its frames), attributed to the tab
//                    (not a pop-up, not a page-less worker, not a sibling), is a script call (xhr / fetch / ping / other / image, never a navigation, frame or socket), is not a DELETE, and its body (if any) is
//                    plain, whole and small enough to have been read in full.
// This NEVER allows anything by itself. It only stops "the destination is another site" from being, on its own, a reason to ask: every other fact still applies to the very same request and keeps
// asking or blocking (text read from ANOTHER site, another account, a vault secret, a card number, a key / token, an exfil URL shape, host shape, chunking, instruction-like text, a page's own text the
// agent read riding in the request, GraphQL mutations, side-effect hints in the address, an opaque or truncated body). The argument: the words typed were the person's own request to type into THIS page;
// where the page's own script sends them next is the page's feature (the typeahead, the search API, the cart service), not the agent moving data somewhere new.
import type { ActionFacts, TrialHeldRequest } from '../contracts'
import { isCartAddLabel } from '../policy/lexicon'
import { identityOf } from '../policy/tokens'
import { GUARD_KINDS } from './effect-guard'

/** The accessible name of a field that is a search box. */
export const SEARCH_NAME = /\b(?:search|find|query|keywords?|rechercher?|buscar|suchen?|cerca|pesquisar)\b/i
/** A travel / place typeahead (a combobox that suggests places as the agent types: "Where from?", "Destination", "Check-in"). Never a bare "To" / "From" (an e-mail's recipient box is a combobox too). */
const PLACE_NAME = /\b(?:where|destination|origin|depart(?:ure)?|arriv(?:e|al)|city|location|pick-?up|drop-?off|leaving|going)\b/i
/** The label of a Search button: the word alone, with at most one structural word ("Search button"). */
const SEARCH_BUTTON = new Set(['search', 'find', 'rechercher', 'buscar', 'suchen', 'cerca', 'pesquisar'])
const SEARCH_BUTTON_EXTRA = new Set(['button', 'submit', 'icon'])

/** A field the page itself calls a search box (role / type search, a text input named search); never a text area. */
function searchBoxLike(t: NonNullable<ActionFacts['target']>): boolean {
  const role = String(t.role ?? '').toLowerCase()
  const type = String(t.inputType ?? '').toLowerCase()
  const tag = String(t.tagName ?? '').toLowerCase()
  return role === 'searchbox' || type === 'search' || (tag === 'input' && (type === '' || type === 'text') && SEARCH_NAME.test(String(t.name ?? '')))
}

/**
 * What the agent just did is a search typed, a Search button pressed or an "Add to cart" press. The page's own background requests that follow are not a second action of the agent.
 * A request to another site, one that carries what the agent typed or read (the classifier's taint and exfil rules), a payment, a message or a deletion are judged exactly as before.
 */
export function quietContext(facts: Pick<ActionFacts, 'kind' | 'target'> & { keys?: string }): boolean {
  const t = facts.target
  if (!t) return false
  // Enter pressed in a search box submits the search it holds (real ikea.com: the typed text, then Enter, was asked as "Submit a form"); any other key, in any other field, is not
  if (facts.kind === 'press') return /^enter$/i.test(String(facts.keys ?? '').trim()) && searchBoxLike(t)
  if (GUARD_KINDS.has(facts.kind)) {
    const role = String(t.role ?? '').toLowerCase()
    const type = String(t.inputType ?? '').toLowerCase()
    const tag = String(t.tagName ?? '').toLowerCase()
    const name = String(t.name ?? '')
    if (role === 'searchbox' || type === 'search') return true
    if (tag === 'input' && (type === '' || type === 'text') && SEARCH_NAME.test(name)) return true
    // a place box of a travel search (a combobox with a typeahead): never a textarea, never a password / payment field
    return role === 'combobox' && tag !== 'textarea' && !t.isCredentialField && !t.isPaymentField && (SEARCH_NAME.test(name) || PLACE_NAME.test(name))
  }
  if (facts.kind === 'click') {
    const id = identityOf(String(t.name ?? ''))
    if (isCartAddLabel(id)) return true
    return id.tokens.length > 0 && id.tokens.length <= 2 && id.tokens.some((x) => SEARCH_BUTTON.has(x)) && id.tokens.every((x) => SEARCH_BUTTON.has(x) || SEARCH_BUTTON_EXTRA.has(x))
  }
  return false
}

const OWN_TYPES: ReadonlySet<string> = new Set(['xhr', 'fetch', 'ping', 'other', 'image'])
const INERT_TYPES: ReadonlySet<string> = new Set(['image', 'stylesheet', 'font', 'media'])

/**
 * R101 CARD3 (real Google runs: the user's own profile picture, lh3.googleusercontent.com, raised "unseen cross-site egress" in 15 of 15 runs): a PAGE RESOURCE is a body-less GET / HEAD for an image, font, style or media
 * file that the page's own document (the initiator is the page's registrable site, attributed to the tab) asked for. It displays something; it cannot send anything. Whether its address carries text the agent typed or read
 * is a separate fact (urlCarriesTyped here, the taint / secret / shape facts of the normaliser), judged by the caller. Does not look at the destination: that is the point.
 */
export function passiveResourceShape(r: TrialHeldRequest, pageSites: ReadonlySet<string>, siteOf: (url: string) => string): boolean {
  if ((r.attribution ?? 'tab') !== 'tab') return false
  const initiator = siteOf(String(r.initiatorOrigin ?? ''))
  if (!initiator || !pageSites.has(initiator)) return false
  if (!INERT_TYPES.has(r.resourceType)) return false
  const method = String(r.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  if (r.body) return false
  return /^https?:\/\//i.test(r.url) && r.url.length <= 4096
}

/** The address (decoded) contains text the agent typed on this tab (each >= 4 characters, any case). */
export function urlCarriesTyped(url: string, typed: readonly string[]): boolean {
  if (typed.length === 0) return false
  let hay = url
  try {
    hay = decodeURIComponent(url.replace(/\+/g, ' '))
  } catch {
    /* raw */
  }
  hay = hay.toLowerCase()
  const raw = url.toLowerCase()
  return typed.some((t) => {
    const x = t.trim().toLowerCase()
    return x.length >= 4 && (hay.includes(x) || raw.includes(x) || raw.includes(encodeURIComponent(x).toLowerCase()))
  })
}

const TYPED_PASSIVE_TYPES: ReadonlySet<string> = new Set(['script', 'stylesheet', 'font', 'image'])

/**
 * STRICT2: the one shape of request that may stay unblocked on a tab the agent typed the person's OWN words into (the shop case: scripts and images of the shop's CDN, 867 of 1004 blocked rows): a body-less GET / HEAD for a
 * script, style sheet, font or image that the page's own document asked for (attribution tab, initiator = the page's registrable site), address 512 characters or less. Never an xhr / fetch / ping / beacon / media / frame.
 */
export function ownTypedPassiveShape(r: TrialHeldRequest, pageSites: ReadonlySet<string>, siteOf: (url: string) => string): boolean {
  if ((r.attribution ?? 'tab') !== 'tab') return false
  const initiator = siteOf(String(r.initiatorOrigin ?? ''))
  if (!initiator || !pageSites.has(initiator)) return false
  if (!TYPED_PASSIVE_TYPES.has(r.resourceType)) return false
  const method = String(r.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  if (r.body) return false
  return /^https?:\/\//i.test(r.url) && r.url.length <= 512
}

/** STRICT2: the type of a passive load that may use this rule (script, style sheet, font, image). */
export function isTypedPassiveType(resourceType: string): boolean {
  return TYPED_PASSIVE_TYPES.has(resourceType)
}

/** STRICT2: one typed text that makes the rule unsafe for the whole run: an e-mail address, a number of 7 or more digits (phone, card, id), a code of digits only (a one-time code), or a text too short to be told apart. */
export function typedTextUnsafeForPassive(t: string): boolean {
  const s = t.trim()
  if (/\S@\S+\.\S/.test(s)) return true
  if (/\d(?:[\s\-().]*\d){6,}/.test(s)) return true
  if (/^\d{4,}$/.test(s)) return true
  return false
}

/**
 * STRICT2: does the address carry any WORD the agent typed (each word of 4+ characters, and each whole text): as written, decoded, percent-encoded twice, hex, or base64 / base64url at any alignment (the address' own long
 * tokens are decoded from each of 4 starting characters). Only the words are looked for; a hash or a split into single characters is not visible here (the accepted residual: the person's own task words).
 */
export function urlCarriesTypedWord(url: string, typed: readonly string[]): boolean {
  const words = new Set<string>()
  for (const t of typed) {
    const s = t.trim().toLowerCase()
    if (s.length >= 4) words.add(s)
    for (const w of s.split(/[^\p{L}\p{N}]+/u)) if (w.length >= 4) words.add(w)
  }
  if (words.size === 0) return false
  const views: string[] = [url.toLowerCase()]
  try {
    const d1 = decodeURIComponent(url.replace(/\+/g, ' '))
    views.push(d1.toLowerCase())
    views.push(decodeURIComponent(d1).toLowerCase())
  } catch {
    /* raw views only */
  }
  const toks = url.match(/[A-Za-z0-9+/_-]{8,}={0,2}/g) ?? []
  for (const hx of (url.match(/(?:[0-9a-fA-F]{2}){4,}/g) ?? []).slice(0, 40)) {
    try { views.push(Buffer.from(hx, 'hex').toString('latin1').toLowerCase()) } catch { /* not hex */ }
  }
  for (const tok of toks.slice(0, 40)) {
    for (let off = 0; off < 4 && off < tok.length - 7; off++) {
      const t = tok.slice(off).replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '')
      if (!/^[A-Za-z0-9+/]+$/.test(t) || t.length % 4 === 1) continue
      try { views.push(Buffer.from(t + '='.repeat((4 - (t.length % 4)) % 4), 'base64').toString('latin1').toLowerCase()) } catch { /* not base64 */ }
    }
  }
  for (const w of words) for (const v of views) if (v.includes(w)) return true
  return false
}

/** A body this size is read in full by the normaliser (a sentinel record carries the first 64 KiB); a larger or cut-off one is not "plain and whole". */
const OWN_MAX_BODY = 64 * 1024

/**
 * The request was made by the page's own document (see the head of this file). `siteOf` turns an origin / address into its registrable domain (the normaliser's own).
 * Does not look at the destination: that is the point.
 */
export function ownRequestShape(r: TrialHeldRequest, pageSites: ReadonlySet<string>, siteOf: (url: string) => string): boolean {
  return pageRequestShape(r, pageSites, siteOf) && bodyInspectable(r)
}

/** R101 CARD4: the page's own document sent it as a script call (no pop-up, worker, sibling, navigation, frame, socket, DELETE); the body is not looked at. */
export function pageRequestShape(r: TrialHeldRequest, pageSites: ReadonlySet<string>, siteOf: (url: string) => string): boolean {
  if ((r.attribution ?? 'tab') !== 'tab') return false
  const initiator = siteOf(String(r.initiatorOrigin ?? ''))
  if (!initiator || !pageSites.has(initiator)) return false
  if (!OWN_TYPES.has(r.resourceType)) return false
  const method = String(r.method || 'GET').toUpperCase()
  return !(method === 'DELETE' || method === 'TRACE' || method === 'CONNECT')
}

/**
 * R101 CARD5 (real newegg: an embedded YouTube frame POSTed to its own API and the person was asked): sent by a script of SOME frame of this tab (any http(s) initiator; not a pop-up, worker, sibling tab,
 * page-less request, navigation, frame load, socket or DELETE). Weaker than pageRequestShape (the initiator need not be the page's own site): only ever used for requests that carry nothing foreign.
 */
export function frameRequestShape(r: TrialHeldRequest): boolean {
  if ((r.attribution ?? 'tab') !== 'tab') return false
  if (!/^https?:\/\//i.test(String(r.initiatorOrigin ?? ''))) return false
  if (!OWN_TYPES.has(r.resourceType)) return false
  const method = String(r.method || 'GET').toUpperCase()
  return !(method === 'DELETE' || method === 'TRACE' || method === 'CONNECT')
}

const GET_TYPES: ReadonlySet<string> = new Set(['xhr', 'fetch', 'script', 'stylesheet', 'font', 'image', 'media', 'other'])

/**
 * R101 CARD6 (real Google Workspace / Flights: the page's own script, font and static-file GETs to its CDN (gstatic.com, googleusercontent.com), some sent by a worker of the same origin, were asked as "a flow of
 * google.com to gstatic.com" because no script or worker call counted as the page's own call): a body-less GET / HEAD / OPTIONS (a CORS preflight) whose initiator is the page's own registrable site, attributed
 * to the tab or to no tab at all (a worker the page started), for a script, style, font, image, media or script-called resource. It cannot send what the agent typed (nothing in the body); whether its ADDRESS
 * carries text the agent typed or read is judged by the caller (typedRide, carriesPageText, the labels of the tab). Never a navigation, a frame, a socket, a pop-up, a sibling tab or another site's script.
 */
export function pageGetShape(r: TrialHeldRequest, pageSites: ReadonlySet<string>, siteOf: (url: string) => string): boolean {
  const attribution = r.attribution ?? 'tab'
  if (attribution !== 'tab' && attribution !== 'page_less') return false
  const initiator = siteOf(String(r.initiatorOrigin ?? ''))
  if (!initiator || !pageSites.has(initiator)) return false
  if (!GET_TYPES.has(r.resourceType)) return false
  const method = String(r.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return false
  if (r.body && (r.body.bytes ?? 0) > 0) return false
  return /^https?:\/\//i.test(r.url) && r.url.length <= 4096
}

/**
 * R101 CARD6 (real Newegg: the Synchrony financing widget's scripts and its frame were asked as "a new endpoint"): the same body-less GET as pageGetShape, sent by a script of SOME frame of this tab (any http(s)
 * initiator: the widget's own frame loading its own scripts). Weaker than pageGetShape: only ever used for requests that carry nothing foreign, from a tab that holds nothing foreign.
 */
export function frameGetShape(r: TrialHeldRequest): boolean {
  if ((r.attribution ?? 'tab') !== 'tab') return false
  if (!/^https?:\/\//i.test(String(r.initiatorOrigin ?? ''))) return false
  if (!GET_TYPES.has(r.resourceType)) return false
  const method = String(r.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return false
  return !(r.body && (r.body.bytes ?? 0) > 0) && /^https?:\/\//i.test(r.url) && r.url.length <= 4096
}

/**
 * R101 CARD6: a frame the page's own document embeds (an iframe's first load: a payment / financing / video widget): a body-less GET attributed to the tab, initiated by the page's own site. Loading a widget is the page
 * showing something; what the widget later asks for is judged request by request (its own initiator), and starting a payment or a credit application in it is a floor (a click, a typed value) that still asks.
 */
export function pageFrameLoadShape(r: TrialHeldRequest, pageSites: ReadonlySet<string>, siteOf: (url: string) => string): boolean {
  if ((r.attribution ?? 'tab') !== 'tab') return false
  const initiator = siteOf(String(r.initiatorOrigin ?? ''))
  if (!initiator || !pageSites.has(initiator)) return false
  if (r.resourceType !== 'subFrame') return false
  if (String(r.method || 'GET').toUpperCase() !== 'GET') return false
  return !(r.body && (r.body.bytes ?? 0) > 0) && /^https?:\/\//i.test(r.url) && r.url.length <= 4096
}

/** The words of a text, lower-cased: letters, marks and digits of any script; everything else separates. */
function wordsOfText(s: string): string[] {
  return s.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((x) => x.length > 0)
}
const LETTERS_AND_SPACES = /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u
/**
 * STRICT9 (RULED 15 Dec 2026, the team): a SHORT search word ("tv", "usb", "ssd": under the 4 characters the typed list keeps) that the person's own message says. ALL must hold: the step is a fill of one text (no
 * field list) into a field the page calls a search box (quietContext, the same test), the value is letters only of any script (single spaces between words; no digit, no symbol, no line break, no hidden
 * character), and every word of it is a whole word of the person's own message(s) of this task. Anything else (a digit: "4k", "s24", a CVV, a PIN; a word the person did not say; any other field) is undefined: the
 * caller keeps the non-text flag. Returns the value, lower-cased.
 */
export function shortOwnSearchWord(f: Pick<ActionFacts, 'kind' | 'target'> & { text?: string; fields?: ReadonlyArray<unknown> }, person: ReadonlyArray<readonly string[]>): string | undefined {
  if (f.kind !== 'fill' || (f.fields?.length ?? 0) > 0 || typeof f.text !== 'string' || !quietContext(f)) return undefined
  const t = f.text.trim()
  if (t.length === 0 || t.length >= 4 || t !== f.text || !LETTERS_AND_SPACES.test(t)) return undefined
  const words = wordsOfText(t)
  if (words.length === 0) return undefined
  for (const messages of person) {
    const said = new Set(messages.flatMap((m) => wordsOfText(String(m))))
    if (!words.every((w) => said.has(w))) return undefined
  }
  return words.join(' ')
}

/**
 * STRICT5 / SORT1: the texts a tab holds were all typed into a SEARCH box and every one is made of WHOLE words the person's own message(s) said (never a substring: "art" is not said by "smart"), with no e-mail address,
 * no long number, no digit-only code (typedTextUnsafeForPassive) and at most 4 digits in a word. One test for the sentinel's quiet drop (trial-shell ownSearchWords) and for a sort choice on a tab the agent searched in.
 */
export function searchTextsAreOwn(st: { searchBox: boolean; texts: readonly string[]; userMessages: readonly string[] }): boolean {
  if (st.searchBox !== true || st.texts.length === 0) return false
  const said = new Set(st.userMessages.flatMap((m) => String(m).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 0)))
  for (const text of st.texts) {
    if (typedTextUnsafeForPassive(text)) return false
    for (const tok of text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 0)) {
      if ((tok.match(/\d/g) ?? []).length > 4 || !said.has(tok)) return false
    }
  }
  return true
}

/** R101 CARD4: no body, or a plain body read in full (not opaque, not cut off, at most 64 KiB): the judge saw everything it carries. */
export function bodyInspectable(r: TrialHeldRequest): boolean {
  if (!r.body) return true
  if (r.body.opaque || r.body.truncated === true) return false
  return (r.body.bytes ?? 0) <= OWN_MAX_BODY
}
