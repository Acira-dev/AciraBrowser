// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area): typing into real fields in a REAL Chromium through the act tool, as the dispatcher calls it.
//   F4: `type` (append, no clear) into a field that already holds text focused it with a click at its centre and typed there: the caret sat where the click landed, so
//       "unsaved words" + " more" became "unsaved wo morerds" (the person's text was split). The new text now goes after what the field holds.
//   F5: when the field held as many characters as expected but other text, the result said "holds 18 characters instead of the 18 expected".
// The rest are guards for what already holds: controlled (React-style) inputs, masks, maxlength, frames, shadow roots, refusals that send nothing, unicode, long text.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { makeCtx } from '../tools/fakes'
import { call, refOf, snapshotText } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

const REACTISH = `<input id=rc aria-label="Controlled"><p id=state>state:</p><script>
var el=document.getElementById('rc'),state='',tracked='';
var desc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
Object.defineProperty(el,'value',{get:function(){return desc.get.call(this)},set:function(v){tracked=String(v);desc.set.call(this,v)},configurable:true});
el.addEventListener('input',function(){var v=desc.get.call(el);if(v===tracked)return;tracked=v;state=v;document.getElementById('state').textContent='state:'+state;if(desc.get.call(el)!==state)el.value=state});
</script>`

const FORM = page(`<h1>Fields</h1>
<input id=f1 aria-label="Note" value="unsaved words that fill the whole box" style="width:140px">
<input id=f2 type=email aria-label="Email" value="ann.longname@example" style="width:120px">
<textarea id=f3 aria-label="Story" rows=2 style="width:160px">first line that is long enough to wrap
second line that is long too</textarea>
<div id=f4 contenteditable=true role=textbox aria-label="Editor" style="min-height:30px;width:120px;border:1px solid">already here and some more words here</div>
<input id=f5 aria-label="Shout" oninput="this.value=this.value.toUpperCase()">
<input id=f6 aria-label="Phone" oninput="var d=this.value.replace(/\\D/g,'').slice(0,10),o=d;if(d.length>6)o='('+d.slice(0,3)+') '+d.slice(3,6)+'-'+d.slice(6);else if(d.length>3)o='('+d.slice(0,3)+') '+d.slice(3);this.value=o">
<input id=f7 aria-label="Short" maxlength=5>
<input id=f8 aria-label="Locked" disabled value="no">
<input id=f9 aria-label="Readonly" readonly value="fixed">
<button id=b1 onclick="document.getElementById('pressed').textContent='PRESSED'">Send</button><p id=pressed>idle</p>
<input id=f10 aria-label="Single">
<textarea id=f11 aria-label="Long" rows=3></textarea>
${REACTISH}
<sh-field></sh-field>
<script>customElements.define('sh-field', class extends HTMLElement { constructor(){ super(); this.attachShadow({mode:'open'}).innerHTML='<label>Inner <input id=inner aria-label="ShadowField"></label>' } })</script>
<iframe id=fr style="width:320px;height:80px"></iframe>`, 'Fields')

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({ '/form': FORM, '/frame': page('<input aria-label="FrameField" value="in frame:">') })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function form() {
  const host = await b!.host()
  hosts.push(host)
  const id = await host.add(srv.url('/form'))
  const pg = host.tabs.get(id)!.page
  await pg.evaluate(`document.getElementById('fr').src=${JSON.stringify(srv.other('/frame'))}`)
  await pg.waitForTimeout(400)
  const ctx = makeCtx(host, [id])
  const t = await snapshotText(ctx, id)
  const act = (args: Record<string, unknown>) => call(ctx, 'act', { tab: id, ...args })
  const value = (sel: string): Promise<string> => pg.evaluate(`(function(){var e=document.querySelector(${JSON.stringify(sel)});return e.value!==undefined?e.value:e.textContent})()`)
  return { host, id, ctx, t, act, value, pg }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F4: type appends after what the field holds', () => {
  run('a text input holding text: the new text goes at the end, verified', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'type', ref: refOf(t, 'Note'), text: ' more' })
    expect(await value('#f1')).toBe('unsaved words that fill the whole box more')
    expect(r.ok).toBe(true)
    expect(r.data.verified).toBe(true)
  })
  run('an email input (no text selection API): the new text goes at the end too', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'type', ref: refOf(t, 'Email'), text: '.com' })
    expect(await value('#f2')).toBe('ann.longname@example.com')
    expect(r.data.verified).toBe(true)
  })
  run('a textarea with two lines: the new text goes after the last line', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'type', ref: refOf(t, 'Story'), text: ' and more' })
    expect(await value('#f3')).toBe('first line that is long enough to wrap\nsecond line that is long too and more')
    expect(r.ok).toBe(true)
  })
  run('a contenteditable holding text: the new text goes after it', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'type', ref: refOf(t, 'Editor'), text: ' plus' })
    expect(await value('#f4')).toBe('already here and some more words here plus')
    expect(r.ok).toBe(true)
  })
  run('type with clear, and fill: the field holds only the new text', async () => {
    const { t, act, value } = await form()
    expect((await act({ kind: 'type', ref: refOf(t, 'Note'), text: 'fresh', clear: true })).data.verified).toBe(true)
    expect(await value('#f1')).toBe('fresh')
    expect((await act({ kind: 'fill', ref: refOf(t, 'Email'), text: 'bo@example.org' })).data.verified).toBe(true)
    expect(await value('#f2')).toBe('bo@example.org')
  })
  run('two appends in a row keep their order', async () => {
    const { t, act, value } = await form()
    await act({ kind: 'type', ref: refOf(t, 'Note'), text: ' one' })
    await act({ kind: 'type', ref: refOf(t, 'Note'), text: ' two' })
    expect(await value('#f1')).toBe('unsaved words that fill the whole box one two')
  })
})

describe('F5: what a field that holds other text is said to hold', () => {
  run('the page rewrote the text to the same length (upper case): no "3 instead of the 3"; it says what the field shows', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'fill', ref: refOf(t, 'Shout'), text: 'abc' })
    expect(await value('#f5')).toBe('ABC')
    expect(r.ok).toBe(true)
    expect(r.data.verified).toBe(false)
    expect(String(r.data.text)).not.toMatch(/holds (\d+) characters instead of the \1 expected/)
    expect(String(r.data.text)).toContain('"ABC"')
  })
  run('a mask that reformats (phone): unverified, with what the field shows', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'fill', ref: refOf(t, 'Phone'), text: '5551234567' })
    expect(await value('#f6')).toBe('(555) 123-4567')
    expect(r.data.verified).toBe(false)
    expect(String(r.data.text)).toContain('(555) 123-4567')
  })
  run('maxlength cuts the text: unverified, the counts say so', async () => {
    const { t, act, value } = await form()
    const r = await act({ kind: 'fill', ref: refOf(t, 'Short'), text: '123456789' })
    expect(await value('#f7')).toBe('12345')
    expect(r.data.verified).toBe(false)
    expect(String(r.data.text)).toMatch(/holds 5 characters instead of the 9 expected/)
  })
})

describe('typing guards (real pages)', () => {
  run('a controlled (React-style) input: the page state follows the typed text', async () => {
    const { t, act, pg } = await form()
    const r = await act({ kind: 'fill', ref: refOf(t, 'Controlled'), text: 'react value' })
    expect(r.data.verified).toBe(true)
    expect(await pg.evaluate("document.getElementById('state').textContent")).toBe('state:react value')
  })
  run('a field in an open shadow root and one in a cross-origin frame take text', async () => {
    const { t, act, pg, host, id } = await form()
    expect((await act({ kind: 'fill', ref: refOf(t, 'ShadowField'), text: 'in shadow' })).data.verified).toBe(true)
    expect(await pg.evaluate("document.querySelector('sh-field').shadowRoot.getElementById('inner').value")).toBe('in shadow')
    const r = await act({ kind: 'type', ref: refOf(t, 'FrameField'), text: ' typed' })
    expect(r.ok).toBe(true)
    const frame = host.tabs.get(id)!.page.frames().find((f: any) => /\/frame$/.test(f.url()))
    expect(await frame.evaluate("document.querySelector('input').value")).toBe('in frame: typed')
  })
  run('a disabled field, a read-only field and a button are refused with nothing sent; the button is not pressed', async () => {
    const { t, act, value, pg } = await form()
    const dis = await act({ kind: 'fill', ref: refOf(t, 'Locked'), text: 'x' })
    expect(dis.ok).toBe(false)
    expect(dis.delivery).toBe('not_sent')
    expect(await value('#f8')).toBe('no')
    const ro = await act({ kind: 'type', ref: refOf(t, 'Readonly'), text: 'x' })
    expect(ro.ok).toBe(false)
    expect(ro.delivery).toBe('not_sent')
    expect(await value('#f9')).toBe('fixed')
    const btn = await act({ kind: 'type', ref: refOf(t, 'Send'), text: 'x' })
    expect(btn.ok).toBe(false)
    expect(btn.delivery).toBe('not_sent')
    expect(await pg.evaluate("document.getElementById('pressed').textContent")).toBe('idle')
  })
  run('a line break into a single-line field is refused before anything is typed (it would be an Enter)', async () => {
    const { t, act, value } = await form()
    for (const text of ['a\nb', 'a\r\nb', 'a\rb']) {
      const r = await act({ kind: 'fill', ref: refOf(t, 'Single'), text })
      expect(r.ok).toBe(false)
      expect(r.delivery).toBe('not_sent')
    }
    expect(await value('#f10')).toBe('')
  })
  run('accents, CJK, emoji and right-to-left text go in exactly', async () => {
    const { t, act, value } = await form()
    const text = 'Zoë 東京 🎄 مرحبا'
    const r = await act({ kind: 'fill', ref: refOf(t, 'Single'), text })
    expect(await value('#f10')).toBe(text)
    expect(r.data.verified).toBe(true)
  })
  run('a long text (3000 characters, several lines) goes into a textarea whole, in a bounded time', async () => {
    const { t, act, value } = await form()
    const line = 'The quick brown fox jumps over the lazy dog. '.repeat(9)
    const text = [line, line, line, line, line, line, line].join('\n').slice(0, 3000)
    const t0 = Date.now()
    const r = await act({ kind: 'fill', ref: refOf(t, 'Long'), text })
    expect(r.ok).toBe(true)
    expect(await value('#f11')).toBe(text)
    expect(Date.now() - t0).toBeLessThan(20_000)
  })
})
