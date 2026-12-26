// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// I4 + audit 99 MDLP-6, R101 UI-2: the coding agents' state and words. The list people see is the shared Connect component's "Coding agent" view (connectAi.test.tsx); this file keeps
// the hook that reads/chooses/sets up agents through acp.status / acp.select / acp.setup and the plain words for each state.
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { setCodingAgentFrom } from '../../state/app'
import { CONNECTIONS_CHANGED } from './connectionsEvent'
import { agentTitle, agentWords, useCodingAgents, type CodingAgentRow, type CodingAgentsView } from './CodingAgents'

let calls: Array<[string, any]>
function mockIpc(handlers: Record<string, (p: any) => unknown>) {
  calls = []
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return handlers[name]?.(payload) }) as never })
}

const row = (over: Partial<CodingAgentRow> & { id: string; name: string; status: CodingAgentRow['status'] }): CodingAgentRow => ({
  label: `Use ${over.name}`, installed: over.status !== 'not_installed', login: 'unknown', guidance: `guidance for ${over.name}`, installUrl: `https://example.test/${over.id}`, selected: false, ...over,
})
const view = (agents: CodingAgentRow[], engine = ''): CodingAgentsView => ({ agents, engine, policy: { note: 'n' }, running: [] })

beforeEach(() => { calls = [] })

describe('coding agents: words', () => {
  it('names each program the way a person says it and says what a state needs in plain words', () => {
    expect(agentTitle({ id: 'claude', name: 'claude' })).toBe('Claude Code')
    expect(agentTitle({ id: 'codex', name: 'codex' })).toBe('Codex')
    expect(agentTitle({ id: 'gemini', name: 'gemini' })).toBe('Gemini CLI')
    expect(agentTitle({ id: 'opencode', name: 'opencode' })).toBe('opencode')
    expect(agentWords(row({ id: 'claude', name: 'Claude Code', status: 'ready' }))).toBe('Ready · uses your own login, no key')
    // a limited agent's isolation is the quiet badge beside its name (R101 UI-13), not part of this line
    expect(agentWords(row({ id: 'codex', name: 'Codex', status: 'ready', isolation: 'limited' }))).toBe('Ready · uses your own login, no key')
    expect(agentTitle({ id: 'hermes', name: 'hermes' })).toBe('Hermes Agent')
    expect(agentWords(row({ id: 'gemini', name: 'Gemini CLI', status: 'not_installed' }))).toBe('Not installed')
    expect(agentWords(row({ id: 'codex', name: 'Codex', status: 'needs_setup' }))).toBe('One-time setup')
  })
})

describe('coding agents: the state hook', () => {
  it('reads acp.status once, "Check again" asks for a fresh scan, choosing passes the acknowledgement, set up reports a refusal', async () => {
    let engine = ''
    mockIpc({
      'acp.status': () => view([row({ id: 'claude', name: 'Claude Code', status: 'ready', isolation: 'limited' }), row({ id: 'codex', name: 'Codex', status: 'needs_setup' })], engine),
      'acp.select': (p: any) => { engine = p.id; return view([row({ id: 'claude', name: 'Claude Code', status: 'ready', selected: p.id === 'claude', isolation: 'limited', acknowledged: true })], engine) },
      'acp.setup': () => ({ ok: false, message: 'The connector could not be set up. Try again.' }),
    })
    const { result } = renderHook(() => useCodingAgents())
    await waitFor(() => expect(result.current.view?.agents).toHaveLength(2))
    expect(calls.filter(c => c[0] === 'acp.status')).toEqual([['acp.status', {}]])
    await act(async () => { await result.current.check() })
    expect(calls.filter(c => c[0] === 'acp.status').at(-1)).toEqual(['acp.status', { refresh: true }])
    await act(async () => { await result.current.choose('claude', true) })
    expect(calls.find(c => c[0] === 'acp.select')![1]).toEqual({ id: 'claude', acknowledge: true })
    expect(result.current.view?.engine).toBe('claude')
    await act(async () => { await result.current.setup('codex') })
    expect(result.current.problem).toBe('The connector could not be set up. Try again.')
  })

  it('reads the status again when the engine changes outside its own calls (the Connect way\'s "Use", setup, another view): the AI list then has the chosen coding agent\'s row', async () => {
    let engine = ''
    const agents = () => [row({ id: 'claude', name: 'Claude Code', status: 'ready', selected: engine === 'claude' })]
    mockIpc({ 'acp.status': () => view(agents(), engine) })
    const { result } = renderHook(() => useCodingAgents())
    await waitFor(() => expect(result.current.view?.agents).toHaveLength(1))
    expect(result.current.view?.engine).toBe('')
    // the Connect way's "Use" selects through its own call and tells the shared store; this hook did not make that call
    engine = 'claude'
    act(() => { setCodingAgentFrom(view(agents(), engine)) })
    await waitFor(() => expect(result.current.view?.engine).toBe('claude'))
    expect(result.current.view?.agents[0]?.selected).toBe(true)
    expect(calls.filter(c => c[0] === 'acp.status').every(c => !('refresh' in (c[1] ?? {})))).toBe(true) // the cheap read, no CLI scan
  })

  it('reads the status again when main says what is connected changed (another view chose the coding agent)', async () => {
    let engine = ''
    const agents = () => [row({ id: 'claude', name: 'Claude Code', status: 'ready', selected: engine === 'claude' })]
    mockIpc({ 'acp.status': () => view(agents(), engine) })
    const { result } = renderHook(() => useCodingAgents())
    await waitFor(() => expect(result.current.view?.engine).toBe(''))
    engine = 'claude'
    act(() => { window.dispatchEvent(new CustomEvent(CONNECTIONS_CHANGED)) })
    await waitFor(() => expect(result.current.view?.engine).toBe('claude'))
  })

  it('a shell that refuses acp.status leaves the view empty and says why (without the channel prefix) instead of throwing', async () => {
    setIpcForTests({ invoke: (async () => { throw new Error('forbidden: acp.status') }) as never })
    const { result } = renderHook(() => useCodingAgents())
    await waitFor(() => expect(result.current.problem).toBe('acp.status'))
    expect(result.current.view).toBeUndefined()
  })
})
