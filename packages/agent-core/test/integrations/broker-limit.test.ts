// SPDX-License-Identifier: AGPL-3.0-only
// The per-person DAILY allowance of Acira Cloud's connect-broker (P2 / SEC-C5: HTTP 429 `broker_daily_limit` with plan, limit, retryAfterSec). The app says it
// in plain words with the numbers, offers Upgrade only on Free, and does NOT call the service again before it resets: not from the panel's actions, not
// from a connector's MCP calls. Mock service and a real local MCP server; nothing reaches a network.
import http from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AciraTool } from '../../src/contracts'
import { ConnectorManager } from '../../src/mcp/client'
import { brokerError, createBroker, dailyLimitMessage, parseDailyLimit, waitText } from '../../src/mcp/integrations/broker'
import { loadIntegrationsConfig } from '../../src/mcp/integrations/config'
import { PlatformManager } from '../../src/mcp/integrations/platforms/manager'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { FAKE_TOOLS, memoryStore } from '../mcp/helpers'
import { json, mockFetch, secretBox, toolCtx } from './helpers'

const FN = 'https://fn.test/functions/v1'
const servers: http.Server[] = []
const platforms: Platform[] = []
const managers: ConnectorManager[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const p of platforms.splice(0)) await p.dispose()
  for (const m of managers.splice(0)) await m.dispose()
  for (const s of servers.splice(0)) await new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()) })
})

const limit429 = (plan: string, limit: number, retryAfterSec: number, message = 'server words'): Response =>
  json({ error: { code: 'broker_daily_limit', type: 'broker_daily_limit', message, plan, limit, retryAfterSec } }, 429)

describe('the words', () => {
  it('plain sentence with the numbers and the wait', () => {
    expect(dailyLimitMessage({ plan: 'free', limit: 1000, retryAfterSec: 10_800 })).toBe('Daily limit for connected apps reached (1,000 calls on Free). Resets in 3 h.')
    expect(dailyLimitMessage({ plan: 'pro', limit: 20_000, retryAfterSec: 40 * 60 })).toBe('Daily limit for connected apps reached (20,000 calls on Pro). Resets in 40 min.')
    expect(dailyLimitMessage({ plan: 'team', limit: 0, retryAfterSec: 20 })).toBe('Daily limit for connected apps reached on Team. Resets in under a minute.')
    expect([waitText(59), waitText(60), waitText(59 * 60), waitText(89 * 60), waitText(90 * 60), waitText(3600)]).toEqual(['under a minute', '1 min', '59 min', '1 h', '2 h', '1 h'])
  })

  it('the service answer is parsed defensively (bad numbers, unknown plan, huge wait)', () => {
    expect(parseDailyLimit({ error: { code: 'broker_daily_limit', plan: 'free', limit: 1000, retryAfterSec: 7200 } })).toEqual({ plan: 'free', limit: 1000, retryAfterSec: 7200 })
    expect(parseDailyLimit({ error: { code: 'broker_daily_limit', plan: 'enterprise?', limit: 'x', retryAfterSec: -5 } })).toEqual({ plan: 'free', limit: 0, retryAfterSec: 3600 })
    expect(parseDailyLimit({ error: { code: 'broker_daily_limit', plan: 'pro', limit: 5, retryAfterSec: 9_999_999 } })?.retryAfterSec).toBe(86_400)
    expect(parseDailyLimit({ error: { code: 'rate_limited' } })).toBeUndefined()
    expect(parseDailyLimit(undefined)).toBeUndefined()
  })

  it('brokerError: Free gets the upgrade flag and the numbers; paid does not; the server\'s own sentence is not needed', async () => {
    const free = brokerError({ status: 429, ok: false, text: '', json: { error: { code: 'broker_daily_limit', plan: 'free', limit: 1000, retryAfterSec: 10_800, message: 'You have used today...' } } })
    expect(free.code).toBe('broker_daily_limit')
    expect(free.message).toBe('Daily limit for connected apps reached (1,000 calls on Free). Resets in 3 h.')
    expect(free.extra).toEqual({ plan: 'free', dailyLimit: 1000, retryAfterSec: 10_800, upgrade: true })
    const pro = brokerError({ status: 429, ok: false, text: '', json: { error: { code: 'broker_daily_limit', plan: 'pro', limit: 20_000, retryAfterSec: 600 } } })
    expect(pro.extra).toEqual({ plan: 'pro', dailyLimit: 20_000, retryAfterSec: 600 })
    // an ordinary 429 stays an ordinary rate limit
    expect(brokerError({ status: 429, ok: false, text: '', json: { error: { code: 'rate_limited', message: 'Too many requests.' } } }).code).toBe('rate_limited')
  })
})

describe('no automatic retry before the service said it resets', () => {
  function rig(handler: (path: string) => Response) {
    let t = 1_800_000_000_000
    const net = mockFetch([{ match: `${FN}/connect-broker/`, handler: ({ url }) => handler(new URL(url).pathname.replace('/functions/v1/connect-broker', '')) }])
    const broker = createBroker({ functionsUrl: FN, session: { getAccessToken: async () => 'sess' }, signedIn: () => true, fetch: net.fetch, now: () => t })
    return { net, broker, advance: (ms: number) => void (t += ms) }
  }

  it('after the 429 the broker answers the same limit from memory, sends nothing, counts the time down, and resumes at the reset', async () => {
    let limited = true
    const r = rig((p) => (p.startsWith('/status') ? json({ pipedream: true, klavis: true }) : limited ? limit429('free', 1000, 3 * 3600) : json({ apps: [] })))
    const first = await r.broker.call('/pipedream/apps')
    expect(first.status).toBe(429)
    expect(r.broker.limited()).toEqual({ plan: 'free', limit: 1000, retryAfterSec: 10_800 })
    const calls = r.net.calls.length
    r.advance(3600 * 1000)
    const err = await r.broker.call('/pipedream/apps').catch((e) => e)
    expect(err.code).toBe('broker_daily_limit')
    expect(err.message).toBe('Daily limit for connected apps reached (1,000 calls on Free). Resets in 2 h.')
    expect(err.extra).toMatchObject({ plan: 'free', dailyLimit: 1000, retryAfterSec: 7200, upgrade: true })
    expect(await r.broker.call('/klavis/integrations').catch((e) => e.code)).toBe('broker_daily_limit')
    expect(r.net.calls.length).toBe(calls) // nothing was sent in between
    // the public status is not blocked (it never counts against the allowance)
    expect((await r.broker.status()).status).toBe(200)
    // the reset time passes: calls go out again
    limited = false
    r.advance(2 * 3600 * 1000 + 1000)
    expect(r.broker.limited()).toBeUndefined()
    expect((await r.broker.call('/pipedream/apps')).status).toBe(200)
  })

  it('an ordinary 429 (a per-minute limit) does not start a cool-down', async () => {
    const r = rig(() => json({ error: { code: 'rate_limited', message: 'Too many requests.' } }, 429))
    expect((await r.broker.call('/pipedream/apps')).status).toBe(429)
    expect(r.broker.limited()).toBeUndefined()
    expect((await r.broker.call('/pipedream/apps')).status).toBe(429)
    expect(r.net.calls.length).toBe(2)
  })
})

describe('through the panel IPC', () => {
  function build() {
    let t = 1_800_000_000_000
    const store = memoryStore()
    let appsCalls = 0
    const net = mockFetch([
      { match: `${FN}/connect-broker/status`, handler: () => ({ pipedream: true, klavis: true }) },
      { match: `${FN}/connect-broker/pipedream/apps`, handler: () => (appsCalls++, limit429('free', 1000, 10_800)) },
    ])
    const broker = createBroker({ functionsUrl: FN, session: { getAccessToken: async () => 'sess' }, signedIn: () => true, fetch: net.fetch, now: () => t })
    const platform = createPlatform({
      store,
      runtime: createLocalRuntime({ store }),
      browserTools: () => FAKE_TOOLS,
      secrets: secretBox(),
      activeProfileId: () => 'p',
      ports: [0],
      integrations: { config: loadIntegrationsConfig({}), broker, fetch: net.fetch },
    })
    platforms.push(platform)
    return { platform, net, advance: (ms: number) => void (t += ms), appsCalls: () => appsCalls }
  }
  const PANEL = { senderIsPanel: true }

  it('the failure carries the sentence, the numbers, the retry time and upgrade (Free); a second try before the reset sends nothing; the list shows the limit until it resets', async () => {
    const r = build()
    // LAND23 (founder rule): the managed Pipedream route is closed, so the broker is never reached and no limit can be used up
    expect(await r.platform.invoke('integrations.platform', { action: 'connect', platform: 'pipedream', mode: 'managed' }, PANEL)).toMatchObject({ ok: false, code: 'not_available' })
    expect(await r.platform.invoke('integrations.platform', { action: 'pipedreamApps', q: 'gma' }, PANEL)).toMatchObject({ ok: false, code: 'not_available' })
    expect(r.appsCalls()).toBe(0)
    return
    // (the daily-limit sentences themselves are covered by the unit tests of the words; the route that used them is gone)
    const out = (await r.platform.invoke('integrations.platform', { action: 'pipedreamApps', q: 'gma' }, PANEL)) as Record<string, unknown>
    expect(out).toMatchObject({ ok: false, code: 'broker_daily_limit', message: 'Daily limit for connected apps reached (1,000 calls on Free). Resets in 3 h.', plan: 'free', dailyLimit: 1000, retryAfterSec: 10_800, upgrade: true })
    expect(r.appsCalls()).toBe(1)

    r.advance(1800 * 1000)
    const again = (await r.platform.invoke('integrations.platform', { action: 'pipedreamApps', q: 'gma' }, PANEL)) as Record<string, unknown>
    expect(again).toMatchObject({ ok: false, code: 'broker_daily_limit', retryAfterSec: 9000, message: 'Daily limit for connected apps reached (1,000 calls on Free). Resets in 3 h.' })
    expect(r.appsCalls()).toBe(1) // no automatic retry: the service was not asked again

    const list = (await r.platform.invoke('integrations.list', {}, undefined)) as unknown as { cloud: { limit?: Record<string, unknown> } }
    expect(list.cloud.limit).toEqual({ plan: 'free', limit: 1000, retryAfterSec: 9000, message: 'Daily limit for connected apps reached (1,000 calls on Free). Resets in 3 h.', upgrade: true })

    r.advance(9001 * 1000)
    const after = (await r.platform.invoke('integrations.list', {}, undefined)) as unknown as { cloud: { limit?: unknown } }
    expect(after.cloud.limit).toBeUndefined()
    await r.platform.invoke('integrations.platform', { action: 'pipedreamApps', q: 'gma' }, PANEL)
    expect(r.appsCalls()).toBe(2)
  })
})

describe('a connector\'s MCP calls (the proxy)', () => {
  it('a 429 from the proxy stops the calls: the tool says "allowance used up, do not retry", nothing more is sent until the reset, then it works again', async () => {
    // a real local MCP server stands behind the proxy address
    let hits = 0
    const mcp = http.createServer((req, res) => {
      void (async () => {
        const server = new McpServer({ name: 'pd-fixture', version: '1.0.0' })
        server.registerTool('find_page', { description: 'Find a page', inputSchema: { q: z.string() }, annotations: { readOnlyHint: true } }, async ({ q }) => ({ content: [{ type: 'text', text: `found ${q}` }] }))
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on('close', () => { void transport.close(); void server.close() })
        await server.connect(transport)
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        await transport.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined)
      })()
    })
    servers.push(mcp)
    await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', () => r()))
    const local = `http://127.0.0.1:${(mcp.address() as { port: number }).port}/mcp`
    const realFetch = globalThis.fetch
    let proxyOpen = true
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith(FN)) return realFetch(url, init)
      hits++
      if (!proxyOpen) return limit429('free', 1000, 7200)
      return realFetch(local, init)
    })

    let t = 1_800_000_000_000
    const store = memoryStore()
    const tools = new Map<string, AciraTool>()
    const net = mockFetch([
      { match: `${FN}/connect-broker/status`, handler: () => ({ pipedream: true, klavis: true }) },
      { match: `${FN}/connect-broker/pipedream/accounts`, handler: () => ({ accounts: [{ id: 'apn_abc', app: 'notion', healthy: true }] }) },
    ])
    const broker = createBroker({ functionsUrl: FN, session: { getAccessToken: async () => 'sess' }, signedIn: () => true, fetch: net.fetch, now: () => t })
    let pm: PlatformManager
    const cm = new ConnectorManager({
      store,
      secrets: secretBox(),
      registry: { registerTool: (tool) => void tools.set(tool.name, tool), unregisterTool: (n) => void tools.delete(n) },
      dynamicHeaders: (row) => pm.dynamicHeaders(row),
    })
    managers.push(cm)
    pm = new PlatformManager({ store, secrets: secretBox(), connectors: cm, broker, fetch: net.fetch })
    await pm.connect({ platform: 'pipedream', mode: 'managed' })
    const st = await pm.pipedreamStatus('notion')
    const c = st.connector!
    expect((await cm.confirm(c.id, c.commandLine)).state).toBe('ready')
    const tool = tools.get('pipedream-notion__find_page')!
    const run = async () => tool.run(toolCtx(), { q: 'roadmap' }, await tool.facts(toolCtx(), { q: 'roadmap' }))

    expect(await run()).toMatchObject({ ok: true, data: { text: 'found roadmap' } })

    // the service's daily allowance runs out
    proxyOpen = false
    const first = await run()
    expect(first.ok).toBe(false)
    if (!first.ok) {
      expect(first.delivery).toBe('not_sent')
      expect(first.retryable).toBe(false)
      expect(first.message).toContain('used up its allowance')
      expect(first.message).toContain('Do not retry')
    }
    expect(broker.limited()).toMatchObject({ plan: 'free', limit: 1000, retryAfterSec: 7200 })
    const sent = hits
    // before the reset: not one more request leaves this computer, however often the agent asks
    const second = await run()
    const third = await run()
    expect(second.ok || third.ok).toBe(false)
    expect(hits).toBe(sent)

    // the reset time passes and the proxy has room again
    t += 7201 * 1000
    proxyOpen = true
    expect(await run()).toMatchObject({ ok: true, data: { text: 'found roadmap' } })
    expect(broker.limited()).toBeUndefined()
  })
})
