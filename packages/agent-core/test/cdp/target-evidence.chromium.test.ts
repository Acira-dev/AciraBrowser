// EXEC4 slice B in a REAL Chromium: per-target effect evidence (cdp/effect-evidence.ts), the wait for the in-page requests a click started, the `expect` argument, and masking.
// They skip (they do not pass) when this machine has no Chromium; the pure word mapping is tested in test/tools/act-evidence-exec4.test.ts.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { NetworkWatch } from '../../src/cdp/interactive-wait'
import { TargetEvidence, waitForRequestsIdle, requestUrl } from '../../src/cdp/effect-evidence'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

const PAGE = `<!doctype html><meta charset=utf-8><style>body{margin:0;font:14px sans-serif} button,input,select{margin:6px;width:150px;height:34px} #cart{display:block;margin:8px}</style>
<section id=shop>
 <button id=add>Add to cart</button><span id=cart>empty</span>
 <button id=dead>Does nothing</button>
 <button id=submit>Save</button><div id=msgs></div>
 <input id=chk type=checkbox><label for=chk>Gift wrap</label>
 <select id=sel><option>Red</option><option>Blue</option></select>
 <button id=focuser>Open search</button><input id=q placeholder="Search">
 <input id=pw type=password><button id=setpw>Set password</button>
 <button id=toggle aria-expanded=false>Menu</button>
 <button id=gone>Remove me</button>
</section>
<div id=ticker></div>
<script>
  document.getElementById('add').onclick = () => fetch('/api/add?secret=1', { method: 'POST' }).then(r => r.text()).then(t => { document.getElementById('cart').textContent = t })
  document.getElementById('submit').onclick = () => { const d = document.createElement('div'); d.setAttribute('role', 'alert'); d.textContent = 'Email is required'; document.getElementById('msgs').appendChild(d) }
  document.getElementById('focuser').onclick = () => document.getElementById('q').focus()
  document.getElementById('setpw').onclick = () => { document.getElementById('pw').value = 'hunter2-secret' }
  document.getElementById('toggle').onclick = (e) => e.target.setAttribute('aria-expanded', 'true')
  document.getElementById('gone').onclick = (e) => e.target.remove()
  if (location.hash === '#noisy') setInterval(() => { document.getElementById('ticker').textContent = String(Date.now()) }, 40)
</script>`

let chrome: RealChromium | undefined
let server: import('node:http').Server | undefined
let base = ''
beforeAll(async () => {
  chrome = await realChromium()
  const http = await import('node:http')
  server = http.createServer((req, res) => {
    if ((req.url ?? '').startsWith('/api/add')) {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('1 item')
      }, 450)
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGE)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})

const run = (name: string, fn: () => Promise<void>, timeout = 30_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)

/** One click on `sel` as act does it: watch the network, baseline the target, click, wait for the requests, read the evidence. */
async function step(p: RealPage, sel: string, o: { masked?: boolean; pageDiffChanged?: boolean; expect?: Parameters<TargetEvidence['finish']>[0]['expect']; url?: string } = {}) {
  const watch = await NetworkWatch.start(p.api)
  const ev = await TargetEvidence.begin(p.api, { backendNodeId: await p.node(sel) }, { masked: o.masked ?? false })
  expect(ev).toBeDefined()
  await p.input.click(sel)
  const t0 = Date.now()
  const idle = await waitForRequestsIdle(watch, 1500)
  const out = await ev!.finish({ requests: watch?.requests, pageUrl: o.url ?? base, ...(o.pageDiffChanged !== undefined ? { pageDiffChanged: o.pageDiffChanged } : {}), ...(o.expect ? { expect: o.expect, liveUrl: async () => (await p.evaluate<string>('location.href')) } : {}) })
  ev!.dispose()
  await watch?.stop()
  return { out, idle, waited: Date.now() - t0 }
}

describe('EXEC4 B: per-target evidence in a real page', () => {
  run('a click that starts a slow request is read AFTER the request finished: the request is named (path only, never the query), the cart text the response wrote is seen, not "no change"', async () => {
    const p = await chrome!.open(base)
    const { out, idle, waited } = await step(p, '#add', { pageDiffChanged: true })
    expect(waited).toBeGreaterThanOrEqual(300) // it waited for the 450 ms request
    expect(idle.pending).toBe(0)
    expect(out.verdict).toBe('changed')
    expect(out.signals.join(' | ')).toContain('request: POST /api/add?…')
    expect(out.signals.join(' | ')).not.toContain('secret=1')
    expect(out.signals.join(' | ')).not.toContain('(pending)')
    expect(await p.evaluate<string>("document.getElementById('cart').textContent")).toBe('1 item')
    await p.close()
  })

  run('a dead button on a quiet page: none; on a page that keeps changing by itself (a ticker) the page-wide diff said "changed" but the verdict is unattributable, not an effect', async () => {
    const quiet = await chrome!.open(base)
    const a = await step(quiet, '#dead', { pageDiffChanged: false })
    expect(a.out.verdict).toBe('none')
    expect(a.out.signals).toEqual([])
    await quiet.close()
    const noisy = await chrome!.open(`${base}#noisy`)
    const b = await step(noisy, '#dead', { pageDiffChanged: true })
    expect(b.out.verdict).toBe('unattributable')
    expect(b.out.signals.join(' ')).toContain('the page changes by itself')
    await noisy.close()
    // the same diff on a QUIET page is a change elsewhere caused by the step
    const quiet2 = await chrome!.open(base)
    const c = await step(quiet2, '#dead', { pageDiffChanged: true })
    expect(c.out.verdict).toBe('changed')
    await quiet2.close()
  })

  run('validation / alert text, focus move, checked state, aria state and a removed target are each reported', async () => {
    const p = await chrome!.open(base)
    const s1 = await step(p, '#submit')
    expect(s1.out.verdict).toBe('changed')
    expect(s1.out.signals.join(' ')).toContain('alert "Email is required"')
    const s2 = await step(p, '#focuser')
    expect(s2.out.signals.join(' ')).toContain('focus moved to input[text] "Search"')
    const s3 = await step(p, '#chk')
    expect(s3.out.signals).toContain('target checked')
    const s4 = await step(p, '#toggle')
    expect(s4.out.signals.join(' ')).toContain('target state changed (aria)')
    const s5 = await step(p, '#gone')
    expect(s5.out.signals).toContain('target removed')
    await p.close()
  })

  run('a masked (password) target never has its value printed: "value changed (masked)"; an unmasked text value is shown, a card-looking value never', async () => {
    const p = await chrome!.open(base)
    const watch = await NetworkWatch.start(p.api)
    const masked = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#pw') }, { masked: true })
    await p.evaluate("document.getElementById('pw').value = 'hunter2-secret'")
    const m = await masked!.finish({ pageUrl: base })
    expect(m.signals.join(' ')).toContain('target value changed (masked)')
    expect(m.signals.join(' ')).not.toContain('hunter2')
    masked!.dispose()
    const open = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#q') }, { masked: false })
    await p.evaluate("document.getElementById('q').value = 'blue shoes'")
    expect((await open!.finish({ pageUrl: base })).signals.join(' ')).toContain('target value → "blue shoes"')
    open!.dispose()
    const card = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#q') }, { masked: false })
    await p.evaluate("document.getElementById('q').value = '4111 1111 1111 1111'")
    const c = await card!.finish({ pageUrl: base })
    expect(c.signals.join(' ')).toContain('target value changed (hidden)')
    expect(c.signals.join(' ')).not.toContain('4111')
    card!.dispose()
    await watch?.stop()
    await p.close()
  })

  run('expect: met when the page shows it, not met with the live reading (masked for a hidden field), and a stated text that appears late is waited for by the caller (check is a pure read)', async () => {
    const p = await chrome!.open(base)
    const ok = await step(p, '#add', { expect: { text: '1 item' } })
    expect(ok.out.expect).toEqual({ status: 'met' })
    const bad = await step(p, '#dead', { expect: { text: 'Order placed', textGone: 'Add to cart', url: '/checkout', checked: true } })
    expect(bad.out.expect?.status).toBe('unmet')
    expect(bad.out.expect?.detail).toContain('"Order placed" is not on the page')
    expect(bad.out.expect?.detail).toContain('"Add to cart" is still on the page')
    expect(bad.out.expect?.detail).toContain('URL is "')
    const pw = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#pw') }, { masked: true })
    await p.evaluate("document.getElementById('pw').value = 'hunter2-secret'")
    const r = await pw!.check({ value: 'something else' })
    expect(r.status).toBe('unmet')
    expect(r.detail).toBe('value differs (masked)')
    pw!.dispose()
    await p.close()
  })

  run('select: the changed value is read back from the page after the change event', async () => {
    const p = await chrome!.open(base)
    const watch = await NetworkWatch.start(p.api)
    const ev = await TargetEvidence.begin(p.api, { backendNodeId: await p.node('#sel') }, { masked: false })
    await p.evaluate("(() => { const s = document.getElementById('sel'); s.value = 'Blue'; s.dispatchEvent(new Event('change', { bubbles: true })) })()")
    const out = await ev!.finish({ pageUrl: base })
    expect(out.signals.join(' ')).toContain('target value → "Blue"')
    ev!.dispose()
    await watch?.stop()
    await p.close()
  })
})

describe('requestUrl', () => {
  test('path only; the origin only when it differs; the query is never shown; a non-http scheme is only its scheme', () => {
    expect(requestUrl('https://shop.test/api/cart?token=abc#x', 'https://shop.test/p')).toBe('/api/cart?…')
    expect(requestUrl('https://cdn.test/x.json', 'https://shop.test/p')).toBe('https://cdn.test/x.json')
    expect(requestUrl('data:text/plain,hello', 'https://shop.test/')).toBe('data:…')
    expect(requestUrl('::nonsense::', 'https://shop.test/')).toBe('(unreadable URL)')
  })
})
