// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL51, the real-AI tester on live61, 320 px): the end of a task is ONE movement. The view goes where it will settle in the frame the work block starts to fold (the thread's parts glide with the fold), the part that comes
// later (the receipt under the answer) brings the view down with a glide, and the sent words' saved id is not a second send (the anchor ran again and put the view back at the person's message). jsdom has no layout: the geometry is given by hand.
import { fireEvent, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import { FOLD_EASE, FOLD_MS, playSiblings, snapshotSiblings } from './flip'
import { Follow } from './follow'
import { endRevealBy, forgetPlacesForTests, Messages, pendingFold } from './Messages'

const rect = (top: number, bottom: number): DOMRect => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
const at = (e: Element, top: number, bottom: number): void => { e.getBoundingClientRect = () => rect(top, bottom) }

describe('the folds still to close and the place the answer will stand in', () => {
  const thread = () => {
    const el = document.createElement('div'), turn = document.createElement('article')
    turn.className = 'ap-turn'
    turn.innerHTML = '<div class="ap-run"><div class="ap-fold" data-folded="true"><div class="ap-fold__in"><div class="ap-fold" data-folded="true"></div></div></div><div class="ap-fold" data-folded="true"></div></div><div class="ap-bubble--agent"><p>The answer</p></div>'
    el.appendChild(turn); document.body.appendChild(el)
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 600 })
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 1500 })
    const folds = turn.querySelectorAll<HTMLElement>('.ap-fold')
    at(folds[0]!, 100, 400); at(folds[1]!, 150, 200) /* inside the first: not counted twice */; at(folds[2]!, 410, 450)
    const reply = turn.querySelector<HTMLElement>('.ap-bubble--agent')!
    at(el, 0, 600); at(reply, 900, 1000)
    Object.defineProperty(reply, 'offsetHeight', { configurable: true, get: () => 100 })
    return { el, turn, reply }
  }
  afterEach(() => { document.body.innerHTML = '' })
  it('pendingFold adds up the outermost folded parts only (a fold inside a fold is part of it)', () => {
    const { turn } = thread()
    expect(pendingFold(turn)).toBe(300 + 40)
  })
  it('the view is asked to move for the answer as it will stand once the folds are closed, never past the end the thread will have', () => {
    const { el, turn } = thread()
    // the answer stands at 900 now and at 560 when 340 px have folded away; it is 100 px tall: its bottom (the whole answer fits the pane) should be in view with 12 px under it
    expect(endRevealBy(el, turn)).toBe(560 - 0 + 100 + 12 - 600)
    el.scrollTop = 0
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 800 }) // the thread will end at 800 - 340 = 460 px: no room to move at all
    expect(endRevealBy(el, turn)).toBe(0)
  })
})

describe('the rest of the thread glides with the fold', () => {
  afterEach(() => { document.body.innerHTML = '' })
  it('a turn or notice that stands somewhere else after the view moved starts from where it stood and takes the fold\'s own time and curve', () => {
    const root = document.createElement('div'), turn = document.createElement('article'), before = document.createElement('article'), after = document.createElement('div')
    root.append(before, turn, after); document.body.appendChild(root)
    at(before, -300, -50); at(after, 700, 740)
    const snap = snapshotSiblings(turn)
    expect(snap.map(([, top]) => top)).toEqual([-300, 700])
    at(before, -420, -170); at(after, 580, 620) // the view moved down by 120 px
    const calls: unknown[][] = []
    ;(before as unknown as { animate: unknown }).animate = (...a: unknown[]) => { calls.push(a) }
    ;(after as unknown as { animate: unknown }).animate = (...a: unknown[]) => { calls.push(a) }
    expect(playSiblings(snap)).toBe(2)
    expect((calls[0]![0] as { transform: string }[])[0]!.transform).toBe('translateY(120px)')
    expect(calls[0]![1]).toEqual({ duration: FOLD_MS, easing: FOLD_EASE })
  })
  it('reduced motion: nothing glides', () => {
    const app = document.createElement('div'); app.className = 'app'; app.setAttribute('data-reduced-motion', 'true'); document.body.appendChild(app)
    const turn = document.createElement('article'), other = document.createElement('div'); app.append(turn, other)
    at(other, 100, 140)
    const snap = snapshotSiblings(turn)
    at(other, 20, 60)
    const animate = vi.fn(); (other as unknown as { animate: unknown }).animate = animate
    expect(playSiblings(snap)).toBe(0)
    expect(animate).not.toHaveBeenCalled()
  })
})

describe('the part that arrives after the end brings the view down with a glide', () => {
  const frames: Array<() => void> = []
  beforeEach(() => { frames.length = 0; vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length }) })
  afterEach(() => { vi.unstubAllGlobals() })
  const run = () => { const f = frames.shift(); f?.() }
  it('revealSmooth moves the view in many small steps (a soft ease-out), the last one lands on the target, and a second part moves the target', () => {
    const el = document.createElement('div'), bubble = document.createElement('div'); el.appendChild(bubble)
    const f = new Follow(); f.anchor(el, bubble)
    expect(f.revealSmooth(el, 120)).toBe(true)
    expect(el.scrollTop).toBe(0) // nothing moved in this frame: the glide begins with the next one
    const seen: number[] = []
    for (let i = 0; i < 80 && frames.length > 0; i++) { run(); seen.push(el.scrollTop) }
    expect(seen.length).toBeGreaterThan(8)
    expect(Math.max(...seen.map((v, i) => v - (seen[i - 1] ?? 0)))).toBeLessThanOrEqual(25) // never a big step
    expect(seen.every((v, i) => i === 0 || v >= seen[i - 1]!)).toBe(true) // never back
    expect(el.scrollTop).toBeGreaterThan(119)
    expect(el.scrollTop).toBeLessThanOrEqual(120.5)
    expect(f.untouched(el)).toBe(true) // and the next part may still reveal
    // a part arrives while it glides: the target moves, no second glide starts
    f.revealSmooth(el, 40); const raf = frames.length; f.revealSmooth(el, 40)
    expect(frames.length).toBe(raf)
  })
  it('a view the person scrolled stays where it is', () => {
    const el = document.createElement('div'), bubble = document.createElement('div'); el.appendChild(bubble)
    const f = new Follow(); f.anchor(el, bubble)
    f.revealSmooth(el, 120)
    run(); run()
    el.scrollTop = 300 // the person
    run(); run(); run()
    expect(el.scrollTop).toBe(300)
    expect(f.revealSmooth(el, 50)).toBe(false)
  })
})

describe('the browser pulling the view up when the thread gets shorter is not the person scrolling', () => {
  it('a scroll event with no input, right after the thread became shorter, keeps the anchored view "untouched" at its new place', () => {
    const el = document.createElement('div'), bubble = document.createElement('div'); el.appendChild(bubble)
    let height = 1000
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 600 })
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height })
    at(el, 0, 600); at(bubble, 400, 430) // the person's message stands 400 px down: the anchor puts the view there, a little above it
    const f = new Follow(); f.note(el, 0)
    f.anchor(el, bubble, 10)
    const placed = el.scrollTop
    expect(placed).toBeGreaterThan(200)
    expect(f.untouched(el)).toBe(true)
    height = 800; el.scrollTop = 200 // a block folded away: the thread ends 200 px down, and the browser pulled the view up to its end
    f.scroll(el, 500)
    expect(f.untouched(el)).toBe(true) // it is where the browser put it: the next part may still reveal
    el.scrollTop = 120 // not the thread's end, long after the layout moved: the person
    f.scroll(el, 5000)
    expect(f.untouched(el)).toBe(false)
  })
})

describe('the saved id of the sent words is not a second send', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  void HOME
  const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
  const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
  const msg = (id: string, role: 'user' | 'assistant', text: string, runId?: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }], ...(runId ? { metadata: { runId } } : {}) }) as UIMessage
  const noop = () => undefined
  beforeEach(() => {
    resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
    setRegistryForTests(buildRegistry({}))
    setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
    appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side' }))
    finishOnboarding(); forgetPlacesForTests()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })
  it('the same words with their saved id: the view stays where the person is; a new message of theirs still brings it to the end', () => {
    ingestEvents([state(1, 'running'), state(2, 'done')])
    const earlier = [msg('u1', 'user', 'first task'), msg('a1', 'assistant', 'Answer one.', 'r1')]
    const sent = [...earlier, msg('tmp-u2', 'user', 'second task')]
    const saved = [...earlier, msg('msg_u2', 'user', 'second task')]
    const { getByRole, rerender } = render(<Messages chatId="c1" messages={earlier} streaming={false} onRunAgain={noop} />)
    const el = getByRole('log')
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 3000 })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 600 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === el) return rect(0, 600)
      if (this.classList.contains('ap-bubble--user') && this.textContent?.includes('second task')) return rect(2000 - el.scrollTop, 2030 - el.scrollTop)
      if (this.classList.contains('ap-bubble--user') && this.textContent?.includes('third task')) return rect(2500 - el.scrollTop, 2530 - el.scrollTop)
      return rect(0, 0)
    })
    rerender(<Messages chatId="c1" messages={sent} streaming pending onRunAgain={noop} />)
    const anchored = el.scrollTop
    expect(anchored).toBeGreaterThan(1000) // the send anchored the view at the message
    fireEvent.wheel(el, { deltaY: -120 }); el.scrollTop = 777; fireEvent.scroll(el) // where the person went to read
    rerender(<Messages chatId="c1" messages={saved} streaming={false} onRunAgain={noop} />)
    expect(el.scrollTop).toBe(777) // the same words with their saved id: not a send
    rerender(<Messages chatId="c1" messages={[...saved, msg('u3', 'user', 'third task')]} streaming pending onRunAgain={noop} />)
    expect(el.scrollTop).toBeGreaterThan(1000) // a real second message anchors again, as before
  })
})
