// A REAL Chromium for the input-layer tests of R101 W-GAPS-A (press integrity, invisible decoys, frames, ads): the fixtures under tests/fixtures/agent-gaps/ are driven through the
// same CDP calls Acira makes (Input / DOM / Runtime) with the core's own Input class. Playwright's browser binary is used only as "a Chromium with a CDP port"; when none is installed
// the tests that need it skip (never silently pass): `realChromium()` resolves undefined.
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createProtocolApi, type ProtocolApi } from '../../src/cdp/protocol'
import { Input } from '../../src/cdp/input/input'
import type { CdpTransport } from '../../src/contracts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
export const fixtureUrl = (name: string): string => pathToFileURL(path.join(repoRoot, 'tests/fixtures/agent-gaps', name)).href

function findChrome(): string | undefined {
  const fromEnv = process.env.ACIRA_TEST_CHROMIUM
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'ms-playwright') : process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Caches', 'ms-playwright') : path.join(homedir(), '.cache', 'ms-playwright'))
  if (!existsSync(cache)) return undefined
  const dirs = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
  for (const d of dirs) {
    // Playwright 1.5x and later install 'Google Chrome for Testing' on macOS instead of Chromium.app: without these two paths every real-Chromium test skipped on such a Mac
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']) {
      const p = path.join(cache, d, rel)
      if (existsSync(p)) return p
    }
  }
  return undefined
}

function loadPlaywright(): any | undefined {
  for (const from of [path.join(repoRoot, 'package.json'), path.join(repoRoot, 'package.json')]) {
    try {
      return createRequire(from)('playwright-core')
    } catch {
      /* try the next place */
    }
  }
  return undefined
}

/**
 * Serves tests/fixtures/agent-gaps/ over http on 127.0.0.1 so a page can embed a frame from ANOTHER origin (`localhost` and `127.0.0.1` are different sites: the frame is out of process, as an
 * ad's frame is). `{{AD_ORIGIN}}` in a fixture becomes the 127.0.0.1 origin; pages are opened on the `localhost` origin.
 */
export async function serveFixtures(): Promise<{ page(name: string): string; adOrigin: string; close(): Promise<void> }> {
  const http = await import('node:http')
  const { readFileSync } = await import('node:fs')
  let port = 0
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').split('?')[0]!.replace(/^\//, ''))
    try {
      const text = readFileSync(path.join(repoRoot, 'tests/fixtures/agent-gaps', path.basename(name)), 'utf8').replace(/\{\{AD_ORIGIN\}\}/g, `http://127.0.0.1:${port}`)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(text)
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  return {
    page: (name) => `http://localhost:${port}/${name}`,
    adOrigin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

export interface RealPage {
  /** The page's root CDP session as the core's ProtocolApi. */
  api: ProtocolApi
  /** The raw transport of that session (a FrameRegistry / Observer is built on it). */
  transport: CdpTransport
  /** Backend node id of the first element matching `selector` (DOM.querySelector), optionally inside a frame given as a chain of iframe selectors. */
  node(selector: string): Promise<number>
  /** An Input over this page: refs are the selectors themselves. */
  input: Input
  /** `window.log` of the page (the fixtures push what they received). */
  log(): Promise<string[]>
  evaluate<T = unknown>(expression: string): Promise<T>
  /** The raw Playwright page (waiting, frames). */
  page: any
  close(): Promise<void>
}

export interface RealChromium {
  /** `sessions: true` drives the page through a raw flattened CDP connection (child sessions of out-of-process frames reachable, as in the browser's own transport). */
  open(url: string, opts?: { viewport?: { width: number; height: number }; sessions?: boolean }): Promise<RealPage>
  close(): Promise<void>
}

/** A flattened CDP connection to ONE page target that also speaks to the child sessions of out-of-process frames (Playwright's CDPSession cannot address them). */
async function rawTransportFor(port: number, targetId: string): Promise<{ transport: CdpTransport; close(): void }> {
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string }
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('devtools websocket failed'))
  })
  let nextId = 1
  let pageSession = ''
  const pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>()
  const handlers = new Map<string, Set<(params: any, sessionId: string) => void>>()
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
    const sid = msg.sessionId === pageSession ? '' : String(msg.sessionId ?? '')
    for (const h of handlers.get(String(msg.method)) ?? []) h(msg.params, sid)
  }
  const send = (method: string, params?: Record<string, unknown>, sessionId?: string): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params: params ?? {}, ...(sessionId ? { sessionId } : {}) }))
    })
  pageSession = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  const transport: CdpTransport = {
    send: ((method: string, params?: Record<string, unknown>, sessionId?: string) => send(method, params, sessionId || pageSession)) as CdpTransport['send'],
    on: (event, handler) => {
      let set = handlers.get(event)
      if (!set) handlers.set(event, (set = new Set()))
      set.add(handler)
      return () => set!.delete(handler)
    },
    epoch: () => 1,
    release: () => undefined,
  }
  return { transport, close: () => ws.close() }
}

/**
 * Opt-in (17 Dec 2026, after the app-test incident): these tests start a real browser, so they run only with ACIRA_CORE_BROWSER_TESTS=1; a plain `vitest run` skips them
 * (as it did on a Mac without a found Chromium). To run them on purpose on the shared Mac: take `qa-shared/timing-lock.sh wait` and `qa-shared/gate.sh`
 * first, put the shared hook (`--require qa-shared/mock-keychain-hook.cjs`) in NODE_OPTIONS, set ACIRA_CORE_BROWSER_TESTS=1, and check with `ps` afterwards that
 * nothing the run started is left (kill only your own PIDs). The browser is always headless here (Playwright's own temporary profile, no window).
 */
export function browserTestsOptedIn(): boolean {
  return process.env.ACIRA_CORE_BROWSER_TESTS === '1'
}

/** Resolves undefined when the run did not opt in (ACIRA_CORE_BROWSER_TESTS=1), or no Chromium or no playwright-core is available on this machine. */
export async function realChromium(): Promise<RealChromium | undefined> {
  if (!browserTestsOptedIn()) return undefined
  const pw = loadPlaywright()
  const executablePath = findChrome()
  if (!pw || !executablePath) return undefined
  let browser: any
  const net = await import('node:net')
  const debugPort: number = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (probe.address() as { port: number }).port
      probe.close(() => resolve(p))
    })
  })
  try {
    browser = await pw.chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', `--remote-debugging-port=${debugPort}`] })
  } catch {
    return undefined
  }
  const pages: RealPage[] = []
  return {
    async open(url, opts) {
      const context = await browser.newContext({ viewport: opts?.viewport ?? { width: 900, height: 700 } })
      const page = await context.newPage()
      await page.goto(url)
      const cdp = await context.newCDPSession(page)
      let raw: { close(): void } | undefined
      let transport: CdpTransport = {
        send: (method, params) => cdp.send(method as never, params as never) as never,
        on: (event, handler) => {
          const fn = (params: unknown) => handler(params, '')
          cdp.on(event as never, fn as never)
          return () => cdp.off(event as never, fn as never)
        },
        epoch: () => 1,
        release: () => undefined,
      }
      if (opts?.sessions) {
        const targetId = ((await cdp.send('Target.getTargetInfo' as never)) as { targetInfo: { targetId: string } }).targetInfo.targetId
        const flat = await rawTransportFor(debugPort, targetId)
        transport = flat.transport
        raw = flat
      }
      const api = createProtocolApi(transport)
      let refs = new Map<string, number>()
      const node = async (selector: string): Promise<number> => {
        const doc = await api.DOM.getDocument({ depth: 0 })
        const found = await api.DOM.querySelector({ nodeId: doc.root.nodeId, selector })
        if (!found.nodeId) throw new Error(`no node for ${selector}`)
        const described = await api.DOM.describeNode({ nodeId: found.nodeId })
        return described.node.backendNodeId as number
      }
      // The Input class resolves a ref through its observer: here a ref is a selector.
      const observer: any = { resolveRef: async (ref: string) => ({ session: api, backendNodeId: refs.get(ref) ?? (refs.set(ref, await node(ref)), refs.get(ref)!) }) }
      const port: any = { getSession: async () => ({ session: api, sessionId: '', url }), currentUrl: async () => url }
      const input = new Input(observer, port)
      const real: RealPage = {
        api,
        transport,
        node,
        input,
        page,
        log: async () => (await page.evaluate('window.log || []')) as string[],
        evaluate: async (expression) => (await page.evaluate(expression)) as never,
        close: async () => {
          refs = new Map()
          raw?.close()
          await context.close().catch(() => undefined)
        },
      }
      pages.push(real)
      return real
    },
    async close() {
      for (const p of pages.splice(0)) await p.close()
      await browser.close().catch(() => undefined)
    },
  }
}
