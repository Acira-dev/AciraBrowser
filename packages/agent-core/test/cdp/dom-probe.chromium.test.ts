// The adapter over the vendored page script (cdp/dom-probe.ts, vendor/skyvern-dom) in a REAL Chromium: a dropdown inside a shadow root is found, reading leaves the page untouched
// (no attribute, no global, no request), a sensitive field never reaches the output, and the element tree is built on three large pages (timing is printed).
// Skips (does not pass) when this machine has no Chromium.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { DomProbe } from '../../src/cdp/dom-probe'
import { ListWatch } from '../../src/cdp/list-watch'
import { findCursorHits } from '../../src/cdp/observer/cursor-augment'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`
const objectIdOf = async (p: { api: any }, expression: string): Promise<string> => {
  const r = (await p.api.Runtime.evaluate({ expression, returnByValue: false })) as { result?: { objectId?: string } }
  if (!r.result?.objectId) throw new Error('no element for ' + expression)
  return r.result.objectId
}

const SHADOW = `<div id=host></div><script>
var sr=document.getElementById('host').attachShadow({mode:'open'});
sr.innerHTML='<button id=b>Pick one</button><div id=slot></div>';
sr.getElementById('b').addEventListener('click',function(){ var ul=document.createElement('ul'); ['Alpha','Beta','Gamma'].forEach(function(t){var li=document.createElement('li');li.textContent=t;ul.appendChild(li)}); sr.getElementById('slot').appendChild(ul) });
</script>`

const PLAIN = `<style>ul{position:absolute;left:10px;top:44px;margin:0;padding:0;list-style:none}</style><a id=s2 class="select2-choice" tabindex=-1>Choose</a><input id=pw type=password value="hunter2-secret">
<script>document.getElementById('s2').addEventListener('click',function(){ var ul=document.createElement('ul'); ['Red','Green'].forEach(function(t){var li=document.createElement('li');li.textContent=t;ul.appendChild(li)}); document.body.appendChild(ul) })</script>`

describe('dom-probe: the vendored script behind our adapter', () => {
  run('a dropdown that opens INSIDE a shadow root is found (the observer follows the shadow root of the anchor)', async () => {
    const p = await chrome!.open(enc(SHADOW))
    const anchor = await objectIdOf(p, "document.getElementById('host').shadowRoot.getElementById('b')")
    const watch = await ListWatch.begin(p.api, { objectId: anchor })
    expect(watch).toBeDefined()
    await p.evaluate("document.getElementById('host').shadowRoot.getElementById('b').click()")
    const reading = await watch!.readStable(4_000, () => true)
    watch!.dispose()
    expect(reading?.texts).toEqual(['Alpha', 'Beta', 'Gamma'])
    await p.close()
  })

  // SHADOWROOT1: a web component that puts its list straight under its own root (no wrapper): the root is no element, and the vendored rule for "is this a dropdown" asked it for its role
  run('a dropdown placed directly under the shadow root is found, and the watcher throws nothing in the page', async () => {
    const p = await chrome!.open(enc(SHADOW.replace(/sr\.getElementById\('slot'\)/g, 'sr')))
    const thrown: string[] = []
    await p.api.Runtime.enable({})
    ;(p.api.Runtime as unknown as { on(e: string, f: (x: { exceptionDetails?: { exception?: { description?: string }; text?: string } }) => void): void }).on('exceptionThrown', (x) => thrown.push(String(x.exceptionDetails?.exception?.description ?? x.exceptionDetails?.text)))
    const anchor = await objectIdOf(p, "document.getElementById('host').shadowRoot.getElementById('b')")
    const watch = await ListWatch.begin(p.api, { objectId: anchor })
    await p.evaluate("document.getElementById('host').shadowRoot.getElementById('b').click()")
    const reading = await watch!.readStable(4_000, () => true)
    watch!.dispose()
    expect(await p.evaluate<string>("document.getElementById('host').shadowRoot.lastElementChild.tagName")).toBe('UL')
    expect(thrown).toEqual([])
    expect(reading?.texts).toEqual(['Alpha', 'Beta', 'Gamma'])
    await p.close()
  })

  run('reading leaves the page untouched: no attribute, no global, no extra mutation', async () => {
    const p = await chrome!.open(enc(PLAIN))
    await p.evaluate("window.__m=[]; new MutationObserver(function(rs){rs.forEach(function(x){window.__m.push([x.type,x.attributeName||'',x.target.nodeName])})}).observe(document,{subtree:true,attributes:true,childList:true,characterData:true}); true")
    const probe = DomProbe.for(p.api)
    const watch = await ListWatch.begin(p.api, { backendNodeId: await p.node('#s2') })
    await p.input.click('#s2')
    const reading = await watch!.readStable(4_000, () => true)
    expect(reading?.texts).toEqual(['Red', 'Green'])
    await probe.elementTree({ maxNodes: 100 })
    await probe.widgetHits()
    await probe.isDropdownTrigger({ backendNodeId: await p.node('#s2') })
    await findCursorHits(p.api)
    watch!.dispose()
    await new Promise((r) => setTimeout(r, 300))
    const mutations = await p.evaluate<string[][]>('window.__m')
    // the only thing that changed the page is the page's own click handler: it appended one list (and its rows)
    expect(mutations.filter((m) => m[0] === 'attributes')).toEqual([])
    expect(mutations.every((m) => m[0] === 'childList')).toBe(true)
    expect(await p.evaluate<boolean>("!document.querySelector('[unique_id],[data-skyvern-otp-box],#boundingBoxContainer')")).toBe(true)
    expect(await p.evaluate<string[]>("['_acira','globalIncrementalSession','elementIdCounter','globalHoverStylesMap','buildTreeFromBody','isInteractable'].filter(function(k){return k in window})")).toEqual([])
    await p.close()
  })

  run('no network request leaves the probe: a cross-origin stylesheet is loaded by the page once and never fetched again', async () => {
    const http = await import('node:http')
    let hits = 0
    let port = 0
    const server = http.createServer((req, res) => {
      if (req.url === '/x.css') {
        hits++
        res.writeHead(200, { 'content-type': 'text/css', 'access-control-allow-origin': '*' })
        res.end('a:hover{cursor:pointer}')
      } else {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end(`<link rel=stylesheet href="http://127.0.0.1:${port}/x.css"><a id=s2 class="select2-choice">x</a>`)
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    try {
      // the page is on "localhost", the sheet on "127.0.0.1": another origin, its rules cannot be read, and the script would fetch it (the patched line)
      const p = await chrome!.open(`http://localhost:${port}/page`)
      await p.evaluate("new Promise(function(r){ if(document.readyState==='complete') r(true); else addEventListener('load', function(){ r(true) }) })")
      const before = hits
      expect(before).toBeGreaterThanOrEqual(1)
      expect(await p.evaluate<number>('document.styleSheets.length')).toBe(1)
      const watch = await ListWatch.begin(p.api, { backendNodeId: await p.node('#s2') })
      expect(watch).toBeDefined()
      await DomProbe.for(p.api).widgetHits()
      watch?.dispose()
      await new Promise((r) => setTimeout(r, 300))
      expect(hits).toBe(before)
      await p.close()
    } finally {
      server.close()
    }
  })

  run('a password, a card number and a one-time code never reach the tree; the page text goes through the scrubber', async () => {
    const p = await chrome!.open(
      enc(`<form><label>Name <input id=n value="Alice Example" placeholder="Your name"></label>
      <input type=password value="hunter2-secret" placeholder="Your secret password" aria-label="password field">
      <input name=card autocomplete=cc-number value="4111111111111111" placeholder="Card number on the front">
      <input autocomplete=one-time-code value="123456" placeholder="Code from the text message">
      <select id=s><option>Savings</option><option>Checking</option></select><button type=submit>Pay now</button></form>`),
    )
    const tree = await DomProbe.for(p.api).elementTree({ scrub: (t) => t.replace(/Pay now/g, '[masked]') })
    const json = JSON.stringify(tree)
    for (const secret of ['hunter2-secret', '4111111111111111', '123456', 'Alice Example', 'Your secret password', 'Card number on the front', 'Code from the text message', 'password field']) expect(json, secret).not.toContain(secret)
    expect(json).not.toContain('Pay now')
    expect(json).toContain('[masked]')
    expect(json).toContain('Your name') // an ordinary field keeps its label
    expect(tree.count).toBeGreaterThan(5)
    await p.close()
  })
})

// ---- three large pages: time to build the element tree ----------------------------------------------------------------------------------------------------------------
const listing = (n: number): string =>
  `<style>body{font:14px sans-serif}.card{display:inline-block;width:180px;margin:4px;border:1px solid #ccc}</style><div id=app>${Array.from({ length: n / 6 }, (_, i) => `<div class=card><a href="/p/${i}"><img alt="item ${i}" width=40 height=40></a><span>Item ${i}</span><select><option>S</option><option>M</option></select><button>Add</button><span class=price>$${i}</span></div>`).join('')}</div>`
const formTable = (n: number): string =>
  `<table>${Array.from({ length: n / 7 }, (_, i) => `<tr><td>${i}</td><td><input name=f${i} value="v${i}"></td><td><div class="select2-choice" tabindex=0>Choose</div></td><td><li class="ui-menu-item" style="list-style:none">row</li></td><td><label><input type=checkbox> ok</label></td><td><button>Edit</button></td></tr>`).join('')}</table>`
const dashboard = (n: number): string => {
  const panel = (d: number): string => (d === 0 ? '<span>leaf</span><button>Go</button>' : `<div class="panel" style="padding:1px"><h3>Panel ${d}</h3>${panel(d - 1)}<div class="row" onclick="void 0"><span>a</span><span>b</span></div></div>`)
  return `<div id=app>${Array.from({ length: n / 24 }, () => panel(6)).join('')}</div>`
}

describe('dom-probe: three large pages (timing)', () => {
  const pages: Array<[string, string]> = [
    ['listing of 3,000 elements', listing(3000)],
    ['form table of 3,000 elements', formTable(3000)],
    ['nested dashboard of 3,000 elements', dashboard(3000)],
  ]
  for (const [name, html] of pages) {
    run(`${name}: the element tree is built, the widget scan and the cursor scan finish`, async () => {
      const p = await chrome!.open(enc(html))
      const count = await p.evaluate<number>('document.querySelectorAll("*").length')
      const probe = DomProbe.for(p.api)
      const t0 = Date.now()
      const first = await probe.elementTree({ maxNodes: 20000 })
      const treeMs = Date.now() - t0
      const t1 = Date.now()
      const hits = await probe.widgetHits()
      const widgetMs = Date.now() - t1
      const t2 = Date.now()
      const all = await findCursorHits(p.api)
      const scanMs = Date.now() - t2
      const t3 = Date.now()
      const watch = await ListWatch.begin(p.api, { backendNodeId: await p.node(count > 0 ? 'body' : 'html') })
      const beginMs = Date.now() - t3
      watch?.dispose()
      // eslint-disable-next-line no-console
      console.log(`TIMING ${name}: ${count} DOM elements; element tree ${treeMs} ms (${first.count} objects, truncated ${first.truncated}); widget scan ${widgetMs} ms (${hits.size} hits); cursor scan total ${scanMs} ms (${all.size} hits); begin watch ${beginMs} ms`)
      expect(count).toBeGreaterThan(2500)
      expect(first.count).toBeGreaterThan(1000)
      expect(treeMs).toBeLessThan(25_000)
      await p.close()
    }, 120_000)
  }
})
