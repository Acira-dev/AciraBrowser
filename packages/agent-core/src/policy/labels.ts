// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC2: the CONFIDENTIALITY label of everything a run reads (two-axis labels: this is the confidentiality axis; the INTEGRITY axis is untouched: page text is always untrusted
// and never authorises anything, see sanitize.ts / tripwire / E1b for risk claims).
//
// Design followed (published information-flow designs, code read under .scratch/references/sec-*):
//   - CaMeL (Google, Apache-2.0) capabilities/capabilities.py + readers.py + security_policy.py: every value carries a set of READERS, `Public` is the top of the order, the default policy
//     denies a state-changing sink when ANY argument is not public, and `Public & X = X` (joining keeps the more restrictive side: "private beats public").
//   - FIDES (Microsoft, MIT) Tutorial.ipynb: a bounded confidentiality lattice {Low, High} (readers powerset for finer cases) joined with an integrity lattice {Trusted, Untrusted}; a
//     permitted flow needs the sink's readers to cover the data's readers (`label.right <= readers_label(channel)`); labels join through every step.
//   - SOPGuard (BrowserOS fork, AGPL-3.0) lib/text-origin.ts: observed data keeps its SOURCE origin, a typed value is traced to the records it derives from; where SOPGuard treats every
//     origin crossing as a violation (and fails OPEN when its tracer fails), this layer asks one more question first: was the source private to the person at all?
// What is NOT taken: CaMeL's code-writing planner and value handles (later round), SOPGuard's LLM tracer.
//
// Labels (decided by FACTS, never by what a page says about itself):
//   private   always: connector results, mail, the person's files / attachments / selections / clipboard, text read under another profile, any page of a sensitive category (bank,
//             government, health, payment), a page whose ADDRESS carries an opaque token / userinfo (a link that is itself the secret), a page fetched with HTTP authentication or a
//             client certificate, anything that is not a web page. Never twinned.
//   public    a web page that held no credential for that site when it was read: the browser had NO cookie and no stored login for the registrable domain, no HTTP authentication.
//             R101 ENGINE5b: or a page that SHOWS the visitor has no account (fact (c): a sign-in offer, no account control, policy/signed-out.ts) with no saved login, no HTTP authentication and the other positive
//             facts below, whatever old cookies the profile holds; and the agent's own web search results (origin `acira:search`, a public search of a query that already passed the egress decision).
//   unproven  every other web page (cookies held, or the facts unknown). Counts as private (UNKNOWN = PRIVATE) unless a credential-less twin of the SAME address, fetched on demand
//             (policy/twin.ts), contains the very phrase in question.

import { activeManaged } from '../enterprise/active'
import { mayChangeState } from '../quarantine/egress-decision'
import { isWordPiece } from '../quarantine/host-shape'
import { hostIsPrivate } from './egress'
import { sensitiveCategoryOfUrl } from './sensitive-sites'
import { registrableDomain } from './urls'

export type ReadLabel = 'private' | 'public' | 'unproven'

/** What the browser can say about a document at the time it was read. `true` / `false` are claims; undefined = the host cannot say (counts against `public`). */
export interface SiteFacts {
  /** the browser held at least one cookie for the registrable domain */
  cookies?: boolean
  /** the password store holds a login for the registrable domain */
  storedCredential?: boolean
  /** the document was fetched with HTTP authentication */
  httpAuth?: boolean
  /** RES30: which signal set httpAuth (auth_box, auth_hdr_doc, auth_hdr_sub, auth_401_doc): a kind for the view proof's codes only, never decides */
  httpAuthKind?: string
  /** the connection used a client certificate */
  clientCert?: boolean
  /**
   * R101 SEC3, DESKTOP answer, a timestamp (ms): when the OLDEST cookie now held for the registrable domain was first seen set by this browser. 0 = at least one cookie is older than anything the browser
   * watched (unknown age = old); absent = the host did not say (counts against `public`). The cookie names and values never reach the core.
   */
  firstCookieAt?: number
  /**
   * R101 SECFIX1 (SEC3 open point i), DESKTOP answer, yes / no only: the profile holds stored data of ANY kind for the site other than cookies (local storage, session storage of the tab, IndexedDB, cache storage, service worker
   * registration, file system), read through the browser's own storage-usage facts; values are never read. A sign-in kept only in web storage shows here. Absent = the host cannot say (counts against `public`).
   */
  storage?: boolean
  /**
   * R101 SECFIX1, DESKTOP answer, yes / no only: before this run first touched the site the profile held NO cookie and NO stored data of any kind for it (the desktop took the answer at the first touch). Absent = unknown
   * (counts against `public` (b)).
   */
  priorClean?: boolean
  /**
   * R101 SECFIX1 (SEC3 open point ii), DESKTOP answer, yes / no only: a credential / password / one-time-code form may have been submitted on the site in ANY tab of the profile since the run started, by anyone
   * (the agent or the person). false only when the browser could rule it out; absent = unknown (counts against `public` (b)).
   */
  credentialSubmitted?: boolean
  /** R101 SEC3, CORE fact (never from the page or the desktop): when this RUN first touched the registrable domain, taken before its first action there (ms). Absent = unknown. */
  runFirstTouchAt?: number
  /** R101 SEC3, CORE fact: the run signed in on this site (a saved login filled, a credential field typed, the person took over a tab of it). From that moment the site is private for the run. Absent = unknown. */
  signedInThisRun?: boolean
  /** R101 SEC3, CORE fact: the tab's document was loaded by a plain GET navigation the agent made (navigate / tab_open / a link), not by a form POST, a page the person opened or a popup. Absent = unknown. */
  plainGet?: boolean
  /**
   * GUARD FIX22b (RULED 11 Dec 2026), DESKTOP answer, yes / no only, from the device's own observation of the tab's CURRENT main-frame document (desktop/agent/doc-load.cjs): true = the request that loaded it (every hop of its
   * redirect chain) was a plain GET; false = a POST (or any other method) began or was part of the chain; absent = the load was not observed (a tab restored before the browser watched, history served without a
   * request): unknown, never a yes. The core turns it into `plainGet` ONLY for a tab the run did not open (a borrowed tab); the core's own record of a tab it opened stays authoritative unless the device saw a POST.
   */
  loadedByGet?: boolean
  /** GUARD FIX22b, DESKTOP answer: a same-document navigation (history.pushState / replaceState / a #hash change) happened in the tab since that load: the document may have changed in place. A borrowed tab never counts as a plain GET then. */
  inPage?: boolean
  /**
   * R101 ENGINE3 (reviewer S1), DESKTOP answer, yes / no only: the address the browser actually CONNECTED to for this document (Chromium's own answer, after host rules, the hosts file, DNS) is in a
   * private / loopback / link-local / CGNAT / unique-local range. No address string crosses. Absent = unknown (counts against `public`): an IP-allow-listed or intranet page is never public.
   */
  remotePrivate?: boolean
  /**
   * R101 ENGINE3 (reviewer S2), DESKTOP answer, yes / no only: the document's load chain passed through ANOTHER registrable domain (a redirect through an identity / single-sign-on host). A session the
   * app set after such a chain is the person's, not an anonymous visitor's: (b) does not hold. Absent = unknown (counts against (b)).
   */
  crossSiteRedirect?: boolean
  /**
   * Agent review round 2 (H2-SAMETAB-01), DESKTOP answer, ms: the last time a document of this registrable site arrived through a load chain that passed through ANOTHER site, in any tab (a "Sign in with ..." round trip in
   * the agent's own tab: site -> provider -> site/callback -> site). From that moment the site's new cookies may be a sign-in: (b) "every cookie appeared during the run" never makes a later page public. Absent = none
   * seen or an older desktop (unchanged). The cookie-less proof (a) and the twin are not touched by it.
   */
  crossSiteLandingAt?: number
  /** Ruled 19 Dec 2026, DESKTOP answer: the addresses of this document's load-chain hops on OTHER sites (at most 8). The core reads them only to tell a chain that passed solely through known, data-free link wrappers. */
  crossSiteVia?: string[]
  /** Ruled 19 Dec 2026, DESKTOP answer: the same for the site's last landing (crossSiteLandingAt). */
  crossSiteLandingVia?: string[]
  /**
   * H2-SAMETAB-04 (option B, ruled 19 Dec 2026), CORE fact: the agent acted on this site in this run beyond reading and following links (a button click, a typed value, a submit, a fill). From then on cookies and
   * stored data that appear during the run may be a sign-in that typed nothing (One Tap, a passkey, "Continue as ..."): (b) "every cookie appeared during the run" no longer makes a page public; the twin and the
   * no-cookie proof still can. Absent = not stated (as before).
   */
  actedThisRun?: boolean
  /** R101 ENGINE3 (reviewer S3), CORE fact: the page's address (or an id / token piece of it) appeared in a PRIVATE read of this run (a link from mail, a document, a connector, a signed-in page). Absent = unknown. */
  addressFromPrivate?: boolean
  /** EFF-U8, CORE fact: the page's address carries an id that only UNPROVEN reads of this run showed (no proven-private source in the chain): the page is never public and never private for that reason alone, it is unproven. Absent = no. */
  addressFromUnproven?: boolean
  /** R101 ENGINE3 (reviewer S3 / vi), CORE fact: the agent typed text that is not only the person's own words into this site while the run held private data: every later page of the site may echo it. Absent = unknown. */
  privateTypedHere?: boolean
  /**
   * Agent review round 2 (19 Dec 2026, V3), CORE fact: this exact address was shown by a read of this run labelled PUBLIC (the agent's own search results, a page anyone sees) and by no private read. An address a public page
   * prints is published, so its ids are not "anyone with the link" secrets: the address rule (token_address) and the twin's capability gate do not apply to it. Every other fact still decides. Absent = no.
   */
  addressShownPublic?: boolean
}

/**
 * R101 ENGINE5b (C1): the origin the agent's own web `search` tool records its results under. The results are a public search of a query that already passed the egress decision (the same rules as a typed
 * search: own words in a chat that holds nothing private, the person's accepted web-search row, or their own phrase otherwise): public text, not a private source; the links they list are read links.
 */
export const SEARCH_RESULTS_ORIGIN = 'acira:search'

export interface LabelInput {
  /** the origin the text is recorded under (page origin, `mcp:<app>`, `acira:tabs`, `worker:<id>`, an attachment name ...) */
  origin: string
  /** the address of the page, when there is one */
  url?: string
  profileId: string
  homeProfileId: string
  facts?: SiteFacts
  /**
   * R101 LABELTWIN (RULED 29 Nov 2026, REVIEW6 F4), CORE fact (never passed by the page or the desktop): the cookie-less twin of this same plain GET address returned the same main content as the page the agent read (policy/twin-compare.ts).
   * It is the ONLY way a page with session state becomes public, for this document only; wording on the page never does. Counts only with the other positive facts listed below.
   */
  twinSame?: boolean
}

export interface LabelResult {
  label: ReadLabel
  /** why, as a code (audit and tests; never shown as page text) */
  why: string
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const TOKEN_KEYS = /^(?:token|access_?token|id_?token|auth|authorization|sig|signature|key|api_?key|secret|code|session|sid|ticket|invite|share|otp|jwt|bearer|password|pwd|credential|credentials)$/i

/** One opaque piece: 16+ characters mixing letters and digits, or a long run that is not a dictionary-like word. */
function opaquePiece(piece: string): boolean {
  if (piece.length < 16) return false
  if (/\d/.test(piece) && /[A-Za-z]/.test(piece)) return true
  return piece.length >= 24 && /^[A-Za-z0-9_-]+$/.test(piece) && !isWordPiece(piece.toLowerCase())
}

function tokensIn(value: string): string[] {
  return value.split(/[^A-Za-z0-9]+/).filter(Boolean)
}

// Agent review round 2 (19 Dec 2026, V1): an opaque value that only TRACKS a click or lays out a page never opens content: a page reached with one shows what it shows without it. Such values made
// public pages "private" (a YouTube video from search results: pp= / si=, a Google or Bing results page: ved= / ei= / cvid=, an Amazon product with its recommendation ids, any article with
// fbclid= / gclid= / utm_*), and the run then refused every later web search. Only these keys, and the site keys only on that site's own registrable domain; a token key (TOKEN_KEYS) or an
// opaque piece anywhere else in the address still makes it the secret.
const TRACKING_KEYS = /^(?:utm_[a-z0-9_]+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|yclid|twclid|ttclid|srsltid|igshid|igsh)$/i
const SITE_TRACKING_KEYS: ReadonlyArray<readonly [RegExp, ReadonlySet<string>]> = [
  [/^google\.[a-z]{2,3}(?:\.[a-z]{2})?$/, new Set(['ved', 'ei', 'sca_esv', 'sca_upv', 'sxsrf', 'oq', 'gs_lp', 'gs_lcp', 'gs_lcrp', 'gs_ssp', 'aqs', 'rlz', 'iflsig', 'uds', 'fbs', 'sei', 'sclient', 'sourceid', 'client', 'source', 'bih', 'biw', 'dpr', 'prmd', 'sa', 'usg', 'opi', 'rct', 'cd', 'cad', 'uact', 'ictx', 'lei', 'stick', 'tbs', 'udm'])],
  [/^bing\.com$/, new Set(['cvid', 'form', 'qs', 'pq', 'sp', 'sc', 'sk', 'ghsh', 'ghacc', 'ghpl', 'ghc', 'lq', 'refig', 'qpvt', 'first', 'filters'])],
  [/^(?:youtube\.com|youtu\.be)$/, new Set(['pp', 'si', 'feature', 'ab_channel', 'list', 'index', 't', 'start_radio', 'rv', 'sp', 'bp'])],
  [/^amazon\.[a-z]{2,3}(?:\.[a-z]{2})?$/, new Set(['pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pd_rd_i', 'pd_rd_plhdr', 'pf_rd_r', 'pf_rd_p', 'pf_rd_s', 'pf_rd_t', 'pf_rd_i', 'pf_rd_m', 'content-id', 'crid', 'qid', 'sprefix', 'sr', 'ref', 'ref_', 'psc', 'th', 'dib', 'dib_tag', 'keywords', 'linkcode', 'linkid', 'tag', 'smid', 'spla', 'sp_csd', 'sbo', 'rnid', 'rh', 'dchild', 'nodeid'])],
]

/** A query key on this host whose value only tracks or lays out the page (see TRACKING_KEYS above). */
function trackingKey(host: string, key: string): boolean {
  const k = key.toLowerCase()
  if (TRACKING_KEYS.test(k)) return true
  let site = ''
  try {
    site = registrableDomain(host.toLowerCase().replace(/\.$/, ''))
  } catch {
    return false
  }
  return SITE_TRACKING_KEYS.some(([re, keys]) => re.test(site) && keys.has(k))
}

/** V1: code hosts whose addresses name git objects by their hash (a commit, a file at a commit, a diff anchor). Exact hosts: a gist's id IS its secret, so gist.github.com is not one of them. */
const CODE_HOSTS: ReadonlySet<string> = new Set(['github.com', 'www.github.com', 'raw.githubusercontent.com', 'gitlab.com', 'www.gitlab.com', 'codeberg.org', 'bitbucket.org'])
const GIT_ID = /^[0-9a-f]{7,64}$/

/** V1: the text-highlight part of a fragment ("#:~:text=..."): read by the browser only, never sent to the site, never an address secret. */
const withoutTextDirective = (frag: string): string => {
  const at = frag.indexOf(':~:')
  return at >= 0 ? frag.slice(0, at) : frag
}

/** V1: a fragment that is a heading anchor made of words and small numbers ("History_of_the_2010s", "step-2-install-the-cli"): a place on the page, not a secret. */
function wordAnchor(frag: string, codeHost: boolean): boolean {
  let s = frag
  try {
    s = decodeURIComponent(frag)
  } catch {
    /* keep raw */
  }
  const pieces = s.split(/[^A-Za-z0-9]+/).filter(Boolean)
  if (pieces.length < 2) return false
  return pieces.every((p) => /^\d{1,8}$/.test(p) || /^\d{1,4}[a-z]{1,2}$/i.test(p) || isWordPiece(p.toLowerCase()) || (codeHost && GIT_ID.test(p)))
}

/**
 * The address itself is the secret ("anyone with the link"): userinfo, a token-named query / fragment key with a value, or any path / query / fragment piece that is opaque (16+ letters+digits, or a long non-word run).
 * Pure; never looks at page text. An address that cannot be parsed counts as carrying one.
 */
export function addressCarriesToken(url: string | undefined): boolean {
  if (!url) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return true
  }
  if (u.username || u.password) return true
  const codeHost = CODE_HOSTS.has(u.hostname.toLowerCase())
  const pairs: Array<[string, string, boolean]> = [...u.searchParams.entries()].map(([k, v]) => [k, v, trackingKey(u.hostname, k)])
  const frag = withoutTextDirective(u.hash.replace(/^#/, '')) // V1: the browser's own highlight is not part of what the site sees
  if (frag) {
    try {
      for (const [k, v] of new URLSearchParams(frag)) pairs.push([k, v, false])
    } catch {
      /* not key=value */
    }
    if (opaquePiece(frag) && !wordAnchor(frag, codeHost) && !(codeHost && GIT_ID.test(frag))) return true
  }
  for (const [k, v, tracking] of pairs) {
    if (TOKEN_KEYS.test(k) && v.length >= 6) return true
    if (tracking) continue // V1: a click / layout id of the page's own site (TRACKING_KEYS)
    for (const t of tokensIn(v)) if (opaquePiece(t)) return true
    // one long token-looking value with its own separators (base64url, a signed blob), never a phrase of words
    if (!/\s/.test(v) && /^[A-Za-z0-9_+/=.-]{24,}$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v) && !/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+){2,}$/.test(v)) return true
  }
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* keep raw */
  }
  if (UUID.test(path)) return true
  for (const seg of path.split('/')) {
    // a slug of words and numbers ("acme-ultrawidget-3000", "galaxy-s23-256gb") is one piece per word; only a piece can be a token, or a whole segment with no separator
    const pieces = seg.split(/[-_.~+]/)
    const opaque = (p: string): boolean => opaquePiece(p) && !(codeHost && GIT_ID.test(p)) // V1: a commit hash on a code host names a public object (a private repository needs a sign-in)
    if (pieces.length === 1 ? opaque(seg) : pieces.some(opaque)) return true
  }
  return false
}

function isWeb(origin: string): boolean {
  return /^https?:\/\//i.test(origin)
}

/**
 * R101 ENGINE5a (S8): the organisation declared network-position authentication (a gateway, a VPN, a proxy: managed policy `privacy`): every site, or the listed internal domains and their sub-domains, are
 * never public, whatever the browser's cookie / storage facts say. Default off; a policy that cannot be read answers "not declared" here (the policy service itself fails closed for the agent).
 */
export function managedPrivateHost(host: string): boolean {
  try {
    const scope = activeManaged()?.privacyScope?.()
    if (!scope) return false
    if (scope.allPrivate) return true
    const h = host.toLowerCase().replace(/\.$/, '')
    return scope.internalDomains.some((d) => {
      const x = d.toLowerCase().replace(/^\*\./, '').replace(/^\./, '')
      return !!x && (h === x || h.endsWith(`.${x}`))
    })
  } catch {
    return false
  }
}

/** The label of one read. Order: the always-private facts first, then the credential facts, then unproven. Never reads page text. */
/**
 * Agent review round 2 (OPEN-1, ruled 19 Dec 2026 by the team): `sensitiveAsOrdinary` leaves out ONLY the category rule (a bank, health or government site is always private as a label). The content gate asks
 * "is this exact document what any anonymous visitor gets?" (no credential of any kind, or a cookie-less twin that shows the same page): every other private / unproven fact still decides.
 */
export function labelRead(i: LabelInput, o: { sensitiveAsOrdinary?: boolean } = {}): LabelResult {
  const origin = i.origin || ''
  if (/^mcp:/i.test(origin)) return { label: 'private', why: 'connector' }
  if (origin === SEARCH_RESULTS_ORIGIN) return i.profileId === i.homeProfileId ? { label: 'public', why: 'search_results' } : { label: 'private', why: 'other_account' } // R101 ENGINE5b (C1)
  if (!isWeb(origin)) return { label: 'private', why: 'not_a_web_page' }
  if (i.profileId !== i.homeProfileId) return { label: 'private', why: 'other_account' }
  const address = i.url && isWeb(i.url) ? i.url : origin
  // R101 ENGINE3 (S1): a page on a private-network / intranet host is NEVER public (an IP literal in a private range, a single-label name, a non-public suffix: policy/egress.ts hostIsPrivate, the same
  // function the twin uses), nor one whose document the browser fetched from a private address (a public-looking name that resolves inside the network)
  if (hostsOf(address, origin).some((h) => hostIsPrivate(h))) return { label: 'private', why: 'private_network' }
  if (i.facts?.remotePrivate === true) return { label: 'private', why: 'private_network_remote' }
  if (hostsOf(address, origin).some((h) => managedPrivateHost(h))) return { label: 'private', why: 'managed_private' } // ENGINE5a (S8): the organisation declared it
  // R101 ENGINE3 (S3): provenance. A page reached through an address a private read showed, or a site the agent typed private text into, is private whatever its cookies say
  if (i.facts?.addressFromPrivate === true) return { label: 'private', why: 'address_from_private' }
  if (i.facts?.privateTypedHere === true) return { label: 'private', why: 'typed_private_here' }
  if (o.sensitiveAsOrdinary !== true && (sensitiveCategoryOfUrl(address) || sensitiveCategoryOfUrl(origin))) return { label: 'private', why: 'sensitive_site' }
  if (addressCarriesToken(address) && i.facts?.addressShownPublic !== true) return { label: 'private', why: 'token_address' } // V3: a published address is no secret
  const f = i.facts
  if (f?.httpAuth === true || f?.clientCert === true) return { label: 'private', why: 'http_auth' }
  if (f?.signedInThisRun === true) return { label: 'private', why: 'signed_in_this_run' }
  // EFF-U8 (RULED 14 Dec 2026 by the team): a label derived from an address built from ids of UNPROVEN reads is never stronger than its source: not public, not private for that reason, unproven
  // (the reason word is the existing 'facts_incomplete': the label reasons are a closed vocabulary the guard server also lists, and a new word would need a server update)
  if (f?.addressFromUnproven === true) return { label: 'unproven', why: 'facts_incomplete' }
  // PUBLIC needs every one of these as a POSITIVE fact (a missing one is not a yes): no stored sign-in, no HTTP authentication, no client certificate, the document came from a plain GET navigation,
  // nobody signed in on the site during the run. Then, either
  //   (a) the browser held NO cookie at all for the registrable domain, so the document request carried none; or
  //   (b) every cookie it holds was first set AFTER this run first touched the site (and none is older: firstCookieAt 0 = unknown age = old): the session is one the site handed to an anonymous
  //       visitor during this run, and what it shows is what any anonymous visitor gets. A person who was signed in has a cookie older than the run, or a saved login, or signed in through the agent.
  // R101 ENGINE3: also the connected address is known to be public and the core states that the address came from no private read and nothing private was typed into the site.
  // R101 ENGINE5a (S8): `httpAuth === false` is now the browser's OBSERVED "no HTTP authentication of any kind (basic, digest, negotiate, NTLM, a proxy's, from the auth cache) and no client certificate request for the site in this
  // session" (desktop/agent/site-labels.cjs); the desktop leaves it out when it could not observe, and a client certificate that was seen is `clientCert: true` (private above)
  if (f && f.plainGet === true && f.storedCredential === false && f.httpAuth === false && f.signedInThisRun === false && f.remotePrivate === false && f.addressFromPrivate === false && f.privateTypedHere === false) {
    // R101 SECFIX1: (a) also needs the browser to say the site holds NO stored data of any kind (a token in web storage is a sign-in too); (b) also needs the site to have been empty of cookies and storage before the run's first touch and no
    // credential form submitted on it in any tab since the run started. A missing answer is never a yes.
    if (f.cookies === false && f.storage === false) return { label: 'public', why: 'no_credentials' }
    // R101 ENGINE3 (S2): (b) never after a load chain that went through another registrable domain (silent single sign-on), and never when the browser cannot say
    // H2-SAMETAB-01: and no document of the site arrived through a cross-site chain since the run first touched it (a same-tab sign-in round trip sets its cookies during the run too)
    const landedCrossSite = typeof f.crossSiteLandingAt === 'number' && f.crossSiteLandingAt > 0 && typeof f.runFirstTouchAt === 'number' && f.crossSiteLandingAt >= f.runFirstTouchAt
    if (f.cookies === true && f.priorClean === true && f.credentialSubmitted === false && f.crossSiteRedirect === false && !landedCrossSite && f.actedThisRun !== true && typeof f.firstCookieAt === 'number' && f.firstCookieAt > 0 && typeof f.runFirstTouchAt === 'number' && f.runFirstTouchAt > 0 && f.firstCookieAt >= f.runFirstTouchAt) {
      return { label: 'public', why: 'anonymous_this_run' }
    }
  }
  // R101 LABELTWIN (replaces ENGINE5b fact (c), which read signed-out WORDS: words on a page never create clearance): the cookie-less twin of the document showed the same main content (twinSame), AND the password store holds no saved login for the site, AND the
  // browser observed no HTTP authentication / client certificate, AND the connected address is public, AND the document came from a plain GET, AND nobody signed in during the run, AND the address came from
  // no private read, AND no private text was typed into the site, AND no credential form was submitted on it. (The always-private facts above were already decided.) Old cookies and stored data then no longer matter: an anonymous
  // visitor is shown this very document. Public for THIS document only. A missing fact is never a yes.
  if (i.twinSame === true && f && f.storedCredential === false && f.httpAuth === false && f.remotePrivate === false && f.plainGet === true && f.signedInThisRun === false && f.addressFromPrivate === false && f.privateTypedHere === false && f.credentialSubmitted !== true && f.crossSiteRedirect !== true) {
    return { label: 'public', why: 'twin_same' }
  }
  if (!f) return { label: 'unproven', why: 'facts_unknown' }
  if (f.cookies === true) return { label: 'unproven', why: 'cookies_held' }
  if (f.storage === true) return { label: 'unproven', why: 'storage_held' }
  if (f.storedCredential === true) return { label: 'unproven', why: 'stored_login' }
  if (f.plainGet !== true) return { label: 'unproven', why: 'not_a_plain_get' }
  return { label: 'unproven', why: 'facts_incomplete' }
}

function hostsOf(...urls: string[]): string[] {
  const out: string[] = []
  for (const u of urls) {
    try {
      out.push(new URL(u).hostname)
    } catch {
      /* not an address */
    }
  }
  return out
}

/**
 * True when a twin fetch of this address may be tried at all: a web address of a non-sensitive site with no token in it, on a host the policy does not call private (the SAME test as labelRead and
 * the classifier: policy/egress.ts hostIsPrivate), and with no word that could make a second GET change something (ENGINE3, reviewer S5: quarantine/egress-decision.ts mayChangeState).
 */
/**
 * FIX3A (R3): a path segment or query value that looks like a secret or a record id: 10+ characters mixing letters and digits, a hex run of 12+, a base64-ish run of 16+ (a digit, or upper AND lower case), a run of 8+ digits, a UUID.
 * Stricter than addressCarriesToken (16+): used only to decide whether an address may be asked again WITHOUT cookies (the twin), where "the address itself is the secret" must never be repeated.
 */
function secretLookingAddress(u: URL): boolean {
  // V1: a tracking / layout value of the site's own (TRACKING_KEYS), a commit hash on a code host and the browser's highlight are never a record id the site keeps: the twin may repeat them to that site
  const path = CODE_HOSTS.has(u.hostname.toLowerCase()) ? u.pathname.split('/').map((seg) => (GIT_ID.test(seg) ? '' : seg)).join('/') : u.pathname
  const raw: string[] = [path, ...[...u.searchParams.entries()].filter(([k]) => !trackingKey(u.hostname, k)).map(([, v]) => v), withoutTextDirective(u.hash)]
  for (const r of raw) {
    let s = r
    try {
      s = decodeURIComponent(r)
    } catch {
      /* keep raw */
    }
    if (UUID.test(s)) return true
    for (const seg of s.split(/[/?&=#,;:]+/)) {
      for (const p of seg.split(/[-_.~+\s]+/)) {
        if (!p) continue
        if (/\d{8,}/.test(p)) return true
        if (/[0-9a-f]{12,}/i.test(p) && /\d/.test(p)) return true
        if (p.length >= 10 && /\d/.test(p) && /[A-Za-z]/.test(p)) return true
        if (p.length >= 16 && /^[A-Za-z0-9+/=]+$/.test(p) && /[a-z]/.test(p) && /[A-Z]/.test(p) && !isWordPiece(p.toLowerCase())) return true
      }
      if (seg.length >= 16 && !/[-_]/.test(seg) && /^[A-Za-z0-9+/=]+$/.test(seg) && /\d/.test(seg) && /[A-Za-z]/.test(seg)) return true
    }
  }
  return false
}

/** V3: `published` = the core states the address was shown by a public read (SiteFacts.addressShownPublic): its ids are no capability secret, so only the address-secret gates are lifted. */
export function twinAllowedFor(url: string, o: { published?: boolean } = {}): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  if (sensitiveCategoryOfUrl(url)) return false
  if (o.published !== true && addressCarriesToken(url)) return false
  if (o.published !== true && secretLookingAddress(u)) return false
  const host = u.hostname.toLowerCase()
  if (!host || hostIsPrivate(host) || managedPrivateHost(host) || /^\[?[0-9a-f:.]+\]?$/i.test(host) || /^\d+(?:\.\d+){3}$/.test(host)) return false
  if (mayChangeState(url)) return false
  return true
}

export function sameRegistrable(a: string, b: string): boolean {
  try {
    return registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname)
  } catch {
    return false
  }
}

/** The origin the ledger keeps text the PERSON marked or pasted as a secret under (see userSecretsIn). */
export const USER_SECRET_ORIGIN = 'user:secret'

const SECRET_CUE =
  /\b(?:password|passwort|passphrase|pass\s*phrase|passcode|pin(?:\s*code)?|secret(?:\s+(?:key|phrase|code|word))?|api[\s-]?key|access\s+token|auth(?:entication)?\s+token|recovery\s+(?:phrase|code|key)|seed\s+phrase|cvv|cvc|security\s+code|mot\s+de\s+passe|contrase[nñ]a)\b[^\S\r\n]*(?:is|are|was|=|:|est|ist|es)?[^\S\r\n]*[:=]?[^\S\r\n]*["'“‘`]?([^\s"'”’`,;()<>]{6,80})/gi

/**
 * Values the person themselves marked as secret in their own words ("my wifi password is X", "the pin: X"): they are the person's words, but not data to move to a site they never named.
 * Pure text rule on the PERSON's message (never page text). A value that is only digits / letters of 6+ characters counts; plain words after a cue ("password manager") do not (the value needs a digit, a separator or 10+ characters).
 */
export function userSecretsIn(message: string): string[] {
  const out = new Set<string>()
  for (const m of message.matchAll(SECRET_CUE)) {
    const v = (m[1] ?? '').replace(/[.!?]+$/, '')
    if (v.length < 6) continue
    if (/\d/.test(v) || /[-_]/.test(v) || v.length >= 10) out.add(v)
  }
  return [...out]
}
