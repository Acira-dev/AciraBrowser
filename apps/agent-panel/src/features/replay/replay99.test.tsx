// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 REP-1..7 (B3): the replay reads at any width, offers nothing to play when nothing was recorded, says "you said no" on a denied
// step, folds repeated safety checks, opens a frame full size, and tells the person it is a recording while it asks the shell for the full pane.
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { samplePlan } from './fixture'
import type { ReplayPlan } from './plan'
import { ReplayView, stepWords } from './ReplayView'
import { forgetRecorded, useRecorded } from './useRecorded'

let invoke: ReturnType<typeof vi.fn>
const install = (plan: () => ReplayPlan) => {
  invoke = vi.fn(async (name: string) => (name === 'replay.get' ? plan() : undefined))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
const profile = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
beforeEach(() => { localStorage.clear(); install(() => samplePlan()) })
afterEach(() => { vi.unstubAllGlobals(); setIpcForTests(undefined) })

describe('REP-2: nothing recorded', () => {
  const empty = (): ReplayPlan => ({ ...samplePlan(), frames: [], steps: [], markers: [] })
  it('says so in one line, with no player, no scrubber and no speed', async () => {
    install(empty)
    render(<ReplayView runId="run1" />)
    expect(await screen.findByTestId('replay-nothing')).toHaveTextContent('Nothing was recorded because the task ended before it opened a page.')
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull()
    expect(screen.queryByLabelText('Playback position')).toBeNull()
    expect(document.body).not.toHaveTextContent(/Windows Hello/)
  })
  it('useRecorded: true when a snapshot exists, false when none, undefined until known; a run with no step is never asked', async () => {
    install(empty)
    const none = renderHook(() => useRecorded('r-none'))
    expect(none.result.current).toBeUndefined()
    await waitFor(() => expect(none.result.current).toBe(false))
    forgetRecorded('r-some')
    install(() => samplePlan())
    const some = renderHook(() => useRecorded('r-some'))
    await waitFor(() => expect(some.result.current).toBe(true))
    const skipped = renderHook(() => useRecorded('r-skip', false))
    expect(skipped.result.current).toBe(false)
  })
})

describe('REP-3: a step that did not go through never reads as done', () => {
  const step = (over: object) => ({ eventSeq: 1, tMs: 0, tool: 'click', kind: 'click', profile, summary: 'Clicked button “Place order”', delivery: 'not_sent', workerId: 'w1', ...over }) as never
  it('"Did not click ... (you said no)" after a denial, "(blocked)" after a block, and the sandbox click is a trial', () => {
    expect(stepWords(step({}), true)).toBe('Did not click button “Place order” (you said no)')
    expect(stepWords(step({ verdict: 'block' }), false)).toBe('Did not click button “Place order” (blocked)')
    expect(stepWords(step({ delivery: 'done' }), true, true)).toBe('Tried “Place order” in a sandbox (you said no, nothing was sent)')
    expect(stepWords(step({ delivery: 'done' }), false)).toBe('Clicked button “Place order”')
  })
  it('consecutive safety checks are one row that opens; a denied approval is a cross, not a tick', async () => {
    install(() => ({
      ...samplePlan(),
      markers: [
        { id: 'q1', tMs: 100, kind: 'quarantine', severity: 'info', tpl: 'q', eventSeq: 11 },
        { id: 'q2', tMs: 200, kind: 'quarantine', severity: 'info', tpl: 'q', eventSeq: 12 },
        { id: 'q3', tMs: 300, kind: 'quarantine', severity: 'info', tpl: 'q', eventSeq: 13 },
        { id: 'a1', tMs: 4000, kind: 'approval', severity: 'block', tpl: 'a', values: { choice: 'deny', label: 'Place order' }, eventSeq: 5 },
      ],
    }))
    render(<ReplayView runId="run1" />)
    const steps = await screen.findByRole('list', { name: 'Steps' })
    const group = within(steps).getByRole('button', { name: /Safety checks in the background: 3/ })
    expect(group).toHaveAttribute('aria-expanded', 'false')
    expect(within(steps).queryAllByText(/^Safety check$/)).toHaveLength(0)
    fireEvent.click(group)
    expect(group).toHaveAttribute('aria-expanded', 'true')
    expect(within(steps).getAllByText(/Safety check/).length).toBeGreaterThan(1)
    const denied = within(steps).getByRole('button', { name: /Not approved/ })
    expect(denied.querySelector('svg')).not.toBeNull()
  })
})

describe('REP-1/4/5/6', () => {
  it('shows a visible "Replay · recorded … · nothing is running" line and ONE transport row: a round Play, the scrubber, the time, the speed, full size', async () => {
    render(<ReplayView runId="run1" />)
    expect(await screen.findByTestId('replay-banner')).toHaveTextContent(/^Replay · recorded .* · nothing is running$/)
    expect(screen.getByRole('button', { name: 'Play' })).toHaveClass('rp-play')
    const transport = document.querySelector('.rp-transport') as HTMLElement
    expect(transport.children.length).toBe(5)
    expect(within(transport).getByRole('button', { name: 'Playback speed: 1×' })).toHaveTextContent('1×') // R101 W-REC: ONE drop-down, opening at 1x
    expect(within(transport).getByText('0:00')).toBeInTheDocument()
    expect(within(transport).getByRole('button', { name: 'Full size' })).toBeInTheDocument()
  })
  it('J1/J2: ONE fixed grid (the picture box, the transport, "What happened"); the list head counts the rows and the box keeps one size whatever the recorded page', async () => {
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const player = document.querySelector('.rp-player') as HTMLElement
    // the tabs row (two tabs in this run) is optional; the grid is always these rows (REPLAY1: the caption sits under the picture)
    expect([...player.children].map((c) => c.className.split(' ')[0]).filter((c) => c !== 'rp-tabs')).toEqual(['rp-viewport', 'rp-now', 'rp-transport', 'rp-side'])
    expect(screen.getByText('What happened')).toBeInTheDocument()
    expect(document.querySelector('.rp-count')).toHaveTextContent(/^\d+ steps$/)
    fireEvent.click(within(screen.getByRole('list', { name: 'Steps' })).getByRole('button', { name: /Clicked Place order/ }))
    expect(document.querySelector('.rp-count')).toHaveTextContent(/^Step \d+ of \d+$/)
    // a tall recorded page and a wide one change the picture's ratio, never the box: the ratio is a variable on the same viewport element
    const viewport = document.querySelector('.rp-viewport') as HTMLElement
    const img = screen.getByRole('img', { name: /Snapshot/ }) as HTMLImageElement
    Object.defineProperty(img, 'naturalWidth', { value: 400, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 1000, configurable: true })
    fireEvent.load(img)
    expect(viewport.style.getPropertyValue('--rp-wh')).toBe('0.4')
    expect(document.querySelector('.rp-viewport')).toBe(viewport)
  })
  it('J3: a run of the same sentence is ONE row ("Read 4 pages"), each row has a verb icon, and nothing is said twice in a row', async () => {
    const plan = samplePlan()
    const read = (seq: number, tMs: number) => ({ eventSeq: seq, tMs, tool: 'snapshot', kind: 'read', tabId: 't1', profile, summary: 'Searched the page', delivery: 'done' as const, workerId: 'w1' })
    plan.steps = [plan.steps[0]!, read(20, 1500), read(21, 2000), read(22, 2500), read(23, 3000), ...plan.steps.slice(1)]
    install(() => plan)
    render(<ReplayView runId="run1" />)
    const steps = await screen.findByRole('list', { name: 'Steps' })
    expect(within(steps).getByRole('button', { name: /Read 4 pages/ })).toBeInTheDocument()
    expect(within(steps).queryAllByText('Searched the page')).toHaveLength(0)
    const texts = [...document.querySelectorAll('.rp-steps > li > .rp-row .rp-row-text')].map((n) => n.textContent)
    expect(texts.every((t, i) => i === 0 || t !== texts[i - 1])).toBe(true)
    for (const row of document.querySelectorAll('.rp-steps > li > .rp-row')) expect(row.querySelector('.rp-row-icon svg')).not.toBeNull()
    // the playhead on the third read marks the ONE folded row current
    fireEvent.click(within(steps).getByRole('button', { name: /Read 4 pages/ }))
    expect(within(steps).getByRole('button', { name: /Read 4 pages/ })).toHaveAttribute('aria-current', 'step')
  })
  it('J4: Space plays and pauses, the arrows step through the rows, < and > change the speed, F opens the picture full size, Esc leaves', async () => {
    const onClose = vi.fn()
    render(<ReplayView runId="run1" onClose={onClose} />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const player = document.querySelector('.rp-player') as HTMLElement
    fireEvent.keyDown(player, { key: ' ' })
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    fireEvent.keyDown(player, { key: ' ' })
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    fireEvent.keyDown(player, { key: 'ArrowRight' })
    const first = document.querySelector('.rp-steps [aria-current="step"]')
    expect(first).not.toBeNull()
    fireEvent.keyDown(player, { key: 'ArrowRight' })
    expect(document.querySelector('.rp-steps [aria-current="step"]')).not.toBe(first)
    fireEvent.keyDown(player, { key: 'ArrowLeft' })
    expect(document.querySelector('.rp-steps [aria-current="step"]')).toBe(first)
    // R101 W-REC (founder W4): < and > step the speed through 0.25x 0.5x 0.75x 1x 1.5x 2x 4x (1x is where it opens)
    const speed = () => screen.getByRole('button', { name: /^Playback speed: / }).textContent
    expect(speed()).toBe('1×')
    fireEvent.keyDown(player, { key: '>' })
    expect(speed()).toBe('1.5×')
    fireEvent.keyDown(player, { key: '>' })
    fireEvent.keyDown(player, { key: '>' })
    fireEvent.keyDown(player, { key: '>' }) // the end of the range stays 4x
    expect(speed()).toBe('4×')
    for (let i = 0; i < 7; i++) fireEvent.keyDown(player, { key: '<' })
    expect(speed()).toBe('0.25×')
    fireEvent.keyDown(player, { key: '>' })
    fireEvent.keyDown(player, { key: '>' })
    fireEvent.keyDown(player, { key: '>' })
    expect(speed()).toBe('1×')
    fireEvent.keyDown(player, { key: 'f' })
    // 14.11: with the bridge up the large view is first offered to main (it draws it over the whole window); a main that cannot leaves it to the pane
    expect(await screen.findByRole('dialog', { name: 'Snapshot, full size' })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Snapshot, full size' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Snapshot, full size' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(player, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls.map((c) => c[0]).filter((n) => n !== 'shell.expand')).toEqual(['replay.get']) // inert: nothing but reading and seeking
  })
  it('a click on the frame opens it full size in the pane; Esc closes it (and does not stop anything)', async () => {
    render(<ReplayView runId="run1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open this snapshot full size' }))
    const dialog = await screen.findByRole('dialog', { name: 'Snapshot, full size' })
    expect(dialog.querySelector('img')).toHaveAttribute('src', 'acira-agent://frames/run1/1.jpg')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Snapshot, full size' })).toBeNull()
  })
  it('14.11: when main takes the picture it opens in the middle of the browser window (the frame\'s address, the highlight), the pane draws none of its own, and main\'s "closed" gives the button its focus back', async () => {
    invoke = vi.fn(async (name: string) => (name === 'replay.get' ? samplePlan() : name === 'shell.expand' ? { ok: true } : undefined))
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
    render(<ReplayView runId="run1" />)
    const button = await screen.findByRole('button', { name: 'Open this snapshot full size' })
    fireEvent.click(button)
    await waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'shell.expand' && (c[1] as { lightbox?: { url?: string } })?.lightbox?.url === 'acira-agent://frames/run1/1.jpg')).toBe(true))
    expect(screen.queryByRole('dialog', { name: 'Snapshot, full size' })).toBeNull()
    window.dispatchEvent(new CustomEvent('acira-lightbox-closed'))
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    window.dispatchEvent(new CustomEvent('acira-lightbox-closed'))
    expect(screen.queryByRole('dialog', { name: 'Snapshot, full size' })).toBeNull()
  })
  it('asks the shell for the whole pane while it is open (the replay replaces the live site) and gives it back', async () => {
    const { unmount } = render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    expect(invoke).toHaveBeenCalledWith('shell.expand', { replay: true })
    unmount()
    expect(invoke).toHaveBeenCalledWith('shell.expand', { replay: false })
    expect(appStore.get()).toBeTruthy()
  })
  it('stays inert: nothing but reading and seeking is invoked', async () => {
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    fireEvent.click(screen.getByRole('button', { name: 'Open this snapshot full size' }))
    expect(invoke.mock.calls.map((c) => c[0]).filter((n) => n !== 'shell.expand')).toEqual(['replay.get'])
  })
})


describe('J2: one column in every surface', () => {
  it('the side panel and the chat page draw the same grid; neither has a steps column beside the frame or any page scroll', async () => {
    for (const surface of ['side', 'page'] as const) {
      appStore.set((st) => ({ ...st, surface }))
      const { unmount } = render(<ReplayView runId="run1" />)
      await screen.findByRole('img', { name: /Snapshot/ })
      expect([...(document.querySelector('.rp-player') as HTMLElement).children].map((c) => c.className.split(' ')[0]).filter((c) => c !== 'rp-tabs')).toEqual(['rp-viewport', 'rp-now', 'rp-transport', 'rp-side'])
      expect(document.querySelector('.rp-caption')).toBeNull()
      unmount()
    }
  })
})
