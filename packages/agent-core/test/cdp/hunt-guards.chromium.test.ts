// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area): guards that held in a REAL Chromium and are kept so they stay that way.
//   - Robot checks: navigate / tabs open say a person must act (humanCheck, blocking, "Do not try to solve or bypass it: hand the tab to the user"); a plain sign-in page is no robot check.
//   - Pop-ups: a noopener link, two windows at once, a late window.open, a blank window the page writes into: each is claimed for the task and readable; a pop-up that closes itself is no new tab.
//   - Bad pages: a 403 / 500 page keeps its content with its status; a redirect is followed; a redirect loop and a refused connection fail plainly, at once.
//   - Scrolling: "until" finds text far down and in an endless feed, and stops at its limit when the text never comes.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { makeCtx } from '../tools/fakes'
import { call, refOf, snapshotText } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({
    '/home': page(`<h1>Home</h1>
<a href="/next" target="_blank" rel="noopener">Noopener link</a>
<button onclick="window.open('/selfclose','_blank')">Self closing popup</button>
<button onclick="var w=window.open('');w.document.write('<h1>Written</h1>')">Blank written popup</button>
<button onclick="window.open('/next','_blank');window.open('/next2','_blank')">Two popups</button>
<button onclick="setTimeout(function(){window.open('/next','_blank')},800)">Late popup</button>`, 'Home'),
    '/next': page('<h1>Next</h1>'),
    '/next2': page('<h1>Next2</h1>'),
    '/selfclose': page('<h1>Bye</h1><script>setTimeout(function(){window.close()},200)</script>'),
    '/cf': page(`<h1>Verify you are human</h1><p>Checking if the site connection is secure</p><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x" style="width:300px;height:65px"></iframe>`, 'Just a moment...'),
    '/recaptcha': page(`<h1>Sign in</h1><input aria-label="Email"><div class="g-recaptcha" data-sitekey="x" style="width:304px;height:78px"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x" style="width:304px;height:78px"></iframe></div><button>Sign in</button>`),
    '/presshold': page(`<h1>Robot or human?</h1><p>Activate and hold the button to confirm that you're human. Thank You!</p><div id="px-captcha" style="width:300px;height:100px;background:#eee">Press &amp; Hold</div>`),
    '/imgcap': page(`<h1>Security check</h1><img src="/captcha.png" alt="captcha" width=120 height=40><input name="captcha" aria-label="Enter the characters"><button>Continue</button>`),
    '/signin': page(`<h1>Sign in</h1><input aria-label="Email"><input type=password aria-label="Password"><button>Sign in</button><p>We will never share your email.</p>`),
    '/e403': (_q, res) => { res.writeHead(403, { 'content-type': 'text/html' }); res.end('<h1>Forbidden</h1><p>Access denied</p>') },
    '/e500': (_q, res) => { res.writeHead(500, { 'content-type': 'text/html' }); res.end('<h1>Server error</h1>') },
    '/redir': (_q, res) => { res.writeHead(302, { location: '/next' }); res.end() },
    '/loop': (_q, res) => { res.writeHead(302, { location: '/loop' }); res.end() },
    '/long': page(`<h1>Long</h1>` + Array.from({ length: 300 }, (_, i) => `<p>Paragraph ${i}</p>`).join('') + `<button>Bottom button</button>`),
    '/feed': page(`<h1>Feed</h1><div id=feed></div><script>var k=0;function more(){for(var i=0;i<20;i++){var d=document.createElement('p');d.textContent='Item '+(k++);document.getElementById('feed').append(d)}}more();addEventListener('scroll',function(){if(innerHeight+scrollY>document.body.scrollHeight-200&&k<400)more()})</script>`),
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function tabAt(path: string) {
  const host = await b!.host({ armLoad: true })
  hosts.push(host)
  const id = await host.add(srv.url(path))
  return { host, id, ctx: makeCtx(host, [id]) }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('robot checks are handed back, never solved', () => {
  for (const [path, kind] of [['/cf', 'turnstile'], ['/recaptcha', 'recaptcha_v2'], ['/presshold', 'unknown_human_check'], ['/imgcap', 'image_captcha']] as const) {
    run(`navigate to a ${kind} wall: humanCheck, blocking, with the hand-back words`, async () => {
      const { ctx, id } = await tabAt('/next')
      const r = await call(ctx, 'navigate', { tab: id, url: srv.url(path) })
      expect(r.ok).toBe(true)
      expect(r.data.humanCheck).toMatchObject({ detected: true, blocking: true })
      expect(r.data.humanCheck.findings.map((f: { kind: string }) => f.kind)).toContain(kind)
      expect(r.data.humanCheck.hint).toMatch(/Do not try to solve or bypass it: hand the tab to the user/)
    })
  }
  run('tabs open on a wall says it too', async () => {
    const { ctx } = await tabAt('/next')
    const r = await call(ctx, 'tabs', { action: 'open', url: srv.url('/cf') })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck).toMatchObject({ blocking: true })
  })
  run('an ordinary sign-in page is not a robot check', async () => {
    const { ctx, id } = await tabAt('/next')
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/signin') })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck).toBeUndefined()
  })
})

describe('pop-ups the page opens', () => {
  run('noopener link, two at once, a late one, a blank one written into: claimed and readable; a self-closing one is no new tab', async () => {
    const { ctx, id } = await tabAt('/home')
    const t = await snapshotText(ctx, id)
    const opened = async (name: string): Promise<Array<{ tab: string; url: string }>> => {
      const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, name) })
      expect(r.ok).toBe(true)
      return (r.data.openedTabs ?? []) as Array<{ tab: string; url: string }>
    }
    const noopener = await opened('Noopener link')
    expect(noopener).toHaveLength(1)
    expect(String((await call(ctx, 'snapshot', { tab: noopener[0]!.tab })).data.text)).toContain('Next')
    const two = await opened('Two popups')
    expect(two.map((o) => o.url.replace(srv.origin, ''))).toEqual(['/next', '/next2'])
    const late = await opened('Late popup')
    expect(late).toHaveLength(1)
    const written = await opened('Blank written popup')
    expect(written).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 300))
    expect(String((await call(ctx, 'snapshot', { tab: written[0]!.tab })).data.text)).toContain('Written')
    expect(await opened('Self closing popup')).toHaveLength(0)
  })
})

describe('bad pages', () => {
  run('403 and 500 keep their page with the status; a redirect is followed', async () => {
    const { ctx, id } = await tabAt('/next')
    const f = await call(ctx, 'navigate', { tab: id, url: srv.url('/e403') })
    expect(f.data.httpStatus).toBe(403)
    expect(String(f.data.text)).toContain('Access denied')
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/e500') })).data.httpStatus).toBe(500)
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/redir') })
    expect(r.data.url).toBe(srv.url('/next'))
  })
  run('a redirect loop and a refused connection fail at once with the load error, nothing sent', async () => {
    const { ctx, id } = await tabAt('/next')
    const loop = await call(ctx, 'navigate', { tab: id, url: srv.url('/loop') })
    expect(loop.ok).toBe(false)
    expect(loop.delivery).toBe('not_sent')
    expect(loop.message).toContain('ERR_TOO_MANY_REDIRECTS')
    expect(loop.ms).toBeLessThan(5_000)
    const down = await call(ctx, 'tabs', { action: 'open', url: 'http://127.0.0.1:1/' })
    expect(down.ok).toBe(false)
    expect(down.ms).toBeLessThan(5_000)
  })
})

describe('scrolling', () => {
  run('until: far down the page, in an endless feed, and the limit when the text never comes', async () => {
    const long = await tabAt('/long')
    const a = await call(long.ctx, 'act', { tab: long.id, kind: 'scroll', direction: 'down', until: 'Paragraph 250' })
    expect(a.data.found).toBe(true)
    const feed = await tabAt('/feed')
    const f = await call(feed.ctx, 'act', { tab: feed.id, kind: 'scroll', direction: 'down', until: 'Item 150' })
    expect(f.data.found).toBe(true)
    const never = await call(feed.ctx, 'act', { tab: feed.id, kind: 'scroll', direction: 'down', until: 'Nonexistent words', maxScrolls: 4 })
    expect(never.data.found).toBe(false)
    expect(never.data.scrolls).toBe(4)
  })
})
