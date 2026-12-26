// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Connectors: the exact command is shown and confirmed before anything starts; trust reads; tools; remove.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ConnectorsSection } from './ConnectorsSection'
import { feature } from './index'
import { parseArgs, parseEnv, parseHeaders, type ConnectorView } from './model'

const view = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  id: 'c1', name: 'echo', transport: 'stdio', command: 'node', args: ['echo-server.mjs'], trustReads: false, enabled: false, createdAt: 1,
  state: 'needs_confirmation', commandLine: 'node echo-server.mjs  [env: ECHO_MARK]', envNames: ['ECHO_MARK'], headerNames: [], confirmed: false, tools: [], secretsInMemoryOnly: false, ...over,
})

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let list: ConnectorView[]

beforeEach(() => {
  list = []
  handlers = { 'connectors.list': () => ({ ok: true, connectors: list }) }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('parsers', () => {
  it('parseArgs groups quoted words', () => {
    expect(parseArgs('-y @acme/x')).toEqual(['-y', '@acme/x'])
    expect(parseArgs('--path "C:\\Program Files\\x" --flag')).toEqual(['--path', 'C:\\Program Files\\x', '--flag'])
    expect(parseArgs('  ')).toEqual([])
    expect(parseArgs('a "" b')).toEqual(['a', '', 'b'])
  })
  it('parseEnv and parseHeaders reject malformed lines instead of guessing', () => {
    expect(parseEnv('A=1\nB=two=2\n')).toEqual({ env: { A: '1', B: 'two=2' } })
    expect(parseEnv('not an env line').bad).toBe('not an env line')
    expect(parseEnv('1BAD=x').bad).toBeTruthy()
    expect(parseHeaders('Authorization: Bearer abc\nX-Key: 1')).toEqual({ headers: { Authorization: 'Bearer abc', 'X-Key': '1' } })
    expect(parseHeaders('no colon').bad).toBe('no colon')
  })
})

describe('Connectors section', () => {
  it('empty state, then the add form sends exactly what was typed and then asks to confirm the exact command', async () => {
    handlers['connectors.add'] = (p) => {
      list = [view()]
      return { ok: true, connector: list[0] }
    }
    render(<ConnectorsSection />)
    await screen.findByTestId('browse-all')
    expect(screen.queryByText('No connectors yet.')).toBeNull() // the ways to add one are right there; no line says that there is none (Beta 15)
    fireEvent.click(screen.getByRole('button', { name: 'Add a connector' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'echo' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Program on this computer' }))
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node' } })
    fireEvent.change(screen.getByLabelText(/^Arguments/), { target: { value: 'echo-server.mjs' } })
    fireEvent.change(screen.getByLabelText(/^Settings the program needs/), { target: { value: 'ECHO_MARK=hello' } })
    expect(screen.getByText(/Nothing starts yet/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(calls('connectors.add')).toHaveLength(1))
    expect(calls('connectors.add')[0]).toEqual({ name: 'echo', transport: 'stdio', trustReads: false, command: 'node', args: ['echo-server.mjs'], env: { ECHO_MARK: 'hello' } })
    // the confirm panel shows the exact command line; no start was requested
    const confirm = await screen.findByTestId('connector-confirm')
    expect(within(confirm).getByLabelText('Exact command').textContent).toBe('node echo-server.mjs  [env: ECHO_MARK]')
    expect(within(confirm).getByText(/none of Acira’s keys/)).toBeInTheDocument()
    expect(calls('connectors.toggle')).toHaveLength(0)
  })

  it('"Allow and start" sends the exact text that was shown', async () => {
    list = [view()]
    handlers['connectors.toggle'] = (p) => {
      list = [view({ state: 'ready', enabled: true, confirmed: true, tools: [{ name: 'echo__echo', toolName: 'echo', description: 'Echo', readOnlyHint: true }] })]
      return { ok: true, connector: list[0] }
    }
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review and start' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Allow and start' }))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c1', confirmCommandLine: 'node echo-server.mjs  [env: ECHO_MARK]' }]))
    expect(await screen.findByText(/Program on this computer · Running/)).toBeInTheDocument()
    expect(screen.queryByTestId('connector-confirm')).toBeNull()
  })

  it('"Not now" starts nothing', async () => {
    list = [view()]
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review and start' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(screen.queryByTestId('connector-confirm')).toBeNull()
    expect(calls('connectors.toggle')).toHaveLength(0)
  })

  it('trust reads toggles per connector; tools show whether they ask; remove deletes', async () => {
    list = [view({ state: 'ready', enabled: true, confirmed: true, tools: [{ name: 'echo__echo', toolName: 'echo', description: 'Echo the text', readOnlyHint: true }, { name: 'echo__add_note', toolName: 'add_note', description: 'Add a note', readOnlyHint: false }] })]
    handlers['connectors.toggle'] = (p) => {
      list = [{ ...list[0]!, trustReads: p.trustReads }]
      return { ok: true, connector: list[0] }
    }
    handlers['connectors.remove'] = () => {
      list = []
      return { ok: true }
    }
    render(<ConnectorsSection />)
    const trust = await screen.findByLabelText(/Trust its read-only tools/)
    expect(trust).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '2 tools' }))
    const tools = screen.getByRole('list', { name: 'Tools of echo' })
    expect(within(tools).getByText('read-only, still asks')).toBeInTheDocument()
    expect(within(tools).getByText('asks')).toBeInTheDocument()
    fireEvent.click(trust)
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c1', trustReads: true }]))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Tools of echo' })).getByText('read-only, runs freely')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(calls('connectors.remove')).toEqual([{ id: 'c1' }]))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull())
  })

  it('every tool has an on/off switch: off tools say so, the summary counts them, and the switch sends the full list of tools that are off (AC-07c)', async () => {
    const tools = [
      { name: 'echo__echo', toolName: 'echo', description: 'Echo the text', readOnlyHint: true, enabled: true },
      { name: 'echo__add_note', toolName: 'add_note', description: 'Add a note', readOnlyHint: false, enabled: false },
      { name: 'echo__boom', toolName: 'boom', description: 'Always fails', readOnlyHint: false, enabled: true },
    ]
    list = [view({ state: 'ready', enabled: true, confirmed: true, tools, disabledTools: ['add_note'] })]
    handlers['connectors.toggle'] = (p) => {
      const off: string[] = p.disabledTools
      list = [{ ...list[0]!, disabledTools: off, tools: tools.map((t) => ({ ...t, enabled: !off.includes(t.toolName) })) }]
      return { ok: true, connector: list[0] }
    }
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: '3 tools, 1 off' }))
    const toolList = screen.getByRole('list', { name: 'Tools of echo' })
    expect(within(toolList).getByLabelText('Use echo')).toBeChecked()
    expect(within(toolList).getByLabelText('Use add_note')).not.toBeChecked()
    expect(within(toolList).getByText('off: the assistant cannot use it')).toBeInTheDocument()
    // switching one more off sends the whole list (replace semantics), switching the first back on removes it
    fireEvent.click(within(toolList).getByLabelText('Use boom'))
    await waitFor(() => expect(calls('connectors.toggle')).toEqual([{ id: 'c1', disabledTools: ['add_note', 'boom'] }]))
    await waitFor(() => expect(screen.getByRole('button', { name: '3 tools, 2 off' })).toBeInTheDocument())
    fireEvent.click(within(screen.getByRole('list', { name: 'Tools of echo' })).getByLabelText('Use add_note'))
    await waitFor(() => expect(calls('connectors.toggle').at(-1)).toEqual({ id: 'c1', disabledTools: ['boom'] }))
  })

  it('says so when the connected tools are loaded on demand, with the size', async () => {
    list = [view({ state: 'ready', enabled: true, confirmed: true, lazyTools: true, schemaTokens: 8123, tools: [{ name: 'echo__echo', toolName: 'echo', description: 'Echo', readOnlyHint: true }] })]
    render(<ConnectorsSection />)
    const note = await screen.findByTestId('lazy-note')
    expect(note).toHaveTextContent('About 8,123 tokens of tool descriptions here.')
    expect(note).toHaveTextContent('searches them and loads only the few a task needs')
    list = [view({ state: 'ready', enabled: true, confirmed: true, tools: [{ name: 'echo__echo', toolName: 'echo', description: 'Echo', readOnlyHint: true }] })]
  })

  it('shows a start failure in plain words and the memory-only secrets note', async () => {
    list = [view({ state: 'error', enabled: true, confirmed: true, error: 'spawn node ENOENT', secretsInMemoryOnly: true })]
    render(<ConnectorsSection />)
    expect(await screen.findByText('spawn node ENOENT')).toBeInTheDocument()
    expect(screen.getByText(/forgotten when Acira closes/)).toBeInTheDocument()
  })

  it('an http connector form takes headers and the server error is shown', async () => {
    handlers['connectors.add'] = () => ({ ok: false, code: 'self_url', message: "That is Acira’s own agent endpoint. A connector cannot point at it." })
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a connector' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'loop' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Web address' }))
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'http://127.0.0.1:47821/mcp' } })
    fireEvent.change(screen.getByLabelText(/^Extra details/), { target: { value: 'Authorization: Bearer abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("own agent endpoint")
    expect(calls('connectors.add')[0]).toEqual({ name: 'loop', transport: 'http', trustReads: false, url: 'http://127.0.0.1:47821/mcp', headers: { Authorization: 'Bearer abc' } })
  })

  it('refuses malformed environment lines before calling main', async () => {
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a connector' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Program on this computer' }))
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node' } })
    fireEvent.change(screen.getByLabelText(/^Settings the program needs/), { target: { value: 'oops' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('NAME=value')
    expect(calls('connectors.add')).toHaveLength(0)
  })

  it('registers as the "connectors" settings section', () => {
    expect((feature as any).settings.id).toBe('connectors')
  })
})
