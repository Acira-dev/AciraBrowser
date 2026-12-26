// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (the real-AI tester, live61, three helpers: the work block grew and shrank again and again while the task worked, +/-8 px and +/-28 px, 30 times in one task). The list of the last steps holds the tallest
// size it has reached while the task works: a row that leaves or a page check that is over does not shrink it; what arrives fills the place. It is released when the task is over.
import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { HOLD_PROPERTY, useHeightRatchet } from './heightRatchet'
import { WorkLog } from './WorkLog'

type Watcher = { cb: (entries: Array<Record<string, unknown>>) => void; targets: Element[]; disconnected: boolean }
let watchers: Watcher[] = []
class FakeObserver {
  w: Watcher
  constructor(cb: Watcher['cb']) { this.w = { cb, targets: [], disconnected: false }; watchers.push(this.w) }
  observe(el: Element) { this.w.targets.push(el) }
  disconnect() { this.w.disconnected = true }
  unobserve() {}
}
const size = (w: Watcher, h: number) => act(() => { w.cb([{ target: w.targets[0], borderBoxSize: [{ blockSize: h, inlineSize: 300 }] }]) })

beforeEach(() => {
  watchers = []
  vi.stubGlobal('ResizeObserver', FakeObserver)
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, tabs: [] }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setRegistryForTests(undefined) })

function Probe({ active }: { active: boolean }) {
  const ref = useHeightRatchet(active)
  return <ul ref={ref} data-testid="list" />
}
const held = () => (screen.getByTestId('list') as HTMLElement).style.getPropertyValue(HOLD_PROPERTY)

describe('DSNB13c: the list holds the tallest size it has reached while the task works', () => {
  it('grows are taken, a shrink is not: the held size only goes up', () => {
    render(<Probe active />)
    const w = watchers[0]!
    size(w, 100); expect(held()).toBe('100px')
    size(w, 128); expect(held()).toBe('128px')
    size(w, 100); expect(held()).toBe('128px') // a row left, a check line is gone: the place stays
    size(w, 120); expect(held()).toBe('128px')
    size(w, 136); expect(held()).toBe('136px')
  })

  it('a change of under half a pixel is not a new height (no creeping)', () => {
    render(<Probe active />)
    const w = watchers[0]!
    size(w, 100); size(w, 100.3)
    expect(held()).toBe('100px')
  })

  it('it is released when the task is over (and nothing is held before it works)', () => {
    const r = render(<Probe active />)
    size(watchers[0]!, 90)
    expect(held()).toBe('90px')
    r.rerender(<Probe active={false} />)
    expect(held()).toBe('')
    expect(watchers[0]!.disconnected).toBe(true)
  })

  it('an engine without ResizeObserver holds nothing and does not fail', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<Probe active />)
    expect(held()).toBe('')
  })
})

describe('DSNB13c: the live work block uses it, and the rule is in the stylesheet', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
  const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: `Read page ${seq}`, delivery: 'done', origin: 'https://shop.test' } as StepEvent })
  const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)

  it('the helpers\' rows of a working task are watched and hold what they reached; after the task it is let go', () => {
    vi.useFakeTimers()
    ingestEvents([state(1, 'running'), { ...b(2), type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: HOME, state: 'running', goal: 'Find the price' } as RunEvent, step(3), step(4)])
    const r = render(<WorkLog run={runsStore.get().runs.r1!} />)
    const list = screen.getByTestId('recent-steps')
    const w = watchers.find(x => x.targets.includes(list))
    expect(w).toBeTruthy()
    size(w!, 74)
    expect(list.style.getPropertyValue(HOLD_PROPERTY)).toBe('74px')
    size(w!, 40) // a row left
    expect(list.style.getPropertyValue(HOLD_PROPERTY)).toBe('74px')
    act(() => { ingestEvents([state(5, 'done')]) })
    r.rerender(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(document.querySelector('[data-testid="recent-steps"]')?.getAttribute('style') ?? '').toContain(HOLD_PROPERTY) // folding away (300 ms): it still holds, so the fold starts from the size it had
    act(() => { vi.advanceTimersByTime(400) })
    expect(document.querySelector('[data-testid="recent-steps"]')?.getAttribute('style') ?? '').not.toContain(HOLD_PROPERTY)
    vi.useRealTimers()
  })

  it('the stylesheet gives the list that minimum, and it is loaded by the panel and by the dev pages', () => {
    const read = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
    expect(read('ui/premium/block-holds.css')).toMatch(/\.ap-recent\s*\{\s*min-height:\s*var\(--ratchet-h,\s*0px\);\s*\}/)
    expect(read('main.tsx')).toContain("./ui/premium/block-holds.css")
    expect(read('dev/allCss.ts')).toContain("../ui/premium/block-holds.css")
  })
})
