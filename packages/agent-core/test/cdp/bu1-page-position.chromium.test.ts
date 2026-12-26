// BU1 (R101) in a REAL Chromium: the page view says where the screen is on the page (pages above / below), how far every scrollable container is scrolled, and does not offer controls
// that a custom modal is painted over. The pages are our own fixtures (browser-use's tests are units of its serializer, ported in page-geometry.test.ts); the numbers come from Chromium's
// own DOMSnapshot, the same source the original reads. Timing of the extra capture on three large pages is printed at the end.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { Input } from '../../src/cdp/input/input'
import { FrameRegistry } from '../../src/cdp/observer/frames'
import { Observer } from '../../src/cdp/observer/observer'
import { viewHeader } from '../../src/cdp/observer/page-geometry'
import { setWindowedSnapshot } from '../../src/cdp/windowed/switch'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
let server: { url(name: string): string; close(): Promise<void> } | undefined
beforeAll(async () => {
  chrome = await realChromium()
  if (chrome) server = await serve()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await server?.close()
})
afterEach(() => {
  setWindowedSnapshot(undefined)
  delete process.env.ACIRA_PAGE_GEOMETRY
})

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (ctx) => {
    if (!chrome || !server) return ctx.skip()
    await fn()
  }, timeout)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SECTION = (n: number) => `<section style="height:900px;border-bottom:1px solid #ccc"><h2>Part ${n}</h2><a href="#p${n}">Link in part ${n}</a></section>`
const LONG = `<!doctype html><title>Long</title><style>body{margin:0;font:14px sans-serif}</style>${[1, 2, 3, 4].map(SECTION).join('')}`

// a fixed layout: a header, a results list that scrolls inside, a side panel that scrolls too; the page itself does not scroll
const LAYOUT = `<!doctype html><title>Layout</title><style>
html,body{margin:0;height:100%;overflow:hidden;font:14px sans-serif}
header{position:fixed;top:0;left:0;right:0;height:50px;background:#eee}
#results{position:fixed;top:50px;left:0;width:600px;height:500px;overflow:auto;background:#fff}
#side{position:fixed;top:50px;left:620px;width:300px;height:200px;overflow-y:auto;background:#fff}
#wide{position:fixed;top:300px;left:620px;width:300px;height:80px;overflow-x:auto;background:#fff}
#wide div{width:1200px;height:40px}
.row{height:40px}
</style><header><button id=top>Top button</button></header>
<div id=results>${Array.from({ length: 60 }, (_, i) => `<div class=row><a href="#r${i}">Result ${i}</a></div>`).join('')}</div>
<div id=side>${Array.from({ length: 30 }, (_, i) => `<div class=row><button>Filter ${i}</button></div>`).join('')}</div>
<div id=wide><div><button>Wide one</button></div></div>`

const FORM = `<label>Name <input id=name></label><label>City <input id=city></label><button id=save>Save form</button><a href="#more">More info</a>`
const MODAL = `<!doctype html><title>Modal</title><style>body{margin:0;font:14px sans-serif;background:#fff} #app{padding:20px}
#backdrop{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10}
#dialog{position:fixed;top:100px;left:200px;width:400px;height:200px;background:#fff;z-index:11;padding:10px}</style>
<div id=app>${FORM}</div>
<div id=backdrop></div><div id=dialog><p>Sign in to save</p><button id=ok>Sign in</button><button id=close onclick="document.getElementById('backdrop').remove();document.getElementById('dialog').remove()">Close dialog</button></div>`
const STICKY = `<!doctype html><title>Sticky</title><style>body{margin:0;font:14px sans-serif} #bar{position:sticky;top:0;height:60px;background:#222;color:#fff;z-index:5}
.pad{height:700px}</style><div id=bar><button id=menu>Menu</button></div><div class=pad></div><label>Email <input id=email></label><button id=send>Send now</button><div class=pad></div>`
const SELECT = `<!doctype html><title>Select</title><label>Size <select id=size><option>Small<option selected>Medium<option>Large<option disabled>Huge</select></label>`
const TRANSPARENT = `<!doctype html><title>Transparent</title><style>body{margin:0;font:14px sans-serif} #glass{position:fixed;inset:0;z-index:10;background:transparent}
#ghost{position:fixed;inset:0;z-index:9;background:#fff;pointer-events:none;opacity:1} #faint{position:fixed;inset:0;z-index:8;background:#000;opacity:.1}</style>
<div style="padding:20px">${FORM}</div><div id=glass></div><div id=ghost></div><div id=faint></div>`

async function serve(): Promise<NonNullable<typeof server>> {
  const http = await import('node:http')
  const big = (n: number) =>
    `<!doctype html><title>Big ${n}</title><style>body{margin:0;font:12px sans-serif}.c{display:inline-block;width:150px;height:30px;border:1px solid #ccc;background:#fff}</style>` +
    Array.from({ length: n }, (_, i) => `<div class=c><a href="#i${i}">Item ${i}</a> <span>text ${i}</span></div>`).join('')
  const pages: Record<string, string> = { 'long.html': LONG, 'layout.html': LAYOUT, 'modal.html': MODAL, 'sticky.html': STICKY, 'transparent.html': TRANSPARENT, 'select.html': SELECT, 'big1.html': big(800), 'big2.html': big(2000), 'big3.html': big(3000) }
  const s = http.createServer((req, res) => {
    const html = pages[decodeURIComponent((req.url ?? '/').split('?')[0]!.replace(/^\//, ''))]
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html ?? 'not found')
  })
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  const port = (s.address() as { port: number }).port
  return { url: (name) => `http://localhost:${port}/${name}`, close: () => new Promise<void>((resolve) => s.close(() => resolve())) }
}

interface Opened {
  p: RealPage
  observer: Observer
}
async function open(name: string): Promise<Opened> {
  const url = server!.url(name)
  const p = await chrome!.open(url, { sessions: true, viewport: { width: 1000, height: 700 } })
  const frames = new FrameRegistry(p.transport)
  await frames.enable()
  await sleep(300)
  const port: any = { getSession: async () => ({ session: p.api, sessionId: '', url }), currentUrl: async () => url }
  return { p, observer: new Observer(port, frames) }
}
/** What the model reads first: the header, then the outline. */
async function view(observer: Observer): Promise<{ header: string; text: string; all: string }> {
  const snap = await observer.snapshot()
  const header = viewHeader(snap)
  return { header, text: snap.text, all: `${header}\n${snap.text}` }
}
const scrollTo = async (p: RealPage, y: number) => {
  await p.evaluate(`window.scrollTo(0, ${y})`)
  await sleep(150)
}

describe('BU1 page position, scroll facts and covered controls, real Chromium', () => {
  run('a long page: the header is right at the top, in the middle and at the bottom', async () => {
    const { p, observer } = await open('long.html')
    const total = Number(await p.evaluate<number>('document.documentElement.scrollHeight')) / 700
    const top = await view(observer)
    expect(top.header, top.header).toContain('0.0 pages above')
    expect(top.header).toContain(`${(total - 1).toFixed(1)} pages below`)
    expect(top.header).toContain(`the page is ${total.toFixed(1)} pages tall`)
    expect(top.header).toContain('you are at 0%')
    expect(top.header).toContain('top of the page')
    expect(top.header).toContain('More content below: scroll down')
    await scrollTo(p, 1400)
    const mid = await view(observer)
    expect(mid.header, mid.header).toContain('2.0 pages above')
    expect(mid.header).toContain('middle of the page')
    await scrollTo(p, 100000)
    const end = await view(observer)
    expect(end.header, end.header).toContain('0.0 pages below')
    expect(end.header).toContain('bottom of the page')
    expect(end.header).not.toContain('More content below')
    // the header is not part of the outline text: a scroll alone is not a page change for the diff
    expect(top.text).toBe(mid.text)
    await p.close()
  })

  run('a scrollable results list in a fixed layout shows its own scroll facts; so do the side panel and a wide strip', async () => {
    const { p, observer } = await open('layout.html')
    const { header, text } = await view(observer)
    // the page itself does not scroll: nothing above, nothing below
    expect(header).toContain('0.0 pages above, 0.0 pages below')
    const results = text.split('\n').find((l) => l.includes('[scrollable]') && /scroll: 0\.0 pages above, [1-9]\.\d below/.test(l))
    expect(results, text).toBeTruthy()
    const lines = text.split('\n').filter((l) => l.includes('(scroll: '))
    expect(lines.length).toBeGreaterThanOrEqual(3)
    expect(lines.some((l) => /horizontal 0%/.test(l)), lines.join('\n')).toBe(true)
    // scroll the list: its line moves
    await p.evaluate(`document.getElementById('results').scrollTop = 1000`)
    await sleep(150)
    const after = await view(observer)
    expect(after.text.split('\n').some((l) => /scroll: [1-9]\.\d pages above/.test(l))).toBe(true)
    await p.close()
  })

  run('a custom modal over a form: the form is not offered, the modal is, and after closing it the form returns', async () => {
    const { p, observer } = await open('modal.html')
    const before = await view(observer)
    expect(before.text, before.text).toContain('"Sign in"')
    expect(before.text).toContain('"Close dialog"')
    expect(before.text).not.toContain('Save form')
    expect(before.text).not.toContain('"Name')
    expect(before.header, before.header).toMatch(/\d+ controls are not listed: something .* is painted over them/)
    // the hidden controls have no ref
    expect(before.text).not.toMatch(/Save form[^\n]*ref=/)
    await p.evaluate(`document.getElementById('close').click()`)
    await sleep(200)
    const after = await view(observer)
    expect(after.text, after.text).toContain('Save form')
    expect(after.text).toContain('"Name')
    expect(after.text).not.toContain('Close dialog')
    expect(after.header).not.toContain('not listed')
    await p.close()
  })

  run('a sticky header hides only what is under it, not the page; transparent, click-through and faint overlays hide nothing', async () => {
    const sticky = await open('sticky.html')
    const s = await view(sticky.observer)
    expect(s.text).toContain('"Menu"')
    expect(s.text).toContain('"Email')
    expect(s.text).toContain('Send now')
    expect(s.header).not.toContain('not listed')
    await sticky.p.close()
    const t = await open('transparent.html')
    const v = await view(t.observer)
    for (const needle of ['"Name', '"City', 'Save form', 'More info']) expect(v.text, v.text).toContain(needle)
    expect(v.header).not.toContain('not listed')
    await t.p.close()
  })

  run('a control scrolled under a sticky header is covered, and returns when scrolled out from under it', async () => {
    const { p, observer } = await open('sticky.html')
    // put the email field exactly under the 60 px bar
    const y = Number(await p.evaluate<number>(`document.getElementById('email').getBoundingClientRect().top + window.scrollY - 20`))
    await scrollTo(p, y)
    const under = await view(observer)
    expect(under.text, under.text).not.toContain('"Email')
    await scrollTo(p, y - 300)
    const clear = await view(observer)
    expect(clear.text).toContain('"Email')
    await p.close()
  })

  run('a native select answers with its options (read only) and the page view is told when a ref is out of date', async () => {
    const { p, observer } = await open('select.html')
    const url = server!.url('select.html')
    const port: any = { getSession: async () => ({ session: p.api, sessionId: '', url }), currentUrl: async () => url }
    const input = new Input(observer as never, port)
    const { text } = await observer.snapshot()
    const ref = /"Size[^\n]*\[ref=(e\d+)\]/.exec(text)![1]!
    const listed = await input.listSelectOptions(ref)
    expect(listed).toMatchObject({ options: ['Small', 'Medium', 'Large'], count: 3, current: 'Medium', multiple: false })
    expect(await p.evaluate<string>("document.getElementById('size').value")).toBe('Medium') // nothing was changed
    await expect(observer.resolveRef('e999')).rejects.toThrow(/page view you are using is out of date/)
    await p.evaluate("document.getElementById('size').closest('label').remove()")
    await expect(observer.resolveRef(ref)).rejects.toThrow(/page view is out of date/)
    await p.close()
  })

  run('example page view (printed): a modal over a form, before and after closing it', async () => {
    const { p, observer } = await open('modal.html')
    const before = await view(observer)
    await p.evaluate("document.getElementById('close').click()")
    await sleep(200)
    const after = await view(observer)
    console.log(`BU1 EXAMPLE before:\n${before.all}\n--- after closing the dialog:\n${after.all}`)
    await p.close()
  })

  run('timing: the extra capture on three large pages (printed)', async () => {
    const rows: string[] = []
    for (const name of ['big1.html', 'big2.html', 'big3.html']) {
      const { p, observer } = await open(name)
      const nodes = Number(await p.evaluate<number>('document.getElementsByTagName("*").length'))
      process.env.ACIRA_PAGE_GEOMETRY = '0'
      await observer.snapshot()
      const t0 = Date.now()
      await observer.snapshot()
      const without = Date.now() - t0
      delete process.env.ACIRA_PAGE_GEOMETRY
      await observer.snapshot()
      const t1 = Date.now()
      const withGeo = await observer.snapshot()
      const withMs = Date.now() - t1
      const stats = observer.geometryStats
      rows.push(`${name}: ${nodes} elements, snapshot ${without} ms without, ${withMs} ms with (geometry ${stats?.ms} ms, ${stats?.nodes} nodes, ${stats?.covered} covered, ${stats?.scrollers} scrollers, failed=${stats?.failed} ${stats?.reason ?? ''}); header ${viewHeader(withGeo).length} chars`)
      expect(viewHeader(withGeo)).toContain('pages below')
      await p.close()
    }
    console.log(`BU1 TIMING\n${rows.join('\n')}`)
  }, 180_000)
})
