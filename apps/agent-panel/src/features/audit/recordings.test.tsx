// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-REC (founder W5): Settings > Audit log > Recordings: every recorded run of every chat, newest first, in the page family of the Audit log. A first picture only for an ordinary
// recording (a protected snapshot is a lock and its bytes are never asked for), Watch / Open chat / Delete per row, several selected rows, "Delete all recordings…", and every delete asks first.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SettingsPageWordsContext } from '../../settings/pageWords'
import { AuditSection } from './AuditSection'
import { RECORDINGS_ANCHOR } from './RecordingsView'
import { sizeWord, type RecordingRow } from './model'

const NOW = new Date()
const at = (daysAgo: number, h: number, m: number) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, h, m, 0).getTime()
const MB = 1024 * 1024
const rec = (runId: string, over: Partial<RecordingRow> = {}): RecordingRow => ({
  runId, chatId: `c-${runId}`, chatTitle: `Chat ${runId}`, startedAt: at(0, 14, 21), endedAt: at(0, 14, 27), durationMs: 372_000, steps: 41, sites: ['booking.com', 'example.org'], frames: 120, bytes: 14 * MB,
  thumb: { seq: 2 }, locked: false, protectedFrames: 0, live: false, ...over,
})
const R1 = rec('r1', { chatTitle: 'Lisbon hotel for March' })
const R2 = rec('r2', { chatTitle: 'My bank statement', startedAt: at(1, 9, 2), thumb: undefined, locked: true, protectedFrames: 3, bytes: 3 * MB, sites: ['bank.example'] })
const R3 = rec('r3', { chatTitle: 'Still working', startedAt: at(1, 8, 0), live: true, thumb: undefined, bytes: MB })
const R4 = rec('r4', { chatTitle: 'No first picture', startedAt: at(2, 8, 0), thumb: undefined, bytes: 2 * MB })

function mock(opts: { recordings?: RecordingRow[]; usage?: object; fail?: boolean } = {}) {
  let recordings = opts.recordings ?? [R1, R2, R3, R4]
  const calls: Array<{ name: string; payload: any }> = []
  const usage = () => ({ ok: true, runs: recordings.length, frames: recordings.length * 10, bytes: recordings.reduce((n, r) => n + r.bytes, 0), retentionDays: 14, ...(opts.usage ?? {}) })
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'recordings.list') {
      const q = String(payload?.query ?? '').toLowerCase()
      const hits = recordings.filter((r) => !q || r.chatTitle.toLowerCase().includes(q))
      return { ok: true, recordings: hits, total: hits.length, facets: { sites: [{ host: 'booking.com', count: 3 }], chats: recordings.map((r) => ({ chatId: r.chatId, title: r.chatTitle, count: 1 })) } }
    }
    if (name === 'recordings.usage') return usage()
    if (name === 'recordings.delete') {
      if (opts.fail) throw new Error('no')
      const gone = recordings.filter((r) => payload.runIds.includes(r.runId) && !r.live)
      recordings = recordings.filter((r) => !gone.includes(r))
      return { ok: true, runs: gone.length, frames: gone.length * 10, bytes: gone.reduce((n, r) => n + r.bytes, 0), skipped: payload.runIds.filter((id: string) => recordings.some((r) => r.runId === id)).map((runId: string) => ({ runId, reason: 'busy' })), usage: usage() }
    }
    if (name === 'recordings.deleteAll') {
      const gone = recordings.filter((r) => !r.live)
      recordings = recordings.filter((r) => r.live)
      return { ok: true, runs: gone.length, frames: gone.length * 10, bytes: gone.reduce((n, r) => n + r.bytes, 0), skipped: recordings.map((r) => ({ runId: r.runId, reason: 'busy' })), usage: usage() }
    }
    if (name === 'audit.sessions') return { ok: true, sessions: [], total: 0, facets: { sites: [], chats: [] } }
    if (name === 'settings.get') return undefined
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return { invoke, calls, of: (n: string) => calls.filter((c) => c.name === n) }
}

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)) }) }
const openRecordings = async () => {
  render(<SettingsPageWordsContext.Provider value={{ title: 'Step history', lede: 'Every step Acira’s agent took.' }}><AuditSection /></SettingsPageWordsContext.Provider>)
  await flush()
  fireEvent.click(screen.getByRole('radio', { name: 'Recordings' }))
  await flush()
}
beforeEach(() => { appStore.set((s) => ({ ...s, chatId: '', replayRunId: undefined, settings: { ...s.settings, recordingEnabled: true } })) })
afterEach(() => { setIpcForTests(undefined) })

describe('Audit log > Recordings', () => {
  it('is a tab of the Audit log page: the one segmented control, then every recorded run of every chat, newest first, in day sections', async () => {
    const m = mock()
    await openRecordings()
    expect(screen.getByRole('heading', { level: 1, name: 'Step history' })).toBeInTheDocument()
    const tabs = screen.getByRole('radiogroup', { name: 'Step history views' })
    expect(within(tabs).getAllByRole('radio').map((b) => b.textContent)).toEqual(['Sessions', 'Recordings'])
    expect(within(tabs).getByRole('radio', { name: 'Recordings' })).toHaveAttribute('aria-checked', 'true')
    expect(m.of('recordings.list').at(-1)!.payload).toMatchObject({ filters: {}, limit: 50 })
    expect(within(screen.getByRole('region', { name: 'Today' })).getAllByTestId('recording')).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'Yesterday' })).toBeInTheDocument()
    const first = screen.getAllByTestId('recording')[0]!
    expect(within(first).getByText('Lisbon hotel for March')).toBeInTheDocument()
    // sites, duration, steps, size on disk
    expect(first).toHaveTextContent('booking.com, example.org · 6 min 12 sec · 41 steps · ' + sizeWord(14 * MB))
    expect(first.querySelector('time')).toBeInTheDocument()
    // back to the sessions
    fireEvent.click(within(tabs).getByRole('radio', { name: 'Sessions' }))
    await flush()
    expect(screen.getByTestId('audit-empty')).toBeInTheDocument()
  })

  it('shows the first picture of an ordinary recording, a lock for a protected one (its bytes are never asked for), and no picture when there is none', async () => {
    mock()
    await openRecordings()
    const rows = screen.getAllByTestId('recording')
    expect(rows[0]!.querySelector('img')).toHaveAttribute('src', 'acira-agent://frames/r1/2.jpg')
    const locked = rows.find((r) => r.getAttribute('data-run') === 'r2')!
    expect(locked.querySelector('img')).toBeNull()
    // R101 W-REC (founder Y): the Sensitive tile: the thumbnail's own box, the lock over the word, the sentence as tooltip and accessible name
    const tile = within(locked).getByTestId('sensitive-tile')
    expect(tile).toHaveClass('ap-sens--thumb')
    expect(tile).toHaveTextContent('Sensitive')
    expect(tile).toHaveAttribute('title', 'Sensitive page. Unlock to watch.')
    expect(tile).toHaveAttribute('aria-label', 'Sensitive page. Unlock to watch.')
    const none = rows.find((r) => r.getAttribute('data-run') === 'r4')!
    expect(none.querySelector('img')).toBeNull()
    expect(none.querySelector('.ap-rec__thumb')).toHaveAttribute('data-kind', 'none')
    // no row, anywhere, points at a frame of the protected recording
    expect(document.querySelector('img[src*="r2"]')).toBeNull()
  })

  it('says how much room the recordings take and when they delete themselves, with the link to that setting', async () => {
    const m = mock()
    await openRecordings()
    const summary = screen.getByTestId('recordings-summary')
    expect(summary).toHaveTextContent('4 recordings · ' + sizeWord(20 * MB) + ' on this computer')
    expect(screen.getByTestId('recordings-retention')).toHaveTextContent('Recordings are deleted after 14 days · Change')
    fireEvent.click(within(screen.getByTestId('recordings-retention')).getByRole('button', { name: 'Change' }))
    expect(m.invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'privacy' })
    expect(appStore.get().settingsSection).toBe('privacy')
  })

  it('Watch opens that chat’s replay (inert: it only remembers the run and shows the chat); Open chat goes to the conversation', async () => {
    const m = mock()
    await openRecordings()
    const first = screen.getAllByTestId('recording')[0]!
    fireEvent.click(within(first).getByRole('button', { name: 'Watch the recording of Lisbon hotel for March' }))
    await flush()
    expect(m.of('settings.set').at(-1)!.payload).toMatchObject({ key: 'activityWatch', value: { chatId: 'c-r1', runId: 'r1', step: 0 } })
    expect(m.invoke).toHaveBeenCalledWith('shell.expand', { showChat: 'c-r1' })
    fireEvent.click(within(first).getByRole('button', { name: 'Open the chat: Lisbon hotel for March' }))
    expect(m.of('shell.expand').filter((c) => c.payload.showChat === 'c-r1')).toHaveLength(2)
    // nothing but reading and opening: no run is dispatched, nothing is deleted
    expect(m.calls.map((c) => c.name).filter((n) => !['recordings.list', 'recordings.usage', 'audit.sessions', 'settings.get', 'settings.set', 'shell.expand'].includes(n))).toEqual([])
  })

  it('Delete recording… asks first (what goes, what stays, that it cannot be undone), then deletes that run only', async () => {
    const m = mock()
    await openRecordings()
    const first = screen.getAllByTestId('recording')[0]!
    fireEvent.click(within(first).getByRole('button', { name: 'Delete the recording of Lisbon hotel for March…' }))
    const ask = screen.getByRole('alertdialog')
    expect(ask).toHaveTextContent('Delete this recording? Its pictures are removed from this computer. The task’s steps stay in Step history, and the chat stays until you delete it. This can’t be undone.')
    expect(m.of('recordings.delete')).toHaveLength(0)
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(m.of('recordings.delete')).toHaveLength(0)
    fireEvent.click(within(screen.getAllByTestId('recording')[0]!).getByRole('button', { name: 'Delete the recording of Lisbon hotel for March…' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete recording' }))
    await flush()
    expect(m.of('recordings.delete')).toHaveLength(1)
    expect(m.of('recordings.delete')[0]!.payload).toEqual({ runIds: ['r1'] })
    expect(screen.queryByText('Lisbon hotel for March')).toBeNull()
    expect(screen.getByTestId('recordings-summary')).toHaveTextContent('3 recordings')
    expect(appStore.get().toast?.text ?? '').toContain('Recording deleted')
  })

  it('selecting several rows offers Delete selected…, and it asks once for all of them', async () => {
    const m = mock()
    await openRecordings()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select the recording of Lisbon hotel for March' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select the recording of My bank statement' }))
    expect(screen.getByTestId('recordings-selection')).toHaveTextContent('2 selected')
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected…' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete 2 recordings?')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete 2 recordings' }))
    await flush()
    expect(m.of('recordings.delete')[0]!.payload.runIds.sort()).toEqual(['r1', 'r2'])
    expect(screen.queryByTestId('recordings-selection')).toBeNull()
    expect(screen.queryByText('My bank statement')).toBeNull()
  })

  it('a run that is still going says so and cannot be deleted', async () => {
    mock()
    await openRecordings()
    const live = screen.getAllByTestId('recording').find((r) => r.getAttribute('data-run') === 'r3')!
    expect(live).toHaveTextContent('Recording now')
    expect(within(live).getByRole('button', { name: 'Delete the recording of Still working…' })).toBeDisabled()
  })

  it('Delete all recordings… asks with a clear sentence, and a run still going is kept and said so', async () => {
    const m = mock()
    await openRecordings()
    fireEvent.click(screen.getByRole('button', { name: 'Delete all recordings…' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete all recordings? Every picture of every chat is removed from this computer.')
    expect(m.of('recordings.deleteAll')).toHaveLength(0)
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete all recordings' }))
    await flush()
    expect(m.of('recordings.deleteAll')).toHaveLength(1)
    expect(appStore.get().toast?.text ?? '').toContain('3 recordings deleted')
    expect(appStore.get().toast?.text ?? '').toContain('1 recording is still being made and was kept')
    expect(screen.getAllByTestId('recording')).toHaveLength(1)
  })

  it('a delete that fails says so and keeps the question open', async () => {
    mock({ fail: true })
    await openRecordings()
    fireEvent.click(within(screen.getAllByTestId('recording')[0]!).getByRole('button', { name: 'Delete the recording of Lisbon hotel for March…' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete recording' }))
    await flush()
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The recordings couldn’t be deleted. Try again.')
    expect(screen.getAllByTestId('recording')).toHaveLength(4)
  })

  it('searches and filters by Site and Chat only (the step-level chips have nothing to say about a recording)', async () => {
    const m = mock()
    await openRecordings()
    for (const chip of ['Site: All sites', 'Chat: All chats']) expect(screen.getByRole('button', { name: chip })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Action: All actions' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decision: All decisions' })).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search recordings' }), { target: { value: 'bank' } })
    await flush()
    expect(m.of('recordings.list').at(-1)!.payload).toMatchObject({ query: 'bank' })
    expect(screen.getAllByTestId('recording')).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search recordings' }), { target: { value: 'zzz' } })
    await flush()
    expect(screen.getByTestId('recordings-nomatch')).toHaveTextContent('Nothing matches “zzz”')
  })

  it('has an empty state that says whether recording is on, with the way to turn it on', async () => {
    mock({ recordings: [] })
    await openRecordings()
    expect(screen.getByTestId('recordings-empty')).toHaveTextContent('No recordings yet')
    expect(screen.getByTestId('recordings-empty')).toHaveTextContent('Tasks you run from now on are recorded here')
    expect(screen.queryByTestId('recordings-summary')).toBeNull()
    appStore.set((s) => ({ ...s, settings: { ...s.settings, recordingEnabled: false } }))
    await flush()
    expect(screen.getByTestId('recordings-empty')).toHaveTextContent('Recording is off')
    expect(screen.getByRole('button', { name: 'Recording settings' })).toBeInTheDocument()
  })

  it('a Settings search result for Recordings opens this view', async () => {
    mock()
    render(<SettingsPageWordsContext.Provider value={{ title: 'Step history', lede: '', anchor: RECORDINGS_ANCHOR }}><AuditSection /></SettingsPageWordsContext.Provider>)
    await flush()
    expect(screen.getByTestId('recordings-page')).toBeInTheDocument()
    expect(document.getElementById(RECORDINGS_ANCHOR)).toBe(screen.getByTestId('recordings-page'))
  })
})

describe('Audit log > Recordings by role and keyboard', () => {
  it('the Sessions / Recordings switch is a radio group of real buttons (arrow keys move and choose) and Watch is a named button', async () => {
    mock()
    render(<SettingsPageWordsContext.Provider value={{ title: 'Step history', lede: 'Every step Acira’s agent took.' }}><AuditSection /></SettingsPageWordsContext.Provider>)
    await flush()
    const group = screen.getByRole('radiogroup', { name: /./ })
    const sessions = within(group).getByRole('radio', { name: 'Sessions' })
    expect(sessions.tagName).toBe('BUTTON')
    expect(sessions).toHaveAttribute('aria-checked', 'true')
    sessions.focus()
    fireEvent.keyDown(sessions, { key: 'ArrowRight' })
    await flush()
    expect(screen.getByRole('radio', { name: 'Recordings' })).toHaveAttribute('aria-checked', 'true')
    const watch = screen.getAllByRole('button', { name: /^Watch the recording of / })[0]!
    expect(watch.tagName).toBe('BUTTON')
    expect(watch).not.toHaveAttribute('tabindex', '-1')
  })
})
