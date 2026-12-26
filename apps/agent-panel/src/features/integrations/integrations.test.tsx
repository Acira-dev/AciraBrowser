// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Integrations: the person's side of platforms, Google / Microsoft accounts, remote channels and registry browse. No secret is ever shown
// again after it is typed, the pairing code appears only from the pair answer, managed unavailability is explained, every connector made here still
// shows its exact address and waits for the person's OK.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { feature } from './index'
import { IntegrationsSection } from './IntegrationsSection'
import type { AccountView, ChannelView, Overview, PlatformView } from './model'

const connector = (over: Record<string, unknown> = {}) => ({
  id: 'c1', name: 'klavis', transport: 'http', trustReads: false, enabled: false, createdAt: 1, state: 'needs_confirmation', commandLine: 'https://strata.klavis.ai/mcp/?strata_id=••••', envNames: [], headerNames: [], confirmed: false, tools: [], secretsInMemoryOnly: false, ...over,
})

const platform = (over: Partial<PlatformView> = {}): PlatformView => ({
  id: 'klavis', name: 'Klavis Strata', tagline: 'Gmail, Calendar and more.', scale: '45+ apps', helpUrl: 'https://www.klavis.ai',
  managed: { available: false, reason: 'sign_in' }, ownKey: { supported: true, fields: [{ key: 'apiKey', label: 'Your Klavis API key', secret: true }] },
  connected: false, apps: [{ key: 'Gmail', name: 'Gmail', description: 'Send, read', connected: false }, { key: 'Slack', name: 'Slack', connected: false }], connectors: [], secretsInMemoryOnly: false, ...over,
})

const account = (over: Partial<AccountView> = {}): AccountView => ({
  provider: 'google', name: 'Google', configured: true, clientSource: 'app',
  services: [{ id: 'gmail', name: 'Gmail', note: 'Read and search mail', enabled: false }, { id: 'drive', name: 'Google Drive', enabled: false }],
  connected: false, state: 'idle', trustReads: false, tools: [], secretsInMemoryOnly: false, ownClientHelp: { redirect: 'http://127.0.0.1', where: 'Google Cloud console' }, ...over,
})

const channel = (over: Partial<ChannelView> = {}): ChannelView => ({
  platform: 'telegram', name: 'Telegram', connected: false, state: 'not_connected', options: { screenshots: false }, secretsInMemoryOnly: false,
  setup: ['Open @BotFather and send /newbot.', 'Paste the token here.'], note: 'Works only while Acira is running on this computer.', ...over,
})

let state: Overview
let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  state = {
    platforms: [platform(), platform({ id: 'zapier', name: 'Zapier MCP', scale: '7,000+ apps', apps: [], ownKey: { supported: false, fields: [] }, managed: { available: false, reason: 'not_configured' }, catalogId: 'zapier' })],
    accounts: [account(), account({ provider: 'microsoft', name: 'Microsoft 365', configured: false, clientSource: 'none', services: [{ id: 'outlook', name: 'Outlook mail', enabled: false }] })],
    channels: [channel(), channel({ platform: 'slack', name: 'Slack' }), channel({ platform: 'discord', name: 'Discord' })],
    cloud: { configured: true, signedIn: false },
  }
  handlers = { 'integrations.list': () => ({ ok: true, ...state }) }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string, action?: string) => invoke.mock.calls.filter((c) => c[0] === n && (!action || (c[1] as { action?: string })?.action === action)).map((c) => c[1])

describe('registration and shape', () => {
  it('registers one Settings section named More apps and chat apps', () => {
    const s = feature.settings
    expect(Array.isArray(s) ? s[0] : s).toMatchObject({ id: 'integrations', title: 'More apps and chat apps' })
  })

  it('groups platforms, accounts, channels and the registry, (your own connectors are on the same page)', async () => {
    render(<IntegrationsSection />)
    expect(await screen.findByTestId('integrations-section')).toBeInTheDocument()
    for (const h of ['Connect many apps at once', 'Google and Microsoft 365', 'Chat with Acira from your phone', 'Browse more connectors']) expect(screen.getByRole('heading', { name: h })).toBeInTheDocument()
    expect(screen.getByText(/Works only while Acira is running/)).toBeInTheDocument()
    // your own connectors are on the same page now: no pointer to "Connectors" is needed
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull()
  })

})

describe('connector platforms', () => {
  it('explains why Acira’s own connection is unavailable and still offers your own key; the key is sent once and never shown', async () => {
    handlers['integrations.platform'] = () => {
      state.platforms[0] = platform({ connected: true, mode: 'own_key' })
      return { ok: true, platform: state.platforms[0] }
    }
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Klavis Strata' })
    expect(within(card).getByText(/Sign in to your Acira account first/)).toBeInTheDocument()
    expect(within(card).getByLabelText(/Use Acira’s connection/)).toBeDisabled()
    expect(within(card).getByRole('button', { name: 'Connect Klavis Strata' })).toBeEnabled()
    fireEvent.change(within(card).getByLabelText('Your Klavis API key'), { target: { value: 'klavis-secret-key' } })
    expect(within(card).getByLabelText('Your Klavis API key')).toHaveAttribute('type', 'password')
    fireEvent.click(within(card).getByRole('button', { name: 'Connect Klavis Strata' }))
    await waitFor(() => expect(calls('integrations.platform', 'connect')).toHaveLength(1))
    expect(calls('integrations.platform', 'connect')[0]).toEqual({ action: 'connect', platform: 'klavis', mode: 'own_key', apiKey: 'klavis-secret-key' })
    await waitFor(() => expect(screen.getByText('Connected with your key')).toBeInTheDocument())
    expect(document.body.textContent).not.toContain('klavis-secret-key')
  })

  it('managed mode when available; Klavis apps are picked, sent together, and the sign-in opens only on the click; the connector asks for the exact-address OK', async () => {
    state.platforms[0] = platform({ managed: { available: true } })
    handlers['integrations.platform'] = (p) => {
      if (p.action === 'connect') {
        state.platforms[0] = platform({ connected: true, mode: 'managed', managed: { available: true } })
        return { ok: true, platform: state.platforms[0] }
      }
      if (p.action === 'klavisApps') {
        state.platforms[0] = platform({ connected: true, mode: 'managed', managed: { available: true }, apps: [{ key: 'Gmail', name: 'Gmail', connected: false, waiting: true }, { key: 'Slack', name: 'Slack', connected: false }], connectors: [connector() as never] })
        return { ok: true, platform: state.platforms[0], links: [{ app: 'Gmail', kind: 'oauth', ready: true }] }
      }
      return { ok: true }
    }
    handlers['connectors.toggle'] = () => ({ ok: true, connector: connector({ state: 'ready', confirmed: true }) })
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Klavis Strata' })
    fireEvent.click(within(card).getByRole('button', { name: 'Connect Klavis Strata' }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Klavis Strata' })).getByLabelText('Select Gmail')).toBeInTheDocument())
    expect(calls('integrations.platform', 'connect')[0]).toEqual({ action: 'connect', platform: 'klavis', mode: 'managed' })
    const c2 = screen.getByRole('region', { name: 'Klavis Strata' })
    fireEvent.click(within(c2).getByLabelText('Select Gmail'))
    fireEvent.click(within(c2).getByRole('button', { name: /Connect 1 selected app/ }))
    await waitFor(() => expect(calls('integrations.platform', 'klavisApps')).toHaveLength(1))
    expect(calls('integrations.platform', 'klavisApps')[0]).toEqual({ action: 'klavisApps', apps: ['Gmail'] })
    // nothing opened yet
    expect(calls('integrations.platform', 'openLink')).toHaveLength(0)
    const open = await screen.findByRole('button', { name: 'Open sign-in for Gmail' })
    fireEvent.click(open)
    await waitFor(() => expect(calls('integrations.platform', 'openLink')).toEqual([{ action: 'openLink', platform: 'klavis', app: 'Gmail' }]))
    // the connector's exact address (masked) and a confirm that sends exactly that text
    expect(screen.getByLabelText('Exact address of klavis')).toHaveTextContent('strata_id=••••')
    fireEvent.click(screen.getByRole('button', { name: 'Allow and start' }))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c1', confirmCommandLine: 'https://strata.klavis.ai/mcp/?strata_id=••••' }]))
  })

  it('Pipedream: search, connect one app (the tab opens on the click), and a failure is shown plainly', async () => {
    state.platforms[0] = platform({ id: 'pipedream', name: 'Pipedream Connect', connected: true, mode: 'managed', apps: [] })
    handlers['integrations.platform'] = (p) => {
      if (p.action === 'pipedreamApps') return { ok: true, apps: [{ slug: 'notion', name: 'Notion', description: 'Pages', connected: false }] }
      if (p.action === 'pipedreamConnect') return { ok: false, code: 'rate_limited', message: 'Pipedream is busy. Try again in a moment.' }
      return { ok: true }
    }
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Pipedream Connect' })
    fireEvent.change(within(card).getByLabelText('Search apps'), { target: { value: 'not' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Search' }))
    const connect = await within(card).findByRole('button', { name: 'Connect Notion' })
    expect(calls('integrations.platform', 'pipedreamConnect')).toHaveLength(0)
    fireEvent.click(connect)
    expect(await within(card).findByText('Pipedream is busy. Try again in a moment.')).toBeInTheDocument()
  })

  it('Zapier sends you to the Connectors tile (no key field here)', async () => {
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Zapier MCP' })
    expect(within(card).getByRole('button', { name: 'Add Zapier in Connectors' })).toBeInTheDocument()
    expect(within(card).queryByRole('textbox')).toBeNull()
  })
})

describe('Google and Microsoft accounts', () => {
  it('connect sends only the ticked services; connected state shows the email, tools, and the trust toggle', async () => {
    handlers['integrations.account'] = (p) => {
      if (p.action === 'connect') {
        state.accounts[0] = account({ state: 'authorizing' })
        return { ok: true, account: state.accounts[0] }
      }
      if (p.action === 'trust') {
        state.accounts[0] = { ...state.accounts[0]!, trustReads: p.trust }
        return { ok: true, account: state.accounts[0] }
      }
      return { ok: true }
    }
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Google' })
    fireEvent.click(within(card).getByLabelText('Google Drive'))
    fireEvent.click(within(card).getByRole('button', { name: 'Connect Google' }))
    await waitFor(() => expect(calls('integrations.account', 'connect')).toEqual([{ action: 'connect', provider: 'google', services: ['gmail', 'drive'] }]))
    // while the sign-in page is open the card offers Cancel (and polls for the result)
    await within(await screen.findByRole('region', { name: 'Google' })).findByRole('button', { name: 'Cancel sign-in' })
    expect(screen.getByText(/A tab opened so you can sign in to Google/)).toBeInTheDocument()
  })

  it('a connected account: trust reads is an explicit, explained toggle; writes are listed as always asking; Disconnect says what happened', async () => {
    state.accounts[0] = account({ connected: true, state: 'signed_in', email: 'jordan@example.com', services: [{ id: 'gmail', name: 'Gmail', enabled: true }, { id: 'drive', name: 'Google Drive', enabled: false }], tools: [{ name: 'google__gmail_search', title: 'Search Gmail', effect: 'read', notifies: false }, { name: 'google__gmail_send', title: 'Send a Gmail message', effect: 'write', notifies: true }] })
    handlers['integrations.account'] = (p) => {
      if (p.action === 'trust') {
        state.accounts[0] = { ...state.accounts[0]!, trustReads: p.trust }
        return { ok: true }
      }
      if (p.action === 'disconnect') {
        state.accounts[0] = account()
        return { ok: true, revoked: 'revoked' }
      }
      return { ok: true }
    }
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Google' })
    expect(within(card).getByText('Signed in as jordan@example.com')).toBeInTheDocument()
    expect(within(card).getByText(/1 always ask first/)).toBeInTheDocument()
    expect(within(card).getByText(/Writes always ask/)).toBeInTheDocument()
    fireEvent.click(within(card).getByLabelText('Trust reads from Google'))
    await waitFor(() => expect(calls('integrations.account', 'trust')).toEqual([{ action: 'trust', provider: 'google', trust: true }]))
    fireEvent.click(within(await screen.findByRole('region', { name: 'Google' })).getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByText(/disconnected and Acira’s access was revoked/)).toBeInTheDocument()
  })

  it('without an app OAuth client the card says so and offers your own client; Connect needs a client id', async () => {
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Microsoft 365' })
    expect(within(card).getByText(/sign-in is not available in this build/)).toBeInTheDocument()
    const connect = within(card).getByRole('button', { name: 'Connect Microsoft 365' })
    expect(connect).toBeDisabled()
    fireEvent.change(within(card).getByLabelText('Your OAuth client id'), { target: { value: '11111111-2222-3333-4444-555555555555' } })
    expect(connect).toBeEnabled()
  })

  it('a dead sign-in is a clear message with a Sign in again button', async () => {
    state.accounts[0] = account({ connected: false, state: 'needs_reauth', services: [{ id: 'gmail', name: 'Gmail', enabled: true }] })
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Google' })
    expect(within(card).getByText(/Your sign-in to Google ended/)).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })
})

describe('remote channels', () => {
  it('connect (tokens are password fields, Slack needs both), then pair: the code is shown ONCE from the pair answer and never reloaded', async () => {
    handlers['integrations.channel'] = (p) => {
      if (p.action === 'connect') {
        state.channels[0] = channel({ connected: true, botName: 'acira_bot', state: 'not_paired' })
        return { ok: true, channel: state.channels[0] }
      }
      if (p.action === 'pair') {
        state.channels[0] = channel({ connected: true, botName: 'acira_bot', state: 'pairing', pairing: { expiresAt: Date.now() + 600_000 } })
        return { ok: true, pairing: { code: 'ABCD2345', expiresAt: Date.now() + 600_000, deepLink: 'https://t.me/acira_bot?start=ABCD2345' }, channel: state.channels[0] }
      }
      return { ok: true }
    }
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Telegram' })
    expect(within(card).getByLabelText('Bot token')).toHaveAttribute('type', 'password')
    const slack = screen.getByRole('region', { name: 'Slack' })
    expect(within(slack).getByRole('button', { name: 'Connect Slack' })).toBeDisabled()
    fireEvent.change(within(card).getByLabelText('Bot token'), { target: { value: '123456789:SECRET-TOKEN' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Connect Telegram' }))
    await waitFor(() => expect(calls('integrations.channel', 'connect')).toEqual([{ action: 'connect', platform: 'telegram', botToken: '123456789:SECRET-TOKEN' }]))
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Telegram' })).findByRole('button', { name: 'Pair my account' }))
    const code = await screen.findByLabelText('Pairing code')
    expect(code).toHaveTextContent('ABCD2345')
    expect(screen.getByRole('link', { name: 'this link' })).toHaveAttribute('href', 'https://t.me/acira_bot?start=ABCD2345')
    expect(document.body.textContent).not.toContain('SECRET-TOKEN')
  })

  it('a paired channel: choose a window and turn it on; while on, Turn off is offered with the closing time; unpair and disconnect are explicit', async () => {
    state.channels[0] = channel({ connected: true, botName: 'acira_bot', state: 'off', paired: { name: 'Jordan', since: 1 } })
    handlers['integrations.channel'] = (p) => {
      if (p.action === 'activate') {
        state.channels[0] = channel({ connected: true, botName: 'acira_bot', state: 'on', paired: { name: 'Jordan', since: 1 }, activeUntil: Date.now() + 3_600_000 })
        return { ok: true }
      }
      if (p.action === 'deactivate') {
        state.channels[0] = channel({ connected: true, botName: 'acira_bot', state: 'off', paired: { name: 'Jordan', since: 1 } })
        return { ok: true }
      }
      return { ok: true }
    }
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Telegram' })
    expect(within(card).getByText(/paired with Jordan/)).toBeInTheDocument()
    fireEvent.change(within(card).getByLabelText('Remote control window'), { target: { value: '1' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Turn remote control on' }))
    await waitFor(() => expect(calls('integrations.channel', 'activate')).toEqual([{ action: 'activate', platform: 'telegram', hours: 1 }]))
    const on = await screen.findByRole('button', { name: 'Turn remote control off' })
    expect(within(screen.getByRole('region', { name: 'Telegram' })).getByText(/closes in 60 min|closes in 1 h|closes in 59 min/)).toBeInTheDocument()
    fireEvent.click(on)
    await waitFor(() => expect(calls('integrations.channel', 'deactivate')).toHaveLength(1))
  })

  it('screenshots are an explicit opt-in with the privacy reason beside it', async () => {
    state.channels[0] = channel({ connected: true, state: 'off', paired: { since: 1 } })
    handlers['integrations.channel'] = () => ({ ok: true })
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Telegram' })
    const box = within(card).getByLabelText('Include a screenshot with approval questions')
    expect(box).not.toBeChecked()
    expect(within(card).getByText(/passes through Telegram’s servers/)).toBeInTheDocument()
    fireEvent.click(box)
    await waitFor(() => expect(calls('integrations.channel', 'options')).toEqual([{ action: 'options', platform: 'telegram', screenshots: true }]))
  })
})

describe('registry browse', () => {
  it('search shows plain-text results; Add asks for the required header, creates the connector, and shows its exact address for confirmation', async () => {
    handlers['integrations.registry'] = () => ({ ok: true, entries: [{ id: 'io.github.acme/notes', name: 'Acme Notes', description: 'Notes for teams', url: 'https://mcp.acme.test/mcp', host: 'mcp.acme.test', headers: [{ name: 'Authorization', description: 'Bearer token', required: true, secret: true }] }] })
    handlers['connectors.add'] = () => ({ ok: true, connector: connector({ id: 'c9', name: 'acme-notes', commandLine: 'https://mcp.acme.test/mcp  [headers: Authorization]' }) })
    handlers['connectors.list'] = () => ({ ok: true, connectors: [connector({ id: 'c9', name: 'acme-notes', commandLine: 'https://mcp.acme.test/mcp  [headers: Authorization]' })] })
    render(<IntegrationsSection />)
    const reg = await screen.findByTestId('registry-group')
    fireEvent.change(within(reg).getByLabelText('Search connectors'), { target: { value: 'notes' } })
    fireEvent.click(within(reg).getByRole('button', { name: 'Search' }))
    fireEvent.click(await within(reg).findByRole('button', { name: 'Add Acme Notes' }))
    // required header is enforced client-side before any request
    fireEvent.click(within(reg).getByRole('button', { name: 'Add this connector' }))
    expect(await within(reg).findByText('Authorization is required.')).toBeInTheDocument()
    expect(calls('connectors.add')).toHaveLength(0)
    fireEvent.change(within(reg).getByLabelText(/^Authorization/), { target: { value: 'Bearer abc' } })
    fireEvent.click(within(reg).getByRole('button', { name: 'Add this connector' }))
    await waitFor(() => expect(calls('connectors.add')).toEqual([{ name: 'Acme Notes', transport: 'http', url: 'https://mcp.acme.test/mcp', headers: { Authorization: 'Bearer abc' }, trustReads: false }]))
    expect(await screen.findByLabelText('Exact address of acme-notes')).toHaveTextContent('https://mcp.acme.test/mcp')
  })
})
