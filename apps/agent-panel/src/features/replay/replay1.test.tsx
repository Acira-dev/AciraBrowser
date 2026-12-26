// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REPLAY1 (founder, 11 Dec 2026): "nothing happens where it says something would happen ... the things aren't even switching ... I can't see the mouse pointer". The replay shows WHERE the agent acted
// (the recorded point and the target's box, over the recorded picture), the list and the caption follow the playback, the chips name the site, and the noise is quiet. Real recorded data only:
// an older recording (no point, no act picture) still plays exactly as before, with no pointer.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { samplePlan } from './fixture'
import { buildTimeline, normalizePlan, tabHostAt, ACT_DWELL_MS, type ReplayPlan } from './plan'
import { GLIDE_MS, PRESS_MS, REST_MS, pointerAt } from './pointer'
import { ReplayView } from './ReplayView'

const profile = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const install = (plan: () => ReplayPlan) => setIpcForTests({ available: true, invoke: (async (name: string) => (name === 'replay.get' ? plan() : undefined)) as unknown as IpcClient['invoke'] })
beforeEach(() => { localStorage.clear() })
afterEach(() => { vi.unstubAllGlobals(); setIpcForTests(undefined) })

/** one run on two sites: read, click "Add to cart" (the act picture carries the pointer), update the task list, four safety checks that cleared, type in the search box on the second tab */
const actPlan = (): ReplayPlan => ({
  runId: 'run1', chatId: 'c1',
  clock: { startAt: 1000, endAt: 11000, durationMs: 10000 },
  tabs: [{ tabId: 't1', profile }, { tabId: 't2', profile }],
  frames: [
    { seq: 1, tMs: 0, tabId: 't1', kind: 'tick', profile },
    { seq: 2, tMs: 2000, tabId: 't1', kind: 'act', profile, point: { x: 0.5, y: 0.4 }, box: { x: 100, y: 80, width: 200, height: 40 } },
    { seq: 3, tMs: 2300, tabId: 't1', kind: 'post', profile },
    { seq: 4, tMs: 5000, tabId: 't2', kind: 'tick', profile },
    { seq: 5, tMs: 6000, tabId: 't2', kind: 'act', profile, point: { x: 0.2, y: 0.3 } },
    { seq: 6, tMs: 6100, tabId: 't2', kind: 'post', profile },
  ],
  markers: [
    { id: 'q1', tMs: 4000, kind: 'quarantine', severity: 'info', tpl: 'replay.quarantine.opened', eventSeq: 20 },
    { id: 'q2', tMs: 4100, kind: 'quarantine', severity: 'info', tpl: 'replay.quarantine.decided', values: { outcome: 'allow', ms: 100 }, eventSeq: 21 },
    { id: 'q3', tMs: 4200, kind: 'quarantine', severity: 'info', tpl: 'replay.quarantine.opened', eventSeq: 22 },
    { id: 'q4', tMs: 4300, kind: 'quarantine', severity: 'info', tpl: 'replay.quarantine.decided', values: { outcome: 'allow', ms: 100 }, eventSeq: 23 },
  ],
  steps: [
    { eventSeq: 2, tMs: 1000, tool: 'snapshot', kind: 'read', tabId: 't1', profile, summary: 'Read the page', delivery: 'done', workerId: 'w1', frameSeq: 1, origin: 'https://www.shop.test' },
    { eventSeq: 4, tMs: 2300, tool: 'act', kind: 'click', tabId: 't1', profile, summary: 'Clicked button “Add to cart”', delivery: 'done', workerId: 'w1', frameSeq: 3, actSeq: 2, origin: 'https://www.shop.test' },
    { eventSeq: 6, tMs: 3000, tool: 'plan', kind: 'meta', profile, summary: 'Updated the task list', delivery: 'done', workerId: 'w1' },
    { eventSeq: 8, tMs: 6100, tool: 'act', kind: 'type', tabId: 't2', profile, summary: 'Typed in the search box', delivery: 'done', workerId: 'w1', frameSeq: 6, actSeq: 5, origin: 'https://mail.test' },
  ],
})

const row = (name: RegExp) => within(screen.getByRole('list', { name: 'Steps' })).getByRole('button', { name })
const current = () => document.querySelector('.rp-steps [aria-current="step"]')

describe('pointerAt: where the pointer is, from the recorded points only', () => {
  const frames = actPlan().frames
  const id = (t: number) => t // a plan with no idle compression: display time = real time
  it('rests nowhere before the first recorded point is near; appears in place just before it', () => {
    expect(pointerAt(frames, 't1', 500, id)).toBeNull()
    const near = pointerAt(frames, 't1', 2000 - GLIDE_MS / 2, id)!
    expect(near).toMatchObject({ phase: 'glide', actSeq: 2, x: 0.5, y: 0.4 })
  })
  it('pulses where the step acted (with the target box), then rests there, then is not drawn on an unrelated page', () => {
    expect(pointerAt(frames, 't1', 2000, id)).toMatchObject({ phase: 'press', x: 0.5, y: 0.4, actSeq: 2, box: { x: 100, y: 80, width: 200, height: 40 } })
    expect(pointerAt(frames, 't1', 2000 + PRESS_MS + 10, id)).toMatchObject({ phase: 'rest', x: 0.5, y: 0.4 })
    expect(pointerAt(frames, 't1', 2000 + REST_MS + 10, id)).toBeNull()
  })
  it('moves from the previous recorded point to the next over the last moments before it (two real points, nothing invented)', () => {
    const two = [
      { seq: 1, tMs: 0, tabId: 't1', kind: 'act', point: { x: 0.1, y: 0.1 } },
      { seq: 2, tMs: 10_000, tabId: 't1', kind: 'act', point: { x: 0.9, y: 0.5 } },
    ]
    const mid = pointerAt(two, 't1', 10_000 - GLIDE_MS / 2, id)!
    expect(mid.phase).toBe('glide')
    expect(mid.x).toBeCloseTo(0.5, 5)
    expect(mid.y).toBeCloseTo(0.3, 5)
    const start = pointerAt(two, 't1', 10_000 - GLIDE_MS + 1, id)!
    expect(start.x).toBeCloseTo(0.1, 2)
    expect(pointerAt(two, 't1', 10_000, id)).toMatchObject({ phase: 'press', x: 0.9, y: 0.5 })
  })
  it('never shows a pointer from another tab or on a sealed picture, and none for an older recording', () => {
    expect(pointerAt(frames, 't2', 2000, id)).toBeNull()
    expect(pointerAt([{ ...frames[1]!, protected: { why: 'sensitive', label: 'bank' } }], 't1', 2000, id)).toBeNull()
    expect(pointerAt(samplePlan().frames, 't1', 4000, id)).toBeNull()
  })
})

describe('plan helpers', () => {
  it('a step begins at its act picture; the tab chip names the site of the latest step on it', () => {
    const plan = normalizePlan(actPlan())!
    const click = plan.steps.find((s) => s.eventSeq === 4)!
    expect(click.startMs).toBe(2000)
    expect(click.tMs).toBe(2300)
    expect(plan.steps.find((s) => s.eventSeq === 2)!.startMs).toBe(1000) // no act picture: begins when it is logged
    expect(tabHostAt(plan, 't1', 3000)).toBe('shop.test')
    expect(tabHostAt(plan, 't2', 0)).toBe('mail.test') // before its first step: its first site
    expect(tabHostAt(samplePlan(), 't1', 0)).toBe('') // an older recording names none: the chip keeps "Tab 1"
  })
  it('the picture with a pointer lingers on the display clock, whatever the real gap to the next picture (the clock still reads real time)', () => {
    const plan = normalizePlan(actPlan())!
    const tl = buildTimeline(plan)
    expect(tl.toDisplay(2300) - tl.toDisplay(2000)).toBeGreaterThanOrEqual(ACT_DWELL_MS)
    expect(tl.toReal(tl.toDisplay(2150))).toBeCloseTo(2150, 3) // still exactly invertible
    expect(tl.toDisplay(1500) - tl.toDisplay(1000)).toBe(500) // elsewhere the display clock is the real one
  })
})

describe('the replay shows where the agent acted and says what it is doing', () => {
  it('a click: the pointer is on the recorded point, the target is outlined on that picture, the caption and the row say what it did', async () => {
    install(actPlan)
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    fireEvent.click(row(/Clicked button “Add to cart”/))
    const img = screen.getByRole('img', { name: /Snapshot/ }) as HTMLImageElement
    expect(img.getAttribute('src')).toBe('acira-agent://frames/run1/2.jpg') // the picture taken just before it clicked
    Object.defineProperty(img, 'naturalWidth', { value: 1000, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 500, configurable: true })
    fireEvent.load(img)
    const pointer = screen.getByTestId('replay-pointer')
    expect(pointer).toHaveAttribute('data-phase', 'press')
    expect(pointer.style.left).toBe('50%')
    expect(pointer.style.top).toBe('40%')
    const box = screen.getByTestId('replay-box')
    expect(box.style.left).toBe('10%')
    expect(box.style.top).toBe('16%')
    expect(box.style.width).toBe('20%')
    expect(screen.getByTestId('replay-caption')).toHaveTextContent('Clicked button “Add to cart”')
    expect(screen.queryByTestId('replay-caption-note')).toBeNull() // this step has pictures of its own
    expect(current()).toBe(row(/Clicked button “Add to cart”/))
    expect(pointer).toHaveAttribute('aria-hidden', 'true') // decoration over the picture: the caption and the list carry the meaning
  })

  it('typing on the second tab: the player switches to that site\'s tab, the chips are the sites, the pointer is where it typed', async () => {
    install(actPlan)
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const chips = within(screen.getByRole('tablist')).getAllByRole('tab')
    expect(chips.map((c) => c.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('shop.test'), expect.stringContaining('mail.test')]))
    expect(chips.some((c) => /Tab \d/.test(c.textContent ?? ''))).toBe(false)
    fireEvent.click(row(/Typed in the search box/))
    expect(screen.getByRole('tab', { name: /mail\.test/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('img', { name: /Snapshot/ }).getAttribute('src')).toBe('acira-agent://frames/run1/5.jpg')
    const pointer = screen.getByTestId('replay-pointer')
    expect(pointer.style.left).toBe('20%')
    expect(pointer.style.top).toBe('30%')
    expect(screen.queryByTestId('replay-box')).toBeNull() // a point with no box (a secret field, or a box that could not be placed honestly): the pointer only
    expect(screen.getByTestId('replay-caption')).toHaveTextContent('Typed in the search box')
  })

  it('a row click un-pins a tab the person chose: the player follows the agent again', async () => {
    install(actPlan)
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    fireEvent.click(screen.getByRole('tab', { name: /mail\.test/ }))
    expect(screen.getByRole('tab', { name: /mail\.test/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(row(/Clicked button “Add to cart”/))
    expect(screen.getByRole('tab', { name: /shop\.test/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('a step with no picture of its own keeps the last picture and the caption says so; nothing is pointed at', async () => {
    install(actPlan)
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    fireEvent.click(row(/Updated the task list/))
    expect(screen.getByTestId('replay-caption')).toHaveTextContent('Updated the task list')
    expect(screen.getByTestId('replay-caption-note')).toHaveTextContent('No new picture for this step: the last one stays')
    expect(screen.getByRole('img', { name: /Snapshot/ })).toBeInTheDocument() // the last picture stays
  })

  it('the list follows the playback: a question or a block is the current row too, and a run of cleared safety checks is one quiet line that is never the current row', async () => {
    install(() => ({ ...actPlan(), markers: [...actPlan().markers, { id: 'a1', tMs: 5500, kind: 'approval', severity: 'ask', tpl: 'replay.approval.requested', eventSeq: 30 }] }))
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const quiet = screen.getByRole('button', { name: /Safety checks in the background: 2/ }) // two checks (an opened and a decided row is ONE check)
    expect(quiet).toHaveAttribute('data-quiet')
    expect(screen.queryByText(/×\d+/)).toBeNull() // no bare "×134" on a row
    fireEvent.click(quiet)
    expect(current()).not.toBe(quiet)
    fireEvent.click(row(/Waiting for you/))
    expect(current()).toBe(row(/Waiting for you/))
    expect(screen.getByTestId('replay-caption')).toHaveTextContent('Waiting for you')
  })

  it('the list scrolls to keep the current row in view (the row sits in a positioned <li>: it is measured from the list box, not by offsetTop)', async () => {
    install(() => actPlan())
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    const list = screen.getByRole('list', { name: 'Steps' }) as HTMLElement
    // a list three rows tall (30 px a row): the rows' boxes follow the list's own scroll like a real layout
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 90 })
    list.getBoundingClientRect = () => ({ top: 0, left: 0, right: 100, bottom: 90, width: 100, height: 90, x: 0, y: 0, toJSON: () => ({}) })
    const all = Array.from(list.querySelectorAll<HTMLElement>('.rp-row'))
    all.forEach((el, i) => { el.getBoundingClientRect = () => ({ top: i * 30 - list.scrollTop, left: 0, right: 100, bottom: i * 30 - list.scrollTop + 30, width: 100, height: 30, x: 0, y: 0, toJSON: () => ({}) }) })
    expect(list.scrollTop).toBe(0)
    fireEvent.click(row(/Typed in the search box/))
    const index = all.indexOf(row(/Typed in the search box/))
    expect(index).toBeGreaterThan(2) // below the first three rows
    expect(list.scrollTop).toBe((index + 1) * 30 - 90 + 8) // its bottom edge is back in view, with the same margin the code keeps
    fireEvent.click(row(/Read the page/))
    expect(list.scrollTop).toBeLessThanOrEqual(30) // and back up when the playback goes back
  })

  it('an older recording (no pointer, no act picture, no site) plays as before: no pointer, the caption still says what happened, the chips keep "Tab N"', async () => {
    install(() => samplePlan())
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    fireEvent.click(row(/Clicked Place order/))
    expect(screen.queryByTestId('replay-pointer')).toBeNull()
    expect(screen.getByTestId('replay-caption')).toHaveTextContent('Clicked Place order')
    expect(screen.getAllByRole('tab').map((c) => c.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/Tab 1/), expect.stringMatching(/Tab 2/)]))
  })

  it('stays inert: seeking onto a click draws it and sends nothing', async () => {
    const calls: string[] = []
    setIpcForTests({ available: true, invoke: (async (name: string) => { calls.push(name); return name === 'replay.get' ? actPlan() : undefined }) as unknown as IpcClient['invoke'] })
    render(<ReplayView runId="run1" />)
    await screen.findByRole('img', { name: /Snapshot/ })
    fireEvent.click(row(/Clicked button “Add to cart”/))
    fireEvent.click(row(/Typed in the search box/))
    expect(calls.filter((n) => !/^(replay\.get|shell\.expand)$/.test(n))).toEqual([])
  })
})
