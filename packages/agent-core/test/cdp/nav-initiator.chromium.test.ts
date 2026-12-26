// R101 P3 (V19), in a REAL Chromium against a local server that echoes what a site would see. An address the person did not type is entered from the page's own document: the site
// reads `Sec-Fetch-Site: cross-site` and gets no SameSite=Strict cookie; the browser-initiated navigation of an address the person typed still reads `none` + Strict cookies.
import http from 'node:http'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Navigation } from '../../src/cdp/navigation'
import type { PagePort } from '../../src/cdp/page-port'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
let server: http.Server | undefined
let port = 0
const seen: Array<{ path: string; site: string; user: string; cookie: string; referer: string }> = []
beforeAll(async () => {
  chrome = await realChromium()
  if (!chrome) return
  server = http.createServer((req, res) => {
    const h = req.headers
    const host = String(h.host ?? '').split(':')[0]
    const url = req.url ?? '/'
    if (url.startsWith('/probe/')) seen.push({ path: url, site: String(h['sec-fetch-site'] ?? ''), user: String(h['sec-fetch-user'] ?? ''), cookie: String(h.cookie ?? ''), referer: String(h.referer ?? '') })
    const cookies = host === 'a.localhost' && url === '/set' ? ['strict=1; SameSite=Strict; Path=/', 'lax=1; SameSite=Lax; Path=/'] : []
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(cookies.length ? { 'set-cookie': cookies } : {}) })
    res.end(`<!doctype html><title>${host}${url}</title><body>${host}${url}</body>`)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})

const { createInertPage } = createRequire(import.meta.url)('../../../../desktop/agent/inert-page.cjs') as { createInertPage: () => { url(): Promise<string>; close(): void } }
const portFor = (page: RealPage): PagePort => ({ getSession: async () => ({ session: page.api, sessionId: '', url: '' }), currentUrl: async () => undefined })
const A = () => `http://a.localhost:${port}`
const B = () => `http://b.localhost:${port}`

async function probe(fromUrl: string, name: string, fromRenderer: boolean, replace = false): Promise<(typeof seen)[number]> {
  const page = await chrome!.open(`${A()}/set`) // a.localhost now holds a Strict and a Lax cookie in this browser context
  await page.page.goto(fromUrl)
  try {
    const before = seen.length
    await new Navigation(portFor(page)).goto(`${A()}/probe/${name}`, undefined, undefined, { fromRenderer, replace })
    const hit = seen.slice(before).find((s) => s.path === `/probe/${name}`)
    expect(hit, 'the server saw the navigation').toBeTruthy()
    return hit!
  } finally {
    await page.close()
  }
}

describe('navigation initiator in a real Chromium', () => {
  const run = (name: string, fn: () => Promise<void>) =>
    test(name, async (ctx) => {
      if (!chrome || !server) return ctx.skip()
      await fn()
    }, 60_000)

  run('today: Page.navigate reads as an address typed by the person (none + Strict cookie)', async () => {
    const hit = await probe(`${B()}/`, 'typed', false)
    expect(hit.site).toBe('none')
    expect(hit.cookie).toContain('strict=1')
  })

  run('an address the person did not type, from a page on another site: cross-site, Lax cookie only', async () => {
    const hit = await probe(`${B()}/`, 'page', true)
    expect(hit.site).toBe('cross-site')
    expect(hit.cookie).toContain('lax=1')
    expect(hit.cookie).not.toContain('strict=1')
  })

  run('from a blank tab: cross-site, Lax cookie only', async () => {
    const hit = await probe('about:blank', 'blank', true)
    expect(hit.site).toBe('cross-site')
    expect(hit.cookie).not.toContain('strict=1')
  })

  run('from a page that is not a web document (a data: page): through about:blank, cross-site, Lax only', async () => {
    const hit = await probe('data:text/html,<title>x</title>hello', 'internal', true)
    expect(hit.site).toBe('cross-site')
    expect(hit.cookie).not.toContain('strict=1')
  })

  run('R101 SEC-L2a: from the agent layer own inert page (tabs open): cross-site, Lax only, no Referer', async () => {
    const inert = createInertPage()
    try {
      const start = await inert.url()
      const hit = await probe(start, 'inert', true, true)
      expect(hit.site).toBe('cross-site')
      expect(hit.cookie).toContain('lax=1')
      expect(hit.cookie).not.toContain('strict=1')
      expect(hit.referer).toBe('')
    } finally {
      inert.close()
    }
  })

  run('a refused address is a failed navigation, not a silent success', async () => {
    const page = await chrome!.open(`${B()}/`)
    try {
      await expect(new Navigation(portFor(page)).goto('http://nothing-here.invalid/', undefined, undefined, { fromRenderer: true })).rejects.toThrow(/failed/)
    } finally {
      await page.close()
    }
  })
})
