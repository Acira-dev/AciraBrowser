// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 conn: the EXACT objects the real core answered on this computer (22 Nov 2026: Claude Code 2.1.119, Codex CLI 0.133.0, Hermes Agent 0.21.3 installed, no connector set up yet), recorded from the running
// app: fixtures/real-acp-status.json (`acp.status`) and fixtures/real-detect-all.json (`providers.detectAll`). They are fed through the row mapping of the side panel's host (Settings > Model > Add an AI
// and the empty thread) and of the first-run card's host (`coding-agents` as main maps it), and through the real Ready to use component. The founder saw a red paragraph and a "Use" that led nowhere with
// these agents; every row here must be a calm line and a button that does something, and nothing may be error-toned before a real failed attempt.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSetupConnectApi, coreLines, type AgentRow } from '@browser/features/connect-ai'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ConnectPanel, panelConnectApi } from './connectHost'

const fixture = (name: string): any => JSON.parse(readFileSync(path.resolve(__dirname, 'fixtures', name), 'utf8'))
const REAL_STATUS = fixture('real-acp-status.json')
const REAL_FOUND = fixture('real-detect-all.json')

type Status = typeof REAL_STATUS
/** A core answering with the recorded objects; `acp.select` / `acp.setup` behave as the real core does (the refusals are its own sentences). */
function realCore() {
  const st: Status = JSON.parse(JSON.stringify(REAL_STATUS))
  const calls: Array<[string, any]> = []
  const row = (id: string) => st.agents.find((a: any) => a.id === id)
  setIpcForTests({
    invoke: (async (name: string, payload?: any) => {
      calls.push([name, payload])
      if (name === 'acp.status') return st
      if (name === 'providers.detectAll') return REAL_FOUND
      if (name === 'providers.list') return []
      if (name === 'acp.setup') {
        row(payload.id).status = 'ready'
        row(payload.id).adapter = 'ready'
        delete row(payload.id).setupLines
        return { ok: true, status: st }
      }
      if (name === 'acp.select') {
        const a = row(payload.id)
        if (a.status !== 'ready') throw new Error(`not_ready: ${a.guidance}`)
        if (a.isolation === 'limited' && !a.acknowledged) {
          if (payload.acknowledge !== true) throw new Error(`needs_ack: ${a.isolationNote}`)
          a.acknowledged = true
        }
        st.engine = payload.id
        a.selected = true
        return st
      }
      return undefined
    }) as never,
  })
  return { st, calls }
}

beforeEach(() => appStore.set(s => ({ ...s, providers: [], providersLoaded: true, codingAgent: undefined, settings: {}, settingsLoaded: true })))
afterEach(() => setIpcForTests(undefined))

const rowOf = (name: string): HTMLElement => {
  const el = [...document.querySelectorAll<HTMLElement>('[data-cai-view="found"] .cai-group > div')].find(r => r.textContent?.includes(name))
  if (!el) throw new Error(`no row for ${name}`)
  return el
}
async function openReady() {
  render(<ConnectPanel start="ways" layout="auto" />)
  fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
  await waitFor(() => expect(within(rowOf('Hermes')).getByRole('button', { name: 'Use' })).toBeTruthy())
}

describe('the recorded real views, through the side panel host (Settings > Model > Add an AI)', () => {
  it('the row mapping: statuses, who is limited, who needs a step, and the core\'s short lines (never its paragraph as the only text)', async () => {
    realCore()
    const rows = (await panelConnectApi.agents!()) as AgentRow[]
    expect(rows.map(r => [r.id, r.status, r.limited, r.selected])).toEqual([
      ['claude', 'needs_setup', false, false],
      ['codex', 'needs_setup', true, false],
      ['gemini', 'not_installed', true, false],
      ['opencode', 'not_installed', true, false],
      ['hermes', 'ready', true, false],
    ])
    expect(rows.find(r => r.id === 'hermes')!.lines).toHaveLength(3)
    expect(rows.find(r => r.id === 'codex')!.setupLines).toHaveLength(3)
    expect(rows.find(r => r.id === 'claude')!.setupLines).toHaveLength(3)
    expect(rows.find(r => r.id === 'codex')!.name).toBe('Codex')
  })

  it('the rows at rest are calm: one plain line and one button each, the quiet badge for the limited ones, nothing error-toned, none of the core\'s paragraphs', async () => {
    realCore()
    await openReady()
    expect(rowOf('Claude Code')).toHaveTextContent('Found on this computer · needs a one-time setup')
    expect(within(rowOf('Claude Code')).getByRole('button', { name: 'Set up' })).toBeEnabled()
    expect(rowOf('Codex')).toHaveTextContent('Limited isolation')
    expect(within(rowOf('Codex')).getByRole('button', { name: 'Set up' })).toBeEnabled()
    expect(rowOf('Hermes')).toHaveTextContent('Found on this computer · version 0.21.3')
    expect(within(rowOf('Hermes')).getByRole('button', { name: 'Use' })).toBeEnabled()
    expect(document.querySelectorAll('.is-bad, .bad')).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toMatch(/One click to finish|Acira adds a small connector|cannot be switched off from outside|nothing is installed globally, and/)
  })

  it('Codex: Set up opens the small sheet, the confirm sets it up, the row goes on to "Use" and then chooses it after the limited-isolation confirm', async () => {
    const { st, calls } = realCore()
    await openReady()
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Set up' }))
    const sheet = await screen.findByRole('dialog', { name: 'Set up Codex?' })
    expect(sheet.querySelectorAll('.cai-sheet-line')).toHaveLength(3)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Set up' }))
    await waitFor(() => expect(calls.some(c => c[0] === 'acp.setup' && c[1].id === 'codex')).toBe(true))
    // after the setup the row is a plain "Use" (never "needs a one-time setup" again, never an error)
    await waitFor(() => expect(within(rowOf('Codex')).getByRole('button', { name: 'Use' })).toBeEnabled())
    expect(rowOf('Codex')).not.toHaveTextContent('one-time setup')
    fireEvent.click(within(rowOf('Codex')).getByRole('button', { name: 'Use' }))
    const confirm = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    expect(calls.filter(c => c[0] === 'acp.select')).toHaveLength(0) // nothing starts before "Use it"
    fireEvent.click(within(confirm).getByRole('button', { name: 'Use it' }))
    await waitFor(() => expect(st.engine).toBe('codex'))
    expect(await screen.findByText(/Connected · Using Codex/)).toBeTruthy()
    expect(document.querySelectorAll('.is-bad')).toHaveLength(0)
  })

  it('Hermes: Use opens the confirm; "Use it" chooses it at once with the acknowledgement; Cancel chooses nothing', async () => {
    const { st, calls } = realCore()
    await openReady()
    fireEvent.click(within(rowOf('Hermes')).getByRole('button', { name: 'Use' }))
    const confirm = await screen.findByRole('dialog', { name: 'Use Hermes Agent with limited isolation?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(st.engine).toBe('')
    fireEvent.click(within(rowOf('Hermes')).getByRole('button', { name: 'Use' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Use Hermes Agent with limited isolation?' })).getByRole('button', { name: 'Use it' }))
    await waitFor(() => expect(st.engine).toBe('hermes'))
    expect(calls.find(c => c[0] === 'acp.select')![1]).toEqual({ id: 'hermes', acknowledge: true })
    expect(await screen.findByText(/Connected · Using Hermes Agent/)).toBeTruthy()
  })

  it('the core\'s refusals for these real views are steps or one short line, never its paragraph: Use pressed on rows that were not set up, a limited agent without the OK, a signed-out agent', async () => {
    const { st } = realCore()
    const found = (id: string) => ({ type: 'agent' as const, agent: { id, name: id, login: 'signed_in' as const, supported: true, acpId: id } })
    // not set up: the setup step (the sheet), not the sentence
    expect(await panelConnectApi.useFound(found('codex'))).toEqual({ ok: false, reason: '', needsSetup: true })
    expect(await panelConnectApi.useFound(found('claude'))).toEqual({ ok: false, reason: '', needsSetup: true })
    // limited and not confirmed: the confirm
    expect(await panelConnectApi.useFound(found('hermes'))).toEqual({ ok: false, reason: '', needsAck: true })
    // signed out: one short line and what to type
    const codex = st.agents.find((a: any) => a.id === 'codex')
    codex.status = 'needs_login'
    codex.loginCommand = 'codex'
    const out = (await panelConnectApi.useFound(found('codex'))) as { ok: false; reason: string; next?: string }
    expect(out.reason).toBe('Codex is not signed in.')
    expect(out.next).toBe('Run “codex login” in a terminal, then use it again.')
    expect(JSON.stringify(out)).not.toMatch(/not_ready|needs_ack|One click to finish/)
  })
})

describe('the same recorded views through the first-run card\'s host (createSetupConnectApi, `coding-agents` as main maps it)', () => {
  /** panel.cjs setupAction 'coding-agents', field for field (desktop/agent/panel.cjs). */
  const mainMapping = (view: Status) => ({
    ok: true,
    engine: view.engine || '',
    agents: view.agents.map((x: any) => ({
      id: x.id, name: x.name || x.label, status: x.status || 'not_installed', guidance: x.guidance || '', installUrl: x.installUrl || '', selected: Boolean(x.selected),
      limited: Boolean(x.isolation === 'limited' && !x.acknowledged), caution: Boolean(x.isolation === 'limited'), note: x.isolationNote || '', version: x.version || '',
      lines: (x.isolationLines ?? []).slice(0, 3).map((l: any) => ({ sentence: l.sentence, say: { id: l.say?.id ?? '' } })),
      setupLines: (x.setupLines ?? []).slice(0, 3).map((l: any) => ({ sentence: l.sentence, say: { id: l.say?.id ?? '', p: { name: l.say?.p?.name ?? '' } } })),
    })),
  })

  it('gives the same rows as the side panel\'s host: the same statuses, the same limited flags, short lines kept', async () => {
    const api = createSetupConnectApi(async req => (req.action === 'coding-agents' ? mainMapping(REAL_STATUS) : { ok: false }))
    const setupRows = await api.agents!()
    realCore()
    const panelRows = (await panelConnectApi.agents!()) as AgentRow[]
    const key = (r: AgentRow) => [r.id, r.status, r.limited, r.selected, r.caution ?? r.limited, (r.lines ?? []).length, (r.setupLines ?? []).length]
    expect(setupRows.map(key)).toEqual(panelRows.map(key))
    // the core's lines pass the same check on the way in
    expect(coreLines(REAL_STATUS.agents.find((a: any) => a.id === 'hermes').isolationLines)).toHaveLength(3)
  })
})
