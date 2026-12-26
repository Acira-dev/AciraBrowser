// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 REPM: the marked moments of a replay. Each kind, the order, the masked labels (never a secret), a protected frame, and that pressing a mark only moves the playhead.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { answeredRequests, clusterMarks, replayMarks } from './marks'
import { normalizePlan } from './plan'
import { ReplayView } from './ReplayView'

const profile = { profileId: 'p', label: 'A', name: 'Personal', home: true }
const step = (eventSeq: number, tMs: number, over: Record<string, unknown>) => ({ eventSeq, tMs, tool: 'act', kind: 'click', tabId: 't1', profile, summary: 'Clicked Buy', delivery: 'done', workerId: 'root', ...over })

const plan = {
  runId: 'run-m', chatId: 'chat-m',
  clock: { startAt: 1, endAt: 30_000, durationMs: 30_000 },
  tabs: [{ tabId: 't1' }],
  frames: [
    { seq: 1, tMs: 0, tabId: 't1', kind: 'tick' }, { seq: 2, tMs: 4000, tabId: 't1', kind: 'pre' },
    { seq: 3, tMs: 14_000, tabId: 't1', kind: 'pre', protected: { why: 'sensitive', label: 'bank site' } }, { seq: 4, tMs: 28_000, tabId: 't1', kind: 'post' },
  ],
  markers: [
    { id: 'w5', tMs: 6000, kind: 'wait', severity: 'info', tpl: 'replay.wait', values: { what: 'approval', ms: 3000, choice: 'allow_once', actionClass: 'purchase' }, eventSeq: 5, frameSeq: 2 },
    { id: '9', tMs: 10_000, kind: 'quarantine', severity: 'info', tpl: 'replay.quarantine.decided', values: { caseId: 'c1', outcome: 'allow', tpl: 'q', ms: 1400 }, ruleIds: ['R4'], eventSeq: 9 },
    { id: '12', tMs: 20_000, kind: 'notice', severity: 'ask', tpl: 'notice.careful', values: { origin: 'https://evil.example' }, eventSeq: 12 },
    { id: '13', tMs: 21_000, kind: 'quarantine', severity: 'block', tpl: 'replay.quarantine.decided', values: { caseId: 'c2', outcome: 'block', tpl: 'q', ms: 900 }, ruleIds: [], eventSeq: 13 },
    { id: '14', tMs: 24_000, kind: 'takeover', severity: 'info', tpl: 'replay.takeover.user_control', values: { reason: 'card_code' }, eventSeq: 14 },
    { id: '15', tMs: 25_000, kind: 'takeover', severity: 'info', tpl: 'replay.takeover.handed_back', values: { reason: 'card_code' }, eventSeq: 15 },
  ],
  steps: [
    step(1, 1000, { tool: 'snapshot', kind: 'snapshot', summary: 'Looked at the page' }),
    step(2, 2000, { tool: 'fill_saved_login', kind: 'vault_fill', say: { id: 'say.step.vault.login_l', p: { account: 'o...@example.com' } }, summary: 'Filled the saved login' }),
    step(3, 3000, { tool: 'fill_saved_card', kind: 'vault_fill', tabId: 't1', say: { id: 'say.step.vault.card_l', p: { label: 'Visa ending 4242, expires 12/29' } }, summary: 'Filled the saved card' }),
    step(4, 8000, { tool: 'act', kind: 'click', decidedBy: 'user', summary: 'Clicked Place order' }),
    step(10, 16_000, { tool: 'act', kind: 'click', delivery: 'not_sent', verdict: 'block', decidedBy: 'quarantine_engine', summary: 'Clicked Send' }),
    step(11, 17_000, { tool: 'act', kind: 'click', delivery: 'not_sent', verdict: 'block', decidedBy: 'rule', summary: 'Clicked Delete account' }),
    step(16, 29_000, { tool: 'act', kind: 'click', frameSeq: 4, summary: 'Clicked Done' }),
  ],
}

describe('replayMarks: which moments of a run are marked, and with which words', () => {
  const marks = () => replayMarks(normalizePlan(plan)!)
  it('marks the vault, the questions, the safety check, the careful switch and a rule block, in time order, each with its kind', () => {
    const m = marks()
    expect(m.map((x) => x.kind)).toEqual(['vault', 'vault', 'hand', 'shield-ok', 'shield-alert', 'rule', 'shield-alert', 'shield-alert', 'hand'])
    expect(m.map((x) => x.tMs)).toEqual([...m.map((x) => x.tMs)].sort((a, b) => a - b))
    expect(m.find((x) => x.key === 's2')!.kind).toBe('vault')
    expect(m.find((x) => x.key === 's3')!.kind).toBe('vault')
    expect(m.find((x) => x.key === 'mw5')!.kind).toBe('hand')
    expect(m.find((x) => x.key === 'm9')!.kind).toBe('shield-ok')
    expect(m.find((x) => x.key === 'm12')!.kind).toBe('shield-alert')
    expect(m.find((x) => x.key === 'm13')!.kind).toBe('shield-alert')
    expect(m.find((x) => x.key === 's10')!.kind).toBe('shield-alert')
    expect(m.find((x) => x.key === 's11')!.kind).toBe('rule')
    expect(m.find((x) => x.key === 'm14')!.kind).toBe('hand')
  })
  it('says the vault use with the MASKED label the step carries, and never a secret', () => {
    const m = marks()
    expect(m.find((x) => x.key === 's2')!.label).toBe('Filled your saved login (o...@example.com)')
    expect(m.find((x) => x.key === 's3')!.label).toBe('Filled your saved card (Visa ending 4242)')
    expect(JSON.stringify(m)).not.toMatch(/12\/29/)
  })
  it('says the question and the answer, the safety check and the hand-over with the chat\'s own sentences', () => {
    const m = marks()
    expect(m.find((x) => x.key === 'mw5')!.label).toBe('You allowed this step before placing an order · waited 0:03')
    expect(m.find((x) => x.key === 'm9')!.label).toBe('Checked and cleared by R4 · 1.4 s')
    expect(m.find((x) => x.key === 'm13')!.label).toBe('Blocked after a check')
    expect(m.find((x) => x.key === 'm12')!.label).toMatch(/^A page on https:\/\/evil\.example contained instructions aimed at the assistant/) // R101 ENGINE7-R5: the replay row says WHICH page (the mark), in the chat's own words, not the old run-wide 'careful'
    expect(m.find((x) => x.key === 'm14')!.label).toBe("You typed the card’s security code")
    expect(m.find((x) => x.key === 'm15')).toBeUndefined() // handing control back is not a mark
  })
  it('a step nobody marked (a snapshot, an ordinary click) has no mark', () => {
    const keys = marks().map((x) => x.key)
    expect(keys).not.toContain('s1')
    expect(keys).not.toContain('s4')
    expect(keys).not.toContain('s16')
  })
})

describe('close marks merge; "Waiting for you" folds into its answer', () => {
  const m = (key: string, tMs: number) => ({ key, tMs, source: { type: 'step' as const, eventSeq: 1 }, kind: 'vault' as const, tone: 'blue' as const, label: key })
  it('marks closer than the icon width are one cluster at the first mark, with all of them counted; far ones stay apart', () => {
    const c = clusterMarks([{ mark: m('a', 0), x: 100 }, { mark: m('b', 1), x: 110 }, { mark: m('c', 2), x: 118 }, { mark: m('d', 3), x: 200 }], 22)
    expect(c.map((x) => [x.first.key, x.marks.length, x.x])).toEqual([['a', 3, 100], ['d', 1, 200]])
  })
  const mk = (id: string, tMs: number, tpl: string) => ({ id, tMs, kind: 'approval' as const, severity: 'ask' as const, tpl, eventSeq: tMs })
  it('a requested question followed by its answer is dropped; one left unanswered (the run stopped) is kept', () => {
    const out = answeredRequests([mk('r1', 1, 'replay.approval.requested'), mk('a1', 2, 'replay.approval.resolved'), mk('r2', 3, 'replay.approval.requested')])
    expect([...out]).toEqual(['r1'])
  })
  it('the player lists one row for the question and its answer, and keeps the unanswered wait', async () => {
    const p2 = { ...plan, markers: [{ id: 'r1', tMs: 5000, kind: 'approval', severity: 'ask', tpl: 'replay.approval.requested', values: { tpl: 'x' }, eventSeq: 20 }, { id: 'a1', tMs: 6000, kind: 'approval', severity: 'info', tpl: 'replay.approval.resolved', values: { choice: 'allow_once', via: 'panel', actionClass: 'purchase' }, eventSeq: 21 }, { id: 'r2', tMs: 9000, kind: 'approval', severity: 'ask', tpl: 'replay.approval.requested', values: { tpl: 'x' }, eventSeq: 22 }] }
    setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (name === 'replay.get' ? p2 : { ok: true })) as unknown as IpcClient['invoke'] })
    render(<ReplayView runId="run-m" />)
    await screen.findByText('You allowed this step before placing an order')
    const texts = [...document.querySelectorAll('.rp-row-text')].map((e) => e.textContent)
    expect(texts.filter((t) => t === 'Waiting for you')).toHaveLength(1)
    setIpcForTests(undefined)
  })
  it('the answered wait is one sentence, nothing beside it', async () => {
    setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (name === 'replay.get' ? plan : { ok: true })) as unknown as IpcClient['invoke'] })
    render(<ReplayView runId="run-m" />)
    const row = await screen.findByText('You allowed this step before placing an order · waited 0:03')
    expect(row.closest('.rp-row')!.querySelector('.rp-row-note')).toBeNull()
    expect(screen.queryByText(/^Waited for your/)).toBeNull()
    setIpcForTests(undefined)
  })
})

describe('the player shows the marks, and a mark is a position', () => {
  const calls: string[] = []
  beforeEach(() => { calls.length = 0; setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => { calls.push(name); return name === 'replay.get' ? plan : { ok: true } }) as unknown as IpcClient['invoke'] }) })
  afterEach(() => setIpcForTests(undefined))
  it('draws each mark in the list with its icon and words, and on the rail; pressing one moves the playhead and sends nothing', async () => {
    render(<ReplayView runId="run-m" />)
    const row = await screen.findByText('Filled your saved login (o...@example.com)')
    const li = row.closest('.rp-row') as HTMLElement
    expect(li.getAttribute('data-mark')).toBe('vault')
    expect(li.querySelector('[data-li="key-round"], svg')).toBeTruthy()
    const kinds = [...document.querySelectorAll('.rp-row[data-mark]')].map((r) => r.getAttribute('data-mark'))
    expect(kinds).toEqual(expect.arrayContaining(['vault', 'hand', 'shield-ok', 'shield-alert', 'rule']))
    const rail = [...document.querySelectorAll<HTMLElement>('.rp-markicon[data-mark-kind]')]
    expect(rail.length).toBeGreaterThanOrEqual(4)
    // each is an icon (never a bar), at least 20 px apart: close marks merged into one with a count
    const xs = rail.map((b) => parseFloat(b.style.left)).sort((a, b) => a - b)
    xs.slice(1).forEach((x, i) => expect(x - xs[i]!).toBeGreaterThanOrEqual(22))
    expect(rail.every((b) => b.querySelector('svg'))).toBe(true)
    expect(document.querySelector('.rp-markicon[data-mark-kind="vault"]')!.getAttribute('title')).toBe('Passwords & cards used: 2') // REPLAY1: a group says what it is and how many, never a bare number
    expect(document.querySelector('.rp-markicon[data-grouped]')).toBeTruthy() // the two vault uses 1 s apart are one mark; no number is drawn on it (its label says it)
    expect(document.querySelector('.rp-markicon__n')).toBeNull()
    const before = calls.length
    fireEvent.click(document.querySelector('.rp-markicon[data-mark-kind="shield-ok"]')!)
    await waitFor(() => expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toMatch(/^0:10 /))
    fireEvent.click(row)
    await waitFor(() => expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toMatch(/^0:02 /))
    expect(calls.slice(before).filter((n) => /approval|run\.|step|resume|retry|act/.test(n))).toEqual([])
  })
  it('a mark on a protected frame keeps its words but not the picture: the frame stays locked', async () => {
    render(<ReplayView runId="run-m" />)
    await screen.findByText('Filled your saved login (o...@example.com)')
    const careful = document.querySelector('.rp-row[data-mark="shield-alert"] .rp-row-text')!
    fireEvent.click(careful.closest('.rp-row')!)
    await waitFor(() => expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toMatch(/^0:16 /))
    const locked = await screen.findByTestId('replay-locked')
    expect(within(locked).getByTestId('replay-verify')).toBeTruthy()
    expect(document.querySelector('img.rp-frame')).toBeNull()
  })
})
