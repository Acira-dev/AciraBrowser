// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Row 17 (25 Dec 2026), seen in films of the real app: what opens well also closes well. (1) "Not now" on the limit card: its words went in one frame and an empty box closed after them; it now leaves as every question in the
// box does. (2) "Cancel" in the payment step: the key stood above the step at once and all three cards jumped by its height; the step now closes over the key's place, to the key's height. The picture is the film's to judge:
// here is only what the films cannot keep: which motion is asked for, from which height to which, and that a press in the middle never leaves a step that cannot be seen.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const box = vi.hoisted(() => ({ leaves: vi.fn() }))
vi.mock('@browser/features/agent-ui/motion', async original => ({ ...await original<object>(), ...box, moves: () => true, pace: () => 1 }))
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { PlansPage, resetPlansForTests } from './PlansPage'
import { resetGateForTests, setGateSnapshot } from './gate'
import { resultLineStore } from './payResult'
import { LowTasksLine, TaskGateCards, showNoneLeft } from './TaskGateCards'
import { initialSnapshot, type AccountSnapshot } from './model'

const free = (left: number): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'none' }, billing: { subscribedPlan: 'free', canManageBilling: false, cancelAtPeriodEnd: false, plansAvailable: ['plus', 'pro'] },
    guardCredits: { limit: 400, used: 400 - left * 20, held: 0, left: left * 20, factor: 20, periodStart: 1, periodEnd: Date.now() + 86_400_000 }, fetchedAt: Date.now(), reachable: true } as unknown as AccountSnapshot
}
type Run = { el: Element; frames: Keyframe[]; cancel: ReturnType<typeof vi.fn>; onfinish: (() => void) | null }
let runs: Run[]
const KEY = 36, GAP = 6, STEP = 170
beforeEach(() => {
  runs = []; box.leaves.mockClear()
  resetGateForTests(); resetPlansForTests()
  vi.stubGlobal('IntersectionObserver', undefined)
  Element.prototype.animate = function (this: Element, frames: unknown) { const run: Run = { el: this, frames: frames as Keyframe[], cancel: vi.fn(() => { runs = runs.filter(r => r !== run) }), onfinish: null }; runs.push(run); return run as unknown as Animation }
  Element.prototype.getAnimations = function (this: Element) { return runs.filter(r => r.el === this) as unknown as Animation[] }
  // the foot of a card as it is laid out: the key, then the step under it
  const isStep = (n: Element) => n.classList.contains('ap-plan-buy'), isKey = (n: Element) => n.classList.contains('ap-plan-go') && !!n.parentElement?.classList.contains('ap-plan-card__foot')
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { const top = isStep(this) && this.previousElementSibling ? KEY + GAP : 0, h = isStep(this) ? STEP : isKey(this) ? KEY : 0; return { top, bottom: top + h, height: h, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => null } as DOMRect })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return isStep(this) ? STEP : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('ap-plan-go') ? KEY : 0 })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setIpcForTests(undefined); delete (Element.prototype as Partial<Element>).animate; delete (Element.prototype as Partial<Element>).getAnimations })

describe('the limit card', () => {
  it('leaves as the question and the error do, its words with it and the message line under it untouched; another try while it stands is no leaving', () => {
    setGateSnapshot(free(0), true)
    render(<TaskGateCards chatId="c1" busy={false} />)
    const card = screen.getByTestId('no-tasks-left')
    act(() => showNoneLeft())
    const again = screen.getByTestId('no-tasks-left')
    expect(again).not.toBe(card) // drawn anew: it is read out again
    expect(box.leaves).not.toHaveBeenCalled()
    const sign = runs.filter(r => r.el === again); expect(sign).toHaveLength(1)
    expect(sign[0]!.frames.some(f => 'opacity' in f)).toBe(false) // never blank for a moment
    fireEvent.click(screen.getByTestId('no-tasks-not-now'))
    expect(screen.queryByTestId('no-tasks-left')).toBeNull()
    expect(box.leaves).toHaveBeenCalledTimes(1); expect(box.leaves).toHaveBeenLastCalledWith(again, undefined, true) // the card that stood, with its words, not an empty place; what is under it stays
  })
})

describe('the line over the words', () => {
  // the air above it as the real style sheets give it: the row's own and the box's
  const sheet = (file: string) => readFileSync(resolve(__dirname, file), 'utf8')
  const css = `${sheet('../../../../../src/features/agent-ui/parts.css')}\n${sheet('../../ui/look.css')}\n${sheet('../../chat/composer.css')}\n${sheet('account.css')}`
  const chat = (o: { surface?: string; card?: boolean; notice?: boolean; before?: boolean } = {}) => render(
    <div className="app"><style>{css}</style><div className="ap-app" data-surface={o.surface ?? 'panel'}><footer className="ap-dock"><div className="au-box">
      <div className={`au-box__in ap-slot${o.card === false ? '' : ' ap-ask'}`} data-testid="in" data-notice={o.notice ? 'error' : undefined}>{o.before && <div />}<TaskGateCards chatId="c1" busy={false} /><LowTasksLine /><div className="ap-composer" /></div>
    </div></footer></div></div>)
  const air = (row: string) => Number.parseFloat(getComputedStyle(screen.getByTestId(row)).paddingTop) + Number.parseFloat(getComputedStyle(screen.getByTestId('in')).paddingTop)
  const under = (row: string) => getComputedStyle(screen.getByTestId(row)).paddingBottom
  afterEach(() => resultLineStore.set(null))
  it('once the limit card is gone it has the air it has in the plain box; under the card nothing changes, and the words under it keep their distance', () => {
    setGateSnapshot(free(0), true)
    resultLineStore.set({ id: 1, text: 'You\u2019re in. 400 credits this month.' })
    chat(); act(() => showNoneLeft())
    expect(screen.getByTestId('no-tasks-left').nextElementSibling).toBe(screen.getByTestId('payment-result'))
    expect(air('payment-result')).toBe(4) // the card stands over it and brings the air
    fireEvent.click(screen.getByTestId('no-tasks-not-now'))
    expect(air('payment-result')).toBe(14); expect(under('payment-result')).toBe('4px')
  })
  it('the welcome, the result of a payment and the few tasks left are one row: the same air in the plain box, over a card, over an error and on the full page', () => {
    for (const row of ['payment-result', 'tasks-low']) for (const [o, want] of [[{ card: false }, 14], [{}, 14], [{ notice: true }, 14], [{ before: true }, 4], [{ surface: 'page' }, 16], [{ surface: 'page', card: false }, 16]] as const) {
      setGateSnapshot(free(1), true)
      resultLineStore.set(row === 'payment-result' ? { id: 2, text: 'You\u2019re on Plus.' } : null)
      const { unmount } = chat(o)
      expect([row, o, air(row)]).toEqual([row, o, want])
      unmount()
    }
  })
})

describe('the payment step', () => {
  const open = async () => {
    const state = free(12)
    setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (name === 'account.state' || name === 'account.refresh' ? state : name === 'account.info' ? { configured: true } : { ok: true })) as unknown as IpcClient['invoke'] })
    render(<PlansPage />)
    const plus = () => document.querySelector<HTMLElement>('[data-plan="plus"]')!
    await waitFor(() => expect(within(plus()).getByRole('button', { expanded: false })).toBeEnabled())
    fireEvent.click(within(plus()).getByRole('button', { expanded: false }))
    return { plus, step: () => runs.find(r => r.el === screen.queryByTestId('buy-step')) }
  }
  const px = (v: unknown) => Number.parseFloat(String(v))
  it('opens from the height of the key that was pressed and closes over its place, so no card changes its height in one frame', async () => {
    const { plus, step } = await open()
    expect([px(step()!.frames[0]!.height), px(step()!.frames.at(-1)!.height)]).toEqual([KEY, STEP])
    expect(document.querySelectorAll('.ap-plan-card [data-kind="main"]')).toHaveLength(1) // the open step's own key is the one main key
    runs = []
    fireEvent.click(within(screen.getByTestId('buy-step')).getByRole('button', { name: 'Cancel' }))
    const f = step()!.frames, key = plus().querySelector<HTMLElement>('.ap-plan-card__foot > .ap-plan-go')!
    // the foot's height = the key + the gap + the step's margin + the step: at first what it was, at the end what stays
    expect(KEY + GAP + px(f[0]!.marginTop) + px(f[0]!.height)).toBe(STEP)
    expect(KEY + GAP + px(f.at(-1)!.marginTop) + px(f.at(-1)!.height)).toBe(KEY)
    expect(f.at(-1)!.opacity).toBe(0)
    expect(runs.find(r => r.el === key)!.frames[0]!.opacity).toBe(0) // the key's words come under it
    expect(screen.getByTestId('buy-step')).toHaveAttribute('inert') // nothing in a step that leaves can still be pressed
    await waitFor(() => expect(key).toHaveFocus())
    act(() => step()!.onfinish!())
    expect(screen.queryByTestId('buy-step')).toBeNull()
  })
  it('chosen again while it still closes: the closing ends, the step goes on to its whole height', async () => {
    const { plus, step } = await open()
    fireEvent.click(within(screen.getByTestId('buy-step')).getByRole('button', { name: 'Cancel' }))
    const closing = step()!
    fireEvent.click(plus().querySelector<HTMLElement>('.ap-plan-card__foot > .ap-plan-go')!)
    expect(closing.cancel).toHaveBeenCalled()
    expect(px(step()!.frames.at(-1)!.height)).toBe(STEP)
    expect(screen.getByTestId('buy-step')).not.toHaveAttribute('inert')
  })
})
