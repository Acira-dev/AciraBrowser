// SPDX-License-Identifier: AGPL-3.0-only
// The `integrations.*` IPC surface through the REAL platform composition (createPlatform): authority (panel only), strict payloads, nothing secret in
// any answer, the platform router hands `integrations.*` to the hub, and the channel / account / platform flows work end to end over IPC.
import { afterEach, describe, expect, it } from 'vitest'
import { loadIntegrationsConfig } from '../../src/mcp/integrations/config'
import type { ChannelPlatform, ChannelTransport, Handlers, InboundAction, Outbound } from '../../src/mcp/integrations/channels/types'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { NOT_HANDLED } from '../../src/mcp/ipc'
import { FAKE_TOOLS, memoryStore } from '../mcp/helpers'
import { fakeBrowser, json, mockFetch, secretBox } from './helpers'

const platforms: Platform[] = []
afterEach(async () => {
  for (const p of platforms.splice(0)) await p.dispose()
})

class Fake implements ChannelTransport {
  readonly limits = { maxText: 4096, images: false }
  handlers: Handlers | undefined
  sent: Outbound[] = []
  constructor(readonly platform: ChannelPlatform) {}
  async identify() {
    return { botName: 'acira_bot', botId: '7' }
  }
  async start(h: Handlers) {
    this.handlers = h
  }
  async stop() {
    this.handlers = undefined
  }
  async send(_c: string, m: Outbound) {
    this.sent.push(m)
    return { ref: 'r1' }
  }
  async edit() {}
  async ack(_a: InboundAction) {}
}

function build() {
  const store = memoryStore()
  const rt = createLocalRuntime({ store })
  const browser = fakeBrowser()
  const net = mockFetch([
    { match: 'https://oauth2.googleapis.com/token', method: 'POST', handler: () => ({ access_token: 'ya29.ipc', refresh_token: '1//ipc', expires_in: 3600, scope: 'openid' }) },
    { match: 'https://openidconnect.googleapis.com', handler: () => ({ email: 'jordan@example.com' }) },
    { match: 'https://registry.modelcontextprotocol.io', handler: () => ({ servers: [{ server: { name: 'io.github.a/b', description: 'd', remotes: [{ type: 'streamable-http', url: 'https://mcp.a.test/mcp' }] } }], metadata: {} }) },
  ])
  const fake = new Fake('telegram')
  const registered = new Map<string, unknown>()
  const platform = createPlatform({
    store,
    runtime: rt,
    registry: { registerTool: (t) => void registered.set(t.name, t), unregisterTool: (n) => void registered.delete(n) },
    browserTools: () => FAKE_TOOLS,
    secrets: secretBox(),
    activeProfileId: () => 'profile_home',
    ports: [0],
    oauth: { openUrl: browser.openUrl, callbackPorts: [0] },
    integrations: {
      config: loadIntegrationsConfig({ ACIRA_GOOGLE_CLIENT_ID: '123456789012-abcdefghijk.apps.googleusercontent.com' }),
      fetch: net.fetch,
      makeTransport: () => fake,
    },
  })
  platforms.push(platform)
  return { platform, store, fake, browser, registered, net, rt }
}

const PANEL = { senderIsPanel: true }
const ok = (v: unknown): Record<string, any> => {
  expect((v as { ok?: boolean }).ok).toBe(true)
  return v as Record<string, any>
}

describe('integrations.* over the platform router', () => {
  it('is answered by the hub; unknown names fall through', async () => {
    const { platform } = build()
    const out = ok(await platform.invoke('integrations.list', {}, undefined))
    // LAND23 (founder rule, a direct connection to the vendor): no third-party gateway (Klavis, Pipedream, Composio, Zapier) is offered; "Browse more connectors" is off too
    expect(out.platforms.map((p: { id: string }) => p.id)).toEqual([])
    expect(out.registry).toBe(false)
    expect(out.accounts.map((a: { provider: string }) => a.provider)).toEqual(['google', 'microsoft'])
    expect(out.channels.map((c: { platform: string }) => c.platform)).toEqual(['telegram', 'slack', 'discord'])
    expect(out.cloud).toEqual({ configured: false, signedIn: false })
    expect(await platform.invoke('integrations.nothing', {}, PANEL)).toBe(NOT_HANDLED)
  })

  it('everything that changes anything needs the panel as the sender; a payload cannot claim it', async () => {
    const { platform, fake } = build()
    for (const [name, payload] of [
      ['integrations.platform', { action: 'disconnect', platform: 'klavis' }],
      ['integrations.account', { action: 'connect', provider: 'google', services: ['gmail'] }],
      ['integrations.account', { action: 'trust', provider: 'google', trust: true }],
      ['integrations.channel', { action: 'connect', platform: 'telegram', botToken: 'tok' }],
      ['integrations.channel', { action: 'activate', platform: 'telegram', hours: 8 }],
      ['integrations.channel', { action: 'pair', platform: 'telegram' }],
    ] as const) {
      expect(await platform.invoke(name, payload, undefined)).toMatchObject({ ok: false, code: 'untrusted_sender' })
      expect(await platform.invoke(name, payload, { senderIsPanel: false })).toMatchObject({ ok: false, code: 'untrusted_sender' })
      expect(await platform.invoke(name, { ...payload, senderIsPanel: true }, undefined)).toMatchObject({ ok: false, code: 'untrusted_sender' })
    }
    expect(fake.handlers).toBeUndefined()
  })

  it('payloads are strict: unknown fields, bad enums, out-of-range windows are refused with a field path', async () => {
    const { platform } = build()
    expect(await platform.invoke('integrations.channel', { action: 'activate', platform: 'telegram', hours: 999 }, PANEL)).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await platform.invoke('integrations.channel', { action: 'connect', platform: 'whatsapp', botToken: 'x' }, PANEL)).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await platform.invoke('integrations.platform', { action: 'connect', platform: 'klavis', mode: 'managed', extra: 1 }, PANEL)).toMatchObject({ ok: false, code: 'not_available' }) // LAND23: the gateway routes are closed before anything is read
    expect(await platform.invoke('integrations.account', { action: 'connect', provider: 'google', services: [] }, PANEL)).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await platform.invoke('integrations.registry', { q: 'x'.repeat(200) }, PANEL)).toMatchObject({ ok: false, code: 'invalid_payload' })
  })

  it('a channel end to end: connect, pair (the code is returned once), activate, and the answers never contain a token or the code afterwards', async () => {
    const { platform, fake } = build()
    const c = ok(await platform.invoke('integrations.channel', { action: 'connect', platform: 'telegram', botToken: '123456789:SECRET-BOT-TOKEN-abcdefghijklmnop' }, PANEL))
    expect(c.channel.connected).toBe(true)
    const p = ok(await platform.invoke('integrations.channel', { action: 'pair', platform: 'telegram' }, PANEL))
    expect(p.pairing.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
    expect(p.pairing.deepLink).toBe(`https://t.me/acira_bot?start=${p.pairing.code}`)
    expect(fake.handlers).toBeDefined()
    fake.handlers!.onMessage({ userId: '5', chatId: '5', direct: true, text: `/pair ${p.pairing.code}`, at: Date.now() })
    await new Promise((r) => setTimeout(r, 20))
    const act = ok(await platform.invoke('integrations.channel', { action: 'activate', platform: 'telegram', hours: 1 }, PANEL))
    expect(act.channel.state).toBe('on')
    const all = JSON.stringify(await platform.invoke('integrations.list', {}, undefined))
    expect(all).not.toContain('SECRET-BOT-TOKEN')
    expect(all).not.toContain(p.pairing.code)
    expect(fake.sent.some((m) => m.text.includes('Remote control is on'))).toBe(true)
    ok(await platform.invoke('integrations.channel', { action: 'unpair', platform: 'telegram' }, PANEL))
    expect((ok(await platform.invoke('integrations.list', {}, undefined)).channels[0] as { state: string }).state).toBe('not_paired')
  })

  it('a Google account end to end over IPC: sign-in opens the page once, tools appear in the runtime, trust is a visible rule toggle, disconnect removes them', async () => {
    const { platform, browser, registered } = build()
    const out = ok(await platform.invoke('integrations.account', { action: 'connect', provider: 'google', services: ['gmail'] }, PANEL))
    expect(out.account.state).toBe('authorizing')
    expect(browser.opened).toHaveLength(1)
    const done = await (async () => {
      for (let i = 0; i < 100; i++) {
        const s = ok(await platform.invoke('integrations.account', { action: 'status', provider: 'google' }, PANEL)).account
        if (s.connected) return s
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error('not connected')
    })()
    expect(done.email).toBe('jordan@example.com')
    expect(JSON.stringify(done)).not.toContain('ya29')
    expect(registered.has('google__gmail_search')).toBe(true)
    ok(await platform.invoke('integrations.account', { action: 'disconnect', provider: 'google' }, PANEL))
    expect(registered.has('google__gmail_search')).toBe(false)
  })

  it('platform connect without a cloud says so plainly (no throw, a code the panel can act on); the registry browse works for any sender', async () => {
    const { platform } = build()
    // LAND23 (founder rule): every gateway route is refused the same way, with or without a cloud
    expect(await platform.invoke('integrations.platform', { action: 'connect', platform: 'klavis', mode: 'managed' }, PANEL)).toMatchObject({ ok: false, code: 'not_available' })
    expect(await platform.invoke('integrations.platform', { action: 'klavisApps', apps: ['Gmail'] }, PANEL)).toMatchObject({ ok: false, code: 'not_available' })
    const r = ok(await platform.invoke('integrations.registry', { q: 'b' }, undefined))
    expect(r.entries[0]).toMatchObject({ id: 'io.github.a/b', url: 'https://mcp.a.test/mcp' })
    expect(json({}).status).toBe(200)
  })
})
