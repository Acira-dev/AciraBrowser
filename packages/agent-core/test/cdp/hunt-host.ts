// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area): a BrowserHost over a REAL headless Chromium, for the tests that need what a fake transport cannot show: real tabs and pop-ups,
// a tab the person closes or navigates, real dialogs, real navigations that fail, redirect, loop or hang, and the shell's load watch (armLoad). It plays the part of
// desktop/agent/browser-host.cjs closely enough for the tools in src/tools: every tab is a Playwright page, its CDP lease is a raw flattened connection to the page target
// (child sessions of out-of-process frames reachable, as in the browser's own transport), a lease that ends (the tab closed) fails its pending commands as Electron's
// debugger does, and `armLoad` answers from the page's own events (a main-frame commit, a main-frame load error, the tab closed), as the shell's tracker does.
// Pages come from a local HTTP server whose routes each test writes; no request leaves the machine (every other address is answered locally with a 404).
// Headless only: nothing is shown on screen. When the run did not opt in (ACIRA_CORE_BROWSER_TESTS=1, see test/helpers/real-chromium.ts for how to run these on purpose:
// timing lock, gate, the shared hook, a ps check afterwards), or no Chromium or no playwright-core is installed, `huntBrowser()` resolves undefined and the tests skip.
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BrowserHost, CdpTransport, DownloadReport, DownloadWatch, LoadWatch, TabInfo } from '../../src/contracts'
import { browserTestsOptedIn } from '../helpers/real-chromium'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

export function findTestChromium(): string | undefined {
  const fromEnv = process.env.ACIRA_TEST_CHROMIUM
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'ms-playwright') : process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Caches', 'ms-playwright') : path.join(homedir(), '.cache', 'ms-playwright'))
  if (!existsSync(cache)) return undefined
  const dirs = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
  for (const d of dirs) {
    for (const rel of [
      'chrome-win64/chrome.exe',
      'chrome-win/chrome.exe',
      'chrome-linux/chrome',
      'chrome-linux64/chrome',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
      'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    ]) {
      const p = path.join(cache, d, rel)
      if (existsSync(p)) return p
    }
  }
  return undefined
}

function loadPlaywright(): any | undefined {
  try {
    return createRequire(path.join(repoRoot, 'package.json'))('playwright-core')
  } catch {
    return undefined
  }
}

export type Route = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, body: string) => void | Promise<void>

/** A local web server: `routes['/path']` answers that path (query ignored); `origin` is 127.0.0.1, `otherOrigin` the same server as `localhost` (another site). */
export interface HuntServer {
  origin: string
  otherOrigin: string
  url(p: string): string
  other(p: string): string
  route(p: string, r: Route | string): void
  /** How often each path was asked for. */
  hits: Map<string, number>
  close(): Promise<void>
}

export async function huntServer(routes: Record<string, Route | string> = {}): Promise<HuntServer> {
  const http = await import('node:http')
  const table = new Map<string, Route>()
  const hits = new Map<string, number>()
  const add = (p: string, r: Route | string): void => {
    table.set(p, typeof r === 'string' ? (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(r)
    } : r)
  }
  for (const [p, r] of Object.entries(routes)) add(p, r)
  const sockets = new Set<import('node:net').Socket>()
  const server = http.createServer((req, res) => {
    const p = (req.url ?? '/').split('?')[0]!
    hits.set(p, (hits.get(p) ?? 0) + 1)
    let body = ''
    req.on('data', (c) => (body += String(c)))
    req.on('end', () => {
      const r = table.get(p)
      if (!r) {
        res.writeHead(404, { 'content-type': 'text/html' })
        res.end('<!doctype html><title>Not found</title><h1>Not found</h1>')
        return
      }
      Promise.resolve(r(req, res, body)).catch(() => {
        try { res.destroy() } catch { /* gone */ }
      })
    })
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const origin = `http://127.0.0.1:${port}`
  const otherOrigin = `http://localhost:${port}`
  return {
    origin,
    otherOrigin,
    url: (p) => origin + p,
    other: (p) => otherOrigin + p,
    route: add,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy()
        server.close(() => resolve())
      }),
  }
}

export const page = (body: string, title = 'Test page', head = ''): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`

interface RawLease {
  transport: CdpTransport & { released: boolean }
  close(): void
}

/** A flattened CDP connection to one page target (the browser's own transport has the same shape). A detach of the page session fails what is pending, like Electron's debugger 'detach'. */
async function rawLease(port: number, targetId: string): Promise<RawLease> {
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string }
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('devtools websocket failed'))
  })
  let nextId = 1
  let pageSession = ''
  let detached = false
  const pending = new Map<number, { resolve(v: any): void; reject(e: Error): void; sid: string }>()
  const handlers = new Map<string, Set<(params: any, sessionId: string) => void>>()
  const failPending = (sid: string | undefined, why: string): void => {
    for (const [id, w] of [...pending]) {
      if (sid === undefined || w.sid === sid) {
        pending.delete(id)
        w.reject(new Error(why))
      }
    }
  }
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id !== undefined) {
      const waiting = pending.get(msg.id)
      if (!waiting) return
      pending.delete(msg.id)
      if (msg.error) waiting.reject(new Error(String(msg.error.message)))
      else waiting.resolve(msg.result)
      return
    }
    if (msg.method === 'Target.detachedFromTarget' && msg.params?.sessionId === pageSession) {
      detached = true
      failPending(pageSession, 'Target closed')
    }
    const sid = msg.sessionId === pageSession ? '' : String(msg.sessionId ?? '')
    for (const h of [...(handlers.get(String(msg.method)) ?? [])]) h(msg.params, sid)
  }
  ws.onclose = () => failPending(undefined, 'Target closed')
  const send = (method: string, params?: Record<string, unknown>, sessionId?: string): Promise<any> =>
    new Promise((resolve, reject) => {
      if (detached && (!sessionId || sessionId === pageSession)) return reject(new Error('Target closed'))
      if (ws.readyState !== WebSocket.OPEN) return reject(new Error('Target closed'))
      const id = nextId++
      pending.set(id, { resolve, reject, sid: sessionId ?? '' })
      ws.send(JSON.stringify({ id, method, params: params ?? {}, ...(sessionId ? { sessionId } : {}) }))
    })
  pageSession = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  for (const w of pending.values()) w.sid = w.sid || pageSession
  const transport = {
    released: false,
    send: ((method: string, params?: Record<string, unknown>, sessionId?: string) => send(method, params, sessionId || pageSession)) as CdpTransport['send'],
    on: (event: string, handler: (params: any, sessionId: string) => void) => {
      let set = handlers.get(event)
      if (!set) handlers.set(event, (set = new Set()))
      set.add(handler)
      return () => void set!.delete(handler)
    },
    epoch: () => 1,
    release: () => {
      transport.released = true
      try { ws.close() } catch { /* gone */ }
    },
  }
  return { transport, close: () => { try { ws.close() } catch { /* gone */ } } }
}

export interface HuntTab {
  tabId: string
  page: any
  opener?: string
  front: boolean
  closed: boolean
  leases: RawLease[]
  /** The page target's id, read once while the page still answers (Playwright's own session calls wait behind an open dialog). */
  targetId?: Promise<string>
}

export type HuntHost = BrowserHost & {
  tabs: Map<string, HuntTab>
  /** Opens a tab the way the person (or the test) would: not through the agent. */
  add(url: string, opts?: { front?: boolean }): Promise<string>
  /** The person closes a tab (the browser's tab-closed event follows). */
  personClose(tabId: string): Promise<void>
  /** Host calls, in order: [fn, ...args]. */
  calls: Array<{ fn: string; args: unknown[] }>
  fireTabClosed(id: string): void
  /** Dialogs the page showed as Chromium reported them to the test (type + message), in order. */
  dialogLog: Array<{ tabId: string; type: string; message: string }>
  /** Every download any tab started (file name, tab), in order. */
  downloadLog: Array<{ tabId: string; filename: string }>
  /** The person typed or clicked in this tab (the shell's onUserInput). */
  personInput(tabId: string): void
}

export interface HuntBrowser {
  host(opts?: { armLoad?: boolean; downloadsDir?: string }): Promise<HuntHost>
  close(): Promise<void>
}

/** Resolves undefined when no Chromium or no playwright-core is installed here. */
export async function huntBrowser(): Promise<HuntBrowser | undefined> {
  if (!browserTestsOptedIn()) return undefined
  const pw = loadPlaywright()
  const executablePath = findTestChromium()
  if (!pw || !executablePath) return undefined
  const net = await import('node:net')
  const debugPort: number = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (probe.address() as { port: number }).port
      probe.close(() => resolve(p))
    })
  })
  let browser: any
  try {
    browser = await pw.chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--mute-audio', `--remote-debugging-port=${debugPort}`] })
  } catch {
    return undefined
  }
  const contexts: any[] = []
  return {
    async host(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 900, height: 700 }, acceptDownloads: true })
      contexts.push(context)
      // nothing leaves the machine: only the local test server answers
      await context.route('**/*', (route: any) => {
        const u = String(route.request().url())
        if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u) || /^(data|about|blob):/.test(u)) return route.continue()
        return route.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><title>offline</title><p>offline test</p>' })
      })
      const tabs = new Map<string, HuntTab>()
      const byPage = new Map<any, HuntTab>()
      const closedHandlers = new Set<(id: string) => void>()
      const inputHandlers = new Set<(id: string) => void>()
      const calls: Array<{ fn: string; args: unknown[] }> = []
      const dialogLog: HuntHost['dialogLog'] = []
      const downloadLog: HuntHost['downloadLog'] = []
      let next = 1
      const fireTabClosed = (id: string): void => {
        for (const h of [...closedHandlers]) h(id)
      }
      const targetOf = async (pg: any): Promise<string> => {
        const cdp = await context.newCDPSession(pg)
        const id = ((await cdp.send('Target.getTargetInfo')) as { targetInfo: { targetId: string } }).targetInfo.targetId
        await cdp.detach().catch(() => undefined)
        return id
      }
      const register = (pg: any, opener?: string): HuntTab => {
        const t: HuntTab = { tabId: `t${next++}`, page: pg, ...(opener ? { opener } : {}), front: false, closed: false, leases: [] }
        t.targetId = targetOf(pg)
        t.targetId.catch(() => undefined)
        tabs.set(t.tabId, t)
        byPage.set(pg, t)
        // a listener that does nothing leaves every dialog to the engine's own gate (Playwright otherwise answers it itself)
        pg.on('dialog', (d: any) => dialogLog.push({ tabId: t.tabId, type: d.type(), message: d.message() }))
        pg.on('download', (d: any) => downloadLog.push({ tabId: t.tabId, filename: d.suggestedFilename() }))
        pg.on('close', () => {
          if (t.closed) return
          t.closed = true
          tabs.delete(t.tabId)
          fireTabClosed(t.tabId)
        })
        return t
      }
      context.on('page', (pg: any) => {
        if (byPage.has(pg)) return
        void (async () => {
          const op = await pg.opener().catch(() => null)
          if (byPage.has(pg)) return
          register(pg, op ? byPage.get(op)?.tabId : undefined)
        })()
      })
      const info = (t: HuntTab): TabInfo & { openerTabId?: string } => ({
        tabId: t.tabId,
        profileId: 'p-home',
        url: String(t.page.url()),
        title: '',
        visible: t.front,
        ...(t.opener ? { openerTabId: t.opener } : {}),
      })
      const newTab = async (url: string, front: boolean): Promise<HuntTab> => {
        const pg = await context.newPage()
        const t = byPage.get(pg) ?? register(pg)
        t.front = front
        if (url && url !== 'about:blank') await pg.goto(url, { waitUntil: 'commit' }).catch(() => undefined)
        return t
      }
      const host = {
        calls,
        tabs,
        dialogLog,
        downloadLog,
        // the shell's download manager, as the exec5a test double does it: what each item the tab starts from now on became (name, size, end state)
        async armDownloads(id: string): Promise<DownloadWatch | undefined> {
          const t = tabs.get(id)
          if (!t || t.closed) return undefined
          const items: DownloadReport[] = []
          const onDownload = (d: any): void => {
            const rec: DownloadReport = { filename: d.suggestedFilename(), state: 'started', url: d.url() }
            items.push(rec)
            void d.path().then(
              (path: string | null) => { rec.state = path ? 'finished' : 'failed' },
              () => { rec.state = 'failed' },
            )
          }
          t.page.on('download', onDownload)
          return {
            async report(waitMs: number) {
              const until = Date.now() + waitMs
              while (Date.now() < until && (items.length === 0 || items.some((i) => i.state === 'started'))) await new Promise((r) => setTimeout(r, 50))
              return items.map((i) => ({ ...i }))
            },
            dispose: () => t.page.off('download', onDownload),
          }
        },
        fireTabClosed,
        async add(url: string, o: { front?: boolean } = {}) {
          const t = await newTab(url, o.front ?? true)
          if (url && url !== 'about:blank') await t.page.waitForLoadState('domcontentloaded').catch(() => undefined)
          return t.tabId
        },
        async personClose(tabId: string) {
          const t = tabs.get(tabId)
          if (t) await t.page.close({ runBeforeUnload: false }).catch(() => undefined)
        },
        async listProfiles() {
          return [{ profileId: 'p-home', name: 'Home', isDefault: true, restricted: false }]
        },
        async activeProfileId() {
          return 'p-home'
        },
        async listTabs() {
          return [...tabs.values()].filter((t) => !t.closed).map(info)
        },
        async getTab(id: string) {
          const t = tabs.get(id)
          return t && !t.closed ? info(t) : undefined
        },
        async activeTab() {
          const t = [...tabs.values()].find((x) => x.front && !x.closed)
          return t ? info(t) : undefined
        },
        async openTab(o: { url: string; background: boolean }) {
          calls.push({ fn: 'openTab', args: [o] })
          return info(await newTab(o.url, !o.background))
        },
        async closeTab(id: string) {
          calls.push({ fn: 'closeTab', args: [id] })
          const t = tabs.get(id)
          if (t) await t.page.close({ runBeforeUnload: false }).catch(() => undefined)
        },
        async activateTab(id: string) {
          calls.push({ fn: 'activateTab', args: [id] })
          for (const t of tabs.values()) t.front = t.tabId === id
        },
        async acquireCdp(id: string) {
          calls.push({ fn: 'acquireCdp', args: [id] })
          const t = tabs.get(id)
          if (!t || t.closed) return null
          const lease = await rawLease(debugPort, await (t.targetId ?? targetOf(t.page)))
          t.leases.push(lease)
          return lease.transport
        },
        async captureTab() {
          return new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
        },
        async prepareAgentTab() {},
        async releaseAgentTab() {},
        async groupTabs() {},
        async setWorkingIndicator() {},
        async notify() {},
        async openFileDialog() {
          return []
        },
        onUserInput(h: (id: string) => void) {
          inputHandlers.add(h)
          return () => void inputHandlers.delete(h)
        },
        personInput(id: string) {
          for (const h of [...inputHandlers]) h(id)
        },
        onTabClosed(h: (id: string) => void) {
          closedHandlers.add(h)
          return () => void closedHandlers.delete(h)
        },
        onPageNavigation: () => () => {},
        observePrivateNetwork: () => () => {},
        vault: { list: async () => [], fill: async () => ({ ok: false as const, delivery: 'not_sent' as const, code: 'internal' as const, message: '', retryable: false }) },
        imports: { sources: async () => [], runBrowserImport: async () => ({ imported: 0, skipped: 0 }), passwordsCsv: async () => ({ imported: 0, skipped: 0 }) },
        ...(opts.armLoad
          ? {
              async stopLoading(id: string) {
                calls.push({ fn: 'stopLoading', args: [id] })
                const t = tabs.get(id)
                if (!t) return
                const cdp = await context.newCDPSession(t.page)
                await cdp.send('Page.stopLoading').catch(() => undefined)
                await cdp.detach().catch(() => undefined)
              },
              async armLoad(id: string, o: { fresh?: boolean } = {}): Promise<LoadWatch | undefined> {
                calls.push({ fn: 'armLoad', args: [id, o] })
                const t = tabs.get(id)
                if (!t || t.closed) return undefined
                const pg = t.page
                const blankish = (u: string): boolean => !u || u === 'about:blank' || /^chrome-error:/i.test(u)
                const w: { committed: boolean; failed: { code: number; name: string } | null; gone: boolean; check: () => void } = {
                  committed: Boolean(o.fresh && !blankish(String(pg.url()))),
                  failed: null,
                  gone: false,
                  check: () => {},
                }
                const onNav = (frame: any): void => {
                  if (frame !== pg.mainFrame()) return
                  if (blankish(String(frame.url()))) return
                  w.committed = true
                  w.failed = null
                  w.check()
                }
                const onFail = (req: any): void => {
                  if (!req.isNavigationRequest() || req.frame() !== pg.mainFrame()) return
                  const text = String(req.failure()?.errorText ?? '')
                  if (/ERR_ABORTED/.test(text)) return
                  if (!w.committed) w.failed = { code: -1, name: text.replace(/^net::/, '') || 'ERR_FAILED' }
                  w.check()
                }
                const onClose = (): void => {
                  w.gone = true
                  w.check()
                }
                pg.on('framenavigated', onNav)
                pg.on('requestfailed', onFail)
                pg.on('close', onClose)
                return {
                  wait(ms: number, signal?: AbortSignal) {
                    return new Promise((resolve) => {
                      let settled = false
                      const finish = (r: Awaited<ReturnType<LoadWatch['wait']>>): void => {
                        if (settled) return
                        settled = true
                        clearTimeout(timer)
                        signal?.removeEventListener('abort', onAbort)
                        w.check = () => {}
                        resolve(r)
                      }
                      const onAbort = (): void => finish({ state: 'aborted' })
                      w.check = () => {
                        if (w.gone) finish({ state: 'gone' })
                        else if (w.committed) finish({ state: 'committed' })
                        else if (w.failed) finish({ state: 'failed', error: w.failed })
                      }
                      if (signal?.aborted) return finish({ state: 'aborted' })
                      signal?.addEventListener('abort', onAbort, { once: true })
                      const timer = setTimeout(() => finish({ state: 'timeout' }), Math.max(1, ms))
                      w.check()
                    })
                  },
                  dispose() {
                    pg.off('framenavigated', onNav)
                    pg.off('requestfailed', onFail)
                    pg.off('close', onClose)
                    w.check = () => {}
                  },
                }
              },
            }
          : {}),
      }
      return host as unknown as HuntHost
    },
    async close() {
      for (const c of contexts.splice(0)) await c.close().catch(() => undefined)
      await browser.close().catch(() => undefined)
    },
  }
}
