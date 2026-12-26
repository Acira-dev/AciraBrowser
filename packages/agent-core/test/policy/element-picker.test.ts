// SPDX-License-Identifier: AGPL-3.0-only
// The element picker's fixed extraction program (desktop/agent/target-*.cjs) run against a fake DOM,
// and the pure normalizer that turns a picker payload into an Element-rule matcher input.
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { matchElementRule, matcherFromPick } from '../../src/policy/element-rules'
import { clickOn } from './helpers'

const require = createRequire(import.meta.url)
const AGENT = '../../../../desktop/agent'
const { extractionScript } = require(`${AGENT}/target-extractor.cjs`) as { extractionScript(p: { x: number; y: number }): string }
const { normalizePick, createElementPicker } = require(`${AGENT}/element-picker.cjs`) as {
  normalizePick(p: unknown): Record<string, unknown> | null
  createElementPicker(deps: unknown): { pick: unknown; cancel: unknown; place: unknown; active: boolean }
}

interface FakeOpts {
  tag: string
  attrs?: Record<string, string>
  text?: string
  labels?: string[]
  form?: { method?: string; action?: string; controls?: number } | null
  linkHref?: string
  value?: string
}

function pickWith(o: FakeOpts): Record<string, any> {
  const attrs = o.attrs ?? {}
  const doc: any = { baseURI: 'https://shop.example/cart', getElementById: (id: string) => (id === 'lbl' ? { innerText: 'Billing name' } : null) }
  const formEl = o.form
    ? {
        elements: Array.from({ length: o.form.controls ?? 2 }, (_, i) => ({ getAttribute: (n: string) => (n === 'name' ? `f${i}` : null), tagName: 'INPUT' })),
        getAttribute: (n: string) => (n === 'method' ? o.form!.method ?? null : n === 'action' ? o.form!.action ?? null : null),
      }
    : null
  const el: any = {
    tagName: o.tag.toUpperCase(),
    innerText: o.text ?? '',
    textContent: o.text ?? '',
    value: o.value,
    labels: o.labels ? o.labels.map((t) => ({ innerText: t })) : null,
    form: formEl,
    getAttribute: (n: string) => (n in attrs ? attrs[n] : null),
    hasAttribute: (n: string) => n in attrs,
    getRootNode: () => doc,
    getBoundingClientRect: () => ({ x: 10, y: 20, width: 80.4, height: 30.2 }),
    closest(sel: string) {
      if (sel.includes('contenteditable')) return null
      if (sel === 'form') return formEl
      if (sel.startsWith('a[href]')) return o.linkHref ? { getAttribute: () => o.linkHref } : null
      return el
    },
  }
  doc.elementFromPoint = () => el
  const ctx = vm.createContext({ document: doc, location: { href: 'https://shop.example/cart' }, URL, Error, Array, Object, Math, Number, JSON, Boolean, String })
  return vm.runInContext(extractionScript({ x: 12, y: 24 }), ctx) as Record<string, any>
}

describe('element picker: extraction program', () => {
  it('reads role, accessible name and link path from attributes, labels and visible text', () => {
    const btn = pickWith({ tag: 'button', attrs: { 'aria-label': 'Add to cart', type: 'button' }, text: 'ignored when aria-label exists' })
    expect(btn).toMatchObject({ tag: 'button', role_computed: 'button', accessible_name: 'Add to cart', href_path: null })

    const link = pickWith({ tag: 'a', attrs: { href: '/account/settings?tab=2' }, text: '  Account\n   settings  ', linkHref: '/account/settings?tab=2' })
    expect(link).toMatchObject({ role_computed: 'link', accessible_name: 'Account settings', href_path: '/account/settings' })

    const submit = pickWith({ tag: 'input', attrs: { type: 'submit', value: 'Pay now' }, form: { method: 'post', action: '/pay' } })
    expect(submit).toMatchObject({ role_computed: 'button', accessible_name: 'Pay now' })
    expect(submit.form).toMatchObject({ method: 'post', destination_origin: 'https://shop.example', destination_path: '/pay' })

    const labelled = pickWith({ tag: 'input', attrs: { type: 'text', 'aria-labelledby': 'lbl' } })
    expect(labelled).toMatchObject({ role_computed: 'textbox', accessible_name: 'Billing name' })

    const explicit = pickWith({ tag: 'div', attrs: { role: 'Button tab' }, text: 'Open menu' })
    expect(explicit).toMatchObject({ role_computed: 'button', accessible_name: 'Open menu' })
  })

  it('never reads an input value (passwords, text) and bounds hostile page strings', () => {
    const pw = pickWith({ tag: 'input', attrs: { type: 'password' }, labels: ['Password'], value: 'hunter2-secret' })
    expect(JSON.stringify(pw)).not.toContain('hunter2')
    expect(pw).toMatchObject({ role_computed: 'textbox', accessible_name: 'Password' })
    const long = pickWith({ tag: 'button', text: 'A'.repeat(400) + '\u202E\u200B' })
    expect(long.accessible_name.length).toBeLessThanOrEqual(120)
    expect(long.accessible_name).not.toMatch(/[\u202E\u200B]/)
  })

  it('a form with more than 64 controls is still pickable (summary omitted)', () => {
    const big = pickWith({ tag: 'button', attrs: { type: 'submit' }, text: 'Save', form: { method: 'post', action: '/s', controls: 70 } })
    expect(big.form).toBeNull()
    expect(big.accessible_name).toBe('Save')
  })
})

describe('element picker: normalizePick', () => {
  const payload = (target: Record<string, unknown>, origin = 'https://shop.example') => ({ source: { origin, profile_id: 'p1', tab_id: 't1' }, target })

  it('returns { origin, role, name, urlPath } for rules and round-trips through the matcher', () => {
    const pick = normalizePick(payload({ tag: 'a', role_computed: 'link', accessible_name: 'Account settings', href_path: '/account/settings', rect: { x: 1, y: 2, width: 3, height: 4 } }))!
    expect(pick).toMatchObject({ origin: 'https://shop.example', role: 'link', name: 'Account settings', urlPath: '/account/settings', profileId: 'p1', tabId: 't1' })
    const matcher = matcherFromPick(pick as never)
    expect(matcher).toEqual({ origin: 'https://shop.example', role: 'link', namePattern: 'Account settings', urlPattern: '/account/settings' })
    const f = { ...clickOn('Account settings', { role: 'link', href: 'https://shop.example/account/settings?x=1' }) }
    expect(matchElementRule(matcher, f)).toBe(true)
    expect(matchElementRule(matcher, clickOn('Account settings', { role: 'button' }))).toBe(false)
  })

  it('rejects unusable payloads and non-web origins; strips control characters', () => {
    expect(normalizePick(null)).toBeNull()
    expect(normalizePick(payload({ tag: 'a' }))).toBeNull()
    expect(normalizePick(payload({ role_computed: 'button', accessible_name: 'x' }, 'file:///c:/x'))).toBeNull()
    const p = normalizePick(payload({ role_computed: 'BUTTON', accessible_name: 'Delete\u202E\u0000 all' }))!
    expect(p.role).toBe('button')
    expect(p.name).toBe('Delete all')
  })

  it('exports a picker factory with the documented surface', () => {
    const p = createElementPicker({ WebContentsView: class {}, session: {}, getWindow: () => null })
    expect(typeof p.pick).toBe('function')
    expect(typeof p.cancel).toBe('function')
    expect(typeof p.place).toBe('function')
    expect(p.active).toBe(false)
  })
})
