// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { PrivacySection, formatBytes, statsLine } from './PrivacySection'
import { REPLAY_NOTE, ReplayView } from './ReplayView'
import { feature } from './index'
import { samplePlan } from './fixture'
import { usePlayback } from './use-playback'

let invoke: ReturnType<typeof vi.fn>
const install = (handler: (name: string, payload?: unknown) => unknown) => {
  invoke = vi.fn(async (name: string, payload?: unknown) => handler(name, payload))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}

/** A controllable requestAnimationFrame: advance(ms) runs the queued callbacks at a fake wall clock. */
function fakeRaf() {
  let wall = 1000, id = 0
  const queue = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.set(++id, cb); return id })
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => { queue.delete(handle) })
  return {
    advance(ms: number) {
      wall += ms
      const callbacks = [...queue.entries()]
      queue.clear()
      for (const [, cb] of callbacks) cb(wall)
    },
  }
}

beforeEach(() => { localStorage.clear(); install(() => samplePlan()) })
afterEach(() => { vi.unstubAllGlobals(); setIpcForTests(undefined) })

describe('usePlayback', () => {
  it('opens paused, advances with the frame clock at the chosen speed, stops at the end and restarts from zero', () => {
    const raf = fakeRaf()
    const { result } = renderHook(() => usePlayback(10_000))
    expect(result.current.speed).toBe(1) // R101 W-REC: 0.25x to 4x, opening at 1x
    act(() => result.current.setSpeed(1))
    expect(result.current.isPlaying).toBe(false)
    act(() => result.current.play())
    act(() => raf.advance(0))            // first frame adopts the anchor
    act(() => raf.advance(1000))
    expect(result.current.time).toBeCloseTo(1000, 0)
    act(() => result.current.setSpeed(4))
    act(() => raf.advance(0))
    act(() => raf.advance(1000))
    expect(result.current.time).toBeCloseTo(5000, 0)
    act(() => result.current.seek(8000))
    expect(result.current.isPlaying).toBe(true)          // a seek never changes the play state
    act(() => raf.advance(0)); act(() => raf.advance(1000))
    expect(result.current.time).toBe(10_000)
    expect(result.current.isPlaying).toBe(false)
    act(() => result.current.play())
    expect(result.current.time).toBe(0)
    act(() => result.current.pause())
    expect(result.current.isPlaying).toBe(false)
  })
  it('R101 W-REC: the playhead really follows every offered speed (a second of wall time moves it by that many display seconds)', () => {
    const raf = fakeRaf()
    for (const speed of [0.25, 0.5, 0.75, 1, 1.5, 2, 4]) {
      const { result, unmount } = renderHook(() => usePlayback(60_000))
      act(() => result.current.setSpeed(speed))
      act(() => result.current.play())
      act(() => raf.advance(0))
      act(() => raf.advance(1000))
      act(() => raf.advance(1000))
      expect(result.current.time, `${speed}x`).toBeCloseTo(2000 * speed, 0)
      unmount()
    }
  })
  it('R101 W-REC: a speed change while playing keeps the playhead where it is and carries on at the new speed; a pause holds it', () => {
    const raf = fakeRaf()
    const { result } = renderHook(() => usePlayback(60_000))
    act(() => result.current.play())
    act(() => raf.advance(0)); act(() => raf.advance(1000))
    expect(result.current.time).toBeCloseTo(1000, 0)
    act(() => result.current.setSpeed(0.25))
    act(() => raf.advance(0)); act(() => raf.advance(1000))
    expect(result.current.time).toBeCloseTo(1250, 0)
    act(() => result.current.pause())
    act(() => raf.advance(5000))
    expect(result.current.time).toBeCloseTo(1250, 0)
  })
  it('R101 W-REC: the speed is remembered per browser profile', () => {
    fakeRaf()
    const first = renderHook(() => usePlayback(10_000, 'profile-a'))
    expect(first.result.current.speed).toBe(1)
    act(() => first.result.current.setSpeed(0.5))
    first.unmount()
    expect(renderHook(() => usePlayback(10_000, 'profile-a')).result.current.speed).toBe(0.5) // the same profile opens at what it chose
    expect(renderHook(() => usePlayback(10_000, 'profile-b')).result.current.speed).toBe(1) // another profile has its own
    localStorage.setItem('acira.replaySpeed.profile-c', '3') // a stored value that is not an offered speed reads as 1x
    expect(renderHook(() => usePlayback(10_000, 'profile-c')).result.current.speed).toBe(1)
  })
  it('ignores speeds that are not offered and clamps seeks', () => {
    fakeRaf()
    const { result } = renderHook(() => usePlayback(5000))
    act(() => result.current.setSpeed(3))
    expect(result.current.speed).toBe(1)
    act(() => result.current.setSpeed(0.5))
    expect(result.current.speed).toBe(0.5)
    act(() => result.current.setSpeed(0.3))
    expect(result.current.speed).toBe(0.5)
    act(() => { result.current.seek(99_999) })
    expect(result.current.time).toBe(5000)
    act(() => { result.current.seek(-4) })
    expect(result.current.time).toBe(0)
  })
})

describe('ReplayView', () => {
  it('loads replay.get for the run, shows the honest note and opens paused on the first frame', async () => {
    render(<ReplayView runId="run1" />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading the replay')
    await screen.findByRole('img', { name: /Snapshot of the page/ })
    expect(invoke).toHaveBeenCalledWith('replay.get', { runId: 'run1' })
    expect(screen.getByText(REPLAY_NOTE)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Snapshot/ })).toHaveAttribute('src', 'acira-agent://frames/run1/1.jpg')
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
  })

  it('POLISH: the "Recorded ..." time has no leading zero (3:15 PM, never 03:15 PM), like every other clock in the panel', async () => {
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot of the page/ })
    const meta = document.querySelector('.rp-meta')!.textContent ?? ''
    expect(meta).toMatch(/Recorded .*\b\d{1,2}:\d{2}/)
    expect(meta).not.toMatch(/\b0\d:\d{2}/)
  })

  it('never offers to run anything again: only reading and seeking', async () => {
    render(<ReplayView runId="run1" onClose={() => undefined} />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '')
    expect(names.some((n) => /run again|re-?run|retry|resume|replay the action|apply/i.test(n))).toBe(false)
    expect(invoke.mock.calls.map((c) => c[0]).filter((n) => n !== 'shell.expand')).toEqual(['replay.get'])
  })

  it('shows an error with Try again, then recovers', async () => {
    let calls = 0
    install((name) => { if (name === 'replay.get' && ++calls === 1) throw new Error('boom'); return samplePlan() })
    render(<ReplayView runId="run1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('img', { name: /Snapshot/ })
  })

  it('clicking a step seeks to its frame and marks it current; scrubber markers are coloured and seekable', async () => {
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const steps = screen.getByRole('list', { name: 'Steps' })
    fireEvent.click(within(steps).getByRole('button', { name: /Clicked Place order/ }))
    expect(screen.getByRole('img', { name: /Snapshot/ })).toHaveAttribute('src', 'acira-agent://frames/run1/2.jpg')
    expect(within(steps).getByRole('button', { name: /Clicked Place order/ })).toHaveAttribute('aria-current', 'step')
    // REP-4/5: the counter counts the rows the person sees (steps and the markers between them), one fixed caption
    const rowsSeen = document.querySelectorAll('.rp-steps > li').length
    const at = [...document.querySelectorAll('.rp-steps > li')].findIndex((li) => li.querySelector('[aria-current="step"]')) + 1
    expect(screen.getByText(`Step ${at} of ${rowsSeen}`)).toBeInTheDocument()
    expect(screen.getByText('Clicked Place order', { selector: '.rp-row-text' })).toBeInTheDocument()
    const marks = document.querySelectorAll('.rp-mark')
    expect([...marks].map((m) => m.getAttribute('data-tone'))).toEqual(['green', 'coral'])
    fireEvent.click(screen.getByRole('button', { name: 'Jump to: Blocked' }))
    expect(screen.getByRole('img', { name: /Snapshot/ })).toHaveAttribute('src', 'acira-agent://frames/run1/3.jpg')
  })

  it('R101 final (spec 2.21): a step row links to its entry in Activity: the task and the step travel in the one shared setting, and the replay itself runs nothing', async () => {
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const steps = screen.getByRole('list', { name: 'Steps' })
    const link = within(within(steps).getByRole('button', { name: /Clicked Place order/ }).closest('li') as HTMLElement).getByRole('button', { name: /See in Activity/ })
    fireEvent.click(link)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'activityFocus', value: expect.objectContaining({ chatId: 'c1', runId: 'run1', step: 4 }) }))
    expect(appStore.get().settingsSection).toBe('activity')
    // a marker (the approval) links to its own event; a folded safety-check row has none
    const marker = within(steps).getAllByTestId('replay-see-in-activity').map((b) => b.closest('li')?.textContent ?? '')
    expect(marker.length).toBeGreaterThanOrEqual(3)
    expect(invoke.mock.calls.map((c) => c[0]).filter((n) => !['shell.expand', 'replay.get', 'settings.set'].includes(n as string))).toEqual([])
  })

  it('draws the target box on a pre-action frame, scaled to the image, and not before the image has loaded', async () => {
    render(<ReplayView runId="run1" />)
    const steps = await screen.findByRole('list', { name: 'Steps' })
    fireEvent.click(within(steps).getByRole('button', { name: /Clicked Place order/ }))
    expect(screen.queryByTestId('replay-box')).toBeNull()
    const img = screen.getByRole('img', { name: /Snapshot/ }) as HTMLImageElement
    Object.defineProperty(img, 'naturalWidth', { value: 1000, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 500, configurable: true })
    fireEvent.load(img)
    const box = screen.getByTestId('replay-box')
    expect(box.style.left).toBe('10%')
    expect(box.style.top).toBe('10%')
    expect(box.style.width).toBe('20%')
    expect(box.style.height).toBe('8%')
    // REP-4: no flipping "Before the action / After the action / Final page" label above the frame: one caption line says where we are
    expect(screen.queryByText('Before the action')).toBeNull()
  })

  it('shows who acted on every step and on the frame, and flags an unconfirmed outcome', async () => {
    render(<ReplayView runId="run1" />)
    const steps = await screen.findByRole('list', { name: 'Steps' })
    expect(within(steps).getAllByTitle('Personal').length).toBeGreaterThanOrEqual(3)
    fireEvent.click(within(steps).getByRole('button', { name: /Read the receipt/ }))
    expect(screen.getByText('Outcome not confirmed')).toBeInTheDocument()
  })

  it('switches tabs and follows the agent again', async () => {
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const tabs = screen.getByRole('tablist', { name: 'Tabs in this run' })
    fireEvent.click(within(tabs).getByRole('tab', { name: /Tab 2/ }))
    expect(screen.getByRole('img', { name: /Snapshot/ })).toHaveAttribute('src', 'acira-agent://frames/run1/4.jpg')
    fireEvent.click(screen.getByRole('button', { name: 'Follow the agent' }))
    expect(screen.getByRole('img', { name: /Snapshot/ })).toHaveAttribute('src', 'acira-agent://frames/run1/1.jpg')
  })

  it('plays on the frame clock, with the speed as ONE drop-down (0.25x to 4x, opening at 1x)', async () => {
    const raf = fakeRaf()
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    // R101 W-REC (founder W4): one compact drop-down in the transport row showing the speed ("1×"), not three buttons side by side
    const button = screen.getByRole('button', { name: 'Playback speed: 1×' })
    expect(button).toHaveTextContent('1×')
    expect(screen.queryByRole('radiogroup', { name: 'Playback speed' })).toBeNull()
    fireEvent.click(button)
    const menu = await screen.findByRole('menu', { name: 'Playback speed' })
    expect(within(menu).getAllByRole('menuitemradio').map((b) => b.textContent)).toEqual(['0.25×', '0.5×', '0.75×', '1×', '1.5×', '2×', '4×'])
    expect(within(menu).getByRole('menuitemradio', { name: '1×' })).toHaveAttribute('aria-checked', 'true')
    // the keys are shown in the menu
    expect(within(menu).getByRole('menuitem', { name: /Slower/ })).toHaveTextContent('<')
    expect(within(menu).getByRole('menuitem', { name: /Faster/ })).toHaveTextContent('>')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '4×' }))
    expect(screen.getByRole('button', { name: 'Playback speed: 4×' })).toHaveTextContent('4×')
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    act(() => raf.advance(0)); act(() => raf.advance(1500))
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.getByText(/Step [0-9]+ of [0-9]+/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
  })

  it('recording is ON but the run has no snapshots: says so and points at the privacy settings', async () => {
    appStore.set((st) => ({ ...st, settings: { ...st.settings, recordingEnabled: true } }))
    install(() => ({ ...samplePlan(), frames: [], tabs: [] }))
    render(<ReplayView runId="run1" />)
    expect(await screen.findByText('No snapshots were saved for this run')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Privacy & recording settings' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Steps' })).toBeInTheDocument()
  })

  it('recording is OFF (or never decided): an empty replay says the run was not recorded, with a direct button to Settings > Privacy & recording', async () => {
    for (const recordingEnabled of [undefined, false]) {
      appStore.set((st) => ({ ...st, settings: { ...st.settings, recordingEnabled }, view: 'chat', settingsSection: undefined }))
      install(() => ({ ...samplePlan(), frames: [], tabs: [] }))
      const { unmount } = render(<ReplayView runId="run1" />)
      // G-9: the one empty-state pattern (icon, title, one line, one quiet button)
      expect((await screen.findByTestId('replay-not-recorded')).textContent).toBe('No recording for this task')
      expect(screen.getByText('Turn on Keep a record to watch future tasks.')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Open Privacy & recording' }))
      // 98 D13: Settings is the browser's Settings › Acira page; "privacy" is its Privacy page. No sheet opens over the chat.
      expect(appStore.get()).toMatchObject({ view: 'chat', settingsSection: 'privacy' })
      expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'privacy' })
      unmount()
    }
  })

  it('renders page-derived text as text, never as markup', async () => {
    const plan = samplePlan()
    plan.steps[0]!.summary = '<img src=x onerror=alert(1)> Opened'
    install(() => plan)
    render(<ReplayView runId="run1" />)
    await screen.findByRole('list', { name: 'Steps' })
    expect(document.querySelector('img[src="x"]')).toBeNull()
    expect(screen.getAllByText(/<img src=x onerror=alert\(1\)> Opened/).length).toBeGreaterThan(0)
  })

  it('registers itself as the ReplayView and the privacy settings section', () => {
    expect(feature.ReplayView).toBe(ReplayView)
    const section = Array.isArray(feature.settings) ? feature.settings[0]! : feature.settings!
    expect(section.id).toBe('privacy')
    expect(section.Component).toBe(PrivacySection)
  })
})

describe('PrivacySection', () => {
  const stats = { frames: 12, bytes: 3_500_000, runs: 3 }
  it('formats what is saved in plain words', () => {
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(3_500_000)).toBe('3.3 MB')
    expect(statsLine(null)).toMatch(/Checking/)
    expect(statsLine({ frames: 0, bytes: 0, runs: 0 })).toBe('No snapshots are saved on this computer.')
    expect(statsLine({ frames: 1, bytes: 1024, runs: 1 })).toBe('1 snapshot from 1 run, 1 KB on this computer.')
    expect(statsLine(stats)).toBe('12 snapshots from 3 runs, 3.3 MB on this computer.')
  })

  it('loads the toggle and retention, saves changes, and says snapshots stay on this computer', async () => {
    install((name) => (name === 'settings.get' ? { recordingEnabled: false, recordingRetentionDays: 30 } : name === 'recordings.usage' ? stats : { ok: true }))
    render(<PrivacySection />)
    const toggle = await screen.findByRole('checkbox', { name: /Record runs so I can replay/ })
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(screen.getByLabelText('Keep snapshots for')).toHaveValue('30')
    expect(screen.getByText(/Screenshots stay on this computer/)).toBeInTheDocument()
    expect(screen.getByText(/blurred before a snapshot is saved/)).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'recordingEnabled', value: true })
    fireEvent.change(screen.getByLabelText('Keep snapshots for'), { target: { value: '7' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'recordingRetentionDays', value: 7 })
    expect(await screen.findByText('12 snapshots from 3 runs, 3.3 MB on this computer.')).toBeInTheDocument()
  })

  it('HI-3: the activity retention is its own picker, loaded and saved, and says it is never shorter than the snapshots', async () => {
    install((name) => (name === 'settings.get' ? { recordingRetentionDays: 90, eventRetentionDays: 30 } : name === 'recordings.usage' ? stats : { ok: true }))
    render(<PrivacySection />)
    const picker = await screen.findByLabelText(/Keep what Acira did/)
    await waitFor(() => expect(picker).toHaveValue('30'))
    expect(screen.getByTestId('event-retention-note')).toHaveTextContent('Kept at least as long as snapshots (90 days)')
    fireEvent.change(picker, { target: { value: '365' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'eventRetentionDays', value: 365 })
    fireEvent.change(picker, { target: { value: '0' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'eventRetentionDays', value: 0 })
    expect(screen.getByTestId('event-retention-note')).toHaveTextContent('The conversation itself stays until you delete the chat')
  })

  it('rolls a setting back and says so when it cannot be saved', async () => {
    install((name) => { if (name === 'settings.set') throw new Error('no'); return name === 'recordings.usage' ? stats : {} })
    render(<PrivacySection />)
    const toggle = await screen.findByRole('checkbox', { name: /Record runs so I can replay/ })
    expect(toggle).not.toBeChecked() // recording is opt-in: off until the person turns it on
    fireEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved')
    expect(toggle).not.toBeChecked()
  })

  it('deletes recordings only after an explicit confirmation, then shows the empty state', async () => {
    let current = stats
    install((name) => { if (name === 'recordings.deleteAll') { current = { frames: 0, bytes: 0, runs: 0 }; return { ok: true, runs: 3, usage: current } } return name === 'recordings.usage' ? current : {} })
    render(<PrivacySection />)
    const button = await screen.findByRole('button', { name: 'Delete all recordings' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    expect(invoke.mock.calls.some((c) => c[0] === 'recordings.deleteAll')).toBe(false)
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(invoke.mock.calls.some((c) => c[0] === 'recordings.deleteAll')).toBe(false)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete all recordings' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('No snapshots are saved on this computer.')).toBeInTheDocument()
    expect(invoke.mock.calls.filter((c) => c[0] === 'recordings.deleteAll')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Delete all recordings' })).toBeDisabled()
  })
})
