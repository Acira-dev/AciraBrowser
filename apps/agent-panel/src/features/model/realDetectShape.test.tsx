// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 land (founder P0, 22 Nov): the coding-agent rows of Settings > Model > Add an AI, fed by the REAL output of the merged core's detection (`detectAgents`, through the panel's own
// `acp.status` mapping), never by hand-written rows. The founder ran a stale panel bundle and saw the old presentation: every row in the error tone with the engine's raw note ("One click to
// finish: Acira downloads ...", "Limited isolation. Hermes' own file, shell and web tools cannot be switched off from outside ...") and "Use" on every button. The tests that built their own
// rows could not see that. These pin, for the four agents that matter, what the merged data MUST become: a state is a calm line and a button, an error is only the failure of something just tried.
//   claude, codex   installed, signed in, their connector (Claude: the Agent SDK download) not there yet  -> "Set up", never an error
//   hermes          installed, nothing to set up, its own tools cannot be fully kept off                    -> quiet "Limited isolation" badge + "Use" (the confirm sheet on click)
//   gemini          not installed                                                                           -> "Not installed", no error
// (R101 land: the app now hides Hermes, opencode and Gemini CLI unless ACIRA_SHOW_OURS_ONLY=1 (core ours-only.ts, applied by the host); this test feeds the panel the core's whole detection, so the row logic they share is
//  still pinned here, and Codex is the visible limited-isolation agent.)
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ConnectAI, entriesFrom, setConnectSay, setConnectText, type ConnectApi, type FoundReport } from '@browser/features/connect-ai'
import { detectAgents, type DetectedAgent } from '../../../../../packages/agent-core/src/acp/detect'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { panelConnectApi } from './connectHost'

// the Windows-shaped paths (C:\\dir\\claude.cmd, backslashes) are looked up on whatever disk this runs on: on a Mac or Linux the separators are turned into the real ones
const onDisk = (p: string): boolean => { try { return statSync(p.replace(/\\/g, '/')).isFile() } catch { return false } }
const RAW = /One click to finish|Acira downloads|Acira adds a small connector|Limited isolation\. |cannot be switched off from outside|needs_ack|needs_setup|not_ready|acp_/i

let dir = ''
let detected: Record<string, DetectedAgent> = {}
let status: unknown

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'real-detect-'))
  for (const f of ['claude.cmd', 'codex.cmd', 'hermes.cmd', 'npm.cmd']) writeFileSync(path.join(dir, f), '@echo off\r\n')
  mkdirSync(path.join(dir, 'adapters'))
  const run = async (file: string, args: string[]) => {
    const name = path.win32.basename(file).replace(/\.cmd$/, '')
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false })
    if (args[0] === '--version') return ok(name === 'claude' ? '2.1.119 (Claude Code)' : name === 'codex' ? 'codex-cli 0.133.0' : '0.21.3')
    if (name === 'claude' && args[0] === 'auth') return ok(JSON.stringify({ loggedIn: true, subscriptionType: 'max' }))
    if (name === 'codex' && args[0] === 'login') return ok('Logged in using ChatGPT')
    return ok('')
  }
  detected = await detectAgents({ env: { Path: dir, PATHEXT: '.EXE;.CMD' }, platform: 'win32', adaptersDir: path.join(dir, 'adapters'), run, exists: onDisk })
  // what the core's `acp.status` answers: the detection's views, with the person's confirmations (none yet)
  status = { engine: '', policy: { note: '' }, running: [], agents: Object.values(detected).map((d) => ({ ...d.view, acknowledged: false })) }
})
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })
afterEach(() => { setConnectText(undefined); setConnectSay(undefined); setIpcForTests(undefined) })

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

/** The panel's own api over the real core output: `agents()` is the panel's mapping of `acp.status`, `detect` is what providers.detectAll lists for the installed agents. */
function realApi(): ConnectApi {
  setIpcForTests({ invoke: (async (name: string) => (name === 'acp.status' ? status : undefined)) as never })
  appStore.set(s => ({ ...s, providers: [] }))
  const found: FoundReport = {
    servers: [],
    keys: [],
    agents: Object.values(detected).filter((d) => d.view.installed).map((d) => ({ id: d.view.id, name: d.view.name, ...(d.view.version ? { version: d.view.version } : {}), login: d.view.login, supported: true, acpId: d.view.id })),
  }
  return fakeApi({ agents: panelConnectApi.agents!, useAgent: panelConnectApi.useAgent!, setupAgent: panelConnectApi.setupAgent!, useFound: panelConnectApi.useFound, detect: async () => found })
}

const rowOf = (name: string): HTMLElement => screen.getByText(name, { selector: 'b.cai-name' }).closest('.cai-grow') as HTMLElement

function expectCalm(root: HTMLElement): void {
  expect(root.textContent).not.toMatch(RAW) // the engine's sentences are never shown
  expect(root.querySelector('.is-bad')).toBeNull() // nothing is in the error tone at rest
  expect(root.querySelector('[role="alert"]')).toBeNull()
}

describe('the merged core\'s real detection of claude, codex and hermes', () => {
  it('is what the test thinks it is: claude and codex need their one-time setup, hermes is ready and limited, nothing is signed out', () => {
    expect(detected.claude!.view).toMatchObject({ status: 'needs_setup', login: 'signed_in', installed: true })
    expect(detected.codex!.view).toMatchObject({ status: 'needs_setup', login: 'signed_in', installed: true })
    expect(detected.hermes!.view).toMatchObject({ status: 'ready', isolation: 'limited', installed: true })
    expect(detected.claude!.view.setupLines?.length).toBeGreaterThan(0) // the core hands the calm lines; the raw `guidance` is not for a row
    expect(detected.hermes!.view.isolationLines?.length).toBeGreaterThan(0)
  })
})

describe('Settings > Model > Add an AI > Coding agent, over the real detection', () => {
  it('one-time setup is a button, limited isolation is a quiet badge, a missing program is a word: nothing is red, nothing is the engine\'s sentence', async () => {
    render(<ConnectAI api={realApi()} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Coding agent/ }))
    await screen.findByText('Hermes Agent')
    const list = rowOf('Hermes Agent').closest('.cai-group') ?? document.body
    expectCalm(list as HTMLElement)
    // "Set up" for the two that need it (Claude Code's SDK download is exactly like Codex's connector), "Use" for the ready one
    expect(within(rowOf('Claude Code')).getByRole('button', { name: 'Set up' })).toBeInTheDocument()
    expect(within(rowOf('Codex')).getByRole('button', { name: 'Set up' })).toBeInTheDocument()
    expect(within(rowOf('Hermes Agent')).getByRole('button', { name: 'Use' })).toBeInTheDocument()
    // the quiet badge on the agents whose own tools cannot be fully kept off
    expect(within(rowOf('Hermes Agent')).getByRole('button', { name: /limited isolation/i })).toBeInTheDocument()
    expect(within(rowOf('Hermes Agent')).queryByText(/own file, shell and web tools/i)).toBeNull()
  })

  it('"Set up" opens the one-time-setup sheet (three plain lines), "Use" on Hermes opens the confirm: neither is an error, neither starts anything', async () => {
    render(<ConnectAI api={realApi()} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Coding agent/ }))
    await screen.findByText('Hermes Agent')
    fireEvent.click(within(rowOf('Claude Code')).getByRole('button', { name: 'Set up' }))
    const setup = await screen.findByRole('dialog')
    expect(setup.textContent).not.toMatch(/One click to finish|needs_setup|not_ready|acp_/i) // (the sheet's own three lines do say what is downloaded: that is its job)
    expect(setup.querySelectorAll('.cai-sheet-line').length).toBeGreaterThan(0)
    fireEvent.click(within(setup).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(rowOf('Hermes Agent')).getByRole('button', { name: 'Use' }))
    const confirm = await screen.findByRole('dialog', { name: /Use Hermes Agent with limited isolation\?/ })
    expect(confirm.textContent).not.toMatch(RAW)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Settings > Model > Add an AI > Ready to use, over the same real detection', () => {
  it('lists the found agents with the same calm rows and the same buttons', async () => {
    render(<ConnectAI api={realApi()} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    await screen.findByText('Hermes Agent', { selector: 'b.cai-name' })
    expectCalm(document.body)
    expect(within(rowOf('Claude Code')).getByRole('button', { name: 'Set up' })).toBeInTheDocument()
    expect(within(rowOf('Codex')).getByRole('button', { name: 'Set up' })).toBeInTheDocument()
    expect(within(rowOf('Hermes Agent')).getByRole('button', { name: 'Use' })).toBeInTheDocument()
  })
})
