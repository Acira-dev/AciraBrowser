// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Activity (R101 UI-5, §2.21): the History-page anatomy over activity.list / activity.get / activity.export: day sections and rows, search, the quiet filter chips, the detail
// card (what, where, why, the recorded screenshot), Open task, Watch from here, export, the empty and no-match states.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SettingsPageWordsContext } from '../../settings/pageWords'
import { ActivitySection } from './ActivitySection'
import { takeReplayStep } from './watchFrom'
import { answeredSentence, decisionSentence, dayLabel, entryForStep, groupByDay, kindsOf, ruleSentence, type ActivityEntry } from './model'

const NOW = new Date()
const at = (daysAgo: number, h: number, m: number) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, h, m).getTime()
const entry = (id: string, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id, at: at(0, 14, 21), runId: 'r1', chatId: 'c1', taskTitle: 'Lisbon hotel for March', site: 'booking.com', kind: 'click', sentence: 'Clicked the “Continue” button', decision: 'allowed', decidedBy: {}, step: 4, ...over,
})
const PAID = entry('r1:6', { kind: 'purchase', sentence: 'Paid €352 at booking.com', decision: 'asked_allowed', at: at(0, 14, 21), step: 6, evidenceId: 'r1:3', model: 'anthropic/claude-sonnet-5-5',
  decidedBy: { rules: [{ id: 'default.ask_first.purchase', layer: 'default', decision: 'ask' }], user: { surface: 'panel', waitedMs: 12_000 } } })
const BLOCKED = entry('r1:7', { kind: 'send_message', sentence: 'Clicked button “Send”', decision: 'blocked', at: at(0, 14, 22), step: 7, decidedBy: { rules: [{ id: 'u1', layer: 'user', decision: 'block' }] } })
const QUAR = entry('r2:2', { runId: 'r2', chatId: 'c2', taskTitle: 'Unsubscribe from newsletters', site: 'newsletter-deals.io', kind: 'submit_form', sentence: 'Clicked button “Export contacts”', decision: 'quarantined', at: at(0, 9, 2), step: 2,
  decidedBy: { engine: true }, quarantine: { outcome: 'block', triggers: ['injection_tripwire'], latencyMs: 812 } })
const OLD = entry('r3:1', { runId: 'r3', chatId: 'c3', taskTitle: 'Directions', site: 'google.com', kind: 'navigate', sentence: 'Went to google.com', at: at(1, 17, 5), step: 1 })

function mock(entries: ActivityEntry[], opts: { pages?: ActivityEntry[][]; saved?: Array<{ name: string; content: string }>; focus?: Record<string, unknown> } = {}) {
  const lists: Array<Record<string, any>> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'settings.get' && payload?.key === 'activityFocus') return opts.focus ?? null
    if (name === 'activity.list') {
      lists.push(payload)
      const q = String(payload?.query ?? '').toLowerCase()
      const f = payload?.filters ?? {}
      let rows = entries.filter((e) => (!q || `${e.sentence} ${e.site} ${e.taskTitle}`.toLowerCase().includes(q)) && (!f.decision || f.decision.includes(e.decision === 'blocked' ? 'blocked' : e.decision === 'quarantined' ? 'quarantined' : e.decision.startsWith('asked') ? 'asked' : 'allowed')))
      if (opts.pages) { const page = payload?.cursor ? opts.pages[1]! : opts.pages[0]!; return { entries: page, total: opts.pages.flat().length, ...(payload?.cursor ? {} : { nextCursor: 'c1' }) } }
      return { entries: rows, total: rows.length, facets: { sites: [{ host: 'booking.com', count: 3 }, { host: 'google.com', count: 1 }], tasks: [{ chatId: 'c1', title: 'Lisbon hotel for March', count: 3, lastAt: 1 }] } }
    }
    if (name === 'activity.get') return { ok: true, entry: entries.find((e) => e.id === payload.id), detail: { evidence: { runId: 'r1', seq: 3, box: { x: 100, y: 60, width: 200, height: 40 }, imageW: 1000, imageH: 600 } } }
    if (name === 'activity.export') return { ok: true, text: '{"version":1}', fileName: 'acira-activity.json', mediaType: 'application/json', count: 4 }
    if (name === 'files.saveAs') { opts.saved?.push({ name: payload.suggestedName, content: payload.content }); return { ok: true, path: 'x' } }
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return { invoke, lists }
}

/** The search waits 200 ms after the last key: real time, then the answer. */
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)) }) }
beforeEach(() => { appStore.set((s) => ({ ...s, chatId: '', replayRunId: undefined })) })
afterEach(() => { setIpcForTests(undefined) })

describe('Activity page', () => {
  it('is the History page: a head with Export, a search, the filter chips, sticky day sections and 40px rows with the decision and the time', async () => {
    mock([PAID, BLOCKED, QUAR, OLD])
    render(<ActivitySection />)
    await flush()
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument()
    expect(screen.getByText(/Everything your AI did, and why/)).toBeInTheDocument() // renamed 10 Dec: Settings' Acira's agent is Your AI
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Search activity' })).toBeInTheDocument()
    for (const chip of ['Site: All sites', 'Action: All actions', 'Decision: All decisions', 'Task: All tasks']) expect(screen.getByRole('button', { name: chip })).toBeInTheDocument()
    const today = screen.getByRole('region', { name: 'Today' })
    expect(within(today).getAllByTestId('activity-row')).toHaveLength(3)
    expect(screen.getByRole('region', { name: 'Yesterday' })).toBeInTheDocument()
    const rows = screen.getAllByTestId('activity-row')
    expect(within(rows[0]!).getByText('Paid €352 at booking.com')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('booking.com · Lisbon hotel for March')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Asked you · Allowed')).toHaveAttribute('data-tone', 'full')
    expect(within(rows[1]!).getByText('Blocked')).toHaveAttribute('data-tone', 'danger')
    expect(within(rows[2]!).getByText('Quarantined')).toHaveAttribute('data-tone', 'danger')
    expect(within(rows[3]!).getByText('Allowed')).toHaveAttribute('data-tone', 'quiet')
  })

  it('has a real empty state, and History\'s no-match pattern for a search', async () => {
    mock([])
    render(<ActivitySection />)
    await flush()
    expect(screen.getByTestId('activity-empty')).toHaveTextContent('No activity yet')
    expect(screen.getByTestId('activity-empty')).toHaveTextContent('When Acira does a task, each step and decision appears here.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search activity' }), { target: { value: 'zzz' } })
    await flush()
    expect(screen.getByTestId('activity-nomatch')).toHaveTextContent('Nothing matches “zzz”')
    fireEvent.click(within(screen.getByTestId('activity-nomatch')).getByRole('button', { name: 'Clear search' }))
    await flush()
    expect(screen.getByTestId('activity-empty')).toBeInTheDocument()
  })

  it('searches (after a short pause) and filters, asking the core each time', async () => {
    const { lists } = mock([PAID, BLOCKED, QUAR, OLD])
    render(<ActivitySection />)
    await flush()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search activity' }), { target: { value: 'newsletter' } })
    await flush()
    expect(lists.at(-1)).toMatchObject({ query: 'newsletter' })
    expect(screen.getAllByTestId('activity-row')).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search activity' }), { target: { value: '' } })
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Decision: All decisions' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Blocked' }))
    await flush()
    expect(lists.at(-1)!.filters).toEqual({ decision: ['blocked'] })
    expect(screen.getByRole('button', { name: 'Decision: Blocked' })).toBeInTheDocument()
    expect(screen.getAllByTestId('activity-row')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await flush()
    expect(screen.getAllByTestId('activity-row')).toHaveLength(4)
  })

  it('the Action menu covers the kinds of the permission card; a choice is sent as the classes it covers', () => {
    expect(kindsOf(['pay'])).toEqual(['purchase', 'subscribe'])
    expect(kindsOf(['passwords', 'send'])).toEqual(expect.arrayContaining(['credential_fill', 'card_fill', 'send_message']))
  })

  it('one entry opens the detail card: where, decision, who answered and after how long, the rule, the model, the recorded screenshot with its box', async () => {
    mock([PAID, BLOCKED, QUAR, OLD])
    render(<ActivitySection />)
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: /Paid €352 at booking.com/ })[0]!)
    const card = await screen.findByTestId('activity-drawer')
    expect(within(card).getByRole('heading', { name: 'Paid €352 at booking.com' })).toBeInTheDocument()
    expect(card).toHaveTextContent('Lisbon hotel for March')
    const facts = within(card)
    expect(facts.getByText('Where').nextElementSibling).toHaveTextContent('booking.com')
    expect(facts.getByText('Decision').nextElementSibling).toHaveTextContent('Asked you, you allowed it')
    expect(facts.getByText('Answered').nextElementSibling).toHaveTextContent('You, in the side panel, after 0:12')
    expect(facts.getByText('Rule').nextElementSibling).toHaveTextContent('Pay or buy: Ask (Acira’s default)')
    expect(facts.getByText('Model').nextElementSibling).toHaveTextContent(/sonnet/i)
    const shot = await within(card).findByRole('img', { name: 'The page at this step' })
    expect(shot.getAttribute('src')).toContain('frames/r1/3.jpg')
    expect(card.querySelector('.ap-activity__shot-box')).toHaveStyle({ left: '10.00%', top: '10.00%', width: '20.00%' })
    fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByTestId('activity-drawer')).toBeNull())
  })

  it('a quarantine entry lists the safety check\'s verdict and the facts, never page text', async () => {
    mock([QUAR])
    render(<ActivitySection />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /Export contacts/ }))
    const card = await screen.findByTestId('activity-drawer')
    expect(card).toHaveTextContent('Stopped by the safety check, it did not run')
    expect(card).toHaveTextContent('Stopped it (0.8 s)')
    expect(card).toHaveTextContent('A page tried to give Acira instructions')
  })

  it('Open task asks the browser for the task’s own tab (Settings is another surface); Watch from here leaves a note for that chat’s view and opens it (the replay stays inert)', async () => {
    const { invoke } = mock([PAID])
    render(<ActivitySection />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /Paid €352 at booking.com/ }))
    const card = await screen.findByTestId('activity-drawer')
    fireEvent.click(within(card).getByRole('button', { name: 'Open task' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.expand', { showChat: 'c1' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Watch from here' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'activityWatch', value: expect.objectContaining({ chatId: 'c1', runId: 'r1', step: 6 }) }))
    expect(appStore.get().replayRunId).toBeUndefined() // nothing opens here: the replay opens in the chat's own view
  })

  it('the chat’s view takes the note once and opens the replay at the step', async () => {
    const note = { chatId: 'c1', runId: 'r1', step: 6, at: Date.now() }
    const invoke = vi.fn(async (name: string) => (name === 'settings.get' ? note : { ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set((s) => ({ ...s, chatId: 'c1', replayRunId: undefined }))
    const { renderHook } = await import('@testing-library/react')
    const { useWatchFromRequests } = await import('./useWatchFrom')
    renderHook(() => useWatchFromRequests())
    await waitFor(() => expect(appStore.get().replayRunId).toBe('r1'))
    expect(takeReplayStep('r1')).toBe(6)
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'activityWatch', value: null }) // taken once
    // a note for another chat is left alone
    appStore.set((s) => ({ ...s, chatId: 'c9', replayRunId: undefined }))
    renderHook(() => useWatchFromRequests())
    await new Promise((r) => setTimeout(r, 120))
    expect(appStore.get().replayRunId).toBeUndefined()
  })

  it('R101 final (spec 2.21): a replay step row opens the page on its task AND on that step\'s entry (once); a step with no entry of its own opens the next one of the run; a stale request opens nothing', async () => {
    const { invoke, lists } = mock([PAID, BLOCKED, OLD], { focus: { chatId: 'c1', runId: 'r1', step: 6, at: Date.now() } })
    render(<ActivitySection />)
    await flush()
    expect(lists.some((l) => JSON.stringify(l.filters?.chatId) === '["c1"]')).toBe(true) // the task's own list
    const card = await screen.findByTestId('activity-drawer')
    expect(within(card).getByText('Paid €352 at booking.com')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'activityFocus', value: null }) // taken once
    expect(screen.getAllByTestId('activity-row').find((r) => r.hasAttribute('data-selected'))).toHaveTextContent('Paid €352')
  })

  it('a step the ledger kept no entry for opens the first entry of that run after it', async () => {
    mock([PAID, BLOCKED], { focus: { chatId: 'c1', runId: 'r1', step: 5, at: Date.now() } }) // 5: between the click and the send
    render(<ActivitySection />)
    await flush()
    expect(within(await screen.findByTestId('activity-drawer')).getByText('Paid €352 at booking.com')).toBeInTheDocument() // step 6, the first at or after 5
  })

  it('a step with no entry at or after it shows only the task; a request older than two minutes was not meant for this page', async () => {
    mock([PAID, BLOCKED], { focus: { chatId: 'c1', runId: 'r1', step: 99, at: Date.now() } })
    const first = render(<ActivitySection />)
    await flush()
    expect(screen.getAllByTestId('activity-row').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('activity-drawer')).toBeNull()
    first.unmount()
    mock([PAID], { focus: { chatId: 'c1', runId: 'r1', step: 6, at: Date.now() - 10 * 60_000 } })
    render(<ActivitySection />)
    await flush()
    expect(screen.queryByTestId('activity-drawer')).toBeNull()
  })

  it('exports one task (the open entry\'s) or a date range, as JSON or CSV, through the Save dialog', async () => {
    const saved: Array<{ name: string; content: string }> = []
    const { invoke } = mock([PAID], { saved })
    render(<ActivitySection />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    expect(await screen.findByRole('menuitem', { name: 'This task' })).toBeDisabled() // no entry is open yet
    fireEvent.click(screen.getByRole('button', { name: 'Export' })) // close
    fireEvent.click(screen.getByRole('button', { name: /Paid €352 at booking.com/ }))
    await screen.findByTestId('activity-drawer')
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /This task: Lisbon hotel for March/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('activity.export', { runId: 'r1', format: 'json' }))
    await waitFor(() => expect(saved).toEqual([{ name: 'acira-activity.json', content: '{"version":1}' }]))
    // a range, as CSV
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByRole('radio', { name: 'CSV' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'A date range…' }))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } })
    fireEvent.blur(screen.getByLabelText('From')) // read when the field is left
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-21' } })
    fireEvent.blur(screen.getByLabelText('To')) // read when the field is left
    fireEvent.click(screen.getAllByRole('button', { name: 'Export' }).at(-1)!) // the menu's own Export (the head's button is the first)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('activity.export', expect.objectContaining({ format: 'csv', from: new Date('2026-11-01T00:00:00').getTime(), to: new Date('2026-11-21T23:59:59.999').getTime() })))
  })

  it('shows earlier activity a page at a time, newest first, never twice', async () => {
    const first = [PAID, BLOCKED]
    const second = [BLOCKED, OLD] // an overlap is not repeated
    const { lists } = mock([], { pages: [first, second] })
    render(<ActivitySection />)
    await flush()
    expect(screen.getAllByTestId('activity-row')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /Show earlier activity/ }))
    await flush()
    expect(lists.at(-1)).toMatchObject({ cursor: 'c1' })
    expect(screen.getAllByTestId('activity-row')).toHaveLength(3)
  })

  it('draws the title and lede the browser sent, when it sent them', async () => {
    mock([])
    render(<SettingsPageWordsContext.Provider value={{ title: 'Actividad', lede: 'Todo lo que hizo.' }}><ActivitySection /></SettingsPageWordsContext.Provider>)
    await flush()
    expect(screen.getByRole('heading', { level: 1, name: 'Actividad' })).toBeInTheDocument()
    expect(screen.getByText('Todo lo que hizo.')).toBeInTheDocument()
  })
})

describe('Activity model', () => {
  it('says who answered in words, and which rule decided', () => {
    expect(answeredSentence(PAID)).toBe('You, in the side panel, after 0:12')
    expect(answeredSentence({ ...PAID, decidedBy: { user: { surface: 'phone', waitedMs: 65_000 } } })).toBe('You, on your phone, after 1:05')
    expect(answeredSentence({ ...PAID, decidedBy: { user: { surface: 'timeout' } } })).toBe('No answer in time')
    expect(answeredSentence(BLOCKED)).toBeUndefined()
    expect(ruleSentence(BLOCKED)).toEqual({ text: 'Send a message: Block (your rule)', ruleId: 'u1', yours: true })
    expect(decisionSentence(PAID)).toBe('Asked you, you allowed it')
  })
  it('finds the entry a replay row links to: its own step, else the next one of the run, never another run\'s', () => {
    expect(entryForStep([PAID, BLOCKED, OLD], 'r1', 6)).toBe(PAID)
    expect(entryForStep([PAID, BLOCKED, OLD], 'r1', 5)).toBe(PAID)
    expect(entryForStep([BLOCKED, PAID], 'r1', 7)).toBe(BLOCKED)
    expect(entryForStep([PAID, BLOCKED], 'r1', 8)).toBeUndefined()
    expect(entryForStep([PAID, BLOCKED, OLD], 'r3', 0)).toBe(OLD)
    expect(entryForStep([PAID], 'r9', 1)).toBeUndefined()
  })
  it('groups by local day with Today and Yesterday', () => {
    const days = groupByDay([PAID, BLOCKED, OLD], NOW)
    expect(days.map((d) => [d.label, d.items.length])).toEqual([['Today', 2], ['Yesterday', 1]])
    expect(dayLabel(at(0, 1, 1), NOW)).toBe('Today')
  })
})
