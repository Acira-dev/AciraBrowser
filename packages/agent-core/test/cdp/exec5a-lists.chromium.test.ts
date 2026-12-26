// EXEC5a item 1 in a REAL Chromium: custom dropdowns that carry no listbox role (select2 / react-select / Kendo shaped fixtures), the "list opened: N options" sentence, the ArrowDown
// probe, option matching (stem, placeholder rows, "Other"), failure cleanup, a cascade path and a date-picker walk. The widget names appear only in these fixtures.
// Skips (does not pass) when this machine has no Chromium.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { PageSession } from '../../src/cdp/page-sessions'
import { CdpToolError } from '../../src/cdp/errors'
import { ActLists } from '../../src/tools/act-lists'
import { selectCustom } from '../../src/tools/combobox'
import { describeList } from '../../src/cdp/list-watch'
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
const describe_ = (ref: string): string => `"${ref}"`
async function failure(pr: Promise<unknown>): Promise<CdpToolError> {
  try {
    await pr
  } catch (e) {
    if (e instanceof CdpToolError) return e
    throw e
  }
  throw new Error('expected a refusal')
}

// select2-shaped: an anchor with no role; the list is appended to <body> on click; a "Loading..." row, a placeholder row; Escape closes it
const S2 = `<style>body{margin:0;padding:8px;font:14px sans-serif} ul{position:absolute;left:10px;top:44px;margin:0;padding:0;list-style:none;background:#fff;border:1px solid #888} li{padding:4px 10px}</style>
<a id=s2 class="select2-choice" tabindex=-1>Choose a colour</a><input type=hidden id=v><input id=other>
<script>
var s2=document.getElementById('s2');
function openList(rows){ if(document.getElementById('res'))return; var ul=document.createElement('ul'); ul.id='res'; ul.className='select2-results';
  rows.forEach(function(t){ var li=document.createElement('li'); li.className='select2-result'; li.textContent=t; ul.appendChild(li) });
  ul.addEventListener('click',function(e){ var li=e.target.closest('li'); if(!li||/^(Loading|Please select)/.test(li.textContent))return; document.getElementById('v').value=li.textContent; s2.textContent=li.textContent; ul.remove() });
  document.body.appendChild(ul) }
s2.addEventListener('click',function(){ openList(window.ROWS||['Please select','Loading...','Red','Green','Blues','Other']) });
document.addEventListener('keydown',function(e){ if(e.key==='Escape'){ var r=document.getElementById('res'); if(r) r.remove() } });
</script>`

describe('EXEC5a 1: the list a click opened is reported (no ARIA role needed)', () => {
  run('select2-shaped list: "A list opened next to it: 3 options" with the texts; the loading and placeholder rows are not options', async () => {
    const p = await chrome!.open(enc(S2))
    const lists = await ActLists.begin(fake(p), { kind: 'click', ref: '#s2' }, undefined)
    expect(lists).toBeDefined()
    await p.input.click('#s2')
    const note = await lists!.finish()
    lists!.dispose()
    expect(note?.text).toContain('A list opened next to it: 4 options: "Red" | "Green" | "Blues" | "Other"')
    expect(note?.text).toContain('2 loading / placeholder rows left out')
    expect(note?.data.listOpened.options).toBe(4)
    await p.close()
  })
  run('Kendo-shaped popup (rows with k-list-item, no role) is found by its new elements', async () => {
    const html = `<span id=k class="k-input-value-text" style="display:inline-block;padding:6px">Pick</span><script>
      document.getElementById('k').addEventListener('click',function(){ var d=document.createElement('div'); d.className='k-popup'; d.style.cssText='position:absolute;left:8px;top:36px';
        var ul=document.createElement('ul'); ul.className='k-list'; ['Alpha','Beta'].forEach(function(t){ var li=document.createElement('li'); li.className='k-list-item'; li.textContent=t; ul.appendChild(li) }); d.appendChild(ul); document.body.appendChild(d) })</script>`
    const p = await chrome!.open(enc(html))
    const lists = await ActLists.begin(fake(p), { kind: 'click', ref: '#k' }, undefined)
    await p.input.click('#k')
    const note = await lists!.finish()
    lists!.dispose()
    expect(note?.text).toContain('2 options: "Alpha" | "Beta"')
    await p.close()
  })
  run('a combobox input that opened nothing on click gets ONE ArrowDown, which opens the list; a plain input gets none', async () => {
    const html = `<input id=rs class="select__input" role=combobox aria-expanded=false><input id=plain>
      <script>document.getElementById('rs').addEventListener('keydown',function(e){ if(e.key==='ArrowDown'&&!document.getElementById('menu')){ var m=document.createElement('div'); m.id='menu'; m.className='select__menu'; m.style.cssText='position:absolute;left:8px;top:36px';
        ['One','Two','Three'].forEach(function(t){ var o=document.createElement('div'); o.className='select__option'; o.textContent=t; m.appendChild(o) }); document.body.appendChild(m) } })
      document.getElementById('plain').addEventListener('keydown',function(e){ (window.log=window.log||[]).push(e.key) })</script>`
    const p = await chrome!.open(enc(html))
    const target = { role: 'combobox', tagName: 'input', name: '', ref: '#rs', backendNodeId: 0, isCredentialField: false, isPaymentField: false } as never
    const lists = await ActLists.begin(fake(p), { kind: 'click', ref: '#rs' }, target)
    await p.input.click('#rs')
    await lists!.probe('click', gate)
    const note = await lists!.finish()
    lists!.dispose()
    expect(note?.text).toContain('3 options: "One" | "Two" | "Three"')
    const plain = await ActLists.begin(fake(p), { kind: 'click', ref: '#plain' }, { role: 'textbox', tagName: 'input' } as never)
    await p.input.click('#plain')
    await plain!.probe('click', gate)
    plain!.dispose()
    expect(await p.log()).toEqual([])
    await p.close()
  })
  run('a click that opens nothing reports nothing', async () => {
    const p = await chrome!.open(enc('<button id=b>Hello</button>'))
    const lists = await ActLists.begin(fake(p), { kind: 'click', ref: '#b' }, undefined)
    await p.input.click('#b')
    expect(await lists!.finish()).toBeUndefined()
    lists!.dispose()
    await p.close()
  })
  run('option text a scrubber would change, or that looks like a card number, is shown as (text hidden), never as text', async () => {
    const text = describeList({ texts: ['Visa 4111 1111 1111 1111', 'ok', 'MySecretValue'], moreRows: 0, picker: false, empty: false }, () => true, (t) => t.replace('MySecretValue', '[secret]'))
    expect(text).toContain('"ok"')
    expect(text).not.toContain('4111')
    expect(text).not.toContain('MySecretValue')
    expect(text.match(/\(text hidden\)/g)?.length).toBe(2)
  })
})

describe('EXEC5a 1: act select on a role-less custom dropdown', () => {
  run('plural / singular stem matches, the placeholder and loading rows are never chosen, the control shows the choice', async () => {
    const p = await chrome!.open(enc(S2))
    const r = await selectCustom(fake(p), '#s2', 'blue', gate, describe_)
    expect(r?.text).toContain('Selected "Blues"')
    expect(r?.extra.via).toBe('watched-list')
    expect(await p.evaluate<string>("document.getElementById('v').value")).toBe('Blues')
    await p.close()
  })
  run('"Other" is taken only when the text is absent, and the result says so; "Please select" is not a match for "select"', async () => {
    const p = await chrome!.open(enc(S2))
    const r = await selectCustom(fake(p), '#s2', 'Purple', gate, describe_)
    expect(r?.text).toContain('the list\'s "Other" row was chosen')
    expect(r?.extra.usedOther).toBe(true)
    await p.close()
    const q = await chrome!.open(enc(S2))
    await q.evaluate("window.ROWS=['Please select','Red','Green']")
    const e = await failure(selectCustom(fake(q), '#s2', 'Purple', gate, describe_))
    expect(e.message).toContain('No option matches')
    expect(await q.evaluate<boolean>("!document.getElementById('res')")).toBe(true) // the failed step closed the list it opened
    expect(await q.evaluate<string>("document.getElementById('v').value")).toBe('')
    await q.close()
  })
  run('two equally good matches are refused, nothing is clicked, the list is closed again', async () => {
    const p = await chrome!.open(enc(S2))
    await p.evaluate("window.ROWS=['Red wine','Red shirt','Green']")
    const e = await failure(selectCustom(fake(p), '#s2', 'Red', gate, describe_))
    expect(e.message).toContain('More than one option matches')
    expect(await p.evaluate<boolean>("!document.getElementById('res')")).toBe(true)
    expect(await p.evaluate<string>("document.getElementById('v').value")).toBe('')
    await p.close()
  })
})

describe('EXEC5a 1: cascade path and date-picker walk', () => {
  const CASCADE = `<style>ul{position:absolute;margin:0;padding:0;list-style:none;border:1px solid #888;background:#fff} li{padding:4px 10px}</style>
<a id=c class="select2-choice" style="display:inline-block;padding:6px">Category</a><input type=hidden id=v>
<script>
var c=document.getElementById('c');
function mk(id,left,rows,onpick){ var ul=document.createElement('ul'); ul.id=id; ul.className='select2-results'; ul.style.cssText='left:'+left+'px;top:40px';
  rows.forEach(function(t){ var li=document.createElement('li'); li.className='select2-result'; li.textContent=t; li.addEventListener('click',function(){ onpick(t,ul) }); ul.appendChild(li) }); document.body.appendChild(ul) }
c.addEventListener('click',function(){ if(document.getElementById('l1'))return;
  mk('l1',8,['Electronics','Garden'],function(t){ if(t==='Electronics'){ setTimeout(function(){ mk('l2',90,['Phones','Cameras'],function(t2,u2){ document.getElementById('v').value='Electronics>'+t2; document.getElementById('l1').remove(); u2.remove() }) },50) } }) });
</script>`
  run('"Electronics > Phones" is picked level by level from the list that appeared after the previous pick', async () => {
    const p = await chrome!.open(enc(CASCADE))
    const r = await selectCustom(fake(p), '#c', 'Electronics > Phones', gate, describe_)
    expect(r?.extra.via).toBe('cascade')
    expect(r?.extra.levels).toBe(2)
    expect(await p.evaluate<string>("document.getElementById('v').value")).toBe('Electronics>Phones')
    await p.close()
  })
  const PICKER = (nav: boolean) => `<style>body{margin:0;padding:8px} #pk{display:none;position:absolute;left:8px;top:40px;border:1px solid #888;background:#fff} td{padding:3px 6px}</style>
<input id=d type=text readonly><div id=pk class="my-datepicker">${nav ? '<button class=prev>&lt;</button>' : ''}<span id=cap></span>${nav ? '<button class=next>&gt;</button>' : ''}<table><tbody id=days></tbody></table></div>
<script>
var names=['January','February','March','April','May','June','July','August','September','October','November','December'], y=2027, m=2;
function render(){ document.getElementById('cap').textContent=names[m]+' '+y; var h='<tr><td class="old day">28</td><td class="old day">29</td><td class="old day">30</td>'; for(var i=1;i<=28;i++){ h+='<td class="day">'+i+'</td>'; if((i+3)%7===0)h+='</tr><tr>' } h+='</tr>'; document.getElementById('days').innerHTML=h }
render();
document.getElementById('d').addEventListener('click',function(){ document.getElementById('pk').style.display='block' });
document.getElementById('pk').addEventListener('click',function(e){ var t=e.target;
  if(t.className==='prev'){ m--; if(m<0){m=11;y--} render() } else if(t.className==='next'){ m++; if(m>11){m=0;y++} render() }
  else if(t.classList.contains('day')&&!t.classList.contains('old')){ document.getElementById('d').value=y+'-'+(m+1)+'-'+t.textContent; document.getElementById('pk').style.display='none' } });
</script>`
  run('a date two months ahead: the walk reads the picker caption, clicks next twice and the day (outside-month days with the same number are not clicked)', async () => {
    const p = await chrome!.open(enc(PICKER(true)))
    const r = await selectCustom(fake(p), '#d', '2027-05-12', gate, describe_)
    expect(r?.extra.via).toBe('date-picker')
    expect(r?.extra.steps).toBe(2)
    expect(await p.evaluate<string>("document.getElementById('d').value")).toBe('2027-5-12')
    await p.close()
    const q = await chrome!.open(enc(PICKER(true)))
    await selectCustom(fake(q), '#d', '28 March 2027', gate, describe_)
    expect(await q.evaluate<string>("document.getElementById('d').value")).toBe('2027-3-28') // the real 28, not the greyed "28" of the previous month
    await q.close()
  })
  run('a picker with no way to move to the month: the date is typed directly (editable field) or refused (readonly)', async () => {
    const html = PICKER(false).replace(' readonly', '')
    const p = await chrome!.open(enc(html))
    const r = await selectCustom(fake(p), '#d', '2027-09-03', gate, describe_)
    expect(r?.extra.via).toBe('typed-date')
    expect(await p.evaluate<string>("document.getElementById('d').value")).toBe('2027-09-03')
    await p.close()
    const q = await chrome!.open(enc(PICKER(false)))
    const e = await failure(selectCustom(fake(q), '#d', '2027-09-03', gate, describe_))
    expect(e.message).toContain('could not be walked')
    await q.close()
  })
})

describe('EXEC5a: the options of a sensitive select are never printed', () => {
  run('a native select with hideValues: a refusal lists no option and does not echo the asked value (saved cards, accounts)', async () => {
    const p = await chrome!.open(enc('<select id=card><option>Visa ending 4242</option><option>Mastercard ending 1881</option></select>'))
    const plain = await failure(p.input.selectOption('#card', 'amex'))
    expect(plain.message).toContain('Visa ending 4242') // an ordinary select lists its options (EXEC4)
    const hidden = await failure(p.input.selectOption('#card', 'amex', { hideValues: true }))
    expect(hidden.message).not.toContain('Visa')
    expect(hidden.message).not.toContain('4242')
    expect(hidden.message).not.toContain('amex')
    expect(hidden.message).toContain('(masked)')
    await p.close()
  })
})
