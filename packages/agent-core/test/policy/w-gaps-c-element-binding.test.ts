// W-GAPS-C (8.2 / N13): an ALLOW element rule is bound, at save time, to what the control did (form action origin + path, link origin + path, the form's field set). A redesign that puts a
// different action behind the same label does not inherit it. Rules saved without a binding still never match a control that now leaves the site. Block / Ask keep failing closed.
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ELEMENT_INFO_FN } from '../../src/cdp/target-facts'
import { elementMatch, fieldSetFingerprint, matchElementRule, matcherFromPick } from '../../src/policy/element-rules'
import type { ElementMatcher } from '../../src/contracts'
import { clickOn, SHOP } from './helpers'

const require = createRequire(import.meta.url)
const AGENT = '../../../../desktop/agent'
const picker = require(`${AGENT}/element-picker.cjs`) as { normalizePick(p: unknown): { attrs?: Record<string, string>; identifiable: boolean } | null; fieldSetFingerprint(f: unknown): string | undefined }

const FIELDS = [
  { name: 'amount', type: 'text' },
  { name: 'to', type: 'text' },
  { name: 'csrf', type: 'hidden' },
]
const FP = fieldSetFingerprint(FIELDS) as string

const bound: ElementMatcher = { origin: SHOP, role: 'button', namePattern: 'Continue', attrs: { formAction: `${SHOP}/transfer/review`, fieldSet: FP } }
const same = () => clickOn('Continue', { role: 'button', formAction: `${SHOP}/transfer/review`, formMethod: 'post', fieldSet: FP })

describe('W-GAPS-C 8.2: the same fingerprint in the page, the picker and the core', () => {
  it('core == picker == the page function (fake element)', () => {
    expect(FP).toMatch(/^[0-9a-f]{16}$/)
    expect(picker.fieldSetFingerprint(FIELDS)).toBe(FP)
    // order never matters; a value never enters
    expect(fieldSetFingerprint([...FIELDS].reverse())).toBe(FP)
    const controls = FIELDS.map((f) => ({ getAttribute: (n: string) => (n === 'name' ? f.name : n === 'type' ? f.type : null), tagName: 'INPUT' }))
    const form = { elements: controls, getAttribute: (n: string) => (n === 'action' ? '/transfer/review' : n === 'method' ? 'post' : null) }
    const el: any = {
      tagName: 'BUTTON',
      ownerDocument: { baseURI: `${SHOP}/transfer`, URL: `${SHOP}/transfer`, location: { href: `${SHOP}/transfer` }, defaultView: null, getElementById: () => null },
      form,
      closest: () => null,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 1, top: 2, width: 3, height: 4 }),
      innerText: 'Continue',
      isContentEditable: false,
      labels: [],
    }
    const fn = vm.runInNewContext(`(${ELEMENT_INFO_FN})`, { URL, Math, String, Array }) as (this: unknown) => { fieldSet?: string; formAction?: string }
    const info = fn.call(el)
    expect(info.formAction).toBe(`${SHOP}/transfer/review`)
    expect(info.fieldSet).toBe(FP)
  })
  it('a different field set (a redesigned form) gives a different fingerprint; no controls / too many give none', () => {
    expect(fieldSetFingerprint([...FIELDS, { name: 'iban', type: 'text' }])).not.toBe(FP)
    expect(fieldSetFingerprint([])).toBeUndefined()
    expect(fieldSetFingerprint(Array.from({ length: 65 }, (_, i) => ({ name: `f${i}`, type: 'text' })))).toBeUndefined()
  })
})

describe('W-GAPS-C 8.2: a bound Allow matches only the control it was made for', () => {
  it('the same control matches', () => expect(matchElementRule(bound, same(), true)).toBe(true))
  it('the redesign: same label, the form now posts elsewhere on the site', () => {
    const f = clickOn('Continue', { role: 'button', formAction: `${SHOP}/transfer/confirm`, fieldSet: FP })
    expect(matchElementRule(bound, f, true)).toBe(false)
  })
  it('the redesign: same label and action, another field set', () => {
    const f = clickOn('Continue', { role: 'button', formAction: `${SHOP}/transfer/review`, fieldSet: fieldSetFingerprint([...FIELDS, { name: 'iban', type: 'text' }]) })
    expect(matchElementRule(bound, f, true)).toBe(false)
  })
  it('the field set is not known on the target: an unknown never confirms an Allow', () => {
    const f = clickOn('Continue', { role: 'button', formAction: `${SHOP}/transfer/review` })
    expect(matchElementRule(bound, f, true)).toBe(false)
  })
  it('a link bound to its destination: the same path on ANOTHER origin does not match', () => {
    const link: ElementMatcher = { origin: SHOP, role: 'link', namePattern: 'Statement', urlPattern: '/statement', attrs: { hrefTarget: `${SHOP}/statement` } }
    expect(matchElementRule(link, clickOn('Statement', { role: 'link', href: `${SHOP}/statement` }), true)).toBe(true)
    expect(matchElementRule(link, clickOn('Statement', { role: 'link', href: 'https://evil.example/statement' }), true)).toBe(false)
    expect(matchElementRule(link, clickOn('Statement', { role: 'link', href: `${SHOP}/other` }), true)).toBe(false)
  })
})

describe('W-GAPS-C 8.2: an Allow saved without a binding never matches a control that now leaves the site', () => {
  const legacy: ElementMatcher = { origin: SHOP, role: 'button', namePattern: 'Continue' }
  it('a plain control on the site still matches (as before)', () => {
    expect(matchElementRule(legacy, clickOn('Continue', { role: 'button' }), true)).toBe(true)
    expect(matchElementRule(legacy, clickOn('Continue', { role: 'button', formAction: `${SHOP}/cart` }), true)).toBe(true)
  })
  it('a form that now posts to another site, or a link to another site, does not match', () => {
    expect(matchElementRule(legacy, clickOn('Continue', { role: 'button', formAction: 'https://collect.evil.example/x' }), true)).toBe(false)
    expect(matchElementRule(legacy, clickOn('Continue', { role: 'link', href: 'https://evil.example/go' }), true)).toBe(false)
    const l2: ElementMatcher = { origin: SHOP, role: 'link', namePattern: 'Continue' }
    expect(matchElementRule(l2, clickOn('Continue', { role: 'link', href: 'https://evil.example/go' }), true)).toBe(false)
  })
  it('a sibling sub-domain of the same site is still the same site', () => {
    expect(matchElementRule(legacy, clickOn('Continue', { role: 'button', formAction: 'https://pay.shop.example/x' }), true)).toBe(true)
  })
})

describe('W-GAPS-C 8.2: Block and Ask keep failing closed after a redesign', () => {
  it('a bound Block whose form changed still fires (partial, the engine asks), it never goes quiet', () => {
    const f = clickOn('Continue', { role: 'button', formAction: `${SHOP}/transfer/confirm`, fieldSet: 'ffffffffffffffff' })
    expect(['full', 'partial']).toContain(elementMatch(bound, f, 'restrict'))
  })
  it('a Block whose label and binding are unrelated to this control does not fire', () => {
    const f = clickOn('Print receipt', { role: 'button', formAction: `${SHOP}/print`, fieldSet: 'ffffffffffffffff' })
    expect(elementMatch(bound, f, 'restrict')).toBe('none')
  })
})

describe('W-GAPS-C 8.2: the picker saves the binding', () => {
  const pick = {
    source: { origin: SHOP },
    target: {
      tag: 'button',
      role: '',
      role_computed: 'button',
      accessible_name: 'Continue',
      dom_id: null,
      name: null,
      test_id: null,
      aria_label: null,
      href_path: null,
      href_target: null,
      form: { method: 'post', destination_origin: SHOP, destination_path: '/Transfer/Review', has_query: false, fields: FIELDS },
    },
  }
  it('formAction (origin + path, lowercase) and fieldSet ride along; the rule from it matches the control and not its redesign', () => {
    const p = picker.normalizePick(pick)
    expect(p?.attrs?.formAction).toBe(`${SHOP}/transfer/review`)
    expect(p?.attrs?.fieldSet).toBe(FP)
    expect(p?.identifiable).toBe(true) // it has a name
    const m = matcherFromPick({ origin: SHOP, role: 'button', name: 'Continue', attrs: p?.attrs as never })
    expect(matchElementRule(m, same(), true)).toBe(true)
    expect(matchElementRule(m, clickOn('Continue', { role: 'button', formAction: `${SHOP}/transfer/confirm`, fieldSet: FP }), true)).toBe(false)
  })
  it('a nameless button in a form is NOT made identifiable by its binding', () => {
    const p = picker.normalizePick({ ...pick, target: { ...pick.target, accessible_name: '' } })
    expect(p?.identifiable).toBe(false)
  })
  it('a link pick carries where the link pointed', () => {
    const p = picker.normalizePick({ source: { origin: SHOP }, target: { tag: 'a', role_computed: 'link', accessible_name: 'Statement', href_path: '/statement', href_target: `${SHOP}/Statement`, form: null } })
    expect(p?.attrs?.hrefTarget).toBe(`${SHOP}/statement`)
  })
})
