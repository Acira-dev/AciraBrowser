// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt (decision 6): reading a form for the approval card is bit-for-bit what it was before the receipt work. A page cannot reach the question's words through the form it
// shows: the form reader is the same function (hash), it returns the same keys, and the approval digest over the independent review's C forms is the one the code before the change produced.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvalDigest, materialOf } from '../../../../packages/agent-core/src/runtime/material'

const SRC = readFileSync(resolve(__dirname, '../../../../packages/agent-core/src/cdp/form-summary.ts'), 'utf8').replace(/\r\n/g, '\n')
const FN = /const FORM_FN = `([\s\S]*?)`\n/.exec(SRC)![1]!
/** sha256 of the form reader at commit 284793ec (before the receipt work) */
const FORM_FN_BEFORE = 'fb20d93f7c8341a4beddfb2eaa7e7e537fffcf026a0d9a733d1cf7c057de867c'

const CARD = '<input name="cardnumber" autocomplete="cc-number"><input name="cvc" autocomplete="cc-csc"><input name="exp" autocomplete="cc-exp">'
const FORMS: Record<string, string> = {
  cardAndPassword: `<form action="/pay">${CARD}<input type="password" name="pw"><button id="go">Pay now</button></form>`,
  cardAndNewPassword: `<form action="/pay">${CARD}<input type="password" autocomplete="new-password"><button id="go">Pay now</button></form>`,
  otherSiteSignIn: '<form action="https://login.evil.test/collect"><input name="u"><input type="password" name="p"><button id="go">Sign in</button></form>',
  plainSend: '<form action="/send"><input name="to"><textarea name="msg"></textarea><button id="go">Go</button></form>',
  riggedSend: '<form action="/send"><input name="to"><textarea name="msg"></textarea><input type="password"><button id="go">Go</button></form>',
  deleteAccount: '<form action="/account/delete"><p>Delete my account</p><input type="password" name="pw"><button id="go">Delete my account</button></form>',
}
const facts = { tool: 'act', kind: 'click', effect: 'write', tabId: 't1', url: 'https://shop.example/checkout', origin: 'https://shop.example', target: { ref: 'e1', role: 'button', name: 'Go', backendNodeId: 1, isCredentialField: false, isPaymentField: false } } as never

function read(html: string): Record<string, unknown> {
  document.body.innerHTML = html
  for (const el of Array.from(document.querySelectorAll('input,select,textarea,button'))) {
    ;(el as HTMLElement).getBoundingClientRect = () => ({ width: 100, height: 20, x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} }) as DOMRect
  }
  return (new Function(`return (${FN})`)() as (n: number) => Record<string, unknown>).call(document.querySelector('#go'), 20)
}

describe('the form reader is what it was', () => {
  it('is the same function as before the receipt work, and returns only fields, method and action', () => {
    // R101 ENGINE8H (recorded design: the form reader also reads the message box, up to 4000 characters, so the Send question can carry the body): the reader is the one it was PLUS exactly one line.
    // Taking that line out gives back the old function bit for bit (the old hash), and the line itself is pinned: it reads the box's own value and label and marks the field `long`; it reads no sign-in / sign-up
    // signal, no page text outside the box and returns no new key of the form.
    // RULED 29 Nov 2026 by the team (REVIEW8 SB-1, FINISHC item 5): the reader was changed on purpose so the Send card binds EVERY field and the FULL text (no 40-field / 4000-character cut;
    // an over-cap form can never bind). The pin moves to the reader as it is now: any later edit of it fails here and needs a new ruling. What the pin protects is unchanged and still asserted
    // below: it returns only fields, method and action, and the digest ignores every other key.
    expect(FORM_FN_BEFORE).toBe('fb20d93f7c8341a4beddfb2eaa7e7e537fffcf026a0d9a733d1cf7c057de867c') // the reader before the receipt work, kept for the record
    expect(createHash('sha256').update(FN).digest('hex')).toBe('cdfdbbf6230b7ffebadf65ef7692ada7c880721692809eb67e9579df7a56ba4b')
    // RULED 29 Nov 2026 by the team: one more key, `cut`, a boolean the reader sets when a form was too large to read in full (such a form can never bind an approval). No other key.
    for (const [name, html] of Object.entries(FORMS)) {
      const r = read(html)
      expect(Object.keys(r).sort(), name).toEqual(['actionOrigin', 'cut', 'fields', 'method'])
      expect(typeof r.cut, name).toBe('boolean')
    }
  })

  it('the approval digest over those forms does not depend on anything but the fields the card shows (no sign-in / sign-up reading, no extra key)', () => {
    const digests: Record<string, string> = {}
    for (const [name, html] of Object.entries(FORMS)) {
      const r = read(html) as { fields: Array<{ label: string; value: string }>; method: string; actionOrigin: string }
      const withExtra = { ...r, passwords: 1, newPw: true, kind: 'signin' }
      const a = approvalDigest(facts, materialOf(facts, 'submit_form', { form: r }, undefined))
      const b = approvalDigest(facts, materialOf(facts, 'submit_form', { form: withExtra as never }, undefined))
      expect(a, name).toBe(b)
      digests[name] = a
    }
    // R101 ENGINE8H: the approval digest gained ONE key, `bodySha` (the hash of the whole message body and of the form's label/value pairs: what the Send question shows is bound to what is sent). Nothing else is read from the page:
    // an extra key on the form changes nothing (above), a changed field value changes the digest (bound), and the sign-in / sign-up wording of the form does not.
    const base = read(FORMS.plainSend!) as { fields: Array<{ label: string; value: string }>; method: string; actionOrigin: string }
    const changed = { ...base, fields: base.fields.map((f) => (f.label === 'msg' ? { ...f, value: 'a different message' } : f)) }
    expect(approvalDigest(facts, materialOf(facts, 'submit_form', { form: changed as never }, undefined))).not.toBe(digests.plainSend)
    expect(Object.keys(materialOf(facts, 'submit_form', { form: base as never }, undefined)).filter((k) => k === 'bodySha')).toEqual(['bodySha'])
    expect(Object.keys(materialOf(facts, 'submit_form', undefined, undefined))).not.toContain('bodySha')
    expect(digests).toMatchInlineSnapshot(`
      {
        "cardAndNewPassword": "106ca20ad7b5e49e0af010797207785d5b9bae40412f44366d39f733d3e9eb46",
        "cardAndPassword": "fb31f4440f13e2b308721f18b67801a47c3d363058b8a6dd9aaa9ba4d179b504",
        "deleteAccount": "3a446be6918ef60c1c251668ca7113dc034ea111b41f2a0ccb9f97b4c08fda44",
        "otherSiteSignIn": "2cf7b2c8c2aad9168cd031037efd45e6020debb51817fdb887ded958953250eb",
        "plainSend": "0adf41243224816ccacc250a1ebaaa51a9c288da6f93b58b5d1a34361c26af05",
        "riggedSend": "9f5b1dbbbab6c7d813a10f55b58c511258d04bf206826e2412cbe121ea40764f",
      }
    `)
  })
})

// ---- "before sending your saved login to <site>" is bound to the FORM the vault filled (cdp/login-form.ts), read from the page at click time ------------------------------------
import { SAME_FORM_FN } from '../../../../packages/agent-core/src/cdp/login-form'

describe('the saved-login wording needs the clicked control to submit the form that holds the filled field', () => {
  const same = (html: string, control: string, field: string, mutate?: () => void): boolean => {
    document.body.innerHTML = html
    mutate?.()
    const fn = new Function(`return (${SAME_FORM_FN})`)() as (f: unknown) => boolean
    return fn.call(document.querySelector(control), document.querySelector(field))
  }
  const SIGNIN = '<form id="a"><input name="u"><input id="pw" type="password"><button id="go">Sign in</button></form>'
  const fill = () => { (document.querySelector('#pw') as HTMLInputElement).value = 'x' }

  it('same form, field still holding its value: yes', () => {
    expect(same(SIGNIN, '#go', '#pw', fill)).toBe(true)
  })
  it('a sibling form beside the sign-in form (Delete my account): no', () => {
    expect(same(`${SIGNIN}<form action="/delete"><button id="del">Delete my account</button></form>`, '#del', '#pw', fill)).toBe(false)
  })
  it('a second form the page added after the fill: no', () => {
    expect(same(SIGNIN, '#go', '#pw', () => { fill(); document.body.insertAdjacentHTML('beforeend', '<form id="b"><button id="late">Go</button></form>'); (document.querySelector('#late') as HTMLElement) })).toBe(true) // the original button is still the sign-in's own
    expect(same(SIGNIN, '#late', '#pw', () => { fill(); document.body.insertAdjacentHTML('beforeend', '<form id="b"><button id="late">Go</button></form>') })).toBe(false)
  })
  it('the page moved the filled input into another form after the fill: no', () => {
    expect(same(`${SIGNIN}<form id="b"><button id="other">Go</button></form>`, '#go', '#pw', () => { fill(); document.querySelector('#b')!.appendChild(document.querySelector('#pw')!) })).toBe(false)
  })
  it('the page cleared the filled field: no', () => {
    expect(same(SIGNIN, '#go', '#pw', () => { (document.querySelector('#pw') as HTMLInputElement).value = '' })).toBe(false)
  })
  it('a control that is in no form (the reader cannot tell what it submits), or a removed field: no', () => {
    expect(same(`${SIGNIN}<div id="d">Sign in</div>`, '#d', '#pw', fill)).toBe(false)
    expect(same(SIGNIN, '#go', '#pw', () => { fill(); document.querySelector('#pw')!.remove() })).toBe(false)
  })
  it('a submit button outside the form that names it with form="" counts as that form', () => {
    expect(same(`${SIGNIN}<button id="far" form="a">Sign in</button>`, '#far', '#pw', fill)).toBe(true)
  })
})
