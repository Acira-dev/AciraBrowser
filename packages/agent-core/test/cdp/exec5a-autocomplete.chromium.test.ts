// EXEC5a item 2 in a REAL Chromium: autocomplete inputs: the value ladder (text, then shorter forms), Tab commit, an empty field after the commit is put back, the old value is put back when
// nothing matched, and the old value is never shown to the model.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { PageSession } from '../../src/cdp/page-sessions'
import { CdpToolError } from '../../src/cdp/errors'
import { selectCustom } from '../../src/tools/combobox'
import { tweakLadder } from '../../src/tools/autocomplete'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const run = (name: string, fn: () => Promise<void>, timeout = 40_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`
const gate = (() => undefined) as never
const fake = (p: RealPage): PageSession =>
  ({ observer: { resolveRef: async (ref: string) => ({ session: p.api, backendNodeId: await p.node(ref) }) }, input: p.input }) as unknown as PageSession
async function failure(pr: Promise<unknown>): Promise<CdpToolError> {
  try {
    await pr
  } catch (e) {
    if (e instanceof CdpToolError) return e
    throw e
  }
  throw new Error('expected a refusal')
}

const PLACES = (clearOnBlur: boolean) => `<input id=city role=combobox aria-autocomplete=list aria-controls=lb aria-expanded=false value="Old value"><ul id=lb role=listbox style="display:none;padding:0;margin:0"></ul>
<script>
var DATA=['Springfield Illinois, USA','Springfield Missouri, USA','Portland Oregon, USA'], city=document.getElementById('city'), lb=document.getElementById('lb'), chosen=false;
city.addEventListener('input',function(){ chosen=false; var v=city.value.toLowerCase(); lb.innerHTML=''; var hits=v.length<2?[]:DATA.filter(function(d){return d.toLowerCase().indexOf(v)===0});
  hits.forEach(function(d){ var li=document.createElement('li'); li.setAttribute('role','option'); li.textContent=d; li.addEventListener('click',function(){ city.value=d; chosen=true; lb.style.display='none' }); lb.appendChild(li) });
  lb.style.display=hits.length?'block':'none'; city.setAttribute('aria-expanded',String(hits.length>0)) });
${clearOnBlur ? "city.addEventListener('blur',function(){ setTimeout(function(){ city.value='' },10) });" : ''}
</script>`

describe('EXEC5a 2: autocomplete', () => {
  run('the value ladder: the text, the part before a comma, without an apartment part, without the last word; never under 60 percent, no duplicates', () => {
    expect(tweakLadder('Springfield Illinois, USA')).toEqual(['Springfield Illinois, USA', 'Springfield Illinois'])
    expect(tweakLadder('12 Main Street, Springfield')).toEqual(['12 Main Street, Springfield']) // 14 of 27 characters: another place could match
    expect(tweakLadder('Springfield Illinois downtown')).toEqual(['Springfield Illinois downtown', 'Springfield Illinois'])
    expect(tweakLadder('99 Oak Avenue Apt 4B')).toContain('99 Oak Avenue')
    expect(tweakLadder('Paris')).toEqual(['Paris'])
    expect(tweakLadder('A very long place name here and there, X')).not.toContain('A very')
    return Promise.resolve()
  })
  run('a text with extra detail finds its suggestion through a shorter form, the choice is committed with Tab, and the result says a shortened form was typed', async () => {
    const p = await chrome!.open(enc(PLACES(false)))
    const r = await selectCustom(fake(p), '#city', 'Springfield Illinois downtown', gate, (ref) => `"${ref}"`)
    expect(r?.text).toContain('Selected "Springfield Illinois, USA"')
    expect(r?.text).toContain('a shortened form of the text was typed')
    expect(await p.evaluate<string>("document.getElementById('city').value")).toBe('Springfield Illinois, USA')
    await p.close()
  })
  run('nothing matches: the field is put back to what it held, and the old value is not in the message', async () => {
    const p = await chrome!.open(enc(PLACES(false)))
    const e = await failure(selectCustom(fake(p), '#city', 'Zzzzville', gate, (ref) => `"${ref}"`))
    expect(e.message).toContain('put back to what it held before')
    expect(e.message).not.toContain('Old value')
    expect(await p.evaluate<string>("document.getElementById('city').value")).toBe('Old value')
    await p.close()
  })
  run('a field that empties itself after the commit (the page rejected the value) is reported and put back, never "selected"', async () => {
    const p = await chrome!.open(enc(PLACES(true)))
    const e = await failure(selectCustom(fake(p), '#city', 'Portland Oregon', gate, (ref) => `"${ref}"`))
    expect(e.message).toContain('left empty')
    expect(e.message).toContain('put back')
    expect(await p.evaluate<string>("document.getElementById('city').value")).toBe('Old value')
    await p.close()
  })
})
