// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Backtest (R101 UI-9, §2.24): one screen per step (pick, actions, test, result), a draft that is only ever sent to rules.backtest, a plain summary (the warning tone only when something
// would become looser), per-row before and after, "Can't re-check" with its reason, and Apply through the normal save path (a loosening change asks first) or Discard.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import type { AuditSession } from '../audit/model'
import { BacktestSection } from './BacktestSection'
import { BACKTEST_FOCUS_KEY } from '../audit/handoff'
import { applyDraft } from './api'
import { draftEmpty, effectiveDecision, EMPTY_DRAFT, opSentence, refusalText, summarize, withAdded, withDecision, withPosture, withRemoval, withoutOp, type BacktestResult, type BacktestRow, type Draft } from './model'

const NOW = new Date()
const at = (daysAgo: number, h: number, m: number, s = 0) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, h, m, s).getTime()
const session = (runId: string, title: string, over: Partial<AuditSession> = {}): AuditSession => ({
  runId, chatId: `c-${runId}`, chatTitle: title, startedAt: at(0, 14, 21), endedAt: at(0, 14, 27), durationMs: 360_000, state: 'done', steps: 12, actions: 8, counts: { allowed: 6, asked: 1, blocked: 1, quarantined: 0 },
  hasRecording: false, by: 'you', sites: ['shop.example'], ...over,
})
const S1 = session('r1', 'Order a gift')
const S2 = session('r2', 'Cancel a subscription', { startedAt: at(1, 10, 0), actions: 5 })
const row = (seq: number, over: Partial<BacktestRow> = {}): BacktestRow => ({
  id: `r1:${seq}`, runId: 'r1', seq, at: at(0, 14, 21, seq), offsetMs: seq * 1000, kind: 'click', actionClass: 'click', sentence: `Clicked button “Step ${seq}”`, site: 'shop.example', was: 'allow', changed: false, ...over,
})
const BASE_ROWS: BacktestRow[] = [row(1), row(2, { actionClass: 'send_message', sentence: 'Clicked button “Send”', was: 'ask' }), row(3, { actionClass: 'file_download', sentence: 'Downloaded a file', was: 'block' })]
const brief = (s: AuditSession, changed = 0, cantCheck = 0) => ({ runId: s.runId, chatId: s.chatId, chatTitle: s.chatTitle, startedAt: s.startedAt, durationMs: s.durationMs, actions: s.actions, changed, cantCheck })
const result = (over: Partial<BacktestResult> = {}): BacktestResult => ({ ok: true, sessions: [brief(S1)], total: 3, changed: 0, looser: 0, tighter: 0, cantCheck: 0, to: { allow: 0, ask: 0, block: 0 }, loosens: false, draft: false, rows: BASE_ROWS, truncated: false, ...over })

const TIGHTER = result({
  draft: true, changed: 1, tighter: 1, to: { allow: 0, ask: 1, block: 0 }, sessions: [brief(S1, 1)],
  rows: [row(1, { changed: true, direction: 'tighter', now: 'ask', rule: { ids: ['d1'], names: ['Your rule: Click buttons and links on shop.example is Ask'] }, reason: 'One of your rules asks first.' }), row(2, { actionClass: 'send_message', was: 'ask', now: 'ask' }), row(3, { actionClass: 'file_download', was: 'block', now: 'block' })],
})
const LOOSER = result({
  draft: true, changed: 2, looser: 2, tighter: 0, loosens: true, to: { allow: 1, ask: 1, block: 0 }, sessions: [brief(S1, 2)],
  rows: [row(1), row(2, { actionClass: 'send_message', was: 'ask', now: 'allow', changed: true, direction: 'looser', sentence: 'Clicked button “Send”' }), row(3, { actionClass: 'file_download', was: 'block', now: 'ask', changed: true, direction: 'looser', sentence: 'Downloaded a file' })],
})
const CANT = result({ cantCheck: 1, rows: [BASE_ROWS[0]!, row(2, { cantCheck: 'This step was recorded before Acira kept the page address.', cantCheckCode: 'address' }), BASE_ROWS[2]!] })

const SAVED = [{ id: 'u1', revision: 1, layer: 'user', scope: 'website', origin: 'https://shop.example', actionClass: 'send_message', decision: 'block', locked: false, source: 'user', createdAt: 1 }]
const DEFAULTS = [{ actionClass: 'click', label: 'Click buttons and links', ask_first: 'allow', read_only: 'block', skip_confirmations: 'allow', locked: false, floor: false }, { actionClass: 'send_message', label: 'Send a message', ask_first: 'ask', read_only: 'block', skip_confirmations: 'allow', locked: false, floor: false }]

function mock(opts: { sessions?: AuditSession[]; backtest?: (p: any) => unknown; focus?: unknown } = {}) {
  const calls: Array<{ name: string; payload: any }> = []
  let focus = opts.focus
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'audit.sessions') return { ok: true, sessions: opts.sessions ?? [S1, S2], total: 2 }
    if (name === 'rules.list') return { rules: SAVED, defaults: DEFAULTS }
    if (name === 'rules.backtest') {
      const out = opts.backtest ? opts.backtest(payload) : result()
      if (out instanceof Error) throw out
      return out
    }
    if (name === 'rules.upsert') return { rule: { ...SAVED[0], ...payload }, undo: `undo-up-${calls.length}` }
    if (name === 'rules.delete') return { undo: `undo-del-${calls.length}` }
    if (name === 'rules.revert') return { undone: true }
    if (name === 'settings.get') { if (payload?.key === BACKTEST_FOCUS_KEY) { const v = focus; focus = undefined; return v }; return 'ask_first' }
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return { calls, of: (n: string) => calls.filter((c) => c.name === n) }
}

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)) }) }
const pick = async (...titles: string[]) => {
  render(<BacktestSection />)
  await flush()
  for (const t of titles) fireEvent.click(screen.getByRole('checkbox', { name: `Pick ${t}` }))
}
const next = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await flush() }
beforeEach(() => { appStore.set((s) => ({ ...s, chatId: '', replayRunId: undefined })) })
afterEach(() => { setIpcForTests(undefined) })

describe('Backtest: step 1, pick', () => {
  it('lists the sessions as the Audit log does, with a pick box on each, and says how many are picked', async () => {
    mock()
    render(<BacktestSection />)
    await flush()
    expect(screen.getByRole('heading', { level: 1, name: 'Test my rules' })).toBeInTheDocument()
    expect(screen.getByText('Check whether your rules would have handled a past session differently. Nothing is run again.')).toBeInTheDocument()
    expect(within(screen.getByTestId('backtest-steps')).getByText('Pick')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByText('Pick one or more sessions')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pick Order a gift' }))
    expect(screen.getByRole('checkbox', { name: 'Pick Order a gift' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('1 session picked')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pick Cancel a subscription' }))
    expect(screen.getByText('2 sessions picked')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
  })

  it('the four steps are one progress element: a finished step goes back, the current one is marked, the ones ahead are quiet and not buttons', async () => {
    mock({ backtest: () => result({ rows: BASE_ROWS }) })
    render(<BacktestSection />)
    await flush()
    const strip = screen.getByTestId('backtest-steps')
    expect(strip).toHaveClass('acira-seg')
    expect(strip.style.getPropertyValue('--seg-count')).toBe('4')
    expect(strip.style.getPropertyValue('--seg-index')).toBe('0')
    expect(within(strip).getAllByText(/^(Pick|Actions|Test|Result)$/).map((n) => n.getAttribute('data-state'))).toEqual(['current', 'next', 'next', 'next'])
    expect(within(strip).queryAllByRole('button')).toHaveLength(0)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pick Order a gift' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByTestId('backtest-happened')
    expect(strip.style.getPropertyValue('--seg-index')).toBe('1')
    expect(within(strip).getByText('Actions')).toHaveAttribute('aria-current', 'step')
    const back = within(strip).getByRole('button', { name: /Pick/ })
    expect(back).toHaveAttribute('data-state', 'done')
    fireEvent.click(back)
    expect(screen.getByRole('heading', { name: 'Pick the sessions to check' })).toBeInTheDocument()
    expect(within(strip).getByText('Pick')).toHaveAttribute('aria-current', 'step')
  })

  it('has a real empty state', async () => {
    mock({ sessions: [] })
    render(<BacktestSection />)
    await flush()
    expect(screen.getByTestId('backtest-empty')).toHaveTextContent('Nothing to backtest yet')
    expect(screen.getByTestId('backtest-empty')).toHaveTextContent('Run a task first, then come back to check it against your rules.')
  })
})

describe('Backtest: step 2, what happened', () => {
  it('lists the actions exactly as they happened with the decision each got, and asks the core only to re-check the sessions picked', async () => {
    const m = mock()
    await pick('Order a gift')
    await next('Next')
    expect(screen.getByRole('heading', { name: 'Here is what Acira did' })).toBeInTheDocument()
    expect(await screen.findByTestId('backtest-happened')).toHaveTextContent('3 actions in 1 session: 1 allowed, 1 asked you, 1 blocked')
    const rows = screen.getAllByTestId('backtest-row')
    expect(rows).toHaveLength(3)
    expect(within(rows[0]!).getByText('Allowed')).toHaveAttribute('data-tone', 'quiet')
    expect(within(rows[1]!).getByText('Asked you')).toHaveAttribute('data-tone', 'full')
    expect(within(rows[2]!).getByText('Blocked')).toHaveAttribute('data-tone', 'danger')
    expect(m.of('rules.backtest')[0]!.payload).toEqual({ runIds: ['r1'] })
    expect(screen.getByRole('button', { name: 'Next: choose what to test' })).toBeEnabled()
  })
})

describe('Backtest: step 3, test against', () => {
  async function toStep3(backtest?: (p: any) => unknown) {
    const m = mock({ backtest })
    await pick('Order a gift')
    await next('Next')
    await screen.findByTestId('backtest-happened')
    await next('Next: choose what to test')
    return m
  }

  it('offers two choices of one width; "My rules as they are now" runs with no draft', async () => {
    const m = await toStep3()
    expect(screen.getByRole('radiogroup', { name: 'Test against' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /My rules as they are now/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /A change/ })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('This re-checks recorded actions against rules. Nothing is run again; no site is contacted.')).toBeInTheDocument()
    await next('Run backtest')
    expect(m.of('rules.backtest').at(-1)!.payload).toEqual({ runIds: ['r1'] })
    expect(await screen.findByTestId('backtest-summary')).toHaveTextContent('No action would go differently.')
  })

  it('"A change" opens the draft: nothing to run until there is an edit; a rule is made with the Rules page’s own form and saved nowhere', async () => {
    const m = await toStep3((p) => (p.draft ? TIGHTER : result()))
    fireEvent.click(screen.getByRole('radio', { name: /A change/ }))
    expect(screen.getByRole('button', { name: 'Run backtest' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }))
    const form = within(await screen.findByTestId('backtest-add'))
    fireEvent.change(form.getByLabelText('Website'), { target: { value: 'shop.example' } })
    fireEvent.click(form.getByRole('radio', { name: 'Ask' }))
    fireEvent.click(form.getByRole('button', { name: 'Add to this test' }))
    expect(screen.getByRole('list', { name: 'Your draft' })).toHaveTextContent('Add:')
    expect(screen.getByRole('button', { name: 'Run backtest' })).toBeEnabled()
    await next('Run backtest')
    const sent = m.of('rules.backtest').at(-1)!.payload
    expect(sent.runIds).toEqual(['r1'])
    expect(sent.draft.rules[0]).toMatchObject({ op: 'add', rule: { scope: 'website', origin: 'shop.example', actionClass: '*', decision: 'ask' } })
    // making the draft saved nothing
    expect(m.of('rules.upsert')).toHaveLength(0)
    expect(m.of('rules.delete')).toHaveLength(0)
  })

  it('changes or removes one of the person’s own rules, and switches the posture, in the draft only', async () => {
    const m = await toStep3((p) => (p.draft ? TIGHTER : result()))
    fireEvent.click(screen.getByRole('radio', { name: /A change/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Change a rule' }))
    const panel = within(await screen.findByTestId('backtest-change'))
    fireEvent.click(panel.getByRole('radio', { name: 'Ask' }))
    expect(screen.getByRole('list', { name: 'Your draft' })).toHaveTextContent('Change:')
    fireEvent.click(panel.getByRole('button', { name: /Remove in this test/ }))
    expect(screen.getByRole('list', { name: 'Your draft' })).toHaveTextContent('Remove:')
    fireEvent.click(screen.getByRole('button', { name: 'Switch posture' }))
    fireEvent.click(within(await screen.findByTestId('backtest-posture')).getByRole('radio', { name: 'Read only' }))
    expect(screen.getByRole('list', { name: 'Your draft' })).toHaveTextContent('Posture: Read only')
    await next('Run backtest')
    const sent = m.of('rules.backtest').at(-1)!.payload
    expect(sent.draft).toEqual({ rules: [{ op: 'remove', id: 'u1' }], posture: 'read_only' })
    expect(m.of('rules.upsert')).toHaveLength(0)
  })

  it('a change a real save would refuse is told in plain words and stays on this screen', async () => {
    await toStep3((p) => (p.draft ? new Error('RULE_LOCKED_CLASS: Paying only gets an Allow with a spending limit.') : result()))
    fireEvent.click(screen.getByRole('radio', { name: /A change/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch posture' }))
    fireEvent.click(within(await screen.findByTestId('backtest-posture')).getByRole('radio', { name: 'Act freely' }))
    await next('Run backtest')
    expect(screen.getByRole('alert')).toHaveTextContent('That change can’t be saved: paying only gets an Allow with a spending limit.')
    expect(screen.getByRole('button', { name: 'Run backtest' })).toBeInTheDocument()
  })
})

describe('Backtest: step 4, result', () => {
  async function toResult(out: BacktestResult) {
    const m = mock({ backtest: (p) => (p.draft ? out : result()) })
    await pick('Order a gift')
    await next('Next')
    await screen.findByTestId('backtest-happened')
    await next('Next: choose what to test')
    fireEvent.click(screen.getByRole('radio', { name: /A change/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch posture' }))
    fireEvent.click(within(await screen.findByTestId('backtest-posture')).getByRole('radio', { name: 'Read only' }))
    await next('Run backtest')
    await screen.findByTestId('backtest-summary')
    return m
  }

  it('says in one plain sentence how many would go differently (no tone line when nothing would become looser); changes are first-class, the rest quiet', async () => {
    await toResult(TIGHTER)
    const summary = screen.getByTestId('backtest-summary')
    expect(summary).toHaveTextContent('1 of 3 actions would go differently: 1 would ask you first.')
    expect(summary).not.toHaveTextContent(/looser|do more/)
    expect(summary).not.toHaveAttribute('data-tone')
    // "Only changes" is on, so just the changed row shows; "All actions" shows them all
    expect(screen.getAllByTestId('backtest-row')).toHaveLength(1)
    const changed = screen.getByTestId('backtest-row')
    expect(changed).toHaveAttribute('data-changed')
    expect(changed).toHaveAttribute('data-direction', 'tighter')
    expect(changed).toHaveTextContent('Was: Allowed')
    expect(changed).toHaveTextContent('Now: Asks you')
    // the rule that now decides it is on a second line under the action; was -> now stays in the trailing column of the first line
    expect(changed).toHaveAttribute('data-lines', '2')
    expect(within(changed).getByTestId('backtest-why')).toHaveTextContent('Your rule: Click buttons and links on shop.example is Ask')
    expect(changed.querySelector('.ap-bt__line')).not.toHaveTextContent('Your rule')
    expect(changed.querySelector('.ap-bt__delta')).toHaveTextContent('Was: Allowed')
    fireEvent.click(screen.getByRole('radio', { name: 'All actions' }))
    expect(screen.getAllByTestId('backtest-row')).toHaveLength(3)
    expect(within(screen.getAllByTestId('backtest-row')[1]!).getByText('Same')).toBeInTheDocument()
    expect(screen.getAllByTestId('backtest-row')[1]).not.toHaveAttribute('data-changed')
    expect(screen.getByText('This re-checks recorded actions against rules. Nothing is run again; no site is contacted.')).toBeInTheDocument()
  })

  it('uses the warning tone only when something would become looser, and says so', async () => {
    await toResult(LOOSER)
    const summary = screen.getByTestId('backtest-summary')
    expect(summary).toHaveAttribute('data-tone', 'danger')
    expect(summary).toHaveTextContent('This would let Acira do more.')
    // one sentence per fact: the tone, then how many would go differently and how (the same fact is not said a second time)
    expect(summary).toHaveTextContent('This would let Acira do more. 2 of 3 actions would go differently: 1 would ask you first and 1 would run without asking you.')
    expect(summary).not.toHaveTextContent('would become looser')
    const rows = screen.getAllByTestId('backtest-row')
    expect(rows[0]).toHaveAttribute('data-direction', 'looser')
    expect(rows[0]).toHaveTextContent('Was: Asked you')
    expect(rows[0]).toHaveTextContent('Now: Allowed')
  })

  it('marks an action it cannot re-check, with the reason, and counts them', async () => {
    mock({ backtest: () => CANT })
    await pick('Order a gift')
    await next('Next')
    await screen.findByTestId('backtest-happened')
    await next('Next: choose what to test')
    await next('Run backtest')
    expect(await screen.findByTestId('backtest-summary')).toHaveTextContent('1 action can’t be re-checked.')
    fireEvent.click(screen.getByRole('radio', { name: 'All actions' }))
    const cant = screen.getAllByTestId('backtest-row')[1]!
    expect(cant).toHaveAttribute('data-cant')
    expect(cant).toHaveTextContent('Can’t re-check')
    expect(cant).toHaveTextContent('This step was recorded before Acira kept the page address.')
    // the reason is on a second line under the action, not cut beside it
    expect(cant).toHaveAttribute('data-lines', '2')
    expect(within(cant).getByTestId('backtest-why')).toHaveTextContent('This step was recorded before Acira kept the page address.')
    expect(cant.querySelector('.ap-bt__line')).not.toHaveTextContent('recorded before')
  })

  it('Discard throws the draft away and goes back to choosing; nothing is saved', async () => {
    const m = await toResult(TIGHTER)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.getByRole('heading', { name: 'What do you want to test against?' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Your draft' })).toBeNull()
    expect(m.of('rules.upsert')).toHaveLength(0)
    expect(m.of('settings.set')).toHaveLength(0)
  })

  it('Apply goes through the normal save path (the posture as the default), then says so', async () => {
    const m = await toResult(TIGHTER)
    fireEvent.click(screen.getByRole('button', { name: 'Apply this change to my rules' }))
    expect(await screen.findByTestId('backtest-applied')).toHaveTextContent('Applied to your rules.')
    expect(m.of('settings.set').find((c) => c.payload.key === 'defaultPosture')!.payload.value).toBe('read_only')
  })

  it('Apply asks first when the change lets Acira do more', async () => {
    const m = await toResult(LOOSER)
    fireEvent.click(screen.getByRole('button', { name: 'Apply this change to my rules' }))
    const confirm = await screen.findByTestId('backtest-confirm')
    expect(confirm).toHaveTextContent('This lets Acira do more. Apply it anyway?')
    expect(m.of('settings.set')).toHaveLength(0) // nothing yet
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('backtest-confirm')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Apply this change to my rules' }))
    fireEvent.click(within(await screen.findByTestId('backtest-confirm')).getByRole('button', { name: 'Apply anyway' }))
    expect(await screen.findByTestId('backtest-applied')).toBeInTheDocument()
    expect(m.of('settings.set').some((c) => c.payload.key === 'defaultPosture')).toBe(true)
  })
})

describe('Backtest: hand-offs', () => {
  it('"Test my rules on this task" arrives with the session picked, on the actions', async () => {
    const m = mock({ focus: { runIds: ['r1'], at: Date.now() } })
    render(<BacktestSection />)
    await flush()
    expect(await screen.findByTestId('backtest-happened')).toBeInTheDocument()
    expect(m.of('rules.backtest')[0]!.payload).toEqual({ runIds: ['r1'] })
  })

  it('"See the full backtest" arrives with the rule as a draft, run on the latest sessions, on the result', async () => {
    const m = mock({ backtest: (p) => (p.draft ? TIGHTER : result()), focus: { draft: { rules: [{ op: 'add', rule: { scope: 'website', origin: 'shop.example', actionClass: 'click', decision: 'ask' } }] }, at: Date.now() } })
    render(<BacktestSection />)
    await flush()
    expect(await screen.findByTestId('backtest-summary')).toHaveTextContent('1 of 3 actions would go differently')
    expect(m.of('rules.backtest').at(-1)!.payload).toMatchObject({ runIds: ['r1', 'r2'], draft: { rules: [{ op: 'add', rule: { origin: 'shop.example' } }] } })
  })

  it('ignores an old request', async () => {
    const m = mock({ focus: { runIds: ['r1'], at: Date.now() - 10 * 60_000 } })
    render(<BacktestSection />)
    await flush()
    expect(screen.getByText('Pick one or more sessions')).toBeInTheDocument()
    expect(m.of('rules.backtest')).toHaveLength(0)
  })
})

describe('Backtest: the draft and its words', () => {
  const rule = SAVED[0] as never
  it('keeps edits of one rule to one, clears an edit that goes back to the rule’s own decision, and never mutates', () => {
    let d: Draft = EMPTY_DRAFT
    d = withDecision(d, rule, 'ask')
    d = withDecision(d, rule, 'allow')
    expect(d.rules).toEqual([{ op: 'edit', id: 'u1', rule: { decision: 'allow' } }])
    expect(effectiveDecision(rule, d)).toBe('allow')
    d = withDecision(d, rule, 'block')
    expect(d.rules).toEqual([])
    d = withRemoval(d, rule)
    expect(effectiveDecision(rule, d)).toBe('removed')
    expect(EMPTY_DRAFT.rules).toEqual([])
    expect(draftEmpty(withPosture(EMPTY_DRAFT, 'read_only'))).toBe(false)
    expect(draftEmpty(withPosture(withPosture(EMPTY_DRAFT, 'read_only'), undefined))).toBe(true)
    expect(withoutOp(withAdded(EMPTY_DRAFT, { scope: 'general', actionClass: 'click', decision: 'ask' }), 0).rules).toEqual([])
  })

  it('words a draft edit and a refusal', () => {
    expect(opSentence({ op: 'remove', id: 'u1' }, [rule])).toBe('Remove: Block sending messages on shop.example')
    expect(opSentence({ op: 'edit', id: 'u1', rule: { decision: 'ask' } }, [rule])).toBe('Change: Block sending messages on shop.example, now Ask')
    expect(refusalText(new Error('RULE_LOCKED_CLASS: Paying needs a limit.'))).toBe('That change can’t be saved: paying needs a limit.')
    expect(refusalText(new Error(''))).toBe('Couldn’t re-check these sessions.')
  })

  it('summarises in plain words: none, tighter, looser, and what cannot be checked', () => {
    const base = { total: 41, changed: 0, looser: 0, tighter: 0, cantCheck: 0, to: { allow: 0, ask: 0, block: 0 }, sessions: [] }
    expect(summarize(base).text).toBe('No action would go differently. 41 actions were re-checked.')
    expect(summarize({ ...base, changed: 3, tighter: 3, to: { allow: 0, ask: 2, block: 1 } })).toEqual({ text: '3 of 41 actions would go differently: 2 would ask you first and 1 would be blocked.', looser: false })
    expect(summarize({ ...base, changed: 1, looser: 1, to: { allow: 1, ask: 0, block: 0 } })).toMatchObject({ lead: 'This would let Acira do more.', looser: true })
    expect(summarize({ ...base, cantCheck: 5 }).second).toBe('5 actions can’t be re-checked.')
    expect(summarize({ ...base, total: 0 }).text).toBe('These sessions have no actions to re-check.')
    expect(summarize({ ...base, total: 4, cantCheck: 4 }).text).toBe('None of the 4 actions can be re-checked.')
  })

  it('applyDraft saves rule edits through rules.upsert and rules.delete and can undo them', async () => {
    const m = mock()
    const draft: Draft = { rules: [{ op: 'add', rule: { scope: 'website', origin: 'shop.example', actionClass: 'click', decision: 'ask' } }, { op: 'edit', id: 'u1', rule: { decision: 'ask' } }, { op: 'remove', id: 'u2' }] }
    const out = await applyDraft(draft, [...SAVED, { ...SAVED[0], id: 'u2' }] as never)
    expect(out.count).toBe(3)
    expect(m.of('rules.upsert')).toHaveLength(2)
    expect(m.of('rules.upsert')[1]!.payload).toMatchObject({ id: 'u1', decision: 'ask', scope: 'website' })
    expect(m.of('rules.delete')[0]!.payload).toEqual({ id: 'u2' })
    await out.undo()
    expect(m.of('rules.revert').map((c) => c.payload.undo)).toHaveLength(3)
  })
})

// DSNB8 P14 (audit 14): a session list that could not be read says so once and offers Try again; the read runs again, and the list shows when it works.
describe('Backtest: the session list that could not be read', () => {
  it('offers Try again, which reads again', async () => {
    let fail = true
    const calls: string[] = []
    setIpcForTests({ invoke: (async (name: string) => {
      calls.push(name)
      if (name === 'audit.sessions') { if (fail) throw new Error('offline'); return { ok: true, sessions: [S1], total: 1 } }
      if (name === 'rules.list') return { rules: SAVED, defaults: DEFAULTS }
      if (name === 'settings.get') return undefined
      return undefined
    }) as never })
    render(<BacktestSection />)
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load your sessions.')
    fail = false
    fireEvent.click(screen.getByTestId('bt-retry'))
    await flush()
    expect(calls.filter((c) => c === 'audit.sessions').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Pick Order a gift' })).toBeInTheDocument()
  })
})
