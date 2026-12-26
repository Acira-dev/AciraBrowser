// EXEC4 slice C in a REAL Chromium: native <select> (case-insensitive, unique prefix, options listed in the error, read back after settle), a covered target scrolled to the centre and
// re-checked once, typing into the overlay input a combobox moved focus to, and the wait tool's element probe. Skips (does not pass) when this machine has no Chromium.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { CdpToolError } from '../../src/cdp/errors'
import { ELEMENT_SHOWN_JS } from '../../src/tools/observe'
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
async function failure(p: Promise<unknown>): Promise<CdpToolError> {
  try {
    await p
  } catch (e) {
    if (e instanceof CdpToolError) return e
    throw e
  }
  throw new Error('expected a refusal')
}

const SELECTS = `<select id=c><option value=ca>Canada</option><option value=us>United States of America</option><option value=uk>United Kingdom</option><option value=xx disabled>Atlantis</option></select>
<select id=r><option>One</option><option>Two</option></select>
<script>document.getElementById('r').addEventListener('change', function(){ var s=this; setTimeout(function(){ s.selectedIndex=0 }, 40) })</script>`

describe('EXEC4 C1: native select', () => {
  run('case-insensitive label or value, a unique prefix of a label, a disabled option is never chosen', async () => {
    const p = await chrome!.open(enc(SELECTS))
    expect(await p.input.selectOption('#c', 'canada')).toEqual({ label: 'Canada', value: 'ca' })
    expect(await p.input.selectOption('#c', 'US')).toEqual({ label: 'United States of America', value: 'us' }) // value, case-insensitive
    expect(await p.input.selectOption('#c', 'united st')).toEqual({ label: 'United States of America', value: 'us' }) // unique prefix
    expect((await failure(p.input.selectOption('#c', 'atlantis'))).message).toContain('No option matches')
    await p.close()
  })
  run('several prefix matches and no match are errors that LIST the options; nothing was changed', async () => {
    const p = await chrome!.open(enc(SELECTS))
    const many = await failure(p.input.selectOption('#c', 'united'))
    expect(many.message).toContain('Several options start with "united"')
    expect(many.message).toContain('"United States of America" | "United Kingdom"')
    const none = await failure(p.input.selectOption('#c', 'narnia'))
    expect(none.message).toContain('Options: "Canada" | "United States of America" | "United Kingdom"')
    expect(none.message).not.toContain('Atlantis') // disabled
    expect(await p.evaluate<number>("document.getElementById('c').selectedIndex")).toBe(0)
    await p.close()
  })
  run('a select the page resets by itself is NOT reported as chosen (read back after settle)', async () => {
    const p = await chrome!.open(enc(SELECTS))
    const e = await failure(p.input.selectOption('#r', 'Two'))
    expect(e.message).toContain('changed the selection back')
    await p.close()
  })
})

describe('EXEC4 C2: a covered target is scrolled to the centre once and re-checked', () => {
  run('a button just under a fixed header is clicked after the recentre; a button really under a modal never gets the click', async () => {
    const html = `<style>body{margin:0;height:3000px}#h{z-index:5;position:fixed;left:0;top:0;width:100%;height:60px;background:#ccc}#b{position:absolute;left:20px;top:330px;width:120px;height:30px}#m{z-index:5;position:fixed;left:0;top:300px;width:100%;height:200px;background:#999;display:none}</style>
<div id=h>Header</div><button id=b onclick="(window.log=window.log||[]).push('clicked')">Go</button><div id=m>Modal</div><script>window.scrollTo(0,300)</script>`
    const p = await chrome!.open(enc(html))
    await p.input.click('#b')
    expect(await p.log()).toEqual(['clicked'])
    await p.close()
    const q = await chrome!.open(enc(html.replace('display:none', 'display:block')))
    // a modal really over the centre: the button's own handler must NOT run (refused, or the press landed on the modal), whatever the recentre did
    await q.input.click('#b').catch(() => undefined)
    expect(await q.log()).toEqual([])
    await q.close()
  })
})

describe('EXEC4 C3: typing where a combobox moved the focus', () => {
  run('the click focuses the overlay input; the text goes there and THAT value is read back (verified, overlay)', async () => {
    const html = `<input id=orig placeholder="From" style="width:200px;height:30px" onfocus="document.getElementById('ov').focus()"><input id=ov style="width:200px;height:30px;position:absolute;left:300px;top:0">`
    const p = await chrome!.open(enc(html))
    const out = await p.input.type('#orig', 'Paris', { clear: true })
    expect(out.overlay).toBe(true)
    expect(out.verified).toBe(true)
    expect(await p.evaluate<string>("document.getElementById('ov').value")).toBe('Paris')
    await p.close()
  })
  run('control: an ordinary field is typed and verified as before (no overlay)', async () => {
    const p = await chrome!.open(enc('<input id=a style="width:200px;height:30px">'))
    const out = await p.input.type('#a', 'hello', { clear: true })
    expect(out.verified).toBe(true)
    expect(out.overlay).toBeUndefined()
    await p.close()
  })
})

describe('EXEC4 C5: the wait tool element probe', () => {
  run('a visible control / heading with that name is found; hidden or absent is not', async () => {
    const p = await chrome!.open(enc('<h2>Order summary</h2><button style="display:none">Secret</button><button aria-label="Checkout now">x</button>'))
    expect(await p.evaluate<boolean>(ELEMENT_SHOWN_JS('order SUMMARY'))).toBe(true)
    expect(await p.evaluate<boolean>(ELEMENT_SHOWN_JS('checkout'))).toBe(true)
    expect(await p.evaluate<boolean>(ELEMENT_SHOWN_JS('secret'))).toBe(false)
    expect(await p.evaluate<boolean>(ELEMENT_SHOWN_JS('nothing here'))).toBe(false)
    await p.close()
  })
})
