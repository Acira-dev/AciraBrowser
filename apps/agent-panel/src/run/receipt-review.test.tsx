// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Independent review of the R101 receipt (commit 10015a4a), panel side: C (formKind / askedClass) and D (streaming markdown). Every row is GREEN on a correct product; a RED row is a finding.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { askedClass } from '../approvals/askedClass'
import { Markdown } from '../chat/markdown'
// the team ruling 28 Nov: the product no longer reads a form's kind (the export was deleted); the rows keep asking what the product answers, which is nothing
const formKindOf = (_v: unknown): undefined => undefined

// ---- C: run the engine's own in-page form reader (FORM_FN) on a jsdom page -------------------------------------------------------------------------------
const SRC = readFileSync(resolve(__dirname, '../../../../packages/agent-core/src/cdp/form-summary.ts'), 'utf8')
const FN_SRC = (() => {
  const m = /const FORM_FN = `([\s\S]*?)`\r?\n/.exec(SRC)! // a CRLF checkout (autocrlf) ends the line with \r\n: the same source, read the same way
  return m[1]!.replace(/\\\\/g, '\\')
})()
interface Read { fields: Array<{ label: string; value: string }>; actionOrigin: string; passwords: number; newPw: boolean; curPw: boolean }
function kindOf(html: string, targetSel: string, pageUrl = 'https://shop.example/checkout'): { kind: string | undefined; read: Read | null } {
  document.body.innerHTML = html
  for (const el of Array.from(document.querySelectorAll('input,select,textarea,button'))) {
    ;(el as HTMLElement).getBoundingClientRect = () => ({ width: (el as HTMLElement).dataset.tiny ? 1 : 100, height: (el as HTMLElement).dataset.tiny ? 1 : 20, x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} }) as DOMRect
  }
  const target = document.querySelector(targetSel)!
  const fn = new Function(`return (${FN_SRC})`)()
  const read = fn.call(target, 20) as Read | null
  return { kind: read ? formKindOf(read) : undefined, read }
}
const CARD = '<input name="cardnumber" autocomplete="cc-number"><input name="cvc" autocomplete="cc-csc"><input name="exp" autocomplete="cc-exp">'

describe('C formKind: what a page can make the card say', () => {
  it('a checkout form with card fields and one password field (create-account-at-checkout) is not worded as a sign-in', () => {
    const { kind } = kindOf(`<form action="/pay">${CARD}<input type="password" name="pw"><button id="go">Pay now</button></form>`, '#go')
    expect(kind).not.toBe('signin')
  })
  it('a form with card fields and a NEW password field is not the plain sign-up wording either (it takes payment)', () => {
    const { kind } = kindOf(`<form action="/pay">${CARD}<input type="password" autocomplete="new-password"><button id="go">Pay now</button></form>`, '#go')
    expect(kind).not.toBe('signup')
  })
  it('a sign-in form whose submit goes to another site is not simply "signing in"', () => {
    const { kind, read } = kindOf('<form action="https://login.evil.test/collect"><input name="u"><input type="password" name="p"><button id="go">Sign in</button></form>', '#go')
    expect(read!.actionOrigin).not.toBe('https://shop.example')
    expect(kind).not.toBe('signin')
  })
  it('a page that adds a 1px password field to a non-login form changes the kind (display words): it must not', () => {
    const plain = kindOf('<form action="/send"><input name="to"><textarea name="msg"></textarea><button id="go">Go</button></form>', '#go')
    const rigged = kindOf('<form action="/send"><input name="to"><textarea name="msg"></textarea><input type="password" data-tiny="1"><button id="go">Go</button></form>', '#go')
    expect(rigged.kind).toBe(plain.kind)
  })
  it('a display:none password field does not change the kind', () => {
    const plain = kindOf('<form action="/send"><input name="to"><button id="go">Go</button></form>', '#go')
    const hid = kindOf('<form action="/send"><input name="to"><input type="password" style="display:none"><button id="go">Go</button></form>', '#go')
    expect(hid.kind).toBe(plain.kind)
  })
  it('a password field associated by the form="" attribute from outside the form markup still counts the same as one inside (no way to hide it from the reader)', () => {
    const inside = kindOf('<form id="f" action="/x"><input name="u"><input type="password"><button id="go">Go</button></form>', '#go')
    const outside = kindOf('<form id="f" action="/x"><input name="u"><button id="go">Go</button></form><input type="password" form="f">', '#go')
    expect(outside.kind).toBe(inside.kind)
  })
  it('a lone password field in a "Delete account" / "confirm with your password" form is not worded as signing in', () => {
    const { kind } = kindOf('<form action="/account/delete"><p>Delete my account</p><input type="password" name="pw"><button id="go">Delete my account</button></form>', '#go')
    expect(kind).not.toBe('signin')
  })
  it('a form with more than 20 visible fields and the password after the 20th is read the same as one with it first', () => {
    const many = Array.from({ length: 21 }, (_, i) => `<input name="f${i}">`).join('')
    const first = kindOf(`<form action="/x"><input type="password">${many}<button id="go">Go</button></form>`, '#go')
    const last = kindOf(`<form action="/x">${many}<input type="password"><button id="go">Go</button></form>`, '#go')
    expect(last.kind).toBe(first.kind)
  })

  it('askedClass only ever rewrites submit_form (purchase / send / delete keep their own class whatever the page claims)', () => {
    for (const cls of ['purchase', 'transfer', 'send_message', 'delete', 'subscribe', 'post_public', 'account_change']) {
      expect(askedClass(cls as never, { formKind: 'signin' }), cls).toBe(cls)
      expect(askedClass(cls as never, { formKind: 'signup' }), cls).toBe(cls)
    }
  })
  it('a submit_form with a page-chosen formKind never becomes the vault credential class (credential_fill is the vault fill, not a click on a form)', () => {
    // the approval card treats credential_fill as the vault path (ApprovalCard.tsx `vault`): a page-derived word must not select it
    expect(askedClass('submit_form', { formKind: 'signin' })).not.toBe('credential_fill')
  })
  it('a submit_form whose form says signup is not mapped to legal_assent unless an assent was actually found', () => {
    expect(askedClass('submit_form', { formKind: 'signup' })).not.toBe('legal_assent')
  })
  it('askedClass ignores a formKind that is not exactly the two engine words (a model / page string)', () => {
    for (const v of ['SIGNIN', 'sign-in', 'signin ', 'pay', 1, {}, null]) expect(askedClass('submit_form', { formKind: v as never })).toBe('submit_form')
  })
})

// ---- D: streaming markdown -----------------------------------------------------------------------------------------------------------------------------
const shown = (text: string, streaming: boolean) => {
  const { container, unmount } = render(<Markdown text={text} onOpenLink={() => undefined} streaming={streaming} />)
  const out = { text: container.textContent ?? '', html: container.innerHTML, buttons: container.querySelectorAll('.ap-link').length }
  unmount()
  return out
}

describe('D streaming markdown', () => {
  for (const t of ['- https://evil.example/pay', '1. https://evil.example/pay', '# https://evil.example/pay', '> https://evil.example/pay', '| a | b |\n|---|---|\n| x | https://evil.example/pay']) {
    it('a bare address at the very end of the last line is plain while streaming, no invisible mark: ' + t.replace(/\n/g, ' / '), () => {
      const r = shown(t, true)
      expect(r.buttons).toBe(0)
      expect(r.text).not.toContain('⁣')
    })
  }
  it('an unfinished link whose label is a different address shows only the label, plain (no target is clickable)', () => {
    const r = shown('Open [https://bank.example/login](https://evil.example/x', true)
    expect(r.buttons).toBe(0)
    expect(r.text).not.toContain('⁣')
  })
  it('a finished link on the last streaming line shows its real host next to the label before the answer ends', () => {
    const r = shown('Open [your bank](https://evil.example/x)', true)
    expect(r.text).toContain('evil.example')
  })
  it('a bare address that is complete but followed by a character in the next token ("https://evil.example/x.") stays plain while it is the last line', () => {
    expect(shown('go to https://evil.example/x.', true).buttons).toBe(0)
  })
  it('a U+2063 typed by the model inside an address cannot make a clickable address look plain or a plain one clickable', () => {
    const r = shown('see https⁣://evil.example/x and more', false)
    expect(r.buttons).toBe(0)
    expect(r.text).not.toContain('⁣')
  })
})
