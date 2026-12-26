// The windowed outline (internal switch, off by default) in a REAL Chromium, on three large real-shaped pages: a product listing with 3,000+ cards, a virtualized mail list, and a checkout
// form with a same-origin frame, a cross-origin frame, a shadow root, a div-button and secret fields. The outline is built by the vendored page-perception code
// (vendor/nanobrowser-perception); every ref goes through this product's own observer table and Input. Also measures the old outline against the new one (printed as a table).
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { Input } from '../../src/cdp/input/input'
import { FrameRegistry } from '../../src/cdp/observer/frames'
import { Observer } from '../../src/cdp/observer/observer'
import { buildSnapshotView, DEFAULT_SNAPSHOT_TOKENS, takeChunk } from '../../src/cdp/snapshot/view'
import { setWindowedSnapshot, windowedSnapshotMode } from '../../src/cdp/windowed/switch'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
let server: { url(name: string): string; origin2: string; close(): Promise<void> } | undefined
beforeAll(async () => {
  chrome = await realChromium()
  if (chrome) server = await serve()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await server?.close()
})
afterEach(() => setWindowedSnapshot(undefined))

const run = (name: string, fn: () => Promise<void>, timeout = 90_000) =>
  test(name, async (ctx) => {
    if (!chrome || !server) return ctx.skip()
    await fn()
  }, timeout)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------------------------------------- pages

const CARDS = 3200
const LISTING = `<!doctype html><title>Shop: all products</title><style>body{margin:0;font:14px sans-serif} article{height:100px;border-bottom:1px solid #ccc;box-sizing:border-box;padding:8px}</style>
<h1>All products</h1><main id=m></main>
<script>
window.__added=0;
const parts=[];for(let i=1;i<=${CARDS};i++)parts.push('<article><h3>Product '+i+'</h3><p>A description of product '+i+' with a few words.</p><button onclick="window.__added='+i+'">Add to cart '+i+'</button> <a href="#p'+i+'">Details '+i+'</a></article>');
document.getElementById('m').innerHTML=parts.join('');
</script>`

const INBOX = `<!doctype html><title>Inbox</title><style>body{margin:0;font:14px sans-serif} #list{height:600px;overflow:auto;position:relative;border:1px solid #888}</style>
<h1>Inbox</h1><div id=list role=list><div id=spacer style="height:60000px"></div></div>
<script>
window.__opened=-1;const ROW=60,N=1000;const list=document.getElementById('list');
function render(){const first=Math.floor(list.scrollTop/ROW);list.querySelectorAll('.row').forEach(r=>r.remove());
 for(let i=first;i<Math.min(N,first+14);i++){const r=document.createElement('div');r.className='row';r.setAttribute('role','listitem');r.style.cssText='position:absolute;left:0;right:0;height:56px;top:'+(i*ROW)+'px';
  r.innerHTML='<button onclick="window.__opened='+i+'">Open mail '+i+'</button> <span>Subject line number '+i+'</span> <button>Archive mail '+i+'</button>';list.appendChild(r)}}
list.addEventListener('scroll',render);render();
</script>`

const PROMO = `<!doctype html><title>promo</title><label>Promo code <input id=code></label><button onclick="window.__promo=1">Apply promo</button>`
const PAY = `<!doctype html><title>pay</title><button onclick="window.__paid=1">Pay now</button><input aria-label="Card holder">`
const checkout = (origin2: string): string => `<!doctype html><title>Checkout</title><style>body{font:14px sans-serif} .btn{cursor:pointer;display:inline-block;padding:6px;border:1px solid #444}</style>
<h1>Checkout</h1>
<form id=f onsubmit="return false">
<label>Full name <input name=name autocomplete=name></label><br>
<label>Email <input type=email name=email></label><br>
<label>Password <input type=password id=pw value="hunter2-secret-value"></label><br>
<label>Card number <input id=cc autocomplete=cc-number value="4111111111111111"></label><br>
<label>Security code <input id=cvc autocomplete=cc-csc value="737"></label><br>
<label>One-time code <input id=otp autocomplete=one-time-code value="918273"></label><br>
<label>Card number (again) <input name=card2 value="5555555555554444"></label><br>
<label>Verification code <input name=vcode value="55667788"></label><br>
<p id=note>My card is 4111 1111 1111 1111 and my pin is fine.</p>
<select name=country><option>France</option><option>Germany</option></select><br>
<button id=place type=button onclick="window.__placed=1">Place order</button>
</form>
<div id=fake class=btn>Apply gift card</div>
<my-widget></my-widget>
<script>
window.__gift=0;document.getElementById('fake').addEventListener('click',()=>{window.__gift=1});
customElements.define('my-widget',class extends HTMLElement{constructor(){super();const r=this.attachShadow({mode:'open'});r.innerHTML='<button>Shadow buy</button>';r.querySelector('button').addEventListener('click',()=>{window.__shadow=1})}});
</script>
<iframe name=promo src="/promo.html" width=420 height=90></iframe>
<iframe name=pay src="${origin2}/pay.html" width=420 height=90></iframe>`

async function serve(): Promise<NonNullable<typeof server>> {
  const http = await import('node:http')
  let port = 0
  const pages = (): Record<string, string> => ({ 'listing.html': LISTING, 'inbox.html': INBOX, 'promo.html': PROMO, 'pay.html': PAY, 'checkout.html': checkout(`http://127.0.0.1:${port}`) })
  const s = http.createServer((req, res) => {
    const html = pages()[decodeURIComponent((req.url ?? '/').split('?')[0]!.replace(/^\//, ''))]
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html ?? 'not found')
  })
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  port = (s.address() as { port: number }).port
  return { url: (name) => `http://localhost:${port}/${name}`, origin2: `http://127.0.0.1:${port}`, close: () => new Promise<void>((resolve) => s.close(() => resolve())) }
}

interface Opened {
  p: RealPage
  observer: Observer
  input: Input
  frames: FrameRegistry
}
async function open(name: string, expectOopif = false): Promise<Opened> {
  const url = server!.url(name)
  const p = await chrome!.open(url, { sessions: true, viewport: { width: 1000, height: 700 } })
  const frames = new FrameRegistry(p.transport)
  await frames.enable()
  if (expectOopif) for (let i = 0; i < 50 && frames.oopifFrames().length === 0; i++) await sleep(100)
  await sleep(300)
  const port: any = { getSession: async () => ({ session: p.api, sessionId: '', url }), currentUrl: async () => url }
  const observer = new Observer(port, frames)
  return { p, observer, frames, input: new Input(observer as never, port) }
}
const refOf = (text: string, needle: string): string => {
  const line = text.split('\n').find((l) => l.includes(needle) && /\[ref=e\d+\]/.test(l))
  if (!line) throw new Error(`no ref line for ${needle}`)
  return /\[ref=(e\d+)\]/.exec(line)![1]!
}

// ---------------------------------------------------------------------------------------------- tests

describe('windowed outline (switch ON), real Chromium', () => {
  run('the switch is off by default: the outline is the old one, no position header', async () => {
    expect(windowedSnapshotMode()).toBeUndefined()
    const { p, observer } = await open('checkout.html')
    const snap = await observer.snapshot()
    expect(snap.text).not.toMatch(/^# /m)
    expect(snap.text).toContain('Place order')
    expect(observer.windowedStats).toBeUndefined()
    await p.close()
  })

  run('an action through a ref of the new outline works (trusted input path of the observer and Input)', async () => {
    setWindowedSnapshot('near')
    const { p, observer, input } = await open('checkout.html', true)
    const snap = await observer.snapshot()
    expect(snap.text.split('\n')[0]).toMatch(/^# Checkout · http:\/\/localhost:\d+\/checkout\.html · viewport 0–\d+ of \d+ px/)
    const ref = refOf(snap.text, 'button "Place order"')
    expect(snap.refs.get(ref)?.role).toBe('button')
    await input.click(ref)
    expect(await p.evaluate('window.__placed')).toBe(1)
    await p.close()
  })

  run('a div-button with a click listener (layout signal), a shadow-root button, a same-origin frame and a cross-origin frame are in the outline and act', async () => {
    setWindowedSnapshot('near')
    const { p, observer, input } = await open('checkout.html', true)
    const snap = await observer.snapshot()
    const text = snap.text
    await input.click(refOf(text, 'Apply gift card'))
    expect(await p.evaluate('window.__gift')).toBe(1)
    await input.click(refOf(text, 'Shadow buy'))
    expect(await p.evaluate('window.__shadow')).toBe(1)
    const promo = refOf(text, 'Apply promo')
    const pay = refOf(text, 'Pay now')
    expect(snap.refs.get(promo)?.frameId).toBeDefined()
    expect(snap.refs.get(pay)?.frameId).toBeDefined()
    await input.click(promo)
    await input.click(pay)
    const frameVal = async (url: string, expr: string): Promise<unknown> => {
      const f = p.page.frames().find((fr: any) => fr.url().includes(url))
      return f ? f.evaluate(expr) : undefined
    }
    expect(await frameVal('/promo.html', 'window.__promo')).toBe(1)
    expect(await frameVal('/pay.html', 'window.__paid')).toBe(1)
    await p.close()
  })

  run('a secret field value never appears: password, card number, security code, one-time code (outline, ref names, header)', async () => {
    setWindowedSnapshot('near')
    const { p, observer } = await open('checkout.html', true)
    for (const full of [false, true]) {
      const snap = await observer.snapshot({ full })
      for (const secret of ['hunter2-secret-value', '4111111111111111', '4111 1111 1111 1111', '918273', '"737"', '5555555555554444', '55667788']) expect(snap.text, secret).not.toContain(secret)
      for (const entry of snap.refs.byRef.values()) expect(`${entry.role} ${entry.name}`).not.toMatch(/hunter2|4111|918273/)
      expect(snap.text).toContain('Card number')
    }
    await p.close()
  })

  run('an element scrolled out of the window is not shown, its omission is stated, and it is found and acted on after scrolling', async () => {
    setWindowedSnapshot('near')
    const { p, observer, input } = await open('listing.html')
    const first = await observer.snapshot()
    expect(first.text).toContain('Add to cart 1')
    expect(first.text).not.toContain('Add to cart 3000')
    expect(first.text).toMatch(/# … \d+ more actionable elements below the window\./)
    expect(first.text).toMatch(/viewport 0–700 of \d+ px/)
    // a ref the model was never shown does not exist in the table
    expect(first.refs.size).toBeLessThan(200)
    await p.evaluate(`window.scrollTo(0, ${2999 * 100 - 100})`)
    await sleep(300)
    const next = await observer.snapshot()
    expect(next.text).toContain('Add to cart 3000')
    expect(next.text).toMatch(/more actionable elements above the window/)
    await input.click(refOf(next.text, 'button "Add to cart 3000"'))
    expect(await p.evaluate('window.__added')).toBe(3000)
    // the whole-page read (a search over the page) still sees every element
    const all = await observer.snapshot({ full: true })
    expect(all.text).toContain('Add to cart 1"')
    expect(all.refs.size).toBeGreaterThanOrEqual(CARDS * 2)
    await p.close()
  })

  run('a virtualized list: the rendered rows are in the outline and a ref survives into the next snapshot of the same page', async () => {
    setWindowedSnapshot('near')
    const { p, observer, input } = await open('inbox.html')
    const snap = await observer.snapshot()
    expect(snap.text).toContain('Open mail 0')
    await input.click(refOf(snap.text, 'button "Open mail 3"'))
    expect(await p.evaluate('window.__opened')).toBe(3)
    await p.evaluate('document.getElementById("list").scrollTop = 30000')
    await sleep(300)
    const after = await observer.snapshot()
    expect(after.text).toContain('Open mail 500')
    expect(after.text).not.toContain('Open mail 3"')
    await p.close()
  })
})

// ---------------------------------------------------------------------------------------------- measurement

describe('measurement: old outline against the windowed outline', () => {
  run('table: build time, characters, reachable elements (printed)', async () => {
    const rows: string[] = []
    const pages: Array<[string, string, boolean]> = [
      ['listing (3,200 cards)', 'listing.html', false],
      ['inbox (virtualized)', 'inbox.html', false],
      ['checkout (frames)', 'checkout.html', true],
    ]
    for (const [label, file, oopif] of pages) {
      const { p, observer } = await open(file, oopif)
      const result: Record<string, { split: string; ms: number; full: number; model: number; refs: number; keys: Set<string>; labels: Map<string, string> }> = {}
      for (const [mode, setting] of [['old', 'off'], ['window near', 'near'], ['window page', 'page']] as const) {
        setWindowedSnapshot(setting)
        const times: number[] = []
        const opts = mode === 'window page' ? { full: true } : {}
        let snap = await observer.snapshot(opts)
        for (let i = 0; i < 3; i++) {
          const t = performance.now()
          snap = await observer.snapshot(opts)
          times.push(performance.now() - t)
        }
        times.sort((a, b) => a - b)
        const view = buildSnapshotView(snap.text, 'compact', snap.url)
        const chunk = takeChunk(view, DEFAULT_SNAPSHOT_TOKENS)
        const keys = new Set<string>()
        const labels = new Map<string, string>()
        for (const e of snap.refs.byRef.values()) {
          const k = `${e.frameId ?? ''}|${e.backendNodeId}`
          keys.add(k)
          labels.set(k, `${e.role} "${e.name.slice(0, 40)}"`)
        }
        const st = observer.windowedStats
        result[mode] = { split: st ? `capture ${st.captureMs} + build ${st.buildMs}` : '', ms: Math.round(times[1]!), full: snap.text.length, model: chunk.text.length, refs: snap.refs.size, keys, labels }
      }
      const old = result.old!
      const near = result['window near']!
      const page = result['window page']!
      const onlyOld = [...old.keys].filter((k) => !page.keys.has(k)).map((k) => old.labels.get(k)!)
      const onlyNew = [...page.keys].filter((k) => !old.keys.has(k)).map((k) => page.labels.get(k)!)
      rows.push(
        `${label} | old: ${old.ms} ms, ${old.full} chars full, ${old.model} chars first chunk, ${old.refs} refs | window near: ${near.ms} ms (${near.split}), ${near.full} chars, ${near.model} chars first chunk, ${near.refs} refs | window whole page: ${page.ms} ms (${page.split}), ${page.full} chars, ${page.refs} refs`,
        `   in old, not in new (whole page): ${onlyOld.length} ${JSON.stringify(onlyOld.slice(0, 8))}`,
        `   in new (whole page), not in old: ${onlyNew.length} ${JSON.stringify(onlyNew.slice(0, 8))}`,
      )
      await p.close()
    }
    console.log(`\nWINDOWED-MEASURE\n${rows.join('\n')}\n`)
    expect(rows.length).toBe(9)
  }, 300_000)
})
