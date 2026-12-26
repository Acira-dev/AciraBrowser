// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Connect an agent: toggle, rows, the exact-file confirm before any write, tokens shown once, the lease consent card.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { AgentsSection } from './AgentsSection'
import { ExternalSessionLine, LeaseEvent } from './LeaseEvent'
import { LeaseCard } from './LeaseCard'
import { feature } from './index'
import { isLocalOrigin, normalizeStatus, siteName, timeLeft } from './model'
import { setGateSnapshot as seedGate } from '../../features/account/gate'
import { initialSnapshot as seedInitial } from '../../features/account/model'

type Handler = (payload: any) => unknown
let handlers: Record<string, Handler>
let invoke: ReturnType<typeof vi.fn>

const status = (over: Record<string, unknown> = {}) => ({
  ok: true,
  enabled: true,
  running: true,
  port: 47821,
  endpoint: 'http://127.0.0.1:47821/mcp',
  pairings: [],
  sessions: [],
  leases: [],
  pendingLeases: [],
  harnesses: [
    { harness: 'claude-code', name: 'Claude Code', file: 'C:/u/.claude.json', detected: true, state: 'not_connected' },
    { harness: 'codex', name: 'Codex', file: 'C:/u/.codex/config.toml', detected: true, state: 'connected' },
    { harness: 'cursor', name: 'Cursor', file: 'C:/u/.cursor/mcp.json', detected: false, state: 'not_found' },
    { harness: 'vscode', name: 'VS Code', file: 'C:/u/Code/User/mcp.json', detected: true, state: 'stale' },
  ],
  ...over,
})

beforeEach(() => {
  seedGate(seedInitial(), false) // INS13: the account is read (a build with no account service): the agent is not held back by an unknown account
  handlers = { 'mcp.status': () => status() }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))

const calls = (name: string) => invoke.mock.calls.filter((c) => c[0] === name).map((c) => c[1])

describe('model helpers', () => {
  it('normalizes garbage into an empty status and formats sites and time', () => {
    expect(normalizeStatus(undefined).running).toBe(false)
    expect(normalizeStatus({ running: true, pairings: 'x' }).pairings).toEqual([])
    expect(siteName('https://*.shop.test')).toBe('*.shop.test')
    expect(siteName('http://localhost:3000')).toBe('localhost:3000')
    expect(isLocalOrigin('http://127.0.0.1:8080')).toBe(true)
    expect(isLocalOrigin('https://shop.test')).toBe(false)
    expect(timeLeft(1000, 1000)).toBe('Expired')
    expect(timeLeft(1000 + 29 * 60_000, 1000)).toBe('29 min left')
    expect(timeLeft(1000 + 65 * 60_000, 1000)).toBe('1 hr 5 min left')
  })
})

describe('Let other apps control Acira', () => {
  it('shows the toggle and, when running, the address and one row per agent with its state', async () => {
    render(<AgentsSection />)
    expect(await screen.findByLabelText(/Let other apps connect to Acira/)).toBeChecked()
    expect(screen.getByText('http://127.0.0.1:47821/mcp')).toBeInTheDocument()
    expect(screen.getByTestId('state-claude-code')).toHaveTextContent('Not connected')
    expect(screen.getByTestId('state-codex')).toHaveTextContent('Connected')
    expect(screen.getByTestId('state-cursor')).toHaveTextContent('Not found on this computer')
    expect(screen.getByTestId('state-vscode')).toHaveTextContent('Needs reconnecting')
    const rows = screen.getByRole('list', { name: 'Agents' })
    // claude-code + cursor, and the five newer clients the scan did not list (they default to not connected)
    expect(within(rows).getAllByRole('button', { name: 'Connect' })).toHaveLength(7)
    expect(within(rows).getByRole('button', { name: 'Reconnect' })).toBeInTheDocument()
    expect(within(rows).getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })

  it('MCP4: the page shows the path of the discovery file the app wrote (a non-main profile writes inside its own folder)', async () => {
    handlers['mcp.status'] = () => status({ discoveryFile: 'D:/work/profile-2/acira-agent/mcp-discovery.json' })
    render(<AgentsSection />)
    expect(await screen.findByText('D:/work/profile-2/acira-agent/mcp-discovery.json')).toBeInTheDocument()
    expect(screen.getByText('Connection file')).toBeInTheDocument()
  })

  it('FLOW1: when the state of agent access cannot be read the switch still shows, with one plain line saying so (never an empty section)', async () => {
    handlers['mcp.status'] = () => ({ ok: false, message: 'not ready' })
    render(<AgentsSection />)
    const box = await screen.findByLabelText(/Let other apps connect to Acira/)
    expect(box).not.toBeChecked()
    expect(screen.getByTestId('agents-unreadable')).toHaveTextContent("Couldn’t read whether other apps can connect right now. Try again in a moment.")
    expect(screen.queryByRole('list', { name: 'Agents' })).toBeNull()
  })

  it('is off by default: no rows until the user turns it on', async () => {
    handlers['mcp.status'] = () => status({ running: false, enabled: false, endpoint: undefined, harnesses: [] })
    handlers['mcp.toggle'] = (p) => status({ running: p.enabled })
    render(<AgentsSection />)
    const box = await screen.findByLabelText(/Let other apps connect to Acira/)
    expect(box).not.toBeChecked()
    expect(screen.queryByRole('list', { name: 'Agents' })).toBeNull()
    fireEvent.click(box)
    await waitFor(() => expect(calls('mcp.toggle')).toEqual([{ enabled: true }]))
    expect(await screen.findByRole('list', { name: 'Agents' })).toBeInTheDocument()
  })

  it('Connect shows the exact file and entry first; nothing is written until the user confirms', async () => {
    handlers['mcp.connect'] = (p) =>
      p.step === 'plan'
        ? { ok: true, plan: { harness: 'claude-code', name: 'Claude Code', file: 'C:/u/.claude.json', fileExists: true, entryText: '{\n  "mcpServers": { "acira": { "url": "http://127.0.0.1:47821/mcp", "headers": { "Authorization": "Bearer <new token, shown once>" }, "type": "http" } }\n}', existingEntry: false, rewritesFormatting: false, restartHint: 'Restart Claude Code once so it loads the new server.', disclosure: 'The access token is written in plain text into that agent’s own config file.' } }
        : { ok: true, file: 'C:/u/.claude.json', restartHint: 'Restart Claude Code once so it loads the new server.', created: false }
    render(<AgentsSection />)
    const row = (await screen.findByRole('list', { name: 'Agents' })).querySelectorAll('li')[0]!
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Connect' }))
    const plan = await screen.findByTestId('connect-plan')
    expect(within(plan).getByText('C:/u/.claude.json')).toBeInTheDocument()
    expect(within(plan).getByLabelText('Entry to write').textContent).toContain('<new token, shown once>')
    expect(within(plan).getByText(/plain text/)).toBeInTheDocument()
    expect(within(plan).getByText(/backup of the current file is kept/)).toBeInTheDocument()
    expect(calls('mcp.connect')).toEqual([{ harness: 'claude-code', step: 'plan' }]) // only the plan so far
    // cancel writes nothing
    fireEvent.click(within(plan).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('connect-plan')).toBeNull()
    expect(calls('mcp.connect')).toHaveLength(1)
    // connect again and confirm
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Connect' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Write to the file' }))
    await waitFor(() => expect(calls('mcp.connect').at(-1)).toEqual({ harness: 'claude-code', step: 'write', confirmed: true }))
    expect(await screen.findByRole('status')).toHaveTextContent('Written to C:/u/.claude.json. Restart Claude Code once so it loads the new server.')
  })

  it('a file Acira cannot edit safely offers no write button', async () => {
    handlers['mcp.connect'] = () => ({ ok: true, plan: { harness: 'codex', name: 'Codex', file: 'C:/u/.codex/config.toml', fileExists: true, entryText: '', existingEntry: false, rewritesFormatting: false, blocked: 'This config declares mcp_servers inline; add the entry by hand with the snippet.', restartHint: '', disclosure: '' } })
    handlers['mcp.status'] = () => status({ harnesses: [{ harness: 'codex', name: 'Codex', file: 'x', detected: true, state: 'not_connected' }] })
    render(<AgentsSection />)
    const row = (await screen.findByRole('list', { name: 'Agents' })).querySelectorAll('li')[1]!
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByText(/declares mcp_servers inline/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Write to the file' })).toBeNull()
  })

  it('Copy snippet makes a token (shown once) and puts the snippet on the clipboard', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    handlers['mcp.pair'] = () => ({ ok: true, pairing: { id: 'p1' }, token: 'T'.repeat(43), snippets: { claudeCode: 'claude mcp add --transport http acira http://127.0.0.1:47821/mcp --header "Authorization: Bearer TTTT"', codex: '[mcp_servers.acira]', json: '{}' } })
    render(<AgentsSection />)
    const row = (await screen.findByRole('list', { name: 'Agents' })).querySelectorAll('li')[0]!
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Copy snippet' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('claude mcp add --transport http acira')))
    expect(calls('mcp.pair')).toEqual([{ client: 'Claude Code' }])
    expect(await screen.findByTestId('snippet')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('shown only now')
  })

  it('lists active sessions with their lease, and tokens with New token / Remove access', async () => {
    const now = Date.now()
    handlers['mcp.status'] = () =>
      status({
        pairings: [{ id: 'p1', client: 'Claude Code', createdAt: now - 3_600_000, lastUsedAt: now - 60_000 }],
        sessions: [{ sessionId: 's1', pairingId: 'p1', client: 'Claude Code', chatId: 'chat-9', runId: 'r9', createdAt: now - 1000, lastActivityAt: now - 5000, stopped: false }],
        leases: [{ id: 'l1', pairingId: 'p1', client: 'Claude Code', origins: ['https://shop.test'], allowActions: true, expiresAt: now + 29 * 60_000 }],
      })
    handlers['mcp.revoke'] = () => ({ ok: true })
    handlers['mcp.pair'] = () => ({ ok: true })
    render(<AgentsSection />)
    const sessions = await screen.findByRole('list', { name: 'Active sessions' })
    expect(within(sessions).getByText(/May act on shop.test/)).toBeInTheDocument()
    expect(within(sessions).getByText(/\d+ min left/)).toBeInTheDocument()
    const tokens = screen.getByRole('list', { name: 'Access tokens' })
    fireEvent.click(within(tokens).getByRole('button', { name: 'Remove access' }))
    await waitFor(() => expect(calls('mcp.revoke')).toEqual([{ pairingId: 'p1' }]))
    fireEvent.click(within(tokens).getByRole('button', { name: 'New token' }))
    await waitFor(() => expect(calls('mcp.pair')).toEqual([{ pairingId: 'p1' }]))
  })

  it('registers as the "agents" settings section with the lease and session renderers', () => {
    const f = feature as any
    expect(f.settings.id).toBe('agents')
    expect(f.eventRenderers['lease.requested']).toBe(LeaseEvent)
    expect(f.eventRenderers['external.session']).toBe(ExternalSessionLine)
  })
})

describe('Lease consent card', () => {
  const base = { client: 'Claude Code', pairingId: 'pair1', requestId: 'req1', origins: ['https://shop.test'], wantsActions: true, pending: true }

  it('starts read-only with the proposed site ticked, 30 minutes, and names the agent as a quoted label', () => {
    render(<LeaseCard {...base} />)
    expect(screen.getByRole('alertdialog', { name: 'Let an agent use your browser?' })).toBeInTheDocument()
    expect(screen.getByText('“Claude Code” wants to use your browser.')).toBeInTheDocument()
    expect(screen.getByLabelText('shop.test')).toBeChecked()
    expect(screen.getByLabelText(/Allow actions/)).not.toBeChecked() // the agent asked to act, the box still starts unticked
    expect(screen.getByText(/it asked to act/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^How long:/ })).toHaveAttribute('data-value', '30') // a menu button (90 §7)
    expect(screen.getByRole('button', { name: 'Allow for 30 minutes' })).toHaveAttribute('data-kind', 'main')
    expect(screen.getByRole('button', { name: 'Block' })).toBeInTheDocument()
  })

  it('says next to "Allow actions" that it also lets the agent save files to the Acira folder (and not elsewhere)', () => {
    render(<LeaseCard {...base} />)
    const line = screen.getByTestId('lease-files')
    expect(line).toHaveTextContent('can also save files to your Acira folder')
    expect(line).toHaveTextContent('cannot choose another place')
    // it is part of the Actions row, not a separate permission to tick
    expect(line.closest('[data-testid="lease-allows"]')).not.toBeNull() // under "What this allows" (LSE-1)
  })

  it('answers with exactly what the user chose: sites, actions, duration', async () => {
    const answer = vi.fn(async () => ({ ok: true }))
    handlers['mcp.leaseAnswer'] = answer
    render(<LeaseCard {...base} />)
    fireEvent.change(screen.getByLabelText('Add a site'), { target: { value: 'admin.shop.test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByLabelText(/Allow actions/))
    fireEvent.click(screen.getByRole('button', { name: /^How long:/ }))
    fireEvent.click(screen.getByRole('option', { name: '1 hour' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow for 1 hour' }))
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    expect(answer).toHaveBeenCalledWith({ pairingId: 'pair1', requestId: 'req1', approve: true, origins: ['https://shop.test', 'https://admin.shop.test'], allowActions: true, durationMin: 60 })
    expect(await screen.findByTestId('lease-record')).toHaveTextContent('You allowed “Claude Code”')
  })

  it('cannot allow with no site ticked; Esc does not answer it; Don’t allow sends a denial', async () => {
    const answer = vi.fn(async () => ({ ok: true }))
    handlers['mcp.leaseAnswer'] = answer
    render(<LeaseCard {...base} />)
    fireEvent.click(screen.getByLabelText('shop.test'))
    expect(screen.getByRole('button', { name: 'Allow for 30 minutes' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(answer).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Block' }))
    await waitFor(() => expect(answer).toHaveBeenCalledWith({ pairingId: 'pair1', requestId: 'req1', approve: false }))
    expect(await screen.findByTestId('lease-record')).toHaveTextContent('You did not allow “Claude Code”')
  })

  it('warns about local addresses and shows main’s refusal in plain words', async () => {
    handlers['mcp.leaseAnswer'] = () => ({ ok: false, code: 'no_origins', message: 'x' })
    render(<LeaseCard {...base} origins={['http://127.0.0.1:8080']} />)
    expect(screen.getByText(/a local address/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Allow for 30 minutes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick at least one site.')
  })

  it('MCP10: a press on a withdrawn card does nothing and the card ends quietly as a closed record (no error, no grant shown)', async () => {
    const answer = vi.fn(async () => ({ ok: false, code: 'unknown_request', message: 'unknown request' }))
    handlers['mcp.leaseAnswer'] = answer
    render(<LeaseCard {...base} />)
    fireEvent.click(screen.getByRole('button', { name: 'Allow for 30 minutes' }))
    const rec = await screen.findByTestId('lease-record')
    expect(rec).toHaveAttribute('data-status', 'closed')
    expect(rec).toHaveTextContent('The request from “Claude Code” is closed.')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('an answered card is a record, not a form', () => {
    render(<LeaseCard {...base} pending={false} granted={{ origins: ['https://shop.test'], allowActions: false, expiresAt: Date.now() + 60_000 }} />)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByTestId('lease-record')).toHaveTextContent('read only on shop.test')
  })
})

describe('registry renderers', () => {
  const lease = (over: Partial<Extract<RunEvent, { type: 'lease.requested' }>> = {}): Extract<RunEvent, { type: 'lease.requested' }> => ({ type: 'lease.requested', runId: 'r1', chatId: 'c1', seq: 3, at: 1, pairingId: 'pair1', client: 'Claude Code', origins: ['https://shop.test'], allowActions: false, ...over })

  it('LeaseEvent shows the form while the request is pending and the record once it is not', async () => {
    let pending = true
    handlers['mcp.status'] = () => status({ pendingLeases: pending ? [{ requestId: 'q', pairingId: 'pair1', client: 'Claude Code', runId: 'r1', chatId: 'c1', origins: [], allowActions: false }] : [], leases: pending ? [] : [{ id: 'l', pairingId: 'pair1', client: 'Claude Code', origins: ['https://shop.test'], allowActions: true, expiresAt: Date.now() + 1_800_000 }] })
    const { rerender } = render(<LeaseEvent event={lease()} chatId="c1" runId="r1" pinned />)
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    pending = false
    rerender(<LeaseEvent event={lease({ seq: 4 })} chatId="c1" runId="r1" />)
    expect(await screen.findByTestId('lease-record')).toHaveTextContent('may act on shop.test')
  })

  it('the card for acira_run_task says the run uses the person’s model quota; an ordinary request does not', async () => {
    handlers['mcp.status'] = () => status({ pendingLeases: [{ requestId: 'q', pairingId: 'pair1', client: 'Claude Code', runId: 'r1', chatId: 'c1', origins: [], allowActions: false }] })
    const { rerender } = render(<LeaseEvent event={lease({ delegatesTask: true })} chatId="c1" runId="r1" pinned />)
    expect(await screen.findByTestId('lease-quota')).toHaveTextContent(/uses your model quota/)
    // S2 (SEC-M5): the card also says the agent may START tasks while the permission lasts
    expect(screen.getByTestId('lease-runs-tasks')).toHaveTextContent(/start whole tasks/)
    rerender(<LeaseEvent event={lease({ seq: 4 })} chatId="c1" runId="r1" pinned />)
    expect(screen.queryByTestId('lease-quota')).toBeNull()
    expect(screen.queryByTestId('lease-runs-tasks')).toBeNull()
  })

  it('ExternalSessionLine states what happened without model text', () => {
    const base = { type: 'external.session' as const, runId: 'r', chatId: 'c', seq: 1, at: 1, pairingId: 'p', client: 'Codex' }
    const { rerender } = render(<ExternalSessionLine event={{ ...base, state: 'started' }} chatId="c" runId="r" />)
    expect(screen.getByTestId('external-session')).toHaveTextContent('“Codex” started a session')
    rerender(<ExternalSessionLine event={{ ...base, state: 'ended' }} chatId="c" runId="r" />)
    expect(screen.getByTestId('external-session')).toHaveTextContent('“Codex” ended its session')
  })
})

describe('FLOW2: the switch is on the page without opening any fold', () => {
  it('Settings > Model: reachable by role and name, Advanced closed; turning it on shows the address and the agents', async () => {
    const { SettingsSheet } = await import('../../settings/SettingsSheet')
    const { appStore } = await import('../../state/app')
    handlers['mcp.status'] = () => status({ running: false, enabled: false, endpoint: undefined, harnesses: [] })
    handlers['mcp.toggle'] = (p) => status({ running: p.enabled })
    appStore.set(s => ({ ...s, surfaceSection: 'model' }))
    const { container } = render(<SettingsSheet embedded />)
    const box = await screen.findByRole('checkbox', { name: /Let other apps connect to Acira/ })
    expect(container.querySelector('details.ap-adv')?.hasAttribute('open')).toBe(false)
    expect(box.closest('details.ap-adv')).toBeNull()
    fireEvent.click(box)
    expect(await screen.findByText('http://127.0.0.1:47821/mcp')).toBeInTheDocument()
    expect(await screen.findByRole('list', { name: 'Agents' })).toBeInTheDocument()
  })
})
