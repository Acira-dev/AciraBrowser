// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-13: a coding agent whose own tools Acira cannot fully keep off ("limited isolation") is a state, not an error. The founder saw "Codex" and "Hermes Agent" with a red, three-line, cut-off
// paragraph and "Use", and asked why they were not working. Now: one calm line + a quiet caution badge at rest; the badge (and "Use") open a small sheet with three plain lines; "Use" is the confirm
// ("Use it" / "Cancel"); only a real failure to start is red. The gate itself is the core's (acp/service.ts needs_ack, acp/host.ts acp_needs_ack): tests/agent-core/test/acp/bundle.test.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectAI, entriesFrom, setConnectSay, setConnectText, type AgentRow, type ConnectApi, type FoundReport } from '@browser/features/connect-ai'
import { describeError, ErrorCard } from '../../chat/ChatError'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { panelConnectApi } from './connectHost'

const LINES = [
  { text: 'Its own file reading and shell cannot be fully switched off, so a file on this computer could still be read.', say: { id: 'say.acp.iso.codex.can' } },
  { text: 'Acira turns off what it can, runs it read-only in an empty folder, and stops the task if one of its own tools runs or a secret would leave.', say: { id: 'say.acp.iso.codex.does' } },
  { text: 'Not verified by Acira yet.', say: { id: 'say.acp.iso.unverified' } },
]
const NOTE = "Limited isolation. Codex's own file reading and shell cannot be fully switched off from outside, and it has not been verified. Acira turns off what it can, runs it read-only in an empty folder and stops the task if one of its own tools runs or a secret would leave, but a file on this computer could still be read."
const HERMES = [
  { text: 'Its own file, shell and web tools cannot be switched off, so it may still read files on this computer on its own.', say: { id: 'say.acp.iso.tools.can' } },
  { text: 'Acira rejects every tool it asks about and stops the task if a secret would leave.', say: { id: 'say.acp.iso.reject.does' } },
  { text: 'Not verified by Acira yet.', say: { id: 'say.acp.iso.unverified' } },
]
const rows = (over: Partial<Record<string, Partial<AgentRow>>> = {}): AgentRow[] => [
  { id: 'claude', name: 'Claude Code', status: 'ready', selected: false, limited: false, version: '2.1.119', ...over.claude },
  { id: 'codex', name: 'Codex', status: 'ready', selected: false, limited: true, caution: true, version: '0.133.0', note: NOTE, lines: LINES, ...over.codex },
  { id: 'hermes', name: 'Hermes Agent', status: 'ready', selected: false, limited: true, caution: true, lines: HERMES, ...over.hermes },
  { id: 'opencode', name: 'opencode', status: 'not_installed', selected: false, limited: true, caution: true, installUrl: 'https://example.test/opencode', ...over.opencode },
]

function fakeApi(over: Partial<ConnectApi> = {}): ConnectApi {
  return {
    providers: async () => entriesFrom([]),
    plans: async () => [],
    signIn: async id => ({ id, name: id, button: id, plans: '', method: 'browser', keyOnly: false, status: 'none' }),
    pasteCode: async id => ({ id, name: id, button: id, plans: '', method: 'browser', keyOnly: false, status: 'none' }),
    cancelSignIn: async () => undefined,
    finishPlan: async () => ({ ok: true }),
    openPage: () => undefined,
    connectProvider: async () => ({ ok: true }),
    useFound: async () => ({ ok: true }),
    ...over,
  }
}

async function openAgents(api: ConnectApi): Promise<void> {
  render(<ConnectAI api={api} start="ways" layout="auto" />)
  fireEvent.click(await screen.findByRole('button', { name: /^Coding agent/ }))
  await screen.findByText('Hermes Agent')
}
const rowOf = (name: string): HTMLElement => screen.getByText(name, { selector: 'b.cai-name' }).closest('.cai-grow') as HTMLElement

afterEach(() => { setConnectText(undefined); setConnectSay(undefined); setIpcForTests(undefined) })

describe('the row at rest', () => {
  it('a limited agent is one calm line and a quiet badge: no paragraph, no error tone, nothing cut off', async () => {
    await openAgents(fakeApi({ agents: async () => rows() }))
    for (const name of ['Codex', 'Hermes Agent']) {
      const row = rowOf(name)
      expect(within(row).getByRole('button', { name: /limited isolation/i })).toBeInTheDocument()
      expect(row.querySelector('.is-bad')).toBeNull() // red is for failures only
      expect(row.querySelector('[role="alert"]')).toBeNull()
      expect(row.querySelector('.cai-note')).toBeNull() // no paragraph in the row
      expect(row.textContent).not.toMatch(/cannot be (fully )?switched off|file reading|Not verified/) // the facts live in the sheet
      const sub = row.querySelector('.cai-sub') as HTMLElement
      expect(sub.className).toContain('is-wrap') // wraps, never clipped
    }
    expect(rowOf('Codex').querySelector('.cai-sub')!.textContent).toBe('Found on this computer · version 0.133.0')
    expect(rowOf('Hermes Agent').querySelector('.cai-sub')!.textContent).toBe('Found on this computer')
    // a verified agent has no badge; an agent that is not installed says so and has none either
    expect(within(rowOf('Claude Code')).queryByRole('button', { name: /limited isolation/i })).toBeNull()
    expect(within(rowOf('opencode')).queryByRole('button', { name: /limited isolation/i })).toBeNull()
    expect(rowOf('opencode').querySelector('.cai-sub')!.textContent).toBe('Not installed')
    expect(within(rowOf('opencode')).getByRole('button', { name: 'Get' })).toBeInTheDocument()
    // no sheet is open at rest
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('every "Use" is the same width (one rule for the list), and the badge is the caution tone, never the error one', () => {
    const css = readFileSync(path.resolve(__dirname, '../../../../../src/features/connect-ai/connect-ai.css'), 'utf8')
    const rule = (selector: string): string => new RegExp(`${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    expect(rule('.cai-badge')).toMatch(/--acira-caution-ink/)
    expect(rule('.cai-badge')).not.toMatch(/danger|--danger|coral/)
    expect(rule('.cai-badge:hover')).not.toMatch(/danger/)
    expect(rule('.cai-grow .acira-button')).toMatch(/min-width: 64px/)
    // nothing in the note or the sheet is clipped: no single-line clamp, no ellipsis, no line clamp
    for (const s of ['.cai-sub.is-wrap', '.cai-sheet-line', '.cai-sheet-title', '.cai-sheet']) {
      expect(rule(s), s).not.toMatch(/nowrap|ellipsis|line-clamp|overflow: hidden/)
    }
    expect(rule('.cai-sub.is-wrap')).toMatch(/white-space: normal/)
  })
})

describe('the sheet', () => {
  it('the badge opens the three plain lines (and Esc closes them); nothing is used', async () => {
    const useAgent = vi.fn(async () => ({ ok: true as const }))
    await openAgents(fakeApi({ agents: async () => rows(), useAgent }))
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: /limited isolation/i }))
    const sheet = await screen.findByRole('dialog', { name: 'Codex: limited isolation' })
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    const lines = Array.from(sheet.querySelectorAll('.cai-sheet-line')).map(p => p.textContent)
    expect(lines).toEqual(LINES.map(l => l.text)) // what it can still do, what Acira does, "Not verified by Acira yet."
    expect(within(sheet).getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: 'Use it' })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useAgent).not.toHaveBeenCalled()
  })

  it('"Use" on a limited agent is the confirm: Cancel starts nothing, "Use it" confirms, the row keeps its badge', async () => {
    const useAgent = vi.fn(async () => ({ ok: true as const, using: 'Codex' }))
    await openAgents(fakeApi({ agents: async () => rows(), useAgent }))
    const use = () => within(rowOf('Codex')).getByRole('button', { name: 'Use' })
    fireEvent.click(use())
    let sheet = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    expect(Array.from(sheet.querySelectorAll('.cai-sheet-line')).map(p => p.textContent)).toEqual(LINES.map(l => l.text))
    expect(useAgent).not.toHaveBeenCalled() // the sheet is shown first: nothing starts without "Use it"
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useAgent).not.toHaveBeenCalled()
    fireEvent.click(use())
    sheet = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use it' }))
    expect(useAgent).toHaveBeenCalledTimes(1)
    expect(useAgent).toHaveBeenCalledWith('codex', true)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(rowOf('Codex')).getByRole('button', { name: /limited isolation/i })).toBeInTheDocument() // kept after it was chosen
    expect(rowOf('Codex').querySelector('.cai-sub')!.textContent).toBe('Connected · Using Codex')
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument() // the same Done as the key and sign-in forms: the side panel can then move on to the composer
  })

  it('a verified agent goes straight through; a start that the core refuses for want of the OK opens the confirm, never a failure', async () => {
    const useAgent = vi.fn(async (id: string, ack?: boolean) => (id === 'claude' && !ack ? { ok: false as const, reason: '', needsAck: true } : { ok: true as const, using: id }))
    await openAgents(fakeApi({ agents: async () => rows(), useAgent }))
    fireEvent.click(within(rowOf('Claude Code')).getByRole('button', { name: 'Use' }))
    const sheet = await screen.findByRole('dialog', { name: /^Use Claude Code with limited isolation\?$/ })
    expect(rowOf('Claude Code').querySelector('.is-bad')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use it' }))
    expect(useAgent).toHaveBeenLastCalledWith('claude', true)
  })

  it('the sheet speaks the host\'s language (the core\'s ids go through the host\'s `say`)', async () => {
    render(<ConnectAI api={fakeApi({ agents: async () => rows() })} say={(said, fallback) => `[${said.id}] ${fallback.slice(0, 5)}`} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Coding agent/ }))
    await screen.findByText('Hermes Agent')
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: /limited isolation/i }))
    const sheet = await screen.findByRole('dialog')
    expect(sheet.textContent).toContain('[say.acp.iso.codex.can] Its o')
    expect(sheet.textContent).toContain('[say.acp.iso.unverified] Not v')
  })
})

describe('a failure to start is the only thing in the error tone', () => {
  it('a refused start says what happened in the row, in the error tone, and the row stays usable', async () => {
    const useAgent = vi.fn(async () => ({ ok: false as const, reason: 'Claude Code could not be started.', next: 'Sign in with claude, then try again.' }))
    await openAgents(fakeApi({ agents: async () => rows(), useAgent }))
    await act(async () => { fireEvent.click(within(rowOf('Claude Code')).getByRole('button', { name: 'Use' })) })
    const alert = await screen.findByRole('alert')
    expect(alert.className).toContain('is-bad')
    expect(alert.textContent).toBe('Claude Code could not be started. Sign in with claude, then try again.')
    expect(within(rowOf('Claude Code')).getByRole('button', { name: 'Use' })).toBeEnabled()
  })
})

describe('"Ready to use": a found coding agent', () => {
  const report: FoundReport = { servers: [], keys: [], agents: [{ id: 'codex', name: 'Codex CLI', login: 'signed_in', supported: true, acpId: 'codex' }, { id: 'hermes', name: 'Hermes Agent', login: 'unknown', supported: true, acpId: 'hermes' }] }

  it('is the same row: the badge at rest, "Use" opens the confirm, "Use it" connects with the acknowledgement, Cancel connects nothing', async () => {
    const useAgent = vi.fn(async (id: string) => ({ ok: true as const, using: id }))
    render(<ConnectAI api={fakeApi({ detect: async () => report, agents: async () => rows(), useAgent })} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    await screen.findByText('Hermes Agent', { selector: 'b.cai-name' })
    await waitFor(() => expect(within(rowOf('Codex')).getByRole('button', { name: /limited isolation/i })).toBeInTheDocument())
    expect(rowOf('Codex').querySelector('.is-bad')).toBeNull()
    expect(rowOf('Hermes Agent').textContent).not.toMatch(/cannot be switched off/) // the sentence that was drawn in red and cut at 240 characters
    fireEvent.click(within(rowOf('Hermes Agent')).getByRole('button', { name: 'Use' }))
    let sheet = await screen.findByRole('dialog', { name: 'Use Hermes Agent with limited isolation?' })
    expect(useAgent).not.toHaveBeenCalled()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useAgent).not.toHaveBeenCalled()
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Use' }))
    sheet = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use it' }))
    await waitFor(() => expect(useAgent).toHaveBeenCalledTimes(1))
    expect(useAgent).toHaveBeenCalledWith('codex', true) // the same door as the Coding agent list, with the acknowledgement
  })

  it('a host that answers needs-OK (no agent list loaded yet) opens the confirm, not a red sentence', async () => {
    const useFound = vi.fn(async (_item: unknown, opts?: { acknowledged?: boolean }) => (opts?.acknowledged ? { ok: true as const, using: 'Codex' } : { ok: false as const, reason: '', needsAck: true }))
    render(<ConnectAI api={fakeApi({ detect: async () => report, useFound })} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    await screen.findByText('Codex', { selector: 'b.cai-name' })
    await act(async () => { fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Use' })) })
    const sheet = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sheet.querySelectorAll('.cai-sheet-line')).toHaveLength(1) // no lines came with it: the generic note, never nothing
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use it' }))
    await waitFor(() => expect(useFound).toHaveBeenLastCalledWith(expect.anything(), { acknowledged: true }))
  })
})

describe('the chat when a limited agent was not confirmed', () => {
  const ENGINE_SENTENCE = `acp_needs_ack: codex: ${NOTE} Choose it in Settings > Model > Your coding agent and confirm that you understand, then try again.`

  it('says it in two plain lines with one button; the engine\'s long sentence is not shown', () => {
    for (const message of [ENGINE_SENTENCE, `Error invoking remote method 'acira-agent:send': Error: ${ENGINE_SENTENCE}`]) {
      const v = describeError(message)
      expect(v).toMatchObject({ kind: 'agent_ack', title: 'Codex needs your OK first', agentId: 'codex', canRetry: false })
      expect(v.text).toBe('Codex has limited isolation. Review what that means, then the task starts.')
      expect(`${v.title} ${v.text}`).not.toMatch(/cannot be fully switched off|empty folder|Choose it in Settings/)
      expect(v.actions).toEqual([{ id: 'review_agent', label: 'Review', primary: true }])
    }
    expect(describeError('acp_needs_ack: hermes: x').title).toBe('Hermes Agent needs your OK first')
    // every other failure keeps its own words
    expect(describeError('acp_not_ready: Codex CLI is not installed.').kind).not.toBe('agent_ack')
  })

  it('Review opens the same confirm; "Use it" records the OK through the core and tries the task again; Cancel does neither', async () => {
    const calls: Array<{ name: string; payload: unknown }> = []
    setIpcForTests({
      invoke: (async (name: string, payload: unknown) => {
        calls.push({ name, payload })
        if (name === 'acp.status') return { engine: '', agents: [{ id: 'codex', name: 'Codex CLI', label: 'x', status: 'ready', installed: true, login: 'signed_in', isolation: 'limited', isolationNote: NOTE, isolationLines: LINES.map(l => ({ sentence: l.text, say: l.say })), acknowledged: false, selected: false }] }
        if (name === 'acp.select') return { engine: 'codex', agents: [] }
        return { ok: true }
      }) as never,
    })
    appStore.set(s => ({ ...s, chatId: 'c1' }))
    const retry = vi.fn()
    render(<ErrorCard view={describeError(ENGINE_SENTENCE)} onRetry={retry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Codex needs your OK first')
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    const sheet = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    expect(Array.from(sheet.querySelectorAll('.cai-sheet-line')).map(p => p.textContent)).toEqual(LINES.map(l => l.text))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.some(c => c.name === 'acp.select')).toBe(false)
    expect(retry).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Use it' }))
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1))
    expect(calls.find(c => c.name === 'acp.select')!.payload).toEqual({ id: 'codex', acknowledge: true })
  })

  it('an older core\'s `acp_not_ready: Limited isolation. Codex\'s own ...` and a raw `needs_ack:` are read the same way (the agent is named in the note); no other refusal is mistaken for it', () => {
    expect(describeError(`acp_not_ready: ${NOTE} Choose it in Settings > Model > Your coding agent and confirm that you understand, then try again.`)).toMatchObject({ kind: 'agent_ack', agentId: 'codex' })
    expect(describeError('acp_not_ready: Limited isolation. Hermes\' own file, shell and web tools cannot be switched off from outside, and it has not been verified.')).toMatchObject({ kind: 'agent_ack', agentId: 'hermes' })
    expect(describeError('acp_not_ready: Not checked on this version yet. Acira switches its own tools off.')).toMatchObject({ kind: 'agent_ack', agentId: 'claude' })
    expect(describeError('acp_not_ready: Codex CLI is not installed on this computer.').kind).not.toBe('agent_ack')
  })
})

// ---- the team's round-2 rulings (founder, notes S22: "wtf is this", "come on") ------------------------------------------------------------------------------------------------------
const SETUP = [
  { text: 'Acira adds a small connector for Codex CLI in its own folder.', say: { id: 'say.acp.setup.connector.l1', p: { name: 'Codex CLI' } } },
  { text: 'Nothing is installed globally on your computer.', say: { id: 'say.acp.setup.connector.l2' } },
  { text: 'It is removed with Acira.', say: { id: 'say.acp.setup.connector.l3' } },
]
/** The list the founder saw: Claude Code (ready, verified), Codex (needs its one-time setup, limited), Hermes (ready, limited) and Ollama (a local server). */
const founder = (codex: Partial<AgentRow> = {}): AgentRow[] => [
  { id: 'claude', name: 'Claude Code', status: 'ready', selected: false, limited: false },
  { id: 'codex', name: 'Codex', status: 'needs_setup', selected: false, limited: true, caution: true, version: '0.133.0', lines: LINES, setupLines: SETUP, ...codex },
  { id: 'hermes', name: 'Hermes Agent', status: 'ready', selected: false, limited: true, caution: true, lines: HERMES },
]
const founderReport: FoundReport = {
  servers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', status: 'running', models: [{ id: 'qwen3:8b' }] }],
  keys: [],
  agents: [{ id: 'claude', name: 'Claude Code', login: 'signed_in', supported: true, acpId: 'claude' }, { id: 'codex', name: 'Codex CLI', login: 'signed_in', supported: true, acpId: 'codex' }, { id: 'hermes', name: 'Hermes Agent', login: 'unknown', supported: true, acpId: 'hermes' }],
}
async function openFound(api: ConnectApi): Promise<void> {
  render(<ConnectAI api={api} start="ways" layout="auto" />)
  fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
  await screen.findByText('Ollama', { selector: 'b.cai-name' })
  await waitFor(() => expect(within(rowOf('Codex')).getByRole('button', { name: 'Set up' })).toBeInTheDocument())
}

describe('"Ready to use" as the founder saw it: states are not errors', () => {
  it('at rest: no element in the error tone, and every row has the same anatomy: a mark, a name (and the quiet badge), ONE short line, ONE trailing button; nothing long lives in a row', async () => {
    await openFound(fakeApi({ detect: async () => founderReport, agents: async () => founder(), useAgent: async () => ({ ok: true }), setupAgent: async () => ({ ok: true }) }))
    const grows = Array.from(document.querySelectorAll<HTMLElement>('.cai-grow'))
    expect(grows).toHaveLength(4)
    for (const row of grows) {
      const name = row.querySelector('.cai-name')!.textContent
      expect(row.querySelector('.is-bad'), name).toBeNull()
      expect(row.querySelector('[role="alert"]'), name).toBeNull()
      expect(row.querySelector('.cai-note'), name).toBeNull()
      expect(row.querySelectorAll('.cai-plate'), name).toHaveLength(1)
      expect(row.querySelectorAll('.cai-name'), name).toHaveLength(1)
      expect(row.querySelectorAll('.cai-sub'), name).toHaveLength(1)
      expect(row.querySelectorAll('button.acira-button'), name).toHaveLength(1) // ONE trailing button (the badge is a quiet button of its own, beside the name)
      expect(row.querySelector('button.acira-button')!.textContent!.length, name).toBeLessThanOrEqual(8)
      expect(row.querySelector('.cai-sub')!.textContent!.length, `${name}: one short line`).toBeLessThanOrEqual(64)
    }
    expect(screen.queryByRole('alert')).toBeNull()
    // Codex: found, needs its one-time setup (a plain line, never the core's sentence), and the button says what it does
    expect(rowOf('Codex').querySelector('.cai-sub')!.textContent).toBe('Found on this computer · needs a one-time setup')
    expect(within(rowOf('Codex')).getByRole('button', { name: 'Set up' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/One click to finish|own folder \(nothing/)
    expect(within(rowOf('Claude Code')).getByRole('button', { name: 'Use' })).toBeInTheDocument()
    expect(within(rowOf('Hermes Agent')).getByRole('button', { name: 'Use' })).toBeInTheDocument()
    expect(within(rowOf('Ollama')).getByRole('button', { name: 'Use' })).toBeInTheDocument()
  })

  it('"Set up" opens the sheet with what it adds (three plain lines); Cancel runs nothing; "Set up" shows the progress in the row, then the row says "Use"', async () => {
    let release!: () => void
    const setupAgent = vi.fn(() => new Promise<{ ok: true }>(resolve => { release = () => resolve({ ok: true }) }))
    let ready = false
    await openFound(fakeApi({ detect: async () => founderReport, agents: async () => founder(ready ? { status: 'ready', setupLines: undefined } : {}), useAgent: async () => ({ ok: true }), setupAgent }))
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Set up' }))
    let sheet = await screen.findByRole('dialog', { name: 'Set up Codex?' })
    expect(Array.from(sheet.querySelectorAll('.cai-sheet-line')).map(p => p.textContent)).toEqual(SETUP.map(l => l.text))
    expect(Array.from(sheet.querySelectorAll('button')).map(b => b.textContent)).toEqual(['Cancel', 'Set up'])
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(setupAgent).not.toHaveBeenCalled()
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Set up' }))
    sheet = await screen.findByRole('dialog', { name: 'Set up Codex?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Set up' }))
    await waitFor(() => expect(setupAgent).toHaveBeenCalledWith('codex'))
    expect(rowOf('Codex').querySelector('.cai-sub')!.textContent).toBe('Setting up…') // progress, in plain ink
    expect(rowOf('Codex').querySelector('.is-bad')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    ready = true
    await act(async () => { release() })
    await waitFor(() => expect(within(rowOf('Codex')).getByRole('button', { name: 'Use' })).toBeInTheDocument())
    expect(rowOf('Codex').querySelector('.cai-sub')!.textContent).toBe('Found on this computer · version 0.133.0')
    expect(within(rowOf('Codex')).getByRole('button', { name: /limited isolation/i })).toBeInTheDocument() // its badge was there all along
  })

  it('a setup that fails is the one thing in the error tone, with the reason, and the row stays usable', async () => {
    const setupAgent = vi.fn(async () => ({ ok: false as const, reason: 'The connector could not be installed.', next: 'Check your internet connection and try again.' }))
    await openFound(fakeApi({ detect: async () => founderReport, agents: async () => founder(), useAgent: async () => ({ ok: true }), setupAgent }))
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Set up' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Set up Codex?' })).getByRole('button', { name: 'Set up' }))
    const alert = await screen.findByRole('alert')
    expect(alert.className).toContain('is-bad')
    expect(alert.textContent).toBe('The connector could not be installed. Check your internet connection and try again.')
    expect(document.querySelectorAll('.is-bad')).toHaveLength(1) // only the row that failed
    expect(within(rowOf('Codex')).getByRole('button', { name: 'Set up' })).toBeEnabled()
  })

  it('a core that says "not set up yet" for a row that looked ready opens the setup sheet; one that says the OK is missing opens the confirm: right where "Use" was pressed, never a sentence, never "Open Coding agent under Add an AI"', async () => {
    const useAgent = vi.fn(async (id: string) => (id === 'claude' ? { ok: false as const, reason: '', needsSetup: true } : { ok: false as const, reason: '', needsAck: true }))
    await openFound(fakeApi({ detect: async () => founderReport, agents: async () => founder(), useAgent, setupAgent: async () => ({ ok: true }) }))
    fireEvent.click(within(rowOf('Claude Code')).getByRole('button', { name: 'Use' }))
    const setup = await screen.findByRole('dialog', { name: 'Set up Claude Code?' })
    expect(setup.querySelectorAll('.cai-sheet-line')).toHaveLength(1) // no lines came with it
    fireEvent.click(within(setup).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toMatch(/Open "Coding agent"|needs_ack|not_ready|acp_not_ready/)
  })
})

describe('the side panel\'s host answers the core\'s refusals as steps, not sentences', () => {
  const NOT_SET_UP = 'not_ready: One click to finish: Acira adds a small connector for Codex CLI in its own folder (nothing is installed globally, and it is removed with Acira).'
  const host = (select: unknown, status: string) => setIpcForTests({
    invoke: (async (name: string) => {
      if (name === 'acp.select') throw new Error(String(select))
      if (name === 'acp.status') return { engine: '', agents: [{ id: 'codex', name: 'Codex CLI', status, isolation: 'limited' }] }
      return { ok: true }
    }) as never,
  })

  it('needs_ack is the confirm; not_ready for an agent that needs its setup is the setup sheet; any other refusal is a real failure with the core\'s own sentence', async () => {
    host('needs_ack: Limited isolation. Codex\'s own file reading and shell cannot be fully switched off from outside.', 'ready')
    expect(await panelConnectApi.useAgent!('codex', false)).toEqual({ ok: false, reason: '', needsAck: true })
    expect(await panelConnectApi.useFound({ type: 'agent', agent: { id: 'codex', name: 'Codex CLI', login: 'signed_in', supported: true, acpId: 'codex' } })).toEqual({ ok: false, reason: '', needsAck: true })
    host(NOT_SET_UP, 'needs_setup')
    expect(await panelConnectApi.useAgent!('codex', true)).toEqual({ ok: false, reason: '', needsSetup: true })
    host('not_ready: Codex CLI is installed but not signed in. Open a terminal, run codex login, and sign in with ChatGPT.', 'needs_login')
    const failed = await panelConnectApi.useAgent!('codex', true)
    expect(failed).toMatchObject({ ok: false, reason: 'Codex is not signed in.' })
    expect((failed as { next?: string }).next).toMatch(/codex login/)
    expect(JSON.stringify(await panelConnectApi.useAgent!('codex', true))).not.toMatch(/needs_ack|not_ready/)
  })
})

describe('the error tone is only for a failure of something the person just tried', () => {
  it('in the Connect component\'s own stylesheet, only these rules use the error colour, and each is a failure state', () => {
    const css = readFileSync(path.resolve(__dirname, '../../../../../src/features/connect-ai/connect-ai.css'), 'utf8')
    const selectors = [...css.matchAll(/([^{}]+)\{([^{}]*(?:danger|--bad|coral)[^{}]*)\}/g)].map(m => m[1]!.trim().replace(/^\/\*[\s\S]*?\*\/\s*/, ''))
    expect(selectors.sort()).toEqual(['.cai-field[aria-invalid=\'true\']', '.cai-joined.is-bad', '.cai-status.bad', '.cai-sub.is-bad'])
  })

  it('in the views, an error-toned element is only ever drawn from a failed state (the row\'s `bad` phase, the sign-in\'s `failed`, a refused form); the sheet and the badge have none', () => {
    const dir = path.resolve(__dirname, '../../../../../src/features/connect-ai')
    const views = readFileSync(path.join(dir, 'views.tsx'), 'utf8').split('\n')
    const uses = views.map((l, i) => ({ l, n: i + 1 })).filter(x => /is-bad|cai-status bad|role="alert"|role=\{state\.phase/.test(x.l))
    expect(uses.length).toBeGreaterThan(0)
    for (const { l, n } of uses) expect(l, `views.tsx:${n}`).toMatch(/phase === 'bad'|phase\.kind === 'failed'|: <div className="cai-status bad"/) // (the form's status is the else branch of its `status.ok`)
    const sheet = readFileSync(path.join(dir, 'agentSheet.tsx'), 'utf8')
    expect(sheet).not.toMatch(/is-bad|role="alert"|danger|--btn-danger/)
    const css = readFileSync(path.join(dir, 'connect-ai.css'), 'utf8')
    for (const s of ['.cai-badge', '.cai-sheet', '.cai-sheet-line', '.cai-sheet-title', '.cai-scrim']) expect(new RegExp(`${s.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '', s).not.toMatch(/danger|--bad|coral/)
  })

  it('Settings > Model: the coding agent\'s row has the quiet badge and no error tone; the source has no alert for a state', () => {
    const src = readFileSync(path.resolve(__dirname, 'ModelSection.tsx'), 'utf8')
    const agentRow = src.slice(src.indexOf('function AgentRow('), src.indexOf('export function ModelSection'))
    expect(agentRow).not.toMatch(/role="alert"|danger|is-bad|ap-form__error/)
    expect(agentRow).toMatch(/LimitedBadge/)
  })
})

beforeEach(() => { document.body.innerHTML = '' })
