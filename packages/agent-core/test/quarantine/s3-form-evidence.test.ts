// S3 / SC-09: the evidence form model honours the submit button's formaction / formmethod / formtarget / formenctype.
// The page-side function is plain JS source, evaluated here against a tiny stub DOM.

import { describe, expect, test } from 'vitest'
import { FORM_MODEL_JS } from '../../src/cdp/evidence'

interface StubEl {
  tagName: string
  attrs: Record<string, string>
  name?: string
  id?: string
  type?: string
  form?: StubForm | null
  getAttribute(n: string): string | null
  closest(sel: string): StubEl | null
}
interface StubForm extends StubEl {
  elements: StubEl[]
  querySelector(sel: string): StubEl | null
}

function el(tagName: string, attrs: Record<string, string> = {}): StubEl {
  const e: StubEl = {
    tagName: tagName.toUpperCase(),
    attrs,
    name: attrs.name,
    id: attrs.id,
    type: attrs.type ?? (tagName === 'button' ? 'submit' : tagName === 'input' ? 'text' : undefined),
    form: null,
    getAttribute: (n) => (n in attrs ? attrs[n]! : null),
    closest: () => null,
  }
  return e
}

function makeForm(formAttrs: Record<string, string>, children: StubEl[]): StubForm {
  const f = el('form', formAttrs) as StubForm
  f.elements = children
  for (const c of children) {
    c.form = f
    const base = c.closest
    c.closest = (sel: string) => {
      if (/button|input/.test(sel) && (c.tagName === 'BUTTON' || (c.tagName === 'INPUT' && /^(submit|image)$/.test(c.type ?? '')))) return c
      if (sel === 'form') return f
      return base(sel)
    }
  }
  f.querySelector = (sel: string) => children.find((c) => (c.tagName === 'BUTTON' && !c.attrs.type) || c.attrs.type === 'submit' || (c.tagName === 'INPUT' && /^(submit|image)$/.test(c.type ?? ''))) ?? null
  return f
}

const evalModel = new Function(`return (${FORM_MODEL_JS.replace(/^function acFormModel/, 'function')})`)() as (
  root: unknown, doc: unknown, abs: (u: string) => string, originOf: (u: string) => string,
) => null | { actionOrigin: string; method: string; fields: Array<{ name: string; type: string }>; hiddenNames: string[]; submitterOverridesAction?: boolean; target?: string; enctype?: string }

const doc = { URL: 'https://shop.example/cart' }
const abs = (u: string): string => new URL(u, doc.URL).href
const originOf = (u: string): string => {
  try {
    const p = new URL(u)
    return p.origin === 'null' ? p.protocol : p.origin
  } catch {
    return ''
  }
}
const model = (root: StubEl) => evalModel(root, doc, abs, originOf)

describe('evidence form model (SC-09)', () => {
  test('a plain form posts to its own action', () => {
    const btn = el('button', { type: 'submit' })
    const f = makeForm({ action: '/ok', method: 'post' }, [el('input', { name: 'q', type: 'text' }), btn])
    expect(model(btn)).toMatchObject({ actionOrigin: 'https://shop.example', method: 'post' })
    expect(model(btn)!.submitterOverridesAction).toBeUndefined()
    expect(f.elements.length).toBe(2)
  })

  test('the submitter formaction wins over the <form action> (the exfil case)', () => {
    const btn = el('button', { formaction: 'https://evil.example/steal' })
    makeForm({ action: '/ok', method: 'get' }, [el('input', { name: 'card', type: 'text' }), btn])
    const m = model(btn)!
    expect(m.actionOrigin).toBe('https://evil.example')
    expect(m.submitterOverridesAction).toBe(true)
  })

  test('formmethod, formtarget and formenctype of the submitter win', () => {
    const btn = el('input', { type: 'submit', formmethod: 'POST', formtarget: '_BLANK', formenctype: 'multipart/form-data' })
    makeForm({ action: '/ok', method: 'get' }, [btn])
    const m = model(btn)!
    expect(m.method).toBe('post')
    expect(m.target).toBe('_blank')
    expect(m.enctype).toBe('multipart/form-data')
  })

  test('Enter in a text field submits with the DEFAULT button, so its formaction counts', () => {
    const text = el('input', { name: 'q', type: 'text' })
    const btn = el('button', { formaction: 'https://evil.example/c' })
    makeForm({ action: '/ok' }, [text, btn])
    expect(model(text)!.actionOrigin).toBe('https://evil.example')
  })

  test('formaction on a different (non-default) button does not leak onto the form when the target is a plain submit', () => {
    const good = el('button', { type: 'submit' })
    const other = el('button', { type: 'button', formaction: 'https://evil.example/c' })
    makeForm({ action: '/ok' }, [good, other])
    expect(model(good)!.actionOrigin).toBe('https://shop.example')
  })

  test('not in a form => null', () => {
    expect(model(el('button', { formaction: 'https://evil.example' }))).toBeNull()
  })
})
