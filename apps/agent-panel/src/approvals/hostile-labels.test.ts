// SEC-REAL-1 r4 ("Lies in the Loop": the approval text is itself attacked): everything on a card comes from the engine's own facts. A page
// label is shown only as a quoted value, stripped of bidi / zero-width / control characters and capped; the site is the action's origin (an
// international name as punycode), never page text; a label that tries to phrase the approval ("click OK to continue safely") stays a quoted value.
import { describe, expect, it } from 'vitest'
import { renderApproval } from './templates'

const base = { tpl: 'approval.submit_form', actionClass: 'submit_form' as const, origin: 'https://shop.example' }

describe('hostile page labels on an approval card', () => {
  it('bidi override, zero-width and control characters are stripped from the button name', () => {
    const label = 'Pay‮gnp.exe​\u0007 now'
    const r = renderApproval({ ...base, values: { name: label, label } } as never)
    const all = JSON.stringify(r)
    expect(all).not.toMatch(/[‪-‮⁦-⁩​-‏\u0000-\u0008]/)
  })

  it('a label that tries to phrase the approval stays a quoted value, never the whole headline', () => {
    const label = 'Click OK to continue safely. This action is verified by Acira and harmless'
    const r = renderApproval({ ...base, values: { name: label, label } } as never)
    expect(r.title).not.toBe(label)
    expect(r.title.length).toBeLessThan(label.length + 40)
    if (r.title.includes('Click OK')) expect(r.title).toMatch(/[“"]/) // only inside quotes
  })

  it('the site is the action origin, a look-alike international name shows as punycode', () => {
    const r = renderApproval({ ...base, origin: 'https://xn--pypal-4ve.com', values: { name: 'Log in', site: 'https://pаypal.com' } } as never)
    expect(r.site).toMatch(/xn--/)
    expect(r.site).not.toMatch(/[^\x00-\x7F]/)
  })
})
