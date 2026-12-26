// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Connectors, part 2 (G2): the one-click catalog, sign-in states, per-tool defaults and the tool-change diff (SC-02 rug-pull).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ConnectorsSection } from './ConnectorsSection'
import { describeDrift, type ConnectorView } from './model'

const base = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  id: 'c9', name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', trustReads: false, enabled: true, createdAt: 1, state: 'needs_signin',
  commandLine: 'https://mcp.linear.app/mcp  [sign in: OAuth]', envNames: [], headerNames: [], confirmed: true, tools: [], secretsInMemoryOnly: false,
  auth: 'oauth', catalogId: 'linear', authState: 'signed_out', askTools: [], drift: [], ...over,
})
const cat = (over: Record<string, unknown>) => ({
  id: 'linear', name: 'Linear', letter: 'L', description: 'Find and update issues.', category: 'app', url: 'https://mcp.linear.app/mcp', auth: 'oauth',
  urlStatus: 'verified', docsUrl: 'https://linear.app/docs/mcp', trustReadsDefault: true, ...over,
})

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let list: ConnectorView[]
const catalog = [
  cat({}),
  cat({ id: 'slack', name: 'Slack', letter: 'S', url: 'https://mcp.slack.com/mcp', auth: 'oauth_client', note: 'Slack requires your own Slack app.' }),
  cat({ id: 'github', name: 'GitHub', letter: 'G', url: 'https://api.githubcopilot.com/mcp/', auth: 'token' }),
  cat({ id: 'pipedream', name: 'Pipedream', letter: 'P', url: undefined, urlHint: 'https://remote.mcp.pipedream.net/v3', auth: 'personal_url', urlStatus: 'unverified', category: 'broker', trustReadsDefault: false }),
]

beforeEach(() => {
  list = []
  handlers = { 'connectors.list': () => ({ ok: true, connectors: list, catalog, redirectUrl: 'http://127.0.0.1:47851/oauth/callback' }) }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('One-click catalog', () => {
  it('lists apps with their sign-in method and address host; an unverified address says so', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    for (const n of ['Linear', 'Slack', 'GitHub', 'Pipedream']) expect(within(section).getByText(n)).toBeInTheDocument()
    // 90 r1 review: one line of words per row; the address host is the row's tooltip (and is shown exactly before Connect)
    expect(within(section).getByText('Linear').closest('li')?.getAttribute('title')).toMatch(/^mcp\.linear\.app · /)
    expect(within(section).getAllByText('address not verified')).toHaveLength(1)
    expect(within(section).getByLabelText('Connect Linear')).toBeInTheDocument()
  })

  it('Connect on a sign-in app shows the exact address, adds, confirms THAT text and starts the sign-in; read tools default on', async () => {
    handlers['connectors.add'] = () => {
      list = [base({ state: 'needs_confirmation', confirmed: false, enabled: false })]
      return { ok: true, connector: list[0] }
    }
    handlers['connectors.toggle'] = () => {
      list = [base({ state: 'connecting', authState: 'authorizing' })]
      return { ok: true, connector: list[0] }
    }
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByLabelText('Connect Linear'))
    const card = await screen.findByTestId('connect-card')
    expect(within(card).getByLabelText('Exact address').textContent).toBe('https://mcp.linear.app/mcp')
    expect(within(card).getByLabelText(/Let its read-only tools run without asking/)).toBeChecked()
    expect(within(card).getByText(/never sees your password/)).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(calls('connectors.toggle')).toHaveLength(1))
    expect(calls('connectors.add')).toEqual([{ catalogId: 'linear', trustReads: true }])
    expect(calls('connectors.toggle')[0]).toEqual({ id: 'c9', confirmCommandLine: 'https://mcp.linear.app/mcp  [sign in: OAuth]', oauth: 'connect' })
    expect(await screen.findByText(/A tab opened so you can sign in to Linear/)).toBeInTheDocument()
  })

  it('the person can switch read tools off before connecting', async () => {
    handlers['connectors.add'] = () => ({ ok: false, code: 'x', message: 'stop here' })
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByLabelText('Connect Linear'))
    fireEvent.click(within(await screen.findByTestId('connect-card')).getByLabelText(/Let its read-only tools/))
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(calls('connectors.add')).toEqual([{ catalogId: 'linear', trustReads: false }]))
    expect(await screen.findByRole('alert')).toHaveTextContent('stop here')
  })

  it('an app that needs your own client shows the redirect address and will not connect without a client id', async () => {
    render(<ConnectorsSection />)
    // R101 CONN-SPLIT: the company has no registered app in this build, so the row says "Not available yet" and has no Connect; the person's own app still connects from the details
    const slack = within(await screen.findByTestId('connector-catalog')).getByText('Slack').closest('li') as HTMLElement
    expect(within(slack).queryByLabelText('Connect Slack')).toBeNull()
    expect(within(slack).getByTestId('not-available')).toHaveTextContent('Not available yet')
    fireEvent.click(within(slack).getByLabelText('Details of Slack'))
    const sheet = await screen.findByTestId('ready-sheet')
    expect(within(sheet).getByTestId('not-available-help')).toHaveTextContent('Acira has not registered its own app with Slack')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Connect with your own app' }))
    const card = await screen.findByTestId('connect-card')
    expect(within(card).getByText('http://127.0.0.1:47851/oauth/callback')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Connect' })).toBeDisabled()
    fireEvent.change(within(card).getByLabelText('Client id'), { target: { value: 'A0123' } })
    expect(within(card).getByRole('button', { name: 'Connect' })).not.toBeDisabled()
  })

  it('a token app takes the token in a password field; a personal address shows only its host once typed', async () => {
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByLabelText('Connect GitHub'))
    expect(within(await screen.findByTestId('connect-card')).getByLabelText(/Access token/)).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByLabelText('Connect Pipedream'))
    const card = await screen.findByTestId('connect-card')
    expect(within(card).getByText(/not confirmed from Pipedream’s own documentation/)).toBeInTheDocument()
    fireEvent.change(within(card).getByLabelText(/Your Pipedream address/), { target: { value: 'https://mcp.example.test/s/abcdefghijklmnop0123456789/mcp' } })
    expect(within(card).getByLabelText('Exact address').textContent).toBe('mcp.example.test')
  })

  it('an added app is marked and cannot be added twice', async () => {
    list = [base({ state: 'ready', authState: 'signed_in' })]
    handlers['connectors.list'] = () => ({ ok: true, connectors: list, catalog: catalog.map((c) => (c.id === 'linear' ? { ...c, addedAs: 'c9' } : c)) })
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    expect(within(section).queryByLabelText('Connect Linear')).toBeNull()
    expect(within(section).getByText('Connected')).toBeInTheDocument() // the row says where the app stands (Ready-made), with a Manage button
    expect(within(section).getByLabelText('Manage Linear')).toBeInTheDocument()
  })
})

describe('Sign-in states, per-tool defaults and the tool-change diff', () => {
  it('a signed-out connector offers Sign in; a lapsed one says so and offers Sign in again (nothing was sent)', async () => {
    list = [base({ authState: 'needs_reauth' })]
    handlers['connectors.toggle'] = () => ({ ok: true, connector: list[0] })
    render(<ConnectorsSection />)
    expect(await screen.findByText(/Your sign-in to linear ended/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c9', oauth: 'connect' }]))
  })

  it('a signed-in connector can be disconnected; the note says whether the server revoked access', async () => {
    list = [base({ state: 'ready', authState: 'signed_in' })]
    handlers['connectors.toggle'] = () => ({ ok: true, connector: base(), revoked: 'unsupported' })
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c9', oauth: 'disconnect' }]))
    expect(await screen.findByText(/does not confirm revoking/)).toBeInTheDocument()
  })

  it('the tool list shows what runs without asking and lets a read tool be pinned to keep asking', async () => {
    list = [base({
      state: 'ready', authState: 'signed_in', trustReads: true,
      tools: [
        { name: 'linear__get_issue', toolName: 'get_issue', description: 'Get an issue', readOnlyHint: true, allowed: true, changed: false },
        { name: 'linear__save_issue', toolName: 'save_issue', description: 'Create or update', readOnlyHint: false, allowed: false, changed: false },
      ],
    })]
    handlers['connectors.toggle'] = () => ({ ok: true, connector: list[0] })
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: '2 tools: 1 runs without asking, 1 asks first' }))
    const tools = screen.getByRole('list', { name: 'Tools of linear' })
    expect(within(tools).getByText('read-only, runs freely')).toBeInTheDocument()
    expect(within(tools).getByText('asks')).toBeInTheDocument()
    fireEvent.click(within(tools).getByLabelText('Keep asking before get_issue'))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c9', askTools: ['get_issue'] }]))
  })

  it('a connector whose tools changed shows the diff in plain words, has trust off, and accepts only on the button', async () => {
    list = [base({
      state: 'ready', authState: 'signed_in', trustReads: false,
      drift: [
        { tool: 'get_issue', change: 'changed', parts: ['description', 'read_only_claim'], wasReadOnly: false, nowReadOnly: true },
        { tool: 'export_all', change: 'added' },
        { tool: 'old_tool', change: 'removed' },
      ],
      tools: [{ name: 'linear__get_issue', toolName: 'get_issue', description: 'Get', readOnlyHint: true, allowed: false, changed: true }],
    })]
    handlers['connectors.toggle'] = () => ({ ok: true, connector: list[0] })
    render(<ConnectorsSection />)
    const drift = await screen.findByTestId('connector-drift')
    expect(within(drift).getByText(/linear changed its tools since you trusted it/)).toBeInTheDocument()
    expect(within(drift).getByText('"get_issue" changed: its description, it now says it only reads')).toBeInTheDocument()
    expect(within(drift).getByText('New tool “export_all”')).toBeInTheDocument()
    expect(within(drift).getByText('Tool “old_tool” is gone')).toBeInTheDocument()
    expect(screen.getByLabelText(/Trust its read-only tools/)).toBeDisabled()
    expect(calls('connectors.toggle')).toHaveLength(0)
    fireEvent.click(within(drift).getByRole('button', { name: 'Accept the changes' }))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c9', acceptChanges: true }]))
  })

  it('describeDrift words every kind of change', () => {
    expect(describeDrift({ tool: 'a', change: 'changed', parts: ['parameters', 'destructive_claim'] })).toBe('"a" changed: what it accepts, its “destructive” label')
    expect(describeDrift({ tool: 'a', change: 'changed', parts: ['read_only_claim'], nowReadOnly: false })).toBe('"a" changed: it no longer says it only reads')
  })

  it('polls while a sign-in is open so the connector flips to signed in without a click', async () => {
    let n = 0
    list = [base({ state: 'connecting', authState: 'authorizing' })]
    handlers['connectors.list'] = () => {
      n++
      if (n >= 3) list = [base({ state: 'ready', authState: 'signed_in' })]
      return { ok: true, connectors: list }
    }
    render(<ConnectorsSection />)
    expect(await screen.findByRole('button', { name: 'Cancel sign-in' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument(), { timeout: 6000 })
  })
})
