// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-B row 6: the approval card folds into its record AFTER the answer. The hard conditions, a test each: the answer is recorded and sent before any motion; the
// events are the same with motion on and off; the picture is inert and nothing in it can be pressed; a new question arriving meanwhile shows at once and removes the
// picture; Stop removes it; focus is not touched; with no record row to fold into it only fades; motion off draws nothing.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { FOLD_CAP_MS, setFoldForTests } from '../ui/motion/b-fold'
import { PendingApproval } from './PendingApproval'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase',
  values: { label: 'Place order', amount: '$18.40', destination: 'Home' }, origin: 'https://bluebottle.com', frameSeq: 2, box: { x: 10, y: 10, width: 50, height: 20 },
  ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny', 'allow_task', 'deny_note'], notInRequest: false, agentSays: 'Ready to order.', ...over,
})
const ev = (seq: number, e: Record<string, unknown>) => ({ runId: 'r1', chatId: 'c1', seq, at: seq, ...e })

let invoke: ReturnType<typeof vi.fn>
let log: string[]
let animateCalls: Array<{ el: Element; keyframes: Keyframe[] }>
const rectOf = (x: number, y: number, w: number, h: number) => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ({}) }) as DOMRect

beforeEach(() => {
  vi.useFakeTimers()
  log = []
  invoke = vi.fn(async (ch: string, args?: unknown) => { log.push(`ipc:${ch}:${JSON.stringify(args)}`); return { ok: true, status: 'applied' } })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, chatId: 'c1' }))
  animateCalls = []
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, keyframes: Keyframe[]) {
    log.push('motion')
    animateCalls.push({ el: this, keyframes })
    return { finished: new Promise<void>(() => undefined), cancel: () => undefined }
  }
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains('ap-ask')) return rectOf(10, 600, 300, 160)
    if (this.hasAttribute('data-approval-record')) return rectOf(10, 300, 300, 24)
    return rectOf(0, 0, 0, 0)
  }
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
  ;(globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s }
})
afterEach(() => {
  vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined); setFoldForTests(undefined)
  delete (Element.prototype as unknown as { animate?: unknown }).animate
  document.body.innerHTML = ''
})

const mount = (record = true) => {
  ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' }), ev(2, { type: 'approval.requested', approval: req() })] as never)
  const view = render(<div className="app"><div className="ap-slot ap-ask"><PendingApproval chatId="c1" /></div>{record && <p data-approval-record="a1">Log row</p>}</div>)
  act(() => { vi.advanceTimersByTime(350) })
  return view
}
const allow = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Pay/ })) })
  expect(invoke).toHaveBeenCalledWith('approval.answer', expect.objectContaining({ id: 'a1' }))
}
const resolve = async (choice = 'allow_once') => { await act(async () => { ingestEvents([ev(10, { type: 'approval.resolved', id: 'a1', choice, via: 'panel' })] as never); await Promise.resolve() }) }
const ghost = () => document.querySelector<HTMLElement>('[data-fold-ghost]')

describe('row 6: the card folds into its record after the answer', () => {
  it('the answer is sent and recorded BEFORE any motion starts, and the events are the same, in the same order, with motion on and off', async () => {
    setFoldForTests(true)
    const on = mount(); await allow(); await resolve()
    const withMotion = [...log]
    expect(withMotion.indexOf('motion')).toBeGreaterThan(withMotion.findIndex(l => l.startsWith('ipc:approval.answer')))
    expect(animateCalls.length).toBeGreaterThan(0)
    on.unmount(); document.body.innerHTML = ''
    resetRunsForTests(); log = []; animateCalls = []
    setFoldForTests(false)
    mount(); await allow(); await resolve()
    expect(animateCalls).toHaveLength(0)
    expect(ghost()).toBeNull()
    expect(log.filter(l => l !== 'motion')).toEqual(withMotion.filter(l => l !== 'motion'))
  })

  it('SMOOTH 4: a [data-waiting] card style can not move the picture: no such attribute on it, position fixed inline at the card\'s last place', async () => {
    setFoldForTests(true)
    ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' }), ev(2, { type: 'approval.requested', approval: req() })] as never)
    render(<div className="app"><div className="ap-slot ap-ask" data-waiting=""><PendingApproval chatId="c1" /></div><p data-approval-record="a1">Log row</p></div>)
    act(() => { vi.advanceTimersByTime(350) })
    await allow(); await resolve()
    const g = ghost()!
    expect(g).not.toBeNull()
    expect(g.hasAttribute('data-waiting')).toBe(false)
    expect(g.querySelector('[data-waiting]')).toBeNull()
    const st = (k: string) => [g.style.getPropertyValue(k), g.style.getPropertyPriority(k)]
    expect(st('position')[0]).toBe('fixed') // (jsdom does not keep the !important priority; the setProperty call carries it)
    expect([st('left')[0], st('top')[0], st('width')[0], st('height')[0]]).toEqual(['10px', '600px', '300px', '160px']) // the card's last rect
  })

  it('draws an inert, hidden picture: nothing in it can be pressed or found again, and the real card is already gone', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    const g = ghost()!
    expect(g).not.toBeNull()
    expect(g.hasAttribute('inert')).toBe(true)
    expect(g.getAttribute('aria-hidden')).toBe('true')
    expect(g.querySelectorAll('[id], [data-testid], [data-approval-id], [role], [tabindex]')).toHaveLength(0)
    for (const b of g.querySelectorAll('button')) expect((b as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(0)
    const calls = invoke.mock.calls.length
    for (const b of g.querySelectorAll('button')) fireEvent.click(b)
    expect(invoke.mock.calls.length).toBe(calls)
  })

  it('folds into the record row (a transform to its place), screenshot and buttons fading first', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    const box = animateCalls.find(c => c.el === ghost())!
    expect(String(box.keyframes[1]!.transform)).toContain('translate(0px, -300px)')
    expect(animateCalls.some(c => c.el.tagName === 'BUTTON')).toBe(true)
  })

  it('Deny folds the same way (one quiet line)', async () => {
    setFoldForTests(true)
    mount()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not now' })) })
    await resolve('deny')
    expect(ghost()).not.toBeNull()
  })

  it('with no record row to fold into, the card only fades: no jump across the panel', async () => {
    setFoldForTests(true)
    mount(false); await allow(); await resolve()
    const box = animateCalls.find(c => c.el === ghost())!
    expect(box.keyframes.every(k => k.transform === undefined)).toBe(true)
  })

  it('a second question that is already waiting shows at once: nothing is drawn', async () => {
    setFoldForTests(true)
    ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' }), ev(2, { type: 'approval.requested', approval: req() }), ev(3, { type: 'approval.requested', approval: req({ id: 'a2' }) })] as never)
    render(<div className="app"><div className="ap-slot ap-ask"><PendingApproval chatId="c1" /></div><p data-approval-record="a1">Log row</p></div>)
    act(() => { vi.advanceTimersByTime(350) })
    await allow(); await resolve()
    expect(ghost()).toBeNull()
    expect(document.querySelector('[data-approval-id="a2"]')).not.toBeNull()
  })

  it('a new question arriving while it folds removes the picture at once', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    expect(ghost()).not.toBeNull()
    await act(async () => { ingestEvents([ev(11, { type: 'approval.requested', approval: req({ id: 'a2' }) })] as never) })
    expect(ghost()).toBeNull()
    expect(document.querySelector('[data-approval-id="a2"]')).not.toBeNull()
  })

  it('Stop works during it: the run ending removes the picture, and Stop itself is untouched', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    expect(ghost()).not.toBeNull()
    await act(async () => { ingestEvents([ev(12, { type: 'run.state', state: 'stopped' })] as never) })
    expect(ghost()).toBeNull()
    // and a run that is already stopped when the card goes draws nothing
    resetRunsForTests(); document.body.innerHTML = ''; animateCalls = []
    mount(); await allow()
    await act(async () => { ingestEvents([ev(10, { type: 'run.state', state: 'stopped' })] as never) })
    expect(ghost()).toBeNull()
  })

  it('does not touch focus', async () => {
    setFoldForTests(true)
    const view = mount()
    const outside = document.createElement('input'); document.body.appendChild(outside); outside.focus()
    await allow()
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus')
    await resolve()
    const g = ghost()
    expect(g).not.toBeNull()
    expect(g!.contains(document.activeElement)).toBe(false)
    expect(focusSpy.mock.instances.every(el => !g!.contains(el as unknown as Node))).toBe(true)
    view.unmount()
  })

  // MOTION-B2: the review's LOW: the picture belongs to this chat and this view, and never stays longer than 400 ms
  it('a chat switch ends the picture at once', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    expect(ghost()).not.toBeNull()
    await act(async () => { appStore.set(a => ({ ...a, chatId: 'c2' })) })
    expect(ghost()).toBeNull()
  })

  it('a view or page change (Settings, another surface or section) ends it at once', async () => {
    for (const change of [{ view: 'settings' as const }, { surface: 'settings' as const }, { settingsSection: 'model' }, { surfaceSection: 'rules' }]) {
      setFoldForTests(true)
      resetRunsForTests(); document.body.innerHTML = ''
      mount(); await allow(); await resolve()
      expect(ghost()).not.toBeNull()
      await act(async () => { appStore.set(a => ({ ...a, ...change })) })
      expect(ghost()).toBeNull()
      appStore.set(a => ({ ...a, view: 'chat', surface: 'side', settingsSection: undefined, surfaceSection: undefined }))
    }
  })

  it('the panel being hidden ends it, and a hidden panel draws none', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    expect(ghost()).not.toBeNull()
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(ghost()).toBeNull()
    resetRunsForTests(); document.body.innerHTML = ''; animateCalls = []
    mount(); await allow(); await resolve()
    expect(ghost()).toBeNull()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('a stalled animation never keeps the picture longer than 400 ms', async () => {
    setFoldForTests(true)
    mount(); await allow(); await resolve()
    expect(ghost()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(FOLD_CAP_MS - 1) })
    expect(ghost()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(2) })
    expect(ghost()).toBeNull()
    expect(FOLD_CAP_MS).toBeLessThanOrEqual(400)
  })
})
