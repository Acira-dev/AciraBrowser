// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Connect an agent, part 2 (G2): the newer clients (Claude Desktop, Gemini CLI, Windsurf, Zed, OpenClaw), the .mcpb extension, the per-agent
// snippet and the "Acira is not running" hint, and the consent sentence about keeping the address current.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { AgentsSection } from './AgentsSection'

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
const calls = (name: string) => invoke.mock.calls.filter((c) => c[0] === name).map((c) => c[1])

const status = () => ({ ok: true, enabled: true, running: true, port: 47821, endpoint: 'http://127.0.0.1:47821/mcp', pairings: [], sessions: [], leases: [], pendingLeases: [], harnesses: [], bridgeAvailable: true })

beforeEach(() => {
  handlers = { 'mcp.status': () => status() }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))

const rowOf = async (name: string) => {
  const list = await screen.findByRole('list', { name: 'Agents' })
  const li = [...list.querySelectorAll('li')].find((x) => within(x as HTMLElement).queryByText(name))
  if (!li) throw new Error(`no row ${name}`)
  return li as HTMLElement
}

describe('more one-click clients', () => {
  it('lists every supported agent', async () => {
    render(<AgentsSection />)
    for (const n of ['Claude Code', 'Claude Desktop', 'Codex', 'Cursor', 'VS Code', 'Gemini CLI', 'Windsurf', 'Zed', 'OpenClaw']) expect(await rowOf(n)).toBeTruthy()
  })

  it('Copy snippet shows THAT agent’s snippet and the "Acira is not running" hint', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    handlers['mcp.pair'] = () => ({
      ok: true,
      pairing: { id: 'p1' },
      token: 'T'.repeat(43),
      snippets: { claudeCode: 'claude', codex: 'codex', json: '{}', byHarness: { zed: '{"context_servers":{"acira":{"url":"http://127.0.0.1:47821/mcp"}}}', 'gemini-cli': 'gemini mcp add ...' }, hint: 'If your agent says it cannot connect, Acira is not running: start the Acira browser.' },
    })
    render(<AgentsSection />)
    fireEvent.click(within(await rowOf('Zed')).getByRole('button', { name: 'Copy snippet' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('context_servers')))
    expect(calls('mcp.pair')).toEqual([{ client: 'Zed' }])
    expect(await screen.findByTestId('snippet-hint')).toHaveTextContent('Acira is not running')
  })

  it('Claude Desktop: the confirm says no token or address goes into its config; the extension is saved through the save dialog', async () => {
    handlers['mcp.connect'] = (p) =>
      p.step === 'plan'
        ? { ok: true, plan: { harness: 'claude-desktop', name: 'Claude Desktop', file: 'C:/u/Claude/claude_desktop_config.json', fileExists: false, entryText: '{"mcpServers":{"acira":{"command":"node"}}}', existingEntry: false, rewritesFormatting: false, restartHint: 'Quit and reopen Claude Desktop.', disclosure: 'The entry only launches the Acira bridge program: no address and no token are written into that agent’s config.', kind: 'bridge', keepsAddressCurrent: false } }
        : { ok: true, mcpb: { fileName: 'acira.mcpb', base64: 'UEsDBA==', client: 'Claude Desktop (extension)' }, restartHint: 'Open the file with Claude Desktop.' }
    handlers['files.saveAs'] = () => ({ ok: true, path: 'C:/Users/you/Downloads/acira.mcpb' })
    render(<AgentsSection />)
    const row = await rowOf('Claude Desktop')
    fireEvent.click(within(row).getByRole('button', { name: 'Connect' }))
    const plan = await screen.findByTestId('connect-plan')
    expect(within(plan).getByText(/no address and no token are written/)).toBeInTheDocument()
    expect(within(plan).getByText(/kept in a private file in your home folder, not in that file/)).toBeInTheDocument()
    expect(within(plan).queryByText(/updates only this entry/)).toBeNull()
    fireEvent.click(within(plan).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Get the extension (.mcpb)' }))
    await waitFor(() => expect(calls('files.saveAs')).toHaveLength(1))
    expect(calls('mcp.connect').at(-1)).toEqual({ harness: 'claude-desktop', step: 'mcpb', confirmed: true })
    expect(calls('files.saveAs')[0]).toEqual({ suggestedName: 'acira.mcpb', mediaType: 'application/octet-stream', content: 'UEsDBA==', encoding: 'base64' })
    expect(await screen.findByRole('status')).toHaveTextContent('Saved acira.mcpb')
  })

  it('an address-holding client’s confirm asks consent for keeping the address current after a port change', async () => {
    handlers['mcp.connect'] = () => ({ ok: true, plan: { harness: 'zed', name: 'Zed', file: 'C:/u/Zed/settings.json', fileExists: true, entryText: '{"context_servers":{"acira":{}}}', existingEntry: false, rewritesFormatting: true, restartHint: '', disclosure: 'The access token is written in plain text', kind: 'http', keepsAddressCurrent: true } })
    render(<AgentsSection />)
    fireEvent.click(within(await rowOf('Zed')).getByRole('button', { name: 'Connect' }))
    const plan = await screen.findByTestId('connect-plan')
    expect(within(plan).getByText(/If Acira’s local port changes later, Acira updates only this entry’s address, with a backup/)).toBeInTheDocument()
    expect(within(plan).getByText(/they will be dropped from the rewritten file/)).toBeInTheDocument()
  })
})

describe('more agents (second batch)', () => {
  const MORE = ['OpenCode', 'Antigravity', 'VS Code Insiders', 'Cline', 'Goose', 'Kiro', 'Roo Code', 'Amazon Q', 'Trae', 'LibreChat', 'Witsy', 'Enconvo', 'BoltAI', 'Tome']
  const moreRow = async (name: string) => {
    const list = await screen.findByRole('list', { name: 'More agents', hidden: true })
    const li = [...list.querySelectorAll('li')].find((x) => within(x as HTMLElement).queryByText(name))
    if (!li) throw new Error(`no row ${name}`)
    return li as HTMLElement
  }

  it('lists the 14 others under "More agents", closed until one of them is on this computer', async () => {
    render(<AgentsSection />)
    for (const n of MORE) expect(await moreRow(n)).toBeTruthy()
    const details = await screen.findByTestId('more-agents')
    expect((details as HTMLDetailsElement).open).toBe(false)
    // the popular list is unchanged: 9 agents, no second batch in it
    const popular = await screen.findByRole('list', { name: 'Agents' })
    expect(within(popular).queryByText('Goose')).toBeNull()
  })

  it('opens the list when one of them was found, and connects it with the exact-file confirm and the note', async () => {
    handlers['mcp.status'] = () => ({ ...status(), harnesses: [{ harness: 'witsy', name: 'Witsy', file: 'C:/u/Witsy/settings.json', detected: true, state: 'not_connected', kind: 'bridge' }] })
    handlers['mcp.connect'] = (p) =>
      p.step === 'plan'
        ? { ok: true, plan: { harness: 'witsy', name: 'Witsy', file: 'C:/u/Witsy/settings.json', fileExists: true, entryText: '{"mcpServers":{"acira":{"command":"node"}}}', existingEntry: false, rewritesFormatting: false, restartHint: 'Restart Witsy.', disclosure: 'The entry only launches the Acira bridge program.', kind: 'bridge', keepsAddressCurrent: false, note: 'Witsy still reads this older mcpServers map next to its own server list.' } }
        : { ok: true, file: 'C:/u/Witsy/settings.json', backup: 'C:/u/Witsy/settings.json.acira-backup-1', created: false, restartHint: 'Restart Witsy.', entry: 'acira', kind: 'bridge' }
    render(<AgentsSection />)
    await waitFor(async () => expect(((await screen.findByTestId('more-agents')) as HTMLDetailsElement).open).toBe(true))
    expect(within(await moreRow('Witsy')).getByTestId('state-witsy')).toHaveTextContent('Not connected')
    fireEvent.click(within(await moreRow('Witsy')).getByRole('button', { name: 'Connect' }))
    const plan = await screen.findByTestId('connect-plan')
    expect(within(plan).getByText('C:/u/Witsy/settings.json')).toBeInTheDocument()
    expect(within(plan).getByTestId('connect-note')).toHaveTextContent('Witsy still reads this older mcpServers map')
    fireEvent.click(within(plan).getByRole('button', { name: 'Write to the file' }))
    await waitFor(() => expect(calls('mcp.connect').at(-1)).toEqual({ harness: 'witsy', step: 'write', confirmed: true }))
  })

  it('Copy snippet for a second-batch agent asks for that agent’s own snippet', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    handlers['mcp.pair'] = () => ({ ok: true, pairing: { id: 'p1' }, token: 'T'.repeat(43), snippets: { claudeCode: 'claude', codex: 'codex', json: '{}', byHarness: { goose: 'extensions:\n  acira:\n    type: stdio' }, hint: 'Acira is not running: start it.' } })
    render(<AgentsSection />)
    fireEvent.click(within(await moreRow('Goose')).getByRole('button', { name: 'Copy snippet' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('extensions:')))
    expect(calls('mcp.pair')).toEqual([{ client: 'Goose' }])
  })
})

describe('the Acira skill for coding agents', () => {
  const skillRow = (state: string) => ({ harness: 'claude-code', name: 'Claude Code', file: 'C:/u/.claude.json', detected: true, state: 'connected', kind: 'http', skill: { state, kind: 'skill', file: 'C:/u/.claude/skills/acira-browser/SKILL.md', detected: true } })
  const skillPlan = (over: Record<string, unknown> = {}) => ({ ok: true, skill: { harness: 'claude-code', name: 'Claude Code', kind: 'skill', file: 'C:/u/.claude/skills/acira-browser/SKILL.md', fileExists: false, state: 'not_installed', text: '---\nname: acira-browser\n---\n# Using the Acira browser', restartHint: 'Start a new Claude Code session.', disclosure: 'Acira writes only this text.', ...over } })

  it('Add shows the exact file and text first; Write sends the confirmed step; the row then says installed', async () => {
    let state = 'not_installed'
    handlers['mcp.status'] = () => ({ ...status(), harnesses: [skillRow(state)] })
    handlers['mcp.connect'] = (p) => (p.step === 'skill_plan' ? skillPlan() : (state = 'installed', { ok: true, file: 'C:/u/.claude/skills/acira-browser/SKILL.md', created: true, updated: false, restartHint: 'Start a new Claude Code session.' }))
    render(<AgentsSection />)
    const row = await rowOf('Claude Code')
    expect(within(row).queryByTestId('skill-claude-code')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Add Acira skill' }))
    const plan = await screen.findByTestId('skill-plan')
    expect(within(plan).getByText('C:/u/.claude/skills/acira-browser/SKILL.md')).toBeInTheDocument()
    expect(within(plan).getByLabelText('Text to write')).toHaveTextContent('# Using the Acira browser')
    expect(within(plan).getByText(/Acira writes only this text/)).toBeInTheDocument()
    // nothing was written by looking
    expect(calls('mcp.connect')).toEqual([{ harness: 'claude-code', step: 'skill_plan' }])
    fireEvent.click(within(plan).getByRole('button', { name: 'Write to the file' }))
    await waitFor(() => expect(calls('mcp.connect').at(-1)).toEqual({ harness: 'claude-code', step: 'skill_write', confirmed: true }))
    expect(await screen.findByRole('status')).toHaveTextContent('Written to C:/u/.claude/skills/acira-browser/SKILL.md')
    await waitFor(async () => expect(within(await rowOf('Claude Code')).getByTestId('skill-claude-code')).toHaveTextContent('Acira skill installed'))
    expect(within(await rowOf('Claude Code')).getByRole('button', { name: 'Remove Acira skill' })).toBeInTheDocument()
  })

  it('an older copy offers Update; a file Acira did not write shows why it will not be replaced and has no Write button', async () => {
    handlers['mcp.status'] = () => ({ ...status(), harnesses: [skillRow('outdated')] })
    handlers['mcp.connect'] = () => skillPlan({ state: 'outdated', fileExists: true })
    render(<AgentsSection />)
    const row = await rowOf('Claude Code')
    expect(within(row).getByTestId('skill-claude-code')).toHaveTextContent('newer version')
    fireEvent.click(within(row).getByRole('button', { name: 'Update Acira skill' }))
    expect(await screen.findByRole('heading', { name: /Update the Acira skill in Claude Code/ })).toBeInTheDocument()
    fireEvent.click(within(await screen.findByTestId('skill-plan')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('skill-plan')).toBeNull()

    handlers['mcp.connect'] = () => skillPlan({ state: 'foreign', fileExists: true, blocked: 'A file named acira-browser/SKILL.md that Acira did not write is already there, so Acira will not replace it.' })
    fireEvent.click(within(await rowOf('Claude Code')).getByRole('button', { name: 'Update Acira skill' }))
    const plan = await screen.findByTestId('skill-plan')
    expect(within(plan).getByText(/Acira did not write is already there/)).toBeInTheDocument()
    expect(within(plan).queryByRole('button', { name: 'Write to the file' })).toBeNull()
  })

  it('Remove sends the confirmed remove step and says so', async () => {
    handlers['mcp.status'] = () => ({ ...status(), harnesses: [skillRow('installed')] })
    handlers['mcp.connect'] = () => ({ ok: true, removed: true, file: 'C:/u/.claude/skills/acira-browser/SKILL.md' })
    render(<AgentsSection />)
    fireEvent.click(within(await rowOf('Claude Code')).getByRole('button', { name: 'Remove Acira skill' }))
    await waitFor(() => expect(calls('mcp.connect')).toEqual([{ harness: 'claude-code', step: 'skill_remove', confirmed: true }]))
    expect(await screen.findByRole('status')).toHaveTextContent('The Acira skill was removed from Claude Code.')
  })
})
