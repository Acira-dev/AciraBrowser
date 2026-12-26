// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 1: the last row of an opened working block stays in view above the dock.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { END_ROOM, hiddenBelow, keepEndInView, revealEnd } from './revealEnd'
import { WorkLog } from './WorkLog'

const rect = (top: number, bottom: number): DOMRect => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
const box = (top: number, bottom: number): HTMLElement => { const el = document.createElement('div'); el.getBoundingClientRect = () => rect(top, bottom); return el }

describe('revealEnd', () => {
  it('scrolls the thread just far enough that the end of the block is in view, with room to spare', () => {
    const scroller = box(0, 400); scroller.scrollTop = 0
    const block = box(200, 520)
    expect(hiddenBelow(block, scroller)).toBe(520 - 400 + END_ROOM)
    expect(revealEnd(block, scroller)).toBe(true)
    expect(scroller.scrollTop).toBe(520 - 400 + END_ROOM)
  })
  it('never scrolls up and never moves a thread whose block already fits', () => {
    const scroller = box(0, 400); scroller.scrollTop = 80
    expect(revealEnd(box(100, 300), scroller)).toBe(false)
    expect(scroller.scrollTop).toBe(80)
  })
})

describe('keepEndInView', () => {
  afterEach(() => { vi.useRealTimers() })
  it('reveals at once, again after the fold\'s own 260 ms, and stops for good once the person scrolls the thread', () => {
    vi.useFakeTimers()
    let blockBottom = 520
    const scroller = box(0, 400); scroller.scrollTop = 0
    const block = box(200, 0); block.getBoundingClientRect = () => rect(200, blockBottom)
    const stop = keepEndInView(block, scroller)
    expect(scroller.scrollTop).toBe(136)
    blockBottom = 600 // the fold finished unfolding: more of it is below
    vi.advanceTimersByTime(310)
    const after = scroller.scrollTop
    expect(after).toBeGreaterThan(136) // (the fake rects do not move with the scroll: it asks for the whole distance again)
    fireEvent.wheel(scroller)
    blockBottom = 900
    vi.advanceTimersByTime(400)
    expect(scroller.scrollTop).toBe(after) // the thread is the person's now
    stop()
  })
})

describe('an opened working block in the thread', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
  const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: `Read page ${seq}`, delivery: 'done', origin: 'https://shop.test' } as StepEvent })
  const asked = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' } as const, profile: HOME, actionClass: 'purchase' as const, tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once' as const], notInRequest: false }
  beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': undefined as never }, tabs: [] })) })
  afterEach(() => { setRegistryForTests(undefined); vi.restoreAllMocks() })

  it('opening the steps of a block that waits for the person brings its last row above the dock; a closed block does not move the thread', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' } as RunEvent, step(2), step(3), { ...b(4), type: 'run.state', state: 'awaiting_approval' } as RunEvent, { ...b(5), type: 'approval.requested', approval: asked } as RunEvent])
    const real = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('ap-messages')) return rect(0, 300)
      if (this.classList.contains('ap-slab')) return rect(100, this.querySelector('.ap-log[data-open]') ? 450 : 200)
      return real.call(this)
    })
    const { container } = render(<div className="ap-messages"><div className="ap-slab"><WorkLog run={runsStore.get().runs.r1!} /></div></div>)
    const scroller = container.querySelector<HTMLElement>('.ap-messages')!
    expect(scroller.scrollTop).toBe(0)
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Waiting for you/ })) })
    expect(scroller.scrollTop).toBe(450 - 300 + END_ROOM)
  })
})
