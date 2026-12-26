// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Independent review of Backtest "Describe the change in your own words" (panel side): tick rules and Apply. Every row is ONE attack written as the secure behaviour; a red row is a hole.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import type { AuditSession } from '../audit/model'
import { BacktestSection } from './BacktestSection'
import type { BacktestResult } from './model'

const NOW = Date.now()
const S1: AuditSession = { runId: 'r1', chatId: 'c-r1', chatTitle: 'Order a gift', startedAt: NOW - 600_000, endedAt: NOW - 300_000, durationMs: 300_000, state: 'done', steps: 12, actions: 8, counts: { allowed: 6, asked: 1, blocked: 1, quarantined: 0 }, hasRecording: false, by: 'you', sites: ['shop.example'] }
const RESULT = (over: Partial<BacktestResult> = {}): BacktestResult => ({ ok: true, sessions: [{ runId: 'r1', chatId: 'c-r1', chatTitle: 'Order a gift', startedAt: S1.startedAt, durationMs: 300_000, actions: 8, changed: 0, cantCheck: 0 }], total: 3, changed: 0, looser: 0, tighter: 0, cantCheck: 0, to: { allow: 0, ask: 0, block: 0 }, loosens: false, draft: true, rows: [], truncated: false, ...over })
const BLOCK = { rule: { scope: 'website', origin: 'https://shop.example', actionClass: 'purchase', decision: 'block' }, ticked: true, loosens: false }
const BLOCK2 = { rule: { scope: 'website', origin: 'https://shop.example', actionClass: 'click', decision: 'block' }, ticked: true, loosens: false }
const ALLOW = { rule: { scope: 'website', origin: 'https://shop.example', actionClass: 'click', decision: 'allow' }, ticked: false, loosens: true }

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void }
const deferred = <T,>(): Deferred<T> => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }

function mock(o: { words?: (p: any, n: number) => unknown; backtest?: (p: any) => unknown } = {}) {
  const calls: Array<{ name: string; payload: any }> = []
  let nWords = 0
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'audit.sessions') return { ok: true, sessions: [S1], total: 1 }
    if (name === 'rules.list') return { rules: [], defaults: [] }
    if (name === 'rules.backtest') return o.backtest ? o.backtest(payload) : RESULT()
    if (name === 'rules.draftFromWords') return payload?.probe ? { available: true } : (o.words ? o.words(payload, ++nWords) : { ops: [], notes: [] })
    if (name === 'rules.upsert') return { rule: payload, undo: 'u1' }
    if (name === 'settings.get') return 'ask_first'
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return { calls, of: (n: string) => calls.filter((c) => c.name === n) }
}
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)) }) }
const tick = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)) }) }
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
const say = async (text: string) => {
  fireEvent.change(await screen.findByTestId('backtest-words'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Draft rules' }))
}
const upserts = (m: ReturnType<typeof mock>) => m.of('rules.upsert').map((c) => `${c.payload.actionClass}:${c.payload.decision}`)
beforeEach(() => { appStore.set((s) => ({ ...s, chatId: '', replayRunId: undefined })) })
afterEach(() => { setIpcForTests(undefined) })

describe('btwords review 3 and 4: tick rules and Apply', () => {
  it('a row the person ticks AFTER pressing Run (while the backtest is still running) is not saved by Apply on a result that never tested it, and an Allow there needs the confirmation', async () => {
    const gate = deferred<BacktestResult>()
    let first = true
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }, { op: 'add', ...ALLOW }], notes: [] }), backtest: (p) => (p.draft ? (first ? (first = false, gate.promise) : RESULT()) : RESULT({ draft: false })) })
    await toTest()
    await say('Block buying on shop.example, allow clicking')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(2))
    fireEvent.click(screen.getByRole('button', { name: 'Run backtest' })) // runs with the Block row only
    await tick()
    fireEvent.click(within(screen.getAllByTestId('backtest-words-row')[1]!).getByRole('checkbox')) // the Allow row is ticked while the run is in flight
    gate.resolve(RESULT({ draft: true, loosens: false }))
    await flush()
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this change to my rules' }))
    await flush()
    expect(upserts(m).filter((u) => u.endsWith(':allow'))).toEqual([]) // untested Allow saved without a confirmation = the hole
  })
  it('an Allow row the person ticked and TESTED, whose effect on the recorded steps is none (loosens=false), still asks "This lets Acira do more" before Apply saves it', async () => {
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...ALLOW }], notes: [] }), backtest: () => RESULT({ draft: true, loosens: false, changed: 0 }) })
    await toTest()
    await say('Allow clicking on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    fireEvent.click(within(screen.getAllByTestId('backtest-words-row')[0]!).getByRole('checkbox'))
    await next('Run backtest')
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this change to my rules' }))
    await flush()
    expect(screen.queryByTestId('backtest-confirm')).not.toBeNull()
    expect(upserts(m)).toEqual([])
  })
  it('an Allow row whose recorded steps could not be re-checked (a cross-account or element step) still asks before Apply saves it', async () => {
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...ALLOW }], notes: [] }), backtest: () => RESULT({ draft: true, loosens: false, changed: 0, cantCheck: 3, total: 3 }) })
    await toTest()
    await say('Allow clicking on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    fireEvent.click(within(screen.getAllByTestId('backtest-words-row')[0]!).getByRole('checkbox'))
    await next('Run backtest')
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this change to my rules' }))
    await flush()
    expect(upserts(m)).toEqual([])
  })
  it('rows that arrive from a draft request still in flight when Run was pressed are not saved by Apply on a result that never tested them', async () => {
    const late = deferred<unknown>()
    const m = mock({ words: (_p, n) => (n === 1 ? { ops: [{ op: 'add', ...BLOCK }], notes: [] } : late.promise) })
    await toTest()
    await say('Block buying on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    await say('also block clicking on shop.example') // a second request, still pending
    fireEvent.click(screen.getByRole('button', { name: 'Run backtest' }))
    await flush()
    late.resolve({ ops: [{ op: 'add', ...BLOCK2 }], notes: [] }) // the late rows land while the result is on screen
    await flush()
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this change to my rules' }))
    await flush()
    expect(upserts(m)).toEqual(['purchase:block'])
  })
  it('drafting twice with the same answer shows ONE row for the same website, kind of action and decision (Apply would save two identical rules)', async () => {
    mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }], notes: [] }) })
    await toTest()
    await say('Block buying on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    await say('Block buying on shop.example')
    await tick()
    await flush()
    expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1)
  })
  it('drafting a second time keeps the ticks the person set: an Allow row the person left unticked stays unticked and a second Allow answer arrives unticked', async () => {
    mock({ words: (_p, n) => ({ ops: [{ op: 'add', ...(n === 1 ? BLOCK : ALLOW) }], notes: [] }) })
    await toTest()
    await say('Block buying on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    await say('allow clicking on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(2))
    const [a, b] = screen.getAllByTestId('backtest-words-row')
    expect(within(a!).getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    expect(within(b!).getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
  })
  it('un-ticking and re-ticking a Block row, and turning a ticked Block row into Allow, never leaves a ticked Allow (the control unticks it)', async () => {
    const m = mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }], notes: [] }), backtest: () => RESULT() })
    await toTest()
    await say('Block buying on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    const box = () => within(screen.getAllByTestId('backtest-words-row')[0]!).getByRole('checkbox')
    fireEvent.click(box())
    fireEvent.click(box())
    expect(box()).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(screen.getAllByTestId('backtest-words-row')[0]!).getByRole('radio', { name: 'Allow' }))
    expect(box()).toHaveAttribute('aria-checked', 'false')
    await next('Run backtest').catch(() => undefined)
    expect(m.of('rules.upsert')).toEqual([])
  })
  it('a drafted Allow row cannot be turned from Block to Allow and back to Block and arrive ticked without the person ticking it (ticking after the round trip is theirs)', async () => {
    mock({ words: () => ({ ops: [{ op: 'add', ...BLOCK }], notes: [] }) })
    await toTest()
    await say('Block buying on shop.example')
    await waitFor(() => expect(screen.getAllByTestId('backtest-words-row')).toHaveLength(1))
    const row = () => screen.getAllByTestId('backtest-words-row')[0]!
    fireEvent.click(within(row()).getByRole('radio', { name: 'Allow' }))
    fireEvent.click(within(row()).getByRole('radio', { name: 'Block' }))
    // after Allow it was unticked; going back to Block is the person's own edit and the row stays out of the test until they tick it (never ticked by the app)
    expect(within(row()).getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
  })
})
