// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Connectors > Ready-made (R101 connectors): search, one line of state per app, the plain-words sheet (Reads / Changes things), "works in your signed-in tab" rows with nothing to connect,
// "Connected as ...", "Only read", and a connected app's tools grouped with a badge for what sends, deletes or pays.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ConnectorsSection } from './ConnectorsSection'
import type { ConnectorView } from './model'

const conn = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  id: 'c1', name: 'slack', transport: 'http', url: 'https://mcp.slack.com/mcp', trustReads: true, enabled: true, createdAt: 1, state: 'ready', commandLine: 'https://mcp.slack.com/mcp',
  envNames: [], headerNames: [], confirmed: true, tools: [], secretsInMemoryOnly: false, auth: 'oauth', catalogId: 'slack', authState: 'signed_in', askTools: [], drift: [], ...over,
})
const entry = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, letter: name[0], description: `${name} things.`, category: 'app', url: `https://mcp.${id}.example/mcp`, auth: 'oauth', urlStatus: 'verified', docsUrl: `https://docs.${id}.example/mcp`, trustReadsDefault: true, ...over,
})
const catalog = [
  entry('slack', 'Slack', { can: { reads: ['Search messages'], changes: ['Send a message'] } }),
  entry('notion', 'Notion', { can: { reads: ['Read pages'], changes: ['Edit pages'] } }),
  entry('linear', 'Linear'),
  entry('github', 'GitHub'),
  entry('sentry', 'Sentry'),
  entry('monday', 'monday.com'),
  entry('gmail', 'Gmail', { auth: 'oauth_client', can: { reads: ['Search and read mail'], changes: ['Write a draft'] } }),
]
let registeredIds: string[] = []

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let list: ConnectorView[]
beforeEach(() => {
  list = []
  registeredIds = []
  handlers = {
    'connectors.list': () => ({
      ok: true,
      connectors: list,
      catalog: catalog.map((c) => {
        const a = list.find((x) => x.catalogId === c.id)
        const reg = { ...c, registered: c.auth !== 'oauth_client' || registeredIds.includes(c.id) }
        return a ? { ...reg, addedAs: a.id } : reg
      }),
      redirectUrl: 'http://127.0.0.1:47851/oauth/callback',
    }),
  }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])
const row = (section: HTMLElement, name: string) => within(section).getByText(name).closest('li') as HTMLElement

describe('Ready-made', () => {
  it('the row itself opens the details, also when the app is not available yet; Connect is a second button beside it, never inside it', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    const slack = within(row(section, 'Slack')).getByRole('button', { name: 'Details of Slack' }), connect = within(row(section, 'Slack')).getByRole('button', { name: 'Connect Slack' })
    expect(slack).toContainElement(within(row(section, 'Slack')).getByText('Slack'))
    expect(slack).toHaveAccessibleDescription(/\S/)
    expect(slack.contains(connect)).toBe(false)
    expect(section.querySelector('button button')).toBeNull()
    expect(within(section).queryByText('Details')).toBeNull()
    const gmail = within(row(section, 'Gmail')).getByRole('button', { name: 'Details of Gmail' })
    expect(gmail).toHaveAccessibleDescription(/Not available yet$/)
    fireEvent.click(within(gmail).getByTestId('not-available'))
    expect(await screen.findByTestId('ready-sheet')).toBeInTheDocument()
  })

  it('is a searchable list with one line per app; an app that needs an app of the company shows "Not available yet" and no Connect', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    expect(within(section).getByRole('heading', { name: 'Ready-made' })).toBeInTheDocument()
    expect(within(row(section, 'Gmail')).getByTestId('ready-line')).toHaveTextContent('Gmail things.')
    // an app whose vendor needs the company's registered app (none in this build): "Not available yet", Details, no Connect; a plain app offers both
    expect(within(row(section, 'Gmail')).getByTestId('not-available')).toHaveTextContent('Not available yet')
    expect(within(row(section, 'Gmail')).queryByLabelText('Connect Gmail')).toBeNull()
    expect(within(row(section, 'Gmail')).getByLabelText('Details of Gmail')).toBeInTheDocument()
    // an app that has no direct connection is not in this list at all (R101 CONN-ONLY)
    expect(within(section).queryByText('Outlook')).toBeNull()
    expect(within(section).queryByText('LinkedIn')).toBeNull()
    expect(within(row(section, 'Slack')).getByLabelText('Connect Slack')).toBeInTheDocument()
    expect(within(row(section, 'Slack')).getByLabelText('Details of Slack')).toBeInTheDocument()
    // search
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search apps' }), { target: { value: 'sent' } })
    expect(within(section).getByText('Sentry')).toBeInTheDocument()
    expect(within(section).queryByText('Slack')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search apps' }), { target: { value: 'zzz' } })
    expect(screen.getByRole('status')).toHaveTextContent('No app matches “zzz”.')
  })

  it('the sheet lists what an app can do in plain words and always says that sending, deleting and paying ask first', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    fireEvent.click(within(row(section, 'Slack')).getByLabelText('Details of Slack'))
    const sheet = await screen.findByTestId('ready-sheet')
    expect(within(sheet).getByText('Search messages')).toBeInTheDocument()
    expect(within(sheet).getByText('Send a message')).toBeInTheDocument()
    expect(within(sheet).getByText('Reads')).toBeInTheDocument()
    expect(within(sheet).getByText('Changes things')).toBeInTheDocument()
    expect(within(sheet).getByText('Anything that sends, deletes or pays always asks you first.')).toBeInTheDocument()
    expect(within(sheet).getByText('Vendor page: docs.slack.example')).toBeInTheDocument()
    // Connect from the sheet opens the exact-address card of the existing flow
    fireEvent.click(within(sheet).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByTestId('connect-card')).toBeInTheDocument()
    expect(screen.queryByTestId('ready-sheet')).toBeNull()
  })

  it('Gmail needs an app registered with Google: the details say so and keep "Connect with your own app"; with a registered app the row has Connect and the card asks for nothing', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    fireEvent.click(within(row(section, 'Gmail')).getByLabelText('Details of Gmail'))
    const sheet = await screen.findByTestId('ready-sheet')
    expect(within(sheet).getByTestId('not-available-help')).toHaveTextContent('Not available yet: Acira has not registered its own app with Gmail')
    expect(within(sheet).getByRole('button', { name: 'Connect with your own app' })).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: 'Connect' })).toBeNull()
  })

  it('once an app is registered the row has Connect and its card asks for no client id', async () => {
    registeredIds = ['gmail']
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    expect(within(row(section, 'Gmail')).queryByTestId('not-available')).toBeNull()
    fireEvent.click(within(row(section, 'Gmail')).getByLabelText('Connect Gmail'))
    const card = await screen.findByTestId('connect-card')
    expect(within(card).queryByLabelText('Client id')).toBeNull()
    expect(within(card).getByRole('button', { name: 'Connect' })).not.toBeDisabled()
  })

  it('shows real connections only: nothing apart, no "No connection needed" group, no tab wording; a search for an app we have no connection to finds nothing', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    expect(screen.queryByTestId('no-connection-group')).toBeNull()
    expect(screen.queryByTestId('no-connection-row')).toBeNull()
    expect(screen.queryByText(/No connection needed/)).toBeNull()
    expect(screen.queryByText(/signed-in tab/)).toBeNull()
    // never counted as a connector: the connected list stays empty
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    // the list ends the section: nothing but the "Add a connector" row follows it, and no group of any kind
    expect(section.closest('[data-testid=connectors-section]')!.querySelector('.ap-conn__noconn')).toBeNull()
    expect(section.nextElementSibling!.nextElementSibling).toBeNull()
    for (const word of ['WhatsApp', 'Outlook', 'LinkedIn']) {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search apps' }), { target: { value: word } })
      expect(within(screen.getByTestId('connector-catalog')).queryByText(word)).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent(word)
    }
  })

  it('a connected app says who, a lapsed one says to sign in again; Manage goes to its settings', async () => {
    list = [conn({ accountLabel: 'ada@example.com' }), conn({ id: 'c2', name: 'notion', catalogId: 'notion', authState: 'needs_reauth' })]
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    expect(within(row(section, 'Slack')).getByTestId('ready-line')).toHaveTextContent('Connected as ada@example.com')
    expect(within(row(section, 'Notion')).getByTestId('ready-line')).toHaveTextContent('Needs sign-in again')
    expect(within(row(section, 'Slack')).getByLabelText('Manage Slack')).toBeInTheDocument()
    expect(within(row(section, 'Slack')).queryByLabelText('Connect Slack')).toBeNull()
    expect(document.getElementById('conn-c1')).not.toBeNull()
  })
})

describe('A connected app: Only read, and tools grouped by what they do', () => {
  const tools = [
    { name: 'slack__search', toolName: 'search', description: 'Search', readOnlyHint: true, allowed: true, changed: false, enabled: true, kind: 'read', label: 'Search' },
    { name: 'slack__send_message', toolName: 'send_message', description: 'Send', readOnlyHint: false, allowed: false, changed: false, enabled: true, kind: 'send', label: 'Send a Slack message' },
    { name: 'slack__delete_file', toolName: 'delete_file', description: 'Delete', readOnlyHint: false, allowed: false, changed: false, enabled: true, kind: 'delete', label: 'Delete file' },
  ]

  it('groups Reads before Changes things, words each tool, badges what sends / deletes / pays, and the Only read switch calls the channel', async () => {
    list = [conn({ tools: tools as ConnectorView['tools'] })]
    handlers['connectors.toggle'] = (p: any) => {
      list = [conn({ tools: tools as ConnectorView['tools'], readOnlyMode: p.readOnlyMode })]
      return { ok: true, connector: list[0] }
    }
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: /3 tools/ }))
    const toolList = screen.getByRole('list', { name: 'Tools of slack' })
    const text = toolList.textContent ?? ''
    expect(text.indexOf('Reads')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('Reads')).toBeLessThan(text.indexOf('Changes things'))
    expect(within(toolList).getByText('Send a Slack message')).toBeInTheDocument()
    expect(within(toolList).getByText('Sends')).toBeInTheDocument()
    expect(within(toolList).getByText('Deletes')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/Only read/))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c1', readOnlyMode: true }]))
  })

  it('with Only read on, the changes are left out and cannot be switched back on one by one', async () => {
    const off = tools.map((t) => (t.kind === 'read' ? t : { ...t, enabled: false }))
    list = [conn({ tools: off as ConnectorView['tools'], readOnlyMode: true })]
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: /3 tools/ }))
    const toolList = screen.getByRole('list', { name: 'Tools of slack' })
    expect(within(toolList).getAllByText('left out by Only read')).toHaveLength(2)
    expect(within(toolList).getByLabelText('Use send_message')).toBeDisabled()
    expect(screen.getByLabelText(/Only read/)).toBeChecked()
  })
})

describe('Ready-made in a right-to-left language', () => {
  it('a row\'s one line follows its own text, so an English description is cut at its end, not at its start (the cell itself is right to left in Arabic)', async () => {
    render(<ConnectorsSection />)
    const section = await screen.findByTestId('connector-catalog')
    expect(within(row(section, 'Slack')).getByTestId('ready-line')).toHaveAttribute('dir', 'auto')
  })
})
