// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B15: the page picture behind a payment question leaves with the chat coming back: it stays mounted (data-leaving, no data-on) for the length of the fade after the question is answered, then goes.
import { act, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PayStage, STAGE_FADE_MS, stageLeaveMs } from './PayStage'

const state = vi.hoisted(() => ({ src: undefined as string | undefined, soft: 'data:image/png;base64,AAAA' }))
vi.mock('../state/runs', () => ({ pendingApprovalIds: () => (state.src ? ['a'] : []), useActiveRun: () => ({ approvals: { a: { request: { actionClass: 'payment_entry', runId: 'r', frameSeq: 1 } } } }) }))
vi.mock('../approvals/shape', () => ({ shapeOf: () => 'pay' }))
vi.mock('../ipc/frames', () => ({ frameUrl: () => state.src }))
vi.mock('../state/app', () => ({ useApp: () => true }))
const motion = vi.hoisted(() => ({ moves: true, pace: 1 }))
vi.mock('@browser/features/agent-ui/motion', () => ({ moves: () => motion.moves, pace: () => motion.pace }))
afterEach(() => { vi.useRealTimers(); state.src = undefined; motion.moves = true; motion.pace = 1 })

describe('the picture behind a payment question', () => {
  const setup = async () => {
    vi.useFakeTimers()
    // the soft picture is drawn from a canvas: stand it in
    class Img { onload: (() => void) | null = null; naturalWidth = 10; naturalHeight = 10; crossOrigin = ''; set src(_v: string) { queueMicrotask(() => this.onload?.()) } }
    vi.stubGlobal('Image', Img)
    HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {}, imageSmoothingQuality: 'high' })) as never
    HTMLCanvasElement.prototype.toDataURL = (() => state.soft) as never
    state.src = 'http://frames/1'
    const ui = (chat = 'c') => <div className="ap-chat"><PayStage chatId={chat} /></div>
    const view = render(ui())
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    return { view, ui }
  }
  it('leaves with the fade: the SAME element stays in the frame the question is answered, loses data-on only, keeps the chat flag, then goes', async () => {
    const { view, ui } = await setup()
    const first = view.container.querySelector('.ap-stage')!
    expect(first.hasAttribute('data-on')).toBe(true)
    expect(view.container.querySelector('.ap-chat')!.getAttribute('data-stage')).toBe('on')
    state.src = undefined
    view.rerender(ui())
    const after = view.container.querySelector('.ap-stage')
    expect(after, 'not removed in the first render').toBe(first) // the very same node, nothing drawn again from opacity 0
    expect(after!.hasAttribute('data-on')).toBe(false)
    expect(after!.hasAttribute('data-leaving')).toBe(true)
    expect(after!.querySelector('img')).toBeTruthy()
    expect(view.container.querySelector('.ap-chat')!.hasAttribute('data-stage')).toBe(true) // the chat's own fade back runs meanwhile (look.css)
    expect(view.container.querySelector('.ap-chat')!.getAttribute('data-stage')).not.toBe('on')
    act(() => { vi.advanceTimersByTime(stageLeaveMs() + 5) })
    expect(view.container.querySelector('.ap-stage')).toBeNull()
    expect(view.container.querySelector('.ap-chat')!.hasAttribute('data-stage')).toBe(false)
  })
  it('a question that comes back while the picture is still leaving keeps the same element on again', async () => {
    const { view, ui } = await setup()
    const first = view.container.querySelector('.ap-stage')!
    state.src = undefined; view.rerender(ui())
    state.src = 'http://frames/1'; view.rerender(ui())
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(view.container.querySelector('.ap-stage')).toBe(first)
    expect(first.hasAttribute('data-on')).toBe(true)
  })
  it('the held picture never crosses into another chat: a chat switch while it leaves drops it at once', async () => {
    const { view, ui } = await setup()
    state.src = undefined; view.rerender(ui())
    expect(view.container.querySelector('.ap-stage')).toBeTruthy()
    view.rerender(ui('other'))
    expect(view.container.querySelector('.ap-stage')).toBeNull()
    expect(view.container.querySelector('.ap-chat')!.hasAttribute('data-stage')).toBe(false)
    view.rerender(ui('c')) // and coming back to the first chat does not bring it back
    expect(view.container.querySelector('.ap-stage')).toBeNull()
  })
  it('the wait follows the browser\'s speed: slower keeps it longer, and with reduced motion or Off there is no wait at all', async () => {
    motion.pace = 0.5
    expect(stageLeaveMs()).toBe(Math.round(STAGE_FADE_MS * 0.5) + 40)
    motion.pace = 1
    const { view, ui } = await setup()
    motion.moves = false // reduced motion / Off
    state.src = undefined; view.rerender(ui())
    expect(view.container.querySelector('.ap-stage'), 'gone in the same render').toBeNull()
  })
  it('the chat window has the same 460 ms fade both ways', () => {
    const css = readFileSync(path.resolve(__dirname, '../ui/look.css'), 'utf8')
    expect(css).toMatch(/\.ap-chat\[data-stage\] > \.ap-chat__window \{ transition: opacity calc\(460ms/)
    expect(css).toMatch(/\.ap-stage \{[^}]*transition: opacity calc\(460ms/)
    expect(STAGE_FADE_MS).toBe(460)
  })
})
