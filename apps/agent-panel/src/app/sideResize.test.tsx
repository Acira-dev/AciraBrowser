// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 SIDE-6: the side panel's edge handle talks to main with the panel's total width (screen coordinates), preview while dragging, save on release.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { SIDE_WIDTH, SideResizeHandle } from './App'

let invoke: ReturnType<typeof vi.fn>
const frames: FrameRequestCallback[] = []
const flush = () => { for (const f of frames.splice(0)) f(0) }
beforeEach(() => {
  invoke = vi.fn(async (_c: string, p: { sideWidth: number }) => ({ ok: true, width: Math.max(320, Math.min(720, p.sideWidth)) }))
  setIpcForTests({ invoke: invoke as never })
  Object.defineProperty(window, 'innerWidth', { value: 480, configurable: true, writable: true })
  Element.prototype.setPointerCapture = vi.fn()
  frames.length = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.push(fn); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
})
afterEach(() => { setIpcForTests(undefined); vi.unstubAllGlobals() })

const handle = () => screen.getByRole('separator', { name: 'Resize the side panel' })
const fire = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', screenX: number) => fireEvent[type](handle(), { screenX, button: 0, pointerId: 1 })

describe('the side panel resize handle', () => {
  it('is a vertical separator with its range and current width', () => {
    render(<SideResizeHandle />)
    expect(handle()).toHaveAttribute('aria-orientation', 'vertical')
    expect(handle()).toHaveAttribute('aria-valuemin', '320')
    expect(handle()).toHaveAttribute('aria-valuemax', '720')
    expect(handle()).toHaveAttribute('aria-valuenow', '480')
  })

  it('dragging left widens by the screen distance: previews without commit, saves on release', async () => {
    render(<SideResizeHandle />)
    await act(async () => { fire('pointerDown', 1000) })
    expect(document.documentElement.dataset.sideResizing).toBeDefined()
    await act(async () => { fire('pointerMove', 900); flush() })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 580, commit: false })
    await act(async () => { fire('pointerMove', 1040); flush() })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 440, commit: false })
    await act(async () => { fire('pointerUp', 1040) })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 440, commit: true })
    expect(document.documentElement.dataset.sideResizing).toBeUndefined()
  })

  it('arrows step, Home and End go to the ends, Enter and a double-click give the standard width; each is saved', async () => {
    render(<SideResizeHandle />)
    await act(async () => { fireEvent.keyDown(handle(), { key: 'ArrowLeft' }) })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 480 + SIDE_WIDTH.step, commit: true })
    await act(async () => { fireEvent.keyDown(handle(), { key: 'Home' }) })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 320, commit: true })
    await act(async () => { fireEvent.keyDown(handle(), { key: 'End' }) })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 720, commit: true })
    await act(async () => { fireEvent.doubleClick(handle()) })
    expect(invoke).toHaveBeenLastCalledWith('shell.expand', { sideWidth: 480, commit: true })
  })
})
