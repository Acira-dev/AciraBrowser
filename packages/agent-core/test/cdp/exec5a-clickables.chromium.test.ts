// EXEC5a item 4 in a REAL Chromium: elements the accessibility tree shows as plain generics but that a click does something on: widget-library markers (menu rows, date-picker
// navigation, select2 / Kendo triggers), nodes with a REAL click listener (not an onclick attribute), scrollable containers, and the label of a hidden checkbox. Widget names only here.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { findCursorHits } from '../../src/cdp/observer/cursor-augment'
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

const HTML = `<style>body{margin:8px;font:14px sans-serif} #scroller{height:80px;width:200px;overflow:auto} #scroller div{height:60px} .hide{display:none}</style>
<div id=lst>Open menu</div>
<div id=big style="width:100%;height:600px">wrapper with delegation</div>
<div id=plain>Just text</div>
<ul><li id=mi class="ui-menu-item">Menu row</li></ul>
<div class="bootstrap-datepicker"><table><tr><th id=nx class="next">&raquo;</th></tr></table></div>
<a id=s2 class="select2-choice">Pick</a>
<span id=k class="k-input-value-text">Kendo value</span>
<div id=scroller><div>a</div><div>b</div><div>c</div><div>d</div></div>
<input type=checkbox id=cb class=hide><label id=lbl for=cb>I agree to the terms</label>
<script>document.getElementById('lst').addEventListener('click',function(){}); document.getElementById('big').addEventListener('click',function(){})</script>`

describe('EXEC5a 4: interactable special cases', () => {
  run('plain generics that a click does something on are found, with the reason; plain text and a page-sized delegating wrapper are not', async () => {
    const p = await chrome!.open(enc(HTML))
    const hits = await findCursorHits(p.api)
    const reasons = async (sel: string): Promise<string[] | undefined> => hits.get(await p.node(sel))
    expect(await reasons('#lst')).toContain('click listener') // a real listener, no cursor:pointer, no onclick attribute
    expect(await reasons('#mi')).toContain('menu row')
    expect(await reasons('#nx')).toContain('date picker navigation')
    expect(await reasons('#s2')).toBeDefined() // select2-shaped trigger (dropdown trigger)
    expect(await reasons('#k')).toBeDefined() // Kendo-shaped value span
    expect(await reasons('#scroller')).toEqual(['scrollable'])
    expect(await reasons('#lbl')).toEqual(['toggle label']) // the hidden checkbox is acted on through its label
    expect(await reasons('#plain')).toBeUndefined()
    expect(await reasons('#big')).toBeUndefined() // delegation on a page-sized wrapper is not a control
    await p.close()
  })
})
