// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Backtest, "Describe the change in your own words": the field exists only when a connected AI can answer; the drafted rows arrive ticked (tightening) or unticked (loosening); unticked rows are not
// part of the test and are never applied; making a row Allow unticks it; nothing is saved by drafting.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import type { AuditSession } from '../audit/model'
import { BacktestSection } from './BacktestSection'
import { applyDraft } from './api'
import { activeRules, draftEmpty, EMPTY_DRAFT, withRowDecision, withTick, withWords, wireOp, type BacktestResult } from './model'

const NOW = Date.now()
const S1: AuditSession = { runId: 'r1', chatId: 'c-r1', chatTitle: 'Order a gift', startedAt: NOW - 600_000, endedAt: NOW - 300_000, durationMs: 300_000, state: 'done', steps: 12, actions: 8, counts: { allowed: 6, asked: 1, blocked: 1, quarantined: 0 }, hasRecording: false, by: 'you', sites: ['shop.example'] }
const RESULT = (over: Partial<BacktestResult> = {}): BacktestResult => ({ ok: true, sessions: [{ runId: 'r1', chatId: 'c-r1', chatTitle: 'Order a gift', startedAt: S1.startedAt, durationMs: 300_000, actions: 8, changed: 0, cantCheck: 0 }], total: 3, changed: 0, looser: 0, tighter: 0, cantCheck: 0, to: { allow: 0, ask: 0, block: 0 }, loosens: false, draft: false, rows: [], truncated: false, ...over })
const BLOCK = { rule: { scope: 'website', origin: 'https://shop.example', actionClass: 'purchase', decision: 'block' }, ticked: true, loosens: false }
const ALLOW = { rule: { scope: 'website', origin: 'https://shop.example', actionClass: '*', decision: 'allow' }, ticked: false, loosens: true }

function mock(o: { available?: boolean; words?: (p: any) => unknown } = {}) {
  const calls: Array<{ name: string; payload: any }> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'audit.sessions') return { ok: true, sessions: [S1], total: 1 }
    if (name === 'rules.list') return { rules: [], defaults: [] }
    if (name === 'rules.backtest') return RESULT()
    if (name === 'rules.draftFromWords') return payload?.probe ? { available: o.available !== false } : (o.words ? o.words(payload) : { ops: [], notes: [] })
    if (name === 'rules.upsert') return { rule: payload, undo: 'u1' }
    if (name === 'settings.get') return 'ask_first'
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return { calls, of: (n: string) => calls.filter((c) => c.name === n) }
}
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)) }) }
const next = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await flush() }
async function toTest() {
  render(<BacktestSection />)
  await flush()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Pick Order a gift' }))
  await next('Next')
  await screen.findByTestId('backtest-happened')
  await next('Next: choose what to test')
  fireEvent.click(screen.getByRole('radio', { name: /A change/ }))
  await flush()
}
beforeEach(() => { appStore.set((s) => ({ ...s, chatId: '', replayRunId: undefined })) })
afterEach(() => { setIpcForTests(undefined) })

describe('the draft model: ticks and wire', () => {
  it('unticked rows are not active, are not sent, and a row made Allow is unticked', () => {
    let d = withWords(EMPTY_DRAFT, [BLOCK as never, ALLOW as never])
    expect(d.rules.map((o) => ('off' in o ? !!o.off : false))).toEqual([false, true])
    expect(activeRules(d)).toHaveLength(1)
    expect(activeRules(d).map(wireOp)).toEqual([{ op: 'add', rule: BLOCK.rule }])
    d = withTick(d, 1, true)
    expect(activeRules(d)).toHaveLength(2)
    d = withRowDecision(d, 0, 'allow') // a tightening row turned into Allow must be ticked again on purpose
    expect(activeRules(d).map((o) => (o.op === 'add' ? o.rule.decision : ''))).toEqual(['allow'])
    expect(draftEmpty(withWords(EMPTY_DRAFT, [ALLOW as never]))).toBe(true)
  })
  it('Apply saves only the ticked rows', async () => {
    const m = mock()
    const d = withWords(EMPTY_DRAFT, [BLOCK as never, ALLOW as never])
    await applyDraft(d, [])
    expect(m.of('rules.upsert')).toHaveLength(1)
    expect(m.of('rules.upsert')[0]!.payload).toMatchObject({ actionClass: 'purchase', decision: 'block' })
  })
})

describe('the words field on the Test step', () => {
  it('is not shown when no AI can answer; the manual editor stays', async () => {
    mock({ available: false })
    await toTest()
    expect(screen.queryByTestId('backtest-words')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add a rule' })).toBeInTheDocument()
  })
  it('drafts rows: a Block arrives ticked, an Allow arrives unticked with "This lets Acira do more"; only the ticked row is tested; nothing is saved', async () => {
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }, { op: 'add', ...ALLOW }], notes: [{ id: 'say.draft.dropped_class', p: { n: 1 } }] }) })
    await toTest()
    const input = await screen.findByTestId('backtest-words')
    fireEvent.change(input, { target: { value: 'Block buying on shop.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft rules' }))
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(2))
    expect(m.of('rules.draftFromWords').at(-1)!.payload).toEqual({ text: 'Block buying on shop.example', runIds: ['r1'] })
    const [a, b] = screen.getAllByTestId('backtest-words-row')
    expect(within(a!).getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    expect(within(b!).getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
    expect(within(b!).getByText('This lets Acira do more')).toBeInTheDocument()
    expect(within(a!).queryByText('This lets Acira do more')).toBeNull()
    expect(screen.getByTestId('backtest-words-note')).toHaveTextContent('One change was left out')
    await next('Run backtest')
    const sent = m.of('rules.backtest').at(-1)!.payload
    expect(sent.draft.rules).toEqual([{ op: 'add', rule: BLOCK.rule }])
    expect(m.calls.some((c) => c.name === 'rules.upsert' || c.name === 'rules.delete')).toBe(false)
  })
  it('ticking the Allow row puts it in the test; making a ticked row Allow unticks it', async () => {
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }, { op: 'add', ...ALLOW }], notes: [] }) })
    await toTest()
    fireEvent.change(await screen.findByTestId('backtest-words'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft rules' }))
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(2))
    const [a, b] = screen.getAllByTestId('backtest-words-row')
    fireEvent.click(within(b!).getByRole('checkbox'))
    fireEvent.click(within(a!).getByRole('radio', { name: 'Allow' }))
    expect(within(screen.getAllByTestId('backtest-words-row')[0]!).getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
    expect(within(screen.getAllByTestId('backtest-words-row')[1]!).getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    await next('Run backtest')
    expect(m.of('rules.backtest').at(-1)!.payload.draft.rules).toEqual([{ op: 'add', rule: ALLOW.rule }])
  })
  it('a refusal is a quiet line and adds no rows; the manual editor still works', async () => {
    mock({ words: () => ({ ops: [], notes: [], refused: { id: 'say.draft.none' } }) })
    await toTest()
    fireEvent.change(await screen.findByTestId('backtest-words'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft rules' }))
    expect(await screen.findByTestId('backtest-words-note')).toHaveTextContent('That did not sound like a change to a rule')
    expect(screen.queryAllByTestId('backtest-words-row')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Add a rule' })).toBeInTheDocument()
  })
  it('an IPC failure is the plain failure line', async () => {
    mock({ words: () => { throw new Error('x') } })
    await toTest()
    fireEvent.change(await screen.findByTestId('backtest-words'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft rules' }))
    expect(await screen.findByTestId('backtest-words-note')).toHaveTextContent('could not turn that into a rule')
  })
})

describe('the draft changed after the test', () => {
  it('Apply is refused on a draft that is not the tested one (the result goes stale)', async () => {
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }], notes: [] }) })
    await toTest()
    fireEvent.change(await screen.findByTestId('backtest-words'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft rules' }))
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    await next('Run backtest')
    await screen.findByTestId('backtest-summary')
    expect(screen.queryByTestId('backtest-stale')).toBeNull()
    expect(m.of('rules.upsert')).toHaveLength(0)
  })
})
