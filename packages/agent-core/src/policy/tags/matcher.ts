// SPDX-License-Identifier: AGPL-3.0-only
// DEVICE ONLY. The matcher: reads the words of a step (names, nearby text, address paths, typed values) against our lists and produces
//   - StructuralFacts: what kind of step / control (no page words; address classification that needs no word list),
//   - TagBag: tag ids that hit, token counts and flags (numbers / booleans only),
//   - DeviceOnlyWhy: the matched words, kept here for the `why` text.
// `readStep` does the three in one pass (they share the parsed addresses); `structuralOf` / `matchTags` return one part each.

import type { ActionClass, ActionFacts, TargetFacts } from '../../contracts'
import { classifyScheme, hostIsPrivate } from '../egress'
import { isSuppressed, type CommitClass } from '../lexicon'
import { assentOf } from '../assent'
import { bulkOf, permanentRemoval, selectedCount } from '../bulk'
import { authParamOf, authUrlInText, deviceLoginPage, isCodeField, looksLikeDeviceCode } from '../device-code'
import { identifierKindOf } from '../identifiers'
import { isRecipientField } from '../recipients'
import { embeddedSite, unwrapRedirect, wrappedCarryingDestination } from '../redirect'
import { assistantInstruction, isSiteAssistant } from '../site-assistant'
import { optInKindOf } from '../optin'
import { looksLikeSecretValue } from '../redaction'
import { identityFromTokens, identityOf, mergeIdentities, tokenize, urlPathTokens, type Identity } from '../tokens'
import { downloadTypeOfUrl, inScope, isSearchEngineUrl, originOf, parseUrl, sameSite, urlCarriesData } from '../urls'
import { sameNamedSite } from '../site-identity'
import { stateChangingVerbs } from '../../quarantine/egress-decision'
import { consequentialKindOf } from '../consequential'
import { commitmentKindOf } from '../commitment'
import { type Classification, type ClassificationFlags, type ClassifyContext, TIER_OF } from './rules-types'
import { TAG, classIdOf, COMMITMENT_KINDS, CONSEQUENTIAL_KINDS, ASSENT_KINDS, OPTIN_KINDS, enumId } from './tag-ids'
import { matchBag, OAUTH_PAGE_TOKENS, OAUTH_QUERY_KEYS } from './lists'
import { type BagTags, DeviceOnlyWhy, type EntryTags, type StructuralFacts, type TagBag, type TargetStruct, type TargetTags } from './types'

const mk = (actionClass: ActionClass, why: string, flags: ClassificationFlags = {}): Classification => ({ actionClass, tier: TIER_OF[actionClass], why, flags })

const READ_KINDS: ReadonlySet<string> = new Set(['tabs', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'focus', 'tab_switch'])

// ---------------------------------------------------------------------------------------------------------
// Addresses (moved unchanged from classify.ts; they read no word list)
// ---------------------------------------------------------------------------------------------------------
interface UrlOpts {
  fromLink?: boolean
  depth?: number
}

function viewableScheme(url: URL, f: ActionFacts): { origin?: string } | undefined {
  if (url.protocol === 'data:') {
    const mime = (url.pathname.split(/[;,]/)[0] ?? '').trim().toLowerCase()
    return /^(image\/(png|jpe?g|gif|webp|bmp|avif)|text\/plain|application\/pdf|application\/json)$/.test(mime) ? { origin: f.origin ?? originOf(f.url) } : undefined
  }
  if (url.protocol === 'blob:') {
    try {
      const inner = new URL(url.pathname)
      return inner.protocol === 'http:' || inner.protocol === 'https:' ? { origin: inner.origin } : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}

const OWN_SITE_STATE: ReadonlySet<string> = new Set(['long_query', 'opaque_path'])

function classifyUrl(url: URL, f: ActionFacts, ctx: ClassifyContext, opts: UrlOpts = {}): Classification {
  const scheme = classifyScheme(url)
  if (scheme === 'mailto') return mk('send_message', 'nav.mailto')
  if (scheme === 'about_blank') return mk('navigate', 'nav.about_blank')
  if (scheme === 'blocked') {
    const view = opts.fromLink ? undefined : viewableScheme(url, f)
    if (view) {
      const own = originOf(f.url) ?? f.origin
      if (url.protocol === 'blob:' && view.origin && own && view.origin !== own) return mk('nav_new_origin', 'nav.view_blob_foreign', { destinationOrigin: view.origin })
      return mk('navigate', `nav.view_${url.protocol.replace(':', '')}`, { ...(view.origin ? { destinationOrigin: view.origin } : {}) })
    }
    return mk('blocked_scheme', `scheme.${url.protocol.replace(':', '')}`)
  }
  const destinationOrigin = url.origin
  if (hostIsPrivate(url.hostname)) return mk('private_network', 'nav.private_network', { destinationOrigin })
  if (f.resolvedPrivateHosts?.includes(url.hostname.toLowerCase())) return mk('private_network', 'nav.private_network_resolved', { destinationOrigin })
  const through = (opts.depth ?? 0) < 2 ? unwrapRedirect(url) : undefined
  if (through) {
    const inner = classifyUrl(through, f, ctx, { ...opts, depth: (opts.depth ?? 0) + 1 })
    return { ...inner, why: `nav.redirect:${inner.why}`, flags: { ...inner.flags, redirectVia: url.hostname.toLowerCase() } }
  }
  // agent review round 2 (review review): a known redirector that also carries something of its own besides the destination. The wrapper's host receives all of it: the step carries data (asked: "carries another
  // website's address"), and it is still judged against the DESTINATION's site rules (a Block on that site stays a block). A stricter class of the destination itself (a blocked scheme, a private network, data
  // in the inner address) is kept. No `embeddedSite` flag: naming the destination never makes this an ordinary step (policy/p2.ts), the data goes to the wrapper's site.
  const carrying = (opts.depth ?? 0) < 2 ? wrappedCarryingDestination(url) : undefined
  if (carrying) {
    const inner = classifyUrl(carrying, f, ctx, { ...opts, depth: (opts.depth ?? 0) + 1 })
    const via = { redirectVia: url.hostname.toLowerCase() }
    if (!isNavClass(inner.actionClass)) return { ...inner, why: `nav.redirect:${inner.why}`, flags: { ...inner.flags, ...via } }
    return mk('nav_with_data', 'nav.data.embedded_url', { destinationOrigin: carrying.origin, dataReason: 'embedded_url', ...via })
  }
  const data0 = urlCarriesData(url, { fromLink: opts.fromLink, verbatim: ctx.verbatim === true }) // R101 RES1: an address the run was shown, followed as is
  const own0 = f.origin ?? originOf(f.url)
  const data = data0 !== undefined && OWN_SITE_STATE.has(data0) && (opts.fromLink === true || f.tool === 'page_navigation' || (ctx.verbatim === true && (f.kind === 'navigate' || f.kind === 'tab_open'))) && !!own0 && sameNamedSite(own0, url) ? undefined : data0
  if (data) return mk('nav_with_data', `nav.data.${data}`, { destinationOrigin, dataReason: data })
  const scope = ctx.scopeOrigins ?? (f.origin ? [f.origin] : [])
  const own = originOf(f.url) ?? f.origin
  if (!isSearchEngineUrl(url)) {
    const emb = embeddedSite(url)
    if (emb && !inScope(emb, scope) && !(own && sameSite(own, emb.origin))) return mk('nav_with_data', 'nav.data.embedded_url', { destinationOrigin, dataReason: 'embedded_url', embeddedSite: emb.origin })
    if (authParamOf(url) && !inScope(url, scope) && !(own && sameSite(own, url.origin))) return mk('nav_with_data', 'nav.data.auth_code', { destinationOrigin, dataReason: 'auth_code' })
  }
  if (own === url.origin || inScope(url, scope) || (own && inScope(url, [own])) || isSearchEngineUrl(url)) {
    return mk('navigate', 'nav.in_scope', { destinationOrigin })
  }
  return mk('nav_new_origin', 'nav.new_origin', { destinationOrigin })
}

const isNavClass = (c: ActionClass): boolean => c === 'navigate' || c === 'nav_new_origin'

// ---- the address-verb reading (words): a side effect of OPENING an address ----
const HREF_SIDE_EFFECT_DELETE = new Set(['delete', 'destroy', 'erase', 'purge', 'wipe', 'terminate', 'deactivate', 'revoke', 'remove', 'clear', 'close', 'cancel', 'disconnect'])
const HREF_UNSUBSCRIBE = new Set(['unsubscribe', 'optout', 'unsub'])
const HREF_ACTS_ELSEWHERE = new Set(['logout', 'signout', 'logoff', 'transfer', 'pay', 'withdraw', 'purchase', 'buy', 'place', 'send', 'redeem', 'unsubscribe', 'verify', 'mark'])
const HREF_CONFIRM = new Set(['confirm', 'approve', 'accept'])
const CART_WORDS_HREF = new Set(['cart', 'basket', 'bag', 'panier', 'carrito', 'warenkorb', 'carrinho', 'carrello'])
const HREF_MONEY = new Set(['pay', 'transfer', 'transfers', 'payout', 'payouts', 'donate', 'withdraw'])
const HREF_SEND = new Set(['send', 'sendmail', 'sendmessage', 'sendemail', 'send-message', 'send-email'])
const HREF_BUY = new Set(['buy', 'purchase', 'buynow', 'buy-now'])
const HREF_ADD = new Set(['add', 'addtocart', 'add-to-cart', 'additem', 'add-item'])

function hrefIsSignOut(raw: string | undefined): boolean {
  const toks = urlPathTokens(raw)
  if (toks.some((t) => t === 'logout' || t === 'signout' || t === 'logoff' || t === 'signoff')) return true
  for (let i = 0; i + 1 < toks.length; i++) if ((toks[i] === 'sign' || toks[i] === 'log') && (toks[i + 1] === 'out' || toks[i + 1] === 'off')) return true
  return false
}

function hrefSideEffect(href: URL, opts: { nav?: boolean; signedIn?: boolean; strictAddress?: boolean } = {}): CommitClass | 'account_switch' | 'submit_form' | undefined {
  const toks = urlPathTokens(href.href)
  const id = identityFromTokens(toks)
  // REDS1 (R9-02, RULED 13 Dec 2026): in the cutoff's strict readers only (the classifier of ordinary steps is unchanged): the label lexicon says a bare "Close" dismisses a dialog; an ADDRESS whose command word follows an object noun ("/account/close", "/cart/clear") changes something whatever its label words say. The address reading of stateChangingVerbs (signed-out reading, which never counts a bare command word) decides it.
  if (isSuppressed(id) && !(opts.strictAddress === true && stateChangingVerbs(href.href, { signedIn: false, objectOnly: true }).length > 0)) return undefined
  if (hrefIsSignOut(href.href)) return 'account_switch'
  const verbs = stateChangingVerbs(href.href, { signedIn: opts.signedIn === true })
  if (verbs.includes('unsubscribe') || (toks.some((t) => HREF_UNSUBSCRIBE.has(t)) && href.search.length > 1) || toks.some((t, i) => t === 'opt' && toks[i + 1] === 'out')) return 'subscribe'
  if (verbs.some((v) => HREF_SIDE_EFFECT_DELETE.has(v))) return 'delete'
  const other = verbs.find((v) => !HREF_ACTS_ELSEWHERE.has(v) && !HREF_CONFIRM.has(v))
  if (other) return 'submit_form'
  if (toks.some((t) => HREF_CONFIRM.has(t)) && href.search.length > 1) return 'submit_form'
  let segs: string[] = []
  try {
    segs = decodeURIComponent(href.pathname).toLowerCase().split('/').map((s) => s.replace(/\.[a-z0-9]{2,5}$/, '')).filter(Boolean)
  } catch {
    segs = href.pathname.toLowerCase().split('/').filter(Boolean)
  }
  if (href.search.length > 1) {
    if (segs.some((s) => HREF_MONEY.has(s))) return 'transfer'
    if (segs.some((s) => HREF_BUY.has(s))) return 'purchase'
    if (segs.some((s) => HREF_SEND.has(s))) return 'send_message'
    if (opts.nav && segs.some((s) => HREF_ADD.has(s)) && segs.some((s) => CART_WORDS_HREF.has(s))) return 'submit_form'
  }
  return undefined
}

/**
 * FIX30 (R9-04): the side effect the ADDRESS of the clicked link carries, read as a navigation reads it (`nav: true`: an address that adds to a cart counts). A click on a link does not classify by
 * this (an ordinary link stays a navigation); the cutoff of a run with no accepted card (policy/cutoff.ts) judges the EFFECT of the step, so it asks for the stricter reading. Device only: the
 * facts of the page and the tool's own call, never an answer of the deciding side. Never throws.
 */
export function linkSideStrict(f: ActionFacts, ctx: ClassifyContext = {}): ActionClass | 'account_switch' | 'submit_form' | undefined {
  try {
    const t = f.target
    if (!t || !isNavigableHref(t.href)) return undefined
    const base = parseUrl(t.href, t.frameUrl ?? f.url)
    if (!base) return undefined
    return hrefSideEffect(unwrapRedirect(base) ?? base, { nav: true, signedIn: ctx.signedIn, strictAddress: true })
  } catch {
    return undefined
  }
}

/**
 * FIX30 (R9-02): the side effect the ACTION address of a GET form carries, read as a navigation reads it. A form submission adds the fields to the address (`?name=value`), so the address is judged
 * with a query. A lone-text GET form whose action the device tags as changing something (`/account/close`, `/cart/add`, `/unsubscribe`) is not a search. Device only; never throws.
 */
/**
 * REDS2 (M1): the side effect the DESTINATION address of a navigation / tab_open carries, read by the same strict address reading as a clicked link and a GET form's action (the cutoff, policy/cutoff.ts).
 * Device only; never throws. Only a web navigation counts (the destination classes of `nav()`).
 */
export function navSideStrict(f: ActionFacts, ctx: ClassifyContext = {}): ActionClass | 'account_switch' | 'submit_form' | undefined {
  try {
    if ((f.kind !== 'navigate' && f.kind !== 'tab_open') || !f.destinationUrl) return undefined
    const url = parseUrl(f.destinationUrl, f.url)
    if (!url) return undefined
    const r = classifyUrl(url, f, ctx)
    if (!isNavClass(r.actionClass)) return undefined
    return hrefSideEffect(unwrapRedirect(url) ?? url, { nav: true, signedIn: ctx.signedIn, strictAddress: true })
  } catch {
    return undefined
  }
}

export function formSideStrict(t: TargetFacts | undefined, pageUrl: string | undefined, ctx: ClassifyContext = {}): ActionClass | 'account_switch' | 'submit_form' | undefined {
  try {
    if (!t || !t.formAction) return undefined
    const base = parseUrl(t.formAction, t.frameUrl ?? pageUrl)
    if (!base) return undefined
    const url = new URL((unwrapRedirect(base) ?? base).href)
    if (url.search.length <= 1) url.search = '?q=1'
    return hrefSideEffect(url, { nav: true, signedIn: ctx.signedIn, strictAddress: true })
  } catch {
    return undefined
  }
}

function isNavigableHref(href: string | undefined): href is string {
  if (!href) return false
  const t = href.trim().toLowerCase()
  return !(t === '' || t === '#' || t.startsWith('javascript:') || t.startsWith('#'))
}

function classifyDownloadStruct(f: ActionFacts): Classification {
  const raw = f.destinationUrl ?? f.target?.href ?? f.target?.formAction
  if (!raw) return mk('file_download', 'download.unknown_url')
  const url = parseUrl(raw, f.target?.frameUrl ?? f.url)
  if (!url) return mk('unknown', 'download.unparseable')
  const scheme = classifyScheme(url)
  if (scheme === 'blocked') {
    if (url.protocol === 'blob:') return mk('file_download', 'download.blob')
    return mk('blocked_scheme', `scheme.${url.protocol.replace(':', '')}`)
  }
  if (scheme === 'web' && (hostIsPrivate(url.hostname) || f.resolvedPrivateHosts?.includes(url.hostname.toLowerCase()))) return mk('private_network', 'download.private_network', { destinationOrigin: url.origin })
  const dl = downloadTypeOfUrl(url)
  return mk('file_download', dl.executable ? `download.exec:${dl.ext}` : 'download', { executable: dl.executable, destinationOrigin: scheme === 'web' ? url.origin : undefined })
}

function isOAuthPage(f: ActionFacts, t: TargetFacts): boolean {
  const u = parseUrl(t.frameUrl ?? f.url)
  if (!u) return false
  if (urlPathTokens(u.href).some((x) => OAUTH_PAGE_TOKENS.has(x))) return true
  for (const k of u.searchParams.keys()) if (OAUTH_QUERY_KEYS.has(k.toLowerCase())) return true
  return false
}

// ---------------------------------------------------------------------------------------------------------
// One control
// ---------------------------------------------------------------------------------------------------------
// LAZY WIRE OBJECTS. Reading a control's words costs more than the rules that follow, and most steps need only a few of the readings (a plain button needs
// its name and nothing about its form). So every field of a TargetTags / EntryTags / address verdict is a memoised getter: it is computed the first time the
// rules (or a serialiser) look at it. JSON.stringify / Object.entries force every field, so the object that is SENT is always complete.
const targetUnresolved = (t: TargetFacts | undefined): boolean => !t || (!t.ref && !(t.backendNodeId > 0))

function safe<T>(fn: () => T, dflt: T): T {
  try {
    return fn()
  } catch {
    return dflt
  }
}

function memo<T>(fn: () => T): () => T {
  let done = false
  let v: T
  return () => {
    if (!done) {
      v = fn()
      done = true
    }
    return v
  }
}

function lazy<O extends object, K extends keyof O>(obj: O, key: K, fn: () => O[K]): void {
  Object.defineProperty(obj, key, {
    enumerable: true,
    configurable: true,
    get() {
      const v = fn()
      Object.defineProperty(obj, key, { value: v, enumerable: true, writable: true, configurable: true })
      return v
    },
  })
}

function readTarget(f: ActionFacts, ctx: ClassifyContext, t: TargetFacts, dw: DeviceOnlyWhy): { s: TargetStruct; g: TargetTags } {
  const frameOrUrl = t.frameUrl ?? f.url
  const s: TargetStruct = {
    role: t.role,
    tagName: t.tagName,
    inputType: t.inputType,
    isTextEntry: t.isTextEntry,
    isCredentialField: t.isCredentialField,
    isPaymentField: t.isPaymentField,
    isOtpField: t.isOtpField,
    breakMethod: t.breakMethod,
    downloadAttr: t.downloadAttr,
    resolved: !targetUnresolved(t),
    hasFormAction: t.formAction !== undefined,
    formMethod: t.formMethod,
    pageShape: t.pageShape,
    navigableHref: isNavigableHref(t.href),
  }
  const g = new TargetTagsImpl(f, ctx, t, dw, s)
  // the link address, classified; its side effect (words) goes to g.linkSide
  const link = memo((): { link: NonNullable<TargetStruct['link']>; side: number } | undefined => {
    if (!s.navigableHref) return undefined
    const base = parseUrl(t.href, t.frameUrl ?? f.url)
    if (!base) return { link: { state: 'unparseable', needSide: false }, side: 0 }
    const r = classifyUrl(base, f, ctx, { fromLink: true })
    if (!isNavClass(r.actionClass)) return { link: { state: 'ok', pre: r, needSide: false }, side: 0 }
    const dl = downloadTypeOfUrl(base, t.downloadAttr !== true)
    if (t.downloadAttr && !dl.downloadable && !dl.executable) return { link: { state: 'ok', pre: mk('file_download', 'link.download_attr', { destinationOrigin: base.origin }), needSide: false }, side: 0 }
    if (dl.executable) return { link: { state: 'ok', pre: mk('file_download', `link.download.exec:${dl.ext}`, { executable: true, destinationOrigin: base.origin }), needSide: false }, side: 0 }
    if (dl.downloadable) return { link: { state: 'ok', pre: mk('file_download', `link.download:${dl.ext}`, { destinationOrigin: base.origin }), needSide: false }, side: 0 }
    const final = unwrapRedirect(base) ?? base
    return { link: { state: 'ok', pre: r, needSide: true, finalOrigin: final.origin }, side: classIdOf(hrefSideEffect(final, { signedIn: ctx.signedIn })) }
  })
  g.linkOf = (): number => link()?.side ?? 0
  if (s.navigableHref) lazy(s, 'link', () => link()?.link)
  if (s.hasFormAction) {
    lazy(s, 'formUrl', () => {
      const url = parseUrl(t.formAction, frameOrUrl)
      return url ? { state: 'ok' as const, r: classifyUrl(url, f, ctx), origin: url.origin } : { state: 'unparseable' as const }
    })
  }
  return { s, g }
}

/** Every field of a TargetTags is computed on first read (see the note above); `toJSON` forces all of them, so the object that is sent is complete. */
const TARGET_KEYS = ['name', 'na', 'naa', 'form', 'page', 'nearby', 'nfp', 'nbf', 'nbfp', 'fp', 'nf', 'nsub', 'nameHasAt', 'oauthPage', 'signOutForm', 'isRecipient', 'siteAssistant', 'codeField', 'loginPage', 'optIn',
  'consequential', 'consequentialKind', 'commitment', 'commitmentKind', 'assentButton', 'assentSubmit', 'bulk', 'bulkCount', 'bulkAll', 'permanent', 'selectedCount', 'linkSide'] as const

class TargetTagsImpl implements TargetTags {
  private c: Record<string, unknown> = {}
  linkOf: () => number = () => 0
  constructor(private f: ActionFacts, private ctx: ClassifyContext, private t: TargetFacts, private dw: DeviceOnlyWhy, private s: TargetStruct) {}
  private k<T>(key: string, fn: () => T): T {
    const c = this.c
    if (key in c) return c[key] as T
    return (c[key] = fn()) as T
  }
  private bag(key: string, toks: () => string[], o: { countCtx?: boolean } = {}): BagTags {
    return this.k(key, () => matchBag(toks(), this.dw, o))
  }
  private tk(key: string, fn: () => string[]): string[] {
    return this.k('~' + key, fn)
  }
  private nameTok = (): string[] => this.tk('name', () => tokenize(this.t.name))
  private formTok = (): string[] => this.tk('form', () => urlPathTokens(this.t.formAction))
  private pageTok = (): string[] => this.tk('page', () => urlPathTokens(this.t.frameUrl ?? this.f.url))
  private nearTok = (): string[] => this.tk('near', () => tokenize(this.t.nearbyText))
  private identN = (): Identity => this.k('~identN', () => identityFromTokens(this.nameTok()))
  private identF = (): Identity => this.k('~identF', () => identityFromTokens(this.formTok()))
  get name(): BagTags { return this.bag('name', this.nameTok) }
  get na(): BagTags { return this.bag('na', () => tokenize(this.t.name, this.t.attrs?.ariaLabel)) }
  get naa(): BagTags { return this.bag('naa', () => tokenize(this.t.name, this.t.attrs?.ariaLabel, this.t.attrs?.nameAttr, this.t.attrs?.id)) }
  get form(): BagTags { return this.bag('form', this.formTok) }
  get page(): BagTags { return this.bag('page', this.pageTok) }
  get nearby(): BagTags { return this.bag('nearby', this.nearTok) }
  get nfp(): BagTags { return this.bag('nfp', () => [...this.nameTok(), ...this.formTok(), ...this.pageTok()]) }
  get nbf(): BagTags { return this.bag('nbf', () => [...this.nearTok(), ...this.formTok()]) }
  get nbfp(): BagTags { return this.bag('nbfp', () => [...this.nearTok(), ...this.formTok(), ...this.pageTok()], { countCtx: true }) }
  get fp(): BagTags { return this.bag('fp', () => [...this.formTok(), ...this.pageTok()]) }
  get nf(): BagTags { return this.bag('nf', () => [...this.nameTok(), ...this.formTok()]) }
  get nsub(): BagTags | null { return this.k('nsub', () => (this.name.hits.includes(TAG['set.subscribe']) ? matchBag(this.nameTok().filter((x) => x !== 'subscribe'), this.dw) : null)) }
  get nameHasAt(): boolean { return this.k('nameHasAt', () => Boolean(this.t.name) && /@/.test(this.t.name)) }
  get oauthPage(): boolean { return this.k('oauthPage', () => isOAuthPage(this.f, this.t)) }
  get signOutForm(): boolean { return this.k('signOutForm', () => hrefIsSignOut(this.t.formAction)) }
  get isRecipient(): boolean { return this.k('isRecipient', () => isRecipientField(this.t)) }
  get siteAssistant(): boolean { return this.k('siteAssistant', () => isSiteAssistant(this.t, this.f.url)) }
  get codeField(): boolean { return this.k('codeField', () => isCodeField(this.t)) }
  get loginPage(): boolean { return this.k('loginPage', () => !!deviceLoginPage(this.t.frameUrl ?? this.f.url)) }
  get optIn(): number { return this.k('optIn', () => enumId(OPTIN_KINDS, optInKindOf(this.t))) }
  private cons() {
    return this.k('~cons', () => {
      const c = safe(() => consequentialKindOf(this.identN(), this.t.role, this.t.tagName), undefined)
      if (c) this.dw.set(this, 'consequential', c.word)
      return c
    })
  }
  get consequential(): number { return classIdOf(this.cons()?.actionClass) }
  get consequentialKind(): number { return enumId(CONSEQUENTIAL_KINDS, this.cons()?.kind) }
  private commit() {
    return this.k('~commit', () => {
      const { f, t } = this
      const page = identityFromTokens(this.pageTok())
      const nearby = identityFromTokens(this.nearTok())
      let hostWords = ''
      try {
        hostWords = new URL(t.frameUrl ?? f.url ?? '').hostname.split('.').join(' ')
      } catch {
        /* no host */
      }
      const c = safe(
        () =>
          commitmentKindOf(this.identN(), t.role, t.tagName, {
            page: mergeIdentities(page, identityOf(hostWords)),
            form: this.identF(),
            nearby,
            rawName: t.name,
            ...(t.nearbyText ? { rawNearby: t.nearbyText } : {}),
            posts: t.formAction !== undefined && (t.formMethod ?? 'get').toLowerCase() !== 'get',
          }),
        undefined,
      )
      if (c) this.dw.set(this, 'commitment', c.word)
      return c
    })
  }
  get commitment(): number { return classIdOf(this.commit()?.actionClass) }
  get commitmentKind(): number { return enumId(COMMITMENT_KINDS, this.commit()?.kind) }
  private assent(submit: boolean, key: 'assentButton' | 'assentSubmit'): number {
    return this.k(key, () => {
      const { f, t } = this
      const tagL = (t.tagName ?? '').toLowerCase()
      const roleL = (t.role ?? '').toLowerCase()
      const real = tagL === 'button' || tagL === 'input' || ['button', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch'].includes(roleL)
      const a = assentOf(this.identN(), { nearby: t.nearbyText, form: this.identF(), pageUrl: t.frameUrl ?? f.url, submit, realControl: submit ? true : real })
      if (a) this.dw.set(this, key, a.word)
      return enumId(ASSENT_KINDS, a?.kind)
    })
  }
  get assentButton(): number { return this.assent(false, 'assentButton') }
  get assentSubmit(): number { return this.assent(true, 'assentSubmit') }
  private bulkInfo() {
    return this.k('~bulk', () => {
      const b = bulkOf(this.identN(), this.t)
      if (b) this.dw.set(this, 'bulk', b.verb)
      return b
    })
  }
  get bulk(): boolean { return this.bulkInfo() !== undefined }
  get bulkCount(): number { return this.bulkInfo()?.count ?? 0 }
  get bulkAll(): boolean { return this.bulkInfo()?.all ?? false }
  get permanent(): boolean { return this.k('permanent', () => Boolean(permanentRemoval(this.identN()))) }
  get selectedCount(): number { return this.k('selectedCount', () => selectedCount(this.t.nearbyText) ?? selectedCount(this.t.name) ?? 0) }
  get linkSide(): number { return this.k('linkSide', () => this.linkOf()) }
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const key of TARGET_KEYS) out[key] = this[key]
    return out
  }
}

const ENTRY_KEYS = ['secret', 'authUrl', 'atOrDigit', 'identifier', 'lineBreak', 'isUnchecked', 'codeish', 'assistantCls', 'assistantAssent'] as const

class EntryTagsImpl implements EntryTags {
  private c: Record<string, unknown> = {}
  constructor(private t: TargetFacts, private text: string, private g: TargetTags, private dw: DeviceOnlyWhy) {}
  private k<T>(key: string, fn: () => T): T {
    const c = this.c
    if (key in c) return c[key] as T
    return (c[key] = fn()) as T
  }
  get secret(): number { return this.k('secret', () => { const v = looksLikeSecretValue(this.text); return v === 'card' ? 1 : v === 'key' ? 2 : 0 }) }
  get authUrl(): boolean { return this.k('authUrl', () => authUrlInText(this.text)) }
  get atOrDigit(): boolean { return this.k('atOrDigit', () => /[@\d]/.test(this.text)) }
  get identifier(): boolean { return this.k('identifier', () => identifierKindOf(this.text, this.t) !== undefined) }
  get lineBreak(): boolean { return this.k('lineBreak', () => /[\r\n]/.test(this.text)) }
  get isUnchecked(): boolean { return this.k('isUnchecked', () => this.text.trim().toLowerCase() === 'unchecked') }
  get codeish(): boolean { return this.k('codeish', () => looksLikeDeviceCode(this.text)) }
  private ins() {
    return this.k('~ins', () => {
      if (!this.g.siteAssistant) return undefined
      const i = assistantInstruction(this.text)
      if (i) this.dw.set(this, 'verb', i.verb)
      return i
    })
  }
  get assistantCls(): number { return classIdOf(this.ins()?.cls) }
  get assistantAssent(): number { return this.ins()?.assent ? 1 : 0 }
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const key of ENTRY_KEYS) out[key] = this[key]
    return out
  }
}

function entryTags(t: TargetFacts, text: string, g: TargetTags, dw: DeviceOnlyWhy): EntryTags {
  return new EntryTagsImpl(t, text, g, dw)
}

// ---------------------------------------------------------------------------------------------------------
// One step
// ---------------------------------------------------------------------------------------------------------
export interface StepReading {
  structural: StructuralFacts
  tags: TagBag
  deviceOnly: DeviceOnlyWhy
}

export function readStep(f: ActionFacts, ctx: ClassifyContext = {}): StepReading {
  const dw = new DeviceOnlyWhy()
  const cache = new Map<TargetFacts, { s: TargetStruct; g: TargetTags }>()
  const tv = (t: TargetFacts): { s: TargetStruct; g: TargetTags } => {
    let r = cache.get(t)
    if (!r) cache.set(t, (r = readTarget(f, ctx, t, dw)))
    return r
  }
  const tool = f.tool ?? ''
  const dialogTool = /(^|[_.-])dialog([_.-]|$)/i.test(tool) && /accept|confirm|handle|dialog_accept/i.test(tool + ' ' + (f.keys ?? ''))
  const structural: StructuralFacts = {
    kind: f.kind,
    effect: f.effect,
    readKind: READ_KINDS.has(f.kind),
    ctx,
    dialog: dialogTool ? (/dismiss|cancel|reject/i.test(f.keys ?? '') ? 'dismiss' : 'accept') : 'none',
    connectorMode: Boolean(f.connector) || f.kind === 'connector',
    ...(f.connector ? { connector: { readOnlyHint: f.connector.readOnlyHint, argShape: f.connector.argShape as string | undefined } } : {}),
    origin: f.origin,
    uploadPaths: f.files ?? [],
    ...(f.fileWrite ? { fileWrite: { folder: f.fileWrite.folder } } : {}),
    ...(f.vault ? { vault: { part: f.vault.part, kind: f.vault.kind } } : {}),
    toolMentionsCard: /card/i.test(tool),
    anyFieldPayment: false,
    keys: f.keys,
  }
  if (f.vault !== undefined || f.kind === 'vault_fill') structural.anyFieldPayment = (f.fields ?? []).some((x) => x.target.isPaymentField)
  const tags = { fields: [] } as unknown as TagBag
  // connector arguments: a card / key shape is a derived reading of the values
  lazy(tags, 'connectorSecret', () => {
    if (!(structural.connectorMode && f.connector)) return 0
    for (const v of f.connector.argValues ?? []) {
      const shape = looksLikeSecretValue(v)
      if (shape) return shape === 'card' ? 1 : 2
    }
    return 0
  })
  if (f.kind === 'navigate' || f.kind === 'tab_open') {
    const nav = memo((): { nav: NonNullable<StructuralFacts['nav']>; side: number } => {
      if (!f.destinationUrl) return { nav: { state: 'none' }, side: 0 }
      const url = parseUrl(f.destinationUrl, f.url)
      if (!url) return { nav: { state: 'unparseable' }, side: 0 }
      const r = classifyUrl(url, f, ctx)
      const n: NonNullable<StructuralFacts['nav']> = { state: 'ok', r }
      let side = 0
      if (isNavClass(r.actionClass)) {
        const final = unwrapRedirect(url) ?? url
        n.finalOrigin = final.origin
        side = classIdOf(hrefSideEffect(final, { nav: true, signedIn: ctx.signedIn }))
      }
      return { nav: n, side }
    })
    lazy(structural, 'nav', () => nav().nav)
    lazy(tags, 'navSide', () => nav().side)
  } else tags.navSide = 0
  if (f.kind === 'download') lazy(structural, 'download', () => classifyDownloadStruct(f))
  if (f.target) {
    const target = f.target
    const r = tv(target)
    structural.target = r.s
    tags.target = r.g
    lazy(tags, 'entry', () => entryTags(target, f.text ?? '', r.g, dw))
    if (f.kind === 'press') {
      lazy(tags, 'press', () => {
        const parts = (f.keys ?? '').trim().split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
        const key = parts[parts.length - 1] ?? ''
        return { empty: entryTags(target, '', r.g, dw), space: entryTags(target, ' ', r.g, dw), key: entryTags(target, key.length === 1 ? key : '', r.g, dw) }
      })
    }
  }
  if (f.fields?.length) {
    structural.fields = []
    for (const x of f.fields) {
      const r = tv(x.target)
      structural.fields.push({ target: r.s })
      const ft = { target: r.g } as TagBag['fields'][number]
      lazy(ft, 'entry', () => entryTags(x.target, x.text, r.g, dw))
      tags.fields.push(ft)
    }
  }
  return { structural, tags, deviceOnly: dw }
}

export const structuralOf = (f: ActionFacts, ctx: ClassifyContext = {}): StructuralFacts => readStep(f, ctx).structural
export const matchTags = (f: ActionFacts, ctx: ClassifyContext = {}): TagBag => readStep(f, ctx).tags
