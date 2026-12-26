// SPDX-License-Identifier: AGPL-3.0-only
// Element rules: "Always ask before this button", "Never let Acira click this". An ElementMatcher is matched against the
// TargetFacts resolved from CDP (never model text): origin (frame URL, falling back to the tab origin), ARIA role, a
// glob on the accessible name and an optional glob on the link URL. A matcher with a field the facts lack does not
// match (missing evidence never matches an Allow; a Block/Ask that cannot match simply does not fire, and the class
// default still applies).

import type { ActionFacts, ElementMatcher, TargetFacts } from '../contracts'
import { foldConfusables, normalizeText } from './tokens'
import { frameOriginOf, matchOriginPattern, originOf, parseUrl, registrableDomain } from './urls'

/** Linear-time glob: `*` matches any run, `?` one character. No regex, so a user pattern cannot cause backtracking. */
export function globMatch(pattern: string, text: string): boolean {
  if (pattern.length > 300) return false
  let p = 0
  let t = 0
  let star = -1
  let mark = 0
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p++
      t++
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++
      mark = t
    } else if (star >= 0) {
      p = star + 1
      t = ++mark
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++
  return p === pattern.length
}

function norm(s: string): string {
  return normalizeText(s).replace(/\s+/g, ' ').trim()
}
/** norm, with each word of look-alike Cyrillic / Greek / small-capital letters folded to Latin (policy/tokens.ts foldConfusables: only a word that becomes all ASCII) */
function foldedNorm(s: string): string {
  return norm(s).split(/(\s+)/).map((w) => foldConfusables(w)).join('')
}

/** Targets an action touches: the target, every fill field's target. */
export function targetsOf(facts: ActionFacts): TargetFacts[] {
  const out: TargetFacts[] = []
  if (facts.target) out.push(facts.target)
  for (const f of facts.fields ?? []) out.push(f.target)
  return out
}

export function targetOrigin(t: TargetFacts, facts: ActionFacts): string | undefined {
  return frameOriginOf(t.frameUrl, (t as { frameOrigin?: string }).frameOrigin) ?? facts.origin ?? originOf(facts.url) // agent review P7 / P8: a blob: frame is the site inside its address; the frame document's own origin wins
}

// ---- S2 (RU-2): fingerprint matching -----------------------------------------------------------------------------------------------
// A rule recognises an element by several signals: the accessible name (glob), the link path, and stable attributes (id, form-control
// name, test id, aria-label, form action). Each signal has a weight; a signal the facts do not carry is unknown (left out on both sides).
//   'full'    every signal matches (Allow rules need exactly this), or for Block / Ask: the role matches and either a strong id
//             (test id / id) matches or >= 60 % of the weight matches;
//   'partial' Block / Ask only: something still points at the element (a matching signal, or the same name modulo counts / digits /
//             punctuation: "Delete (3)" vs "Delete (4)") -> the evaluator ASKS (locked) instead of silently not firing;
//   'none'    nothing matches.
// Allow rules fail open to normal policy (only 'full' lowers anything); Block / Ask rules fail closed.

export type ElementMatchLevel = 'full' | 'partial' | 'none'

const WEIGHTS = { name: 3, url: 3, id: 3, nameAttr: 3, testId: 4, ariaLabel: 2, formAction: 2, hrefTarget: 3, fieldSet: 2 } as const

/**
 * W-GAPS-C (8.2 / N13): fingerprint of a form's field set: the sorted `type:name` of every control (never a value), hashed twice with FNV-1a (32 bit, two seeds) into 16 hex digits. The same
 * function runs in the page (cdp/target-facts.ts ELEMENT_INFO_FN) and in the element picker (desktop/agent/element-picker.cjs): keep the three in step (a test compares them). undefined = no form or too many controls.
 */
export function fieldSetFingerprint(fields: ReadonlyArray<{ name?: string; type?: string }> | undefined): string | undefined {
  if (!fields || fields.length === 0 || fields.length > 64) return undefined
  const text = fields
    .map((f) => `${String(f.type ?? '').toLowerCase().slice(0, 128)}:${String(f.name ?? '').slice(0, 128)}`)
    .sort()
    .join('\n')
  const fnv = (seed: number): string => {
    let x = seed >>> 0
    for (let i = 0; i < text.length; i++) {
      x ^= text.charCodeAt(i)
      x = Math.imul(x, 16777619) >>> 0
    }
    return x.toString(16).padStart(8, '0')
  }
  return fnv(2166136261) + fnv(0x9747b28c)
}

function destinationSite(raw: string | undefined, base: string | undefined): string | undefined {
  const u = parseUrl(raw, base)
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return undefined
  return registrableDomain(u.hostname)
}
const FULL_RATIO = 0.6

/** Letters only, lowercase: counts, prices, punctuation and spacing differences do not make a different control. */
function looseName(s: string): string {
  return normalizeText(s).toLowerCase().replace(/[^\p{L}]+/gu, '')
}

function fuzzyNameHit(pattern: string, name: string): boolean {
  const a = looseName(pattern.replace(/[*?]/g, ''))
  const b = looseName(name)
  if (a.length < 3 || b.length < 3) return false
  return a === b || (a.length >= 4 && b.includes(a)) || (b.length >= 4 && a.includes(b))
}

function originPath(u: string | undefined, base?: string): string | undefined {
  const p = parseUrl(u, base)
  return p ? `${p.origin}${p.pathname}`.toLowerCase() : undefined
}

function urlSignal(m: ElementMatcher, t: TargetFacts, facts: ActionFacts): boolean {
  const href = t.href ? parseUrl(t.href, t.frameUrl ?? facts.url) : null
  if (!href) return false
  const pat = (m.urlPattern ?? '').trim()
  // '/path' matches the link's path (query ignored unless the pattern has one); anything else matches the full URL
  const subject = pat.startsWith('/') ? (pat.includes('?') ? href.pathname + href.search : href.pathname) : href.href
  return globMatch(pat.toLowerCase(), subject.toLowerCase())
}

export function matchTargetLevel(m: ElementMatcher, t: TargetFacts, facts: ActionFacts, mode: 'lower' | 'restrict'): ElementMatchLevel {
  const origin = targetOrigin(t, facts)
  if (!origin || !matchOriginPattern(m.origin, origin, mode === 'lower')) return 'none'
  const roleOk = m.role === undefined || m.role === '' || norm(m.role) === norm(t.role ?? '')
  let total = 0
  let matched = 0
  let specified = 0
  let unknown = 0
  let strongId = false
  let fuzzy = false
  const signal = (weight: number, known: boolean, hit: boolean): void => {
    specified++
    if (!known) {
      unknown++
      return
    }
    total += weight
    if (hit) matched += weight
  }
  if (m.namePattern !== undefined && m.namePattern !== '') {
    // agent review round 2 (review review): a Block / Ask also reads a name written with look-alike letters ("Fоllow" with a Cyrillic о) as its Latin twin; an Allow never does (a look-alike is not what was allowed)
    const hit = globMatch(norm(m.namePattern), norm(t.name ?? '')) || (mode === 'restrict' && globMatch(foldedNorm(m.namePattern), foldedNorm(t.name ?? '')))
    signal(WEIGHTS.name, true, hit)
    if (!hit) fuzzy = fuzzyNameHit(m.namePattern, t.name ?? '')
  }
  if (m.urlPattern !== undefined && m.urlPattern !== '') signal(WEIGHTS.url, true, urlSignal(m, t, facts))
  const a = m.attrs
  if (a) {
    const ta = t.attrs
    const eq = (x: string | undefined, y: string | undefined): boolean => !!x && !!y && x.trim() === y.trim()
    if (a.id) {
      const hit = eq(a.id, ta?.id)
      signal(WEIGHTS.id, ta !== undefined, hit)
      if (hit) strongId = true
    }
    if (a.testId) {
      const hit = eq(a.testId, ta?.testId)
      signal(WEIGHTS.testId, ta !== undefined, hit)
      if (hit) strongId = true
    }
    if (a.nameAttr) signal(WEIGHTS.nameAttr, ta !== undefined, eq(a.nameAttr, ta?.nameAttr))
    if (a.ariaLabel) signal(WEIGHTS.ariaLabel, ta !== undefined, norm(a.ariaLabel) === norm(ta?.ariaLabel ?? ''))
    if (a.formAction) signal(WEIGHTS.formAction, true, originPath(t.formAction, t.frameUrl ?? facts.url) === a.formAction.toLowerCase())
    // W-GAPS-C (8.2 / N13): what the control did when the rule was made: the link's origin + path, the form's field set
    if (a.hrefTarget) signal(WEIGHTS.hrefTarget, true, t.href !== undefined && originPath(t.href, t.frameUrl ?? facts.url) === a.hrefTarget.toLowerCase())
    if (a.fieldSet) signal(WEIGHTS.fieldSet, t.fieldSet !== undefined, t.fieldSet === a.fieldSet)
  }
  // W-GAPS-C (8.2 / N13): an ALLOW is only as good as what it was made for. A rule saved without the control's destination (made by words, or before bindings existed) still matches only a control
  // whose form or link stays on the site of the page; a control that now sends the person (or the form) to ANOTHER site is not what was allowed. Block / Ask are unaffected.
  if (mode === 'lower' && !(a?.formAction || a?.hrefTarget)) {
    const pageSite = destinationSite(origin, undefined)
    const base = t.frameUrl ?? facts.url
    for (const dest of [t.formAction, t.href]) {
      if (!dest) continue
      const site = destinationSite(dest, base)
      if (site && pageSite && site !== pageSite) return 'none'
    }
  }
  // a matcher with only a role (legacy rules): every element of that role on the site, as before
  if (specified === 0) return roleOk ? 'full' : 'none'
  // Allow: every signal the rule names is present on the element and matches (an unknown signal never confirms an Allow)
  if (mode === 'lower') return roleOk && unknown === 0 && total > 0 && matched === total ? 'full' : 'none'
  if (total === 0) return roleOk ? 'partial' : 'none' // nothing comparable on this element: cannot tell -> ask
  if (roleOk && (strongId || matched / total >= FULL_RATIO)) return 'full'
  return matched > 0 || fuzzy ? 'partial' : 'none'
}

/** Back-compat boolean: full match of one target. `strictScheme` = the Allow ('lower') semantics. */
export function matchTarget(m: ElementMatcher, t: TargetFacts, facts: ActionFacts, strictScheme: boolean): boolean {
  return matchTargetLevel(m, t, facts, strictScheme ? 'lower' : 'restrict') === 'full'
}

/** The best level over every target of the action. */
export function elementMatch(m: ElementMatcher, facts: ActionFacts, mode: 'lower' | 'restrict'): ElementMatchLevel {
  let best: ElementMatchLevel = 'none'
  for (const t of targetsOf(facts)) {
    const l = matchTargetLevel(m, t, facts, mode)
    if (l === 'full') return 'full'
    if (l === 'partial') best = 'partial'
  }
  return best
}

/** True when any target of the action fully matches the matcher. */
export function matchElementRule(m: ElementMatcher, facts: ActionFacts, strictScheme = false): boolean {
  return elementMatch(m, facts, strictScheme ? 'lower' : 'restrict') === 'full'
}

/** What the element picker returns and the Rules UI stores. */
export interface PickedElement {
  origin: string
  role: string
  name: string
  urlPath?: string
  /** S2 (RU-2): stable attributes from the picker. */
  attrs?: ElementMatcher['attrs']
}

/** W-GAPS-C: an attribute that says WHICH element it is (id, name attribute, test id, aria-label); formAction / hrefTarget / fieldSet only say what it did when the rule was made. */
export function hasStableAttr(a: ElementMatcher['attrs'] | undefined): boolean {
  return Boolean(a && (['id', 'nameAttr', 'testId', 'ariaLabel'] as const).some((k) => typeof a[k] === 'string' && (a[k] as string).trim()))
}

/** S2 (RU-2): a pick with no name, no link and no stable attribute would match every element of its role: not saveable. */
export function pickIsIdentifiable(p: PickedElement): boolean {
  return Boolean(p.name?.trim() || p.urlPath || hasStableAttr(p.attrs))
}

/** Matcher for a picked element: exact role + exact (escaped) name; urlPath for links; stable attributes. */
export function matcherFromPick(p: PickedElement): ElementMatcher {
  const escape = (s: string) => s.replace(/[*?]/g, '?')
  const m: ElementMatcher = { origin: p.origin }
  if (p.role) m.role = p.role
  if (p.name) m.namePattern = escape(p.name.trim().slice(0, 120))
  if (p.urlPath) m.urlPattern = escape(p.urlPath.slice(0, 200))
  const attrs = cleanAttrs(p.attrs)
  if (attrs) m.attrs = attrs
  return m
}

/** Only the known keys, strings, clipped. */
export function cleanAttrs(a: ElementMatcher['attrs'] | undefined): ElementMatcher['attrs'] | undefined {
  if (!a || typeof a !== 'object') return undefined
  const out: NonNullable<ElementMatcher['attrs']> = {}
  for (const k of ['id', 'nameAttr', 'testId', 'ariaLabel', 'formAction', 'hrefTarget', 'fieldSet'] as const) {
    const v = (a as Record<string, unknown>)[k]
    if (typeof v === 'string' && v.trim()) out[k] = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
  }
  return Object.keys(out).length ? out : undefined
}
