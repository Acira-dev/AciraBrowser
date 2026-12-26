// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Two Claude Code copies (the founder's try build, 10 Dec: an old npm 2.1.68 on the login shell's PATH next to a current native 2.1.92): Acira hosts the newest (core: acp/detect.ts) and says so, as plain information
// under the row (never an option): which copy runs, with its version, and the other copies that do not.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ConnectAI, entriesFrom, setConnectSay, setConnectText, type AgentRow, type ConnectApi } from '@browser/features/connect-ai'

const api = (rows: AgentRow[]): ConnectApi => ({
  providers: async () => entriesFrom([]), plans: async () => [],
  signIn: async id => ({ id, name: id, button: id, plans: '', method: 'browser', keyOnly: false, status: 'none' }),
  pasteCode: async id => ({ id, name: id, button: id, plans: '', method: 'browser', keyOnly: false, status: 'none' }),
  cancelSignIn: async () => undefined, finishPlan: async () => ({ ok: true }), openPage: () => undefined, connectProvider: async () => ({ ok: true }), useFound: async () => ({ ok: true }),
  agents: async () => rows,
})
afterEach(() => { setConnectText(undefined); setConnectSay(undefined) })

describe('which Claude Code copy runs', () => {
  it('says the copy that runs (path, version) and each older copy that does not; a lone copy says only its own', async () => {
    const rows: AgentRow[] = [
      { id: 'claude', name: 'Claude Code', status: 'ready', selected: false, limited: false, version: '2.1.92', path: '/Users/a/.local/bin/claude', otherCopies: [{ path: '/usr/local/bin/claude', version: '2.1.68' }, { path: '/opt/homebrew/bin/claude' }] },
      { id: 'codex', name: 'Codex', status: 'ready', selected: false, limited: false, version: '0.167.0', path: '/usr/local/bin/codex' },
    ]
    render(<ConnectAI api={api(rows)} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Coding agent/ }))
    await screen.findByText('Codex')
    const claude = screen.getAllByTestId('agent-copy')[0]!
    expect(claude.textContent).toBe('Uses the copy at /Users/a/.local/bin/claude, version 2.1.92.Not used: the older copy at /usr/local/bin/claude, version 2.1.68.Not used: another copy at /opt/homebrew/bin/claude.')
    expect(claude.getAttribute('title')).toBe('/Users/a/.local/bin/claude')
    expect(screen.getAllByTestId('agent-copy')[1]!.textContent).toBe('Uses the copy at /usr/local/bin/codex, version 0.167.0.')
    // information, not a control: no button or field in the note
    expect(within(claude).queryAllByRole('button')).toEqual([])
  })
})
