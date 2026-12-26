// EXEC5a item 6 in a REAL Chromium: what the page says after a submit: the alert, WHICH field is invalid and why (the page's own message or error text), an open dialog; a secret field gives
// no message text; fields that stay invalid explain a submit that changed nothing. (EXEC4 already added alert / validation / layer text; this adds the field names and the error text.)
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { TargetEvidence } from '../../src/cdp/effect-evidence'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const run = (name: string, fn: () => Promise<void>, timeout = 30_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`

const FORM = `<form id=f><label for=em>Email</label><input id=em type=email required>
<input id=pw type=password aria-label="Password" pattern="[0-9]{8}">
<input id=iban aria-label="IBAN" aria-invalid="false" aria-errormessage=ib-err><span id=ib-err style="display:none">Check the IBAN length</span>
<button id=go type=button>Send</button></form>
<script>
document.getElementById('go').addEventListener('click',function(){
  document.getElementById('em').value='not-an-email'; document.getElementById('pw').value='abc';
  var i=document.getElementById('iban'); i.setAttribute('aria-invalid','true'); document.getElementById('ib-err').style.display='inline';
  var a=document.createElement('div'); a.setAttribute('role','alert'); a.textContent='Some fields need your attention'; document.body.appendChild(a);
  var d=document.createElement('div'); d.setAttribute('role','dialog'); d.setAttribute('aria-label','Review your entries'); d.textContent='Please review'; document.body.appendChild(d);
})</script>`

describe('EXEC5a 6: after-submit page facts', () => {
  run('the alert, each invalid field by its label with its message, the page error text, no message for a password field, and the dialog that opened', async () => {
    const p = await chrome!.open(enc(FORM))
    const ev = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#go') }, { masked: false })
    await p.input.click('#go')
    const out = await ev!.finish({ pageUrl: 'data:' })
    ev!.dispose()
    const text = out.signals.join(' | ')
    expect(text).toContain('alert "Some fields need your attention"')
    expect(text).toMatch(/validation "Email: [^"]+"/) // the browser's own message for the typed address
    expect(text).toContain('validation "Password: invalid"') // a password field: only that it is invalid, never the message text
    expect(text).toContain('validation "IBAN: Check the IBAN length"') // aria-invalid + aria-errormessage text
    expect(text).toContain('dialog "Review your entries"')
    expect(text).not.toContain('abc') // what was typed into the password field is not in the evidence
    await p.close()
  })
  run('a submit the page validation stopped (nothing changed): the fields that stay invalid are named as a note, not as a change', async () => {
    const html = `<form id=f onsubmit="return false"><input id=em type=email required aria-label="Email"><button id=go type=submit>Send</button></form>`
    const p = await chrome!.open(enc(html))
    const ev = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#go') }, { masked: false })
    await p.input.click('#go')
    const out = await ev!.finish({ pageUrl: 'data:' })
    ev!.dispose()
    expect(out.notes?.join(' ')).toContain('still invalid "Email: ')
    await p.close()
  })
})
