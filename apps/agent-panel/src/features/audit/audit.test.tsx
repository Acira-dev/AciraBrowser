// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit log (R101 UI-9, §2.23): the sessions as History rows, a session's ordered steps (windowed), search and filters asked of the core, the detail card, "Watch at 0:42" (the replay opens at
// that step: the same request Activity's Watch from here makes), export, the empty and no-match states, and that a typed value is only ever dots.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SettingsPageWordsContext } from '../../settings/pageWords'
import { applyPanelLanguage, currentLocale, tr } from '../../ui/tr'
import { AuditSection } from './AuditSection'
import { countParts, durationWord, groupByDay, offsetOf, rowSub, rowWord, sessionMark, sessionSub, type AuditRow, type AuditSession } from './model'
import { rangeFor, FALLBACK_ROWS } from './useWindowed'
import { takeReplayStep } from '../activity/watchFrom'
import { BACKTEST_FOCUS_KEY } from './handoff'

const NOW = new Date()
const at = (daysAgo: number, h: number, m: number, s = 0) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, h, m, s).getTime()
const session = (runId: string, over: Partial<AuditSession> = {}): AuditSession => ({
  runId, chatId: `c-${runId}`, chatTitle: 'Lisbon hotel for March', startedAt: at(0, 14, 21), endedAt: at(0, 14, 27, 12), durationMs: 372_000, state: 'done', steps: 41, actions: 30, counts: { allowed: 26, asked: 2, blocked: 1, quarantined: 1 },
  hasRecording: true, model: 'anthropic/claude-sonnet-5-5', posture: 'ask_first', by: 'you', sites: ['booking.com'], ...over,
})
const S1 = session('r1')
const S2 = session('r2', { chatTitle: 'Unsubscribe from newsletters', startedAt: at(1, 9, 2), counts: { allowed: 8, asked: 0, blocked: 0, quarantined: 0 }, hasRecording: false, steps: 9, actions: 8 })
const row = (seq: number, over: Partial<AuditRow> = {}): AuditRow => ({
  id: `r1:${seq}`, seq, at: at(0, 14, 21, seq), offsetMs: seq * 1000, kind: 'click', group: 'click', action: true, sentence: `Clicked button “Step ${seq}”`, site: 'booking.com', where: 'booking.com/search', decision: 'allowed', ...over,
})
const ROWS: AuditRow[] = [
  row(0, { id: 'r1:start', kind: 'run.started', group: 'run', action: false, decision: undefined, sentence: 'You started this task', model: 'anthropic/claude-sonnet-5-5', posture: 'ask_first', site: '', where: undefined }),
  row(1, { kind: 'navigate', group: 'navigate', sentence: 'Went to booking.com', say: { id: 'say.step.navigate', p: { host: 'booking.com' } }, to: 'booking.com/search' }),
  row(2, { kind: 'type', group: 'type', sentence: 'Typed ••• into textbox “Email”', masked: true, target: { role: 'textbox', name: 'Email' } }),
  row(42, { kind: 'approval.asked', group: 'approvals', action: false, decision: undefined, sentence: 'Asked you: Pay or buy €352 (booking.com)' }),
  row(43, { kind: 'click', sentence: 'Paid €352', decision: 'asked_allowed', decidedBy: { user: { surface: 'phone', waitedMs: 12_000 } }, ruleNames: ['Acira’s default for “Pay or buy”'], evidenceId: 'r1:3', target: { role: 'button', name: 'Pay now' } }),
  row(44, { kind: 'click', sentence: 'Clicked button “Send”', decision: 'blocked', ruleNames: ['Your rule: Send a message on booking.com is Block'] }),
]

function mock(opts: { sessions?: AuditSession[]; rows?: AuditRow[]; saved?: Array<{ name: string; content: string }> } = {}) {
  const sessions = opts.sessions ?? [S1, S2]
  const rows = opts.rows ?? ROWS
  const calls: Array<{ name: string; payload: any }> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'audit.sessions') {
      const q = String(payload?.query ?? '').toLowerCase()
      const hits = sessions.filter((s) => !q || s.chatTitle.toLowerCase().includes(q))
      return { ok: true, sessions: hits, total: hits.length, facets: { sites: [{ host: 'booking.com', count: 5 }], chats: sessions.map((s) => ({ chatId: s.chatId, title: s.chatTitle, count: 1 })) } }
    }
    if (name === 'audit.steps') {
      const q = String(payload?.query ?? '').toLowerCase()
      const f = payload?.filters ?? {}
      const hits = rows.filter((r) => (!q || r.sentence.toLowerCase().includes(q)) && (!f.decision || (r.decision === 'blocked' && f.decision.includes('blocked'))) && (payload?.includeQuiet !== false || !r.quiet))
      const s = sessions.find((x) => x.runId === payload.runId) ?? S1
      return { ok: true, session: s, rows: hits, total: hits.length, facets: { sites: [{ host: 'booking.com', count: 5 }], groups: [{ id: 'click', count: 3 }, { id: 'type', count: 1 }, { id: 'approvals', count: 1 }], decisions: [{ id: 'allowed' }, { id: 'blocked' }] } }
    }
    if (name === 'activity.get') return { ok: true, entry: {}, detail: { evidence: { runId: 'r1', seq: 3, box: { x: 100, y: 60, width: 200, height: 40 }, imageW: 1000, imageH: 600 } } }
    if (name === 'audit.export') return { ok: true, text: '{"version":1}', fileName: 'acira-audit-log-r1.json', mediaType: 'application/json', count: 6 }
    if (name === 'files.saveAs') { opts.saved?.push({ name: payload.suggestedName, content: payload.content }); return { ok: true, path: 'x' } }
    if (name === 'settings.get') return undefined
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return { invoke, calls, of: (n: string) => calls.filter((c) => c.name === n) }
}

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)) }) }
const open = async (runTitle = 'Lisbon hotel for March') => {
  render(<SettingsPageWordsContext.Provider value={{ title: 'Step history', lede: 'Every step Acira’s agent took, session by session. Passwords and card numbers are never kept.' }}><AuditSection /></SettingsPageWordsContext.Provider>)
  await flush()
  fireEvent.click(screen.getAllByRole('button', { name: new RegExp(runTitle) })[0]!)
  await flush()
}
beforeEach(() => { appStore.set((s) => ({ ...s, chatId: '', replayRunId: undefined })) })
afterEach(() => { setIpcForTests(undefined) })

describe('Audit log: the sessions', () => {
  it('is the History page: head with Export, a search, the chips, day sections, and a row per run with its counts, a recording mark and the time', async () => {
    mock()
    render(<SettingsPageWordsContext.Provider value={{ title: 'Step history', lede: 'Every step Acira’s agent took, session by session. Passwords and card numbers are never kept.' }}><AuditSection /></SettingsPageWordsContext.Provider>)
    await flush()
    expect(screen.getByRole('heading', { level: 1, name: 'Step history' })).toBeInTheDocument()
    expect(screen.getByText(/Every step Acira’s agent took, session by session/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Search the audit log' })).toBeInTheDocument()
    for (const chip of ['Site: All sites', 'Action: All actions', 'Decision: All decisions', 'Chat: All chats']) expect(screen.getByRole('button', { name: chip })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Today' })).getAllByTestId('audit-session')).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'Yesterday' })).toBeInTheDocument()
    const first = screen.getAllByTestId('audit-session')[0]!
    expect(within(first).getByText('Lisbon hotel for March')).toBeInTheDocument()
    expect(within(first).getByText('30 actions · 6 min 12 sec')).toBeInTheDocument()
    expect(within(first).getByText('2 asked')).toHaveAttribute('data-tone', 'full')
    expect(within(first).getByText('1 blocked')).toHaveAttribute('data-tone', 'danger')
    expect(within(first).getByText('Recording')).toBeInTheDocument() // the recording mark
    expect(within(screen.getAllByTestId('audit-session')[1]!).queryByText('Recording')).toBeNull()
    expect(screen.getByTestId('audit-retention')).toHaveTextContent('Kept for as long as your task history is kept')
  })

  it('has a real empty state and History’s no-match pattern', async () => {
    mock({ sessions: [] })
    render(<AuditSection />)
    await flush()
    expect(screen.getByTestId('audit-empty')).toHaveTextContent('No sessions yet')
    expect(screen.getByTestId('audit-empty')).toHaveTextContent('When Acira does a task, every step is listed here.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the audit log' }), { target: { value: 'zzz' } })
    await flush()
    expect(screen.getByTestId('audit-nomatch')).toHaveTextContent('Nothing matches “zzz”')
  })

  it('searches and filters by asking the core, and a chip with a choice reads it', async () => {
    const m = mock()
    render(<AuditSection />)
    await flush()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the audit log' }), { target: { value: 'newsletters' } })
    await flush()
    expect(m.of('audit.sessions').at(-1)!.payload).toMatchObject({ query: 'newsletters' })
    expect(screen.getAllByTestId('audit-session')).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the audit log' }), { target: { value: '' } })
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Decision: All decisions' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Blocked' }))
    await flush()
    expect(m.of('audit.sessions').at(-1)!.payload.filters).toEqual({ decision: ['blocked'] })
    expect(screen.getByRole('button', { name: 'Decision: Blocked' })).toBeInTheDocument()
  })

  it('exports everything, or the sessions shown, through the browser’s Save dialog', async () => {
    const saved: Array<{ name: string; content: string }> = []
    const m = mock({ saved })
    render(<AuditSection />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Everything' }))
    await waitFor(() => expect(m.of('audit.export')).toHaveLength(1))
    expect(m.of('audit.export')[0]!.payload).toEqual({ scope: { all: true }, format: 'json' })
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]!.name).toBe('acira-audit-log-r1.json')
  })
})

describe('Audit log: one session', () => {
  it('opens in the same column, with the back link, the buttons and every step in order with its offset', async () => {
    mock()
    await open()
    expect(screen.getByRole('button', { name: 'All sessions' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Lisbon hotel for March' })).toBeInTheDocument()
    for (const b of ['Open chat', 'Test my rules on this task', 'Export']) expect(screen.getByRole('button', { name: b })).toBeInTheDocument()
    const steps = screen.getAllByTestId('audit-step')
    expect(steps).toHaveLength(ROWS.length)
    expect(within(steps[1]!).getByText('0:01')).toBeInTheDocument()
    expect(within(steps[3]!).getByText('0:42')).toBeInTheDocument()
    expect(within(steps[1]!).getByText('→ booking.com/search')).toBeInTheDocument()
    expect(within(steps[4]!).getByText('Asked you · Allowed')).toHaveAttribute('data-tone', 'full')
    expect(within(steps[5]!).getByText('Blocked')).toHaveAttribute('data-tone', 'danger')
    // the decision column carries decisions only: the start of the run and a question put to you have no word there
    expect(steps[0]!.querySelector('.ap-activity__decision')).toBeNull()
    expect(steps[3]!.querySelector('.ap-activity__decision')).toBeNull()
    expect(screen.getByTestId('audit-retention')).toHaveTextContent('Kept for as long as your task history is kept (Recordings & privacy). Delete a task in Chats to remove its entries.')
    expect(within(screen.getByTestId('audit-retention')).getByRole('button', { name: 'Recordings & privacy' })).toBeInTheDocument()
  })

  it('names the model as the composer does and never shows provider or model ids', async () => {
    mock()
    await open()
    const start = screen.getAllByTestId('audit-step')[0]!
    expect(start).toHaveTextContent(/^0:00.*You started this task, using .+, Ask first/)
    expect(document.body.textContent).not.toMatch(/anthropic\/|openai-compatible|claude-sonnet-5-5/)
    expect(screen.getByRole('heading', { level: 1 }).closest('.ap-audit__title')!.querySelector('p')!.textContent).not.toMatch(/\//)
  })

  it('the head is one column: the title, the quiet meta line, then the actions on their own row', async () => {
    mock()
    await open()
    const title = screen.getByRole('heading', { level: 1 }).closest('.ap-audit__title')!
    expect([...title.children].map((c) => c.tagName + (c.className ? `.${String(c.className).split(' ')[0]}` : ''))).toEqual(['BUTTON.ap-audit__back', 'H1', 'P', 'DIV.ap-audit__acts'])
    const acts = title.querySelector('.ap-audit__acts')!
    expect([...acts.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Open chat', 'Test my rules on this task', 'Export'])
  })

  it('a row with a recording says "Watch at 0:42" (icon and words) where the decision is, and a row without one says nothing', async () => {
    mock()
    await open()
    const row43 = screen.getAllByTestId('audit-step')[4]!
    const watch = within(row43).getByRole('button', { name: 'Watch the recording at 0:43' })
    expect(watch).toHaveTextContent('Watch at 0:43')
    expect(watch.querySelector('svg')).not.toBeNull()
    expect(watch.closest('.ap-audit__end')).toHaveAttribute('data-watch')
    expect(watch.closest('.ap-audit__end')!.querySelector('.ap-activity__decision')).toHaveTextContent('Asked you · Allowed')
    // the start row has no moment to seek to
    expect(within(screen.getAllByTestId('audit-step')[0]!).queryByRole('button', { name: /Watch/ })).toBeNull()
  })

  it('shows a typed value only as dots with the field’s name', async () => {
    mock()
    await open()
    const typed = screen.getAllByTestId('audit-step')[2]!
    expect(within(typed).getByText('Typed ••• into textbox “Email”')).toBeInTheDocument()
    fireEvent.click(within(typed).getAllByRole('button')[0]!)
    const card = await screen.findByTestId('audit-drawer')
    expect(card).toHaveTextContent('•••. The value is never kept.')
    expect(card).toHaveTextContent('textbox “Email”')
  })

  it('searches, filters and switches quiet steps by asking the core', async () => {
    const m = mock()
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search this session' }), { target: { value: 'send' } })
    await flush()
    expect(m.of('audit.steps').at(-1)!.payload).toMatchObject({ runId: 'r1', query: 'send', includeQuiet: true })
    fireEvent.click(screen.getByRole('button', { name: 'Quiet steps' }))
    await flush()
    expect(m.of('audit.steps').at(-1)!.payload.includeQuiet).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Decision: All decisions' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Blocked' }))
    await flush()
    expect(m.of('audit.steps').at(-1)!.payload.filters).toEqual({ decision: ['blocked'] })
  })

  it('the action chip lists the groups the session has', async () => {
    mock()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Action: All actions' }))
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toEqual(['Click', 'Type and fill', 'Approvals and access'])
  })

  it('a row opens the detail card on demand: when, where, target, decision, who answered, the rule, the screenshot, and Watch at its offset', async () => {
    mock()
    await open()
    fireEvent.click(within(screen.getAllByTestId('audit-step')[4]!).getByRole('button', { name: /Paid €352/ }))
    const card = await screen.findByTestId('audit-drawer')
    expect(within(card).getByRole('heading', { name: 'Paid €352' })).toBeInTheDocument()
    expect(card).toHaveTextContent('0:43 into the run')
    expect(card).toHaveTextContent('booking.com/search')
    expect(card).toHaveTextContent('button “Pay now”')
    expect(card).toHaveTextContent('Asked you, you allowed it on your phone')
    expect(card).toHaveTextContent('You, on your phone, after 0:12')
    expect(card).toHaveTextContent('Acira’s default for “Pay or buy”')
    expect(await within(card).findByAltText('The page at this step')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Watch at 0:43' })).toBeInTheDocument()
  })

  it('"Watch at 0:42" opens that chat’s replay at that step (the same request as Activity’s Watch from here), only where a recording exists', async () => {
    const m = mock()
    await open()
    const watchButtons = screen.getAllByRole('button', { name: /Watch the recording at/ })
    expect(watchButtons.length).toBe(ROWS.length - 1) // the start row (seq 0) has no moment to seek to
    fireEvent.click(screen.getByRole('button', { name: 'Watch the recording at 0:42' }))
    await waitFor(() => expect(m.of('shell.expand')).toHaveLength(1))
    expect(m.of('shell.expand')[0]!.payload).toEqual({ showChat: 'c-r1' })
    const note = m.of('settings.set').find((c) => c.payload.key === 'activityWatch')!
    expect(note.payload.value).toMatchObject({ chatId: 'c-r1', runId: 'r1', step: 42 })
    // the replay (opened in the chat's own tab) remembers the step to seek to
    expect(takeReplayStep('none')).toBeUndefined()
  })

  it('a session with no recording has no watch link and says so', async () => {
    mock({ sessions: [S2], rows: ROWS.map((r) => ({ ...r, id: r.id.replace('r1', 'r2') })) })
    await open('Unsubscribe from newsletters')
    expect(screen.queryByRole('button', { name: /Watch the recording at/ })).toBeNull()
    expect(screen.getByTestId('audit-no-recording')).toHaveTextContent('No recording for this session.')
  })

  it('"Test my rules on this task" hands the session to the Backtest page', async () => {
    const m = mock()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Test my rules on this task' }))
    await waitFor(() => expect(m.of('settings.set').some((c) => c.payload.key === BACKTEST_FOCUS_KEY)).toBe(true))
    expect(m.of('settings.set').find((c) => c.payload.key === BACKTEST_FOCUS_KEY)!.payload.value).toMatchObject({ runIds: ['r1'] })
  })

  it('exports this session, or what is shown, and Open chat opens the chat’s own tab', async () => {
    const m = mock()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }))
    await waitFor(() => expect(m.of('shell.expand')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'This session' }))
    await waitFor(() => expect(m.of('audit.export')).toHaveLength(1))
    expect(m.of('audit.export')[0]!.payload).toEqual({ scope: { runIds: ['r1'] }, format: 'json' })
  })

  it('goes back to the sessions', async () => {
    mock()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'All sessions' }))
    await flush()
    expect(screen.getAllByTestId('audit-session').length).toBe(2)
  })
})

describe('Audit log: the sessions’ marks', () => {
  it('a session row wears the agent’s own mark (the dot matrix of the chats rows) by its state, never a speech bubble', async () => {
    mock({ sessions: [S1, session('r3', { chatTitle: 'Stopped task', state: 'stopped' }), session('r4', { chatTitle: 'Waiting task', state: 'awaiting_approval' }), session('r5', { chatTitle: 'Busy task', state: 'running' })] })
    render(<AuditSection />)
    await flush()
    const rows = screen.getAllByTestId('audit-session')
    expect(rows).toHaveLength(4)
    for (const r of rows) {
      expect(r.querySelector('.ap-audit__mark .ap-lights')).not.toBeNull()
      expect(r.querySelector('svg.lib-site')).toBeNull()
    }
    expect([S1, session('r3', { state: 'stopped' }), session('r4', { state: 'awaiting_approval' }), session('r5', { state: 'running' }), session('r6', { state: 'error' })].map(sessionMark)).toEqual(['done', 'stopped', 'needs', 'working', 'stopped'])
  })
})

describe('Audit log: the browser’s language', () => {
  it('speaks it: the page words come from the catalog of the language the browser sent, and switch back without a reload', async () => {
    mock()
    applyPanelLanguage('de')
    await waitFor(() => expect(currentLocale()).toBe('de'))
    try {
      render(<AuditSection />)
      await flush()
      expect(screen.queryByRole('textbox', { name: 'Search the audit log' })).toBeNull()
      expect(screen.getByRole('textbox', { name: tr('al.search') })).toBeInTheDocument()
      expect(tr('al.search')).not.toBe('Search the audit log')
      expect(screen.getByTestId('audit-retention').textContent).toBe(tr('al.retention', { link: tr('aciraSettings.privacy') }))
      expect(screen.getByText('Heute')).toBeInTheDocument()
      // the ledger's own sentences too: a row carries an id and its parameters beside the English, and the page words it in the language
      fireEvent.click(screen.getAllByRole('button', { name: /Lisbon hotel for March/ })[0]!)
      await flush()
      const step = screen.getAllByTestId('audit-step')[1]!
      expect(step).toHaveTextContent(tr('say.step.navigate', { host: 'booking.com' }))
      expect(step).not.toHaveTextContent('Went to booking.com')
      // a row without an id keeps its English
      expect(screen.getAllByTestId('audit-step')[2]).toHaveTextContent('Typed ••• into textbox “Email”')
    } finally {
      applyPanelLanguage('en')
      await waitFor(() => expect(currentLocale()).toBe('en'))
    }
  })
})

describe('Audit log: the model', () => {
  it('words a session, its counts and its offsets', () => {
    expect(offsetOf(42_000)).toBe('0:42')
    expect(offsetOf(3_727_000)).toBe('1:02:07')
    expect(durationWord(372_000)).toBe('6 min 12 sec')
    expect(durationWord(3_900_000)).toBe('1 hr 5 min')
    expect(sessionSub(S1)).toBe('30 actions · 6 min 12 sec')
    expect(sessionSub(session('x', { state: 'running', actions: 1 }))).toBe('1 action · Running')
    expect(countParts({ allowed: 5, asked: 0, blocked: 0, quarantined: 0 })).toEqual([])
    expect(countParts({ allowed: 5, asked: 2, blocked: 1, quarantined: 3 }).map((p) => p.text)).toEqual(['2 asked', '1 blocked', '3 quarantined'])
  })

  it('the decision column carries decisions only: a row that is not a decision has no word, and where it happened is its quiet text', () => {
    expect(rowWord(ROWS[1]!)).toEqual({ text: 'Allowed', tone: 'quiet' })
    expect(rowWord(ROWS[4]!)).toEqual({ text: 'Asked you · Allowed', tone: 'full' })
    expect(rowWord(ROWS[5]!)).toEqual({ text: 'Blocked', tone: 'danger' })
    expect(rowWord({ ...ROWS[0]!, decision: 'quarantined' })).toEqual({ text: 'Quarantined', tone: 'danger' })
    // not decisions: the start of the run, a question put to you, a tab, an error, a safety verdict with no decision on it
    expect(rowWord(ROWS[0]!)).toBeUndefined()
    expect(rowWord(ROWS[3]!)).toBeUndefined()
    expect(rowWord({ ...ROWS[0]!, kind: 'tab', group: 'tabs', decision: undefined })).toBeUndefined()
    expect(rowWord({ ...ROWS[0]!, kind: 'error', decision: undefined })).toBeUndefined()
    expect(rowWord({ ...ROWS[0]!, kind: 'quarantine.decided', decision: undefined, quarantine: { outcome: 'block', triggers: [], latencyMs: 1 } })).toBeUndefined()
    expect(rowSub(ROWS[1]!)).toBe('→ booking.com/search')
    expect(rowSub({ ...ROWS[2]!, worker: 'Price checker' })).toBe('booking.com/search · Price checker')
  })

  it('groups sessions into days', () => {
    const days = groupByDay([S1, S2], (s) => s.startedAt)
    expect(days.map((d) => d.label)).toEqual(['Today', 'Yesterday'])
  })

  it('windows a long list: only the rows near the viewport render, and a list with no layout renders a first screenful', () => {
    expect(rangeFor(500, 40, 4000, 600, 10)).toEqual({ start: 90, end: 125 })
    expect(rangeFor(500, 40, 0, 600, 10)).toEqual({ start: 0, end: 25 })
    expect(rangeFor(20, 40, 0, 600, 10)).toEqual({ start: 0, end: 20 })
    expect(rangeFor(500, 40, 0, 0, 10)).toEqual({ start: 0, end: FALLBACK_ROWS })
    expect(rangeFor(500, 40, 999_999, 600, 10).end).toBe(500)
  })

  it('renders only a window of a 400-step session', async () => {
    const many = Array.from({ length: 400 }, (_, i) => row(i + 1, { id: `r1:${i + 1}`, sentence: `Clicked button “Row ${i + 1}”` }))
    mock({ rows: many })
    await open()
    const n = screen.getAllByTestId('audit-step').length
    expect(n).toBeLessThanOrEqual(FALLBACK_ROWS)
    expect(screen.getByTestId('audit-steps')).toHaveAttribute('aria-rowcount', '400')
  })
})
