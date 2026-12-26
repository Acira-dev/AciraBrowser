// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13 (the real-AI tester, 320 px: "the pencil moves the pressed row 330 px in one frame when the title turns into a field"): the title turns into a field that stands where the title stood, the press is pinned like an
// expander's (the thread does not follow the change of the card's height), the field takes focus without scrolling anything into view, the cursor is at the end, Enter saves and Esc goes back the same way.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { registerEditedSender } from '../chat/useAgentChat'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const card = (): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: [] } as unknown as Card)
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
  appStore.set(s => ({ ...s, chatId: 'c1' }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('DSNB13: the pencil of the plan card', () => {
  it('the pencil is a pinned press (data-pin: Messages.tsx holds the thread where it is, as for an expander)', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect((document.querySelector('.au-plan__step') as HTMLElement).hasAttribute('data-pin')).toBe(true)
  })

  it('the title becomes a text area (as many lines as the words need), focused with the cursor at the end; Enter saves, Esc goes back', async () => {
    const sent = vi.fn(async () => undefined)
    const off = registerEditedSender('c1', sent) // PENCIL1: the save sends the words as a new message (cardEdit.test.tsx has the whole contract); here it is the chat on screen
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    fireEvent.click(document.querySelector('.au-plan__step') as HTMLElement)
    const field = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(field.tagName).toBe('TEXTAREA')
    expect(document.activeElement).toBe(field)
    expect(field.selectionStart).toBe(field.value.length)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('heading', { level: 3 })).not.toBeNull()
    fireEvent.click(document.querySelector('.au-plan__step') as HTMLElement)
    const again = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(again, { target: { value: 'A new name\nfor the task' } })
    expect(again.value).toBe('A new name for the task') // a title is one line of words: a pasted line break is a space
    fireEvent.keyDown(again, { key: 'Enter' })
    expect(screen.queryByRole('textbox')).toBeNull()
    await waitFor(() => expect(sent).toHaveBeenCalledWith('A new name for the task', 'r1', expect.any(Function)))
    expect(invoke).toHaveBeenCalledWith('chats.rename', { chatId: 'c1', title: 'A new name for the task' })
    off()
  })

  it('the field takes the words\' place: the same font as the row, as many lines as it needs, no box of another size', () => {
    const css = readFileSync(path.join(__dirname, '../../../../src/features/agent-ui/parts.css'), 'utf8')
    const rule = /\.au-plan__input\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toMatch(/field-sizing:\s*content/)
    expect(rule).toMatch(/font:\s*400 13px\/18px/) // 22 Dec 2026, ONE SCALE (the founder: the agent must read as one with the browser): the row's 13 px
    expect(rule).toMatch(/margin:\s*0/)
  })
})

describe('DSNB13 / SEC-R101: "Not now" is a decision made in the press; what is seen leaving is only a picture', () => {
  const notNow = () => screen.getByRole('button', { name: 'Not now' })
  const runBtn = () => screen.getByRole('button', { name: /^Run/ })
  const stops = () => invoke.mock.calls.filter(c => c[0] === 'stop')
  const applies = () => invoke.mock.calls.filter(c => c[0] === 'card.apply')

  it('the stop is sent in the press itself, before any timer; the press is pinned; nothing of the plan is left to press at once', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<PermissionCard card={card()} chatId="c1" interactive />)
      openChange()
      expect(notNow().hasAttribute('data-pin')).toBe(true)
      const real = container.querySelector('.au-plan') as HTMLElement
      fireEvent.click(notNow())
      expect(stops()).toHaveLength(1) // before any timer ran
      const now = container.querySelector('.au-plan') as HTMLElement
      expect(now.hasAttribute('data-leaving')).toBe(true) // nothing of it is left to see or to press, in the same press
      expect(now.hidden && now.hasAttribute('inert')).toBe(true)
      expect(now.querySelector('button')).toBeNull()
      expect(real.isConnected).toBe(false)
      act(() => { vi.advanceTimersByTime(300) })
      expect(stops()).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('Not now then Run in the same tick: the stop is sent once and the card is NOT applied', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    const n = notNow(), r = runBtn()
    act(() => { n.click(); r.click() }) // both before React renders: the button is not disabled yet
    expect(stops()).toHaveLength(1)
    expect(applies()).toHaveLength(0)
  })

  it('Run then Not now in the same tick: the card is applied once and nothing is stopped (the first press wins)', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    const n = notNow(), r = runBtn()
    act(() => { r.click(); n.click() })
    expect(applies()).toHaveLength(1)
    expect(stops()).toHaveLength(0)
    expect(document.querySelector('[data-ghost]')).toBeNull()
  })

  it('Run (or Enter on the Run button) during the fold does nothing', () => {
    vi.useFakeTimers()
    try {
      render(<PermissionCard card={card()} chatId="c1" interactive />)
      openChange()
      const r = runBtn()
      fireEvent.click(notNow())
      r.click(); fireEvent.click(r); fireEvent.keyDown(r, { key: 'Enter' })
      act(() => { vi.advanceTimersByTime(100) })
      expect(applies()).toHaveLength(0)
      expect(stops()).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('the panel is closed or reloaded during the fold: the stop was already sent', () => {
    const { unmount } = render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    fireEvent.click(notNow())
    unmount()
    expect(stops()).toHaveLength(1)
  })

  it('a second Not now, and the pencil\'s save and every edit after Not now, do nothing', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    const n = notNow()
    act(() => { n.click(); n.click() })
    expect(stops()).toHaveLength(1)
    expect(invoke.mock.calls.filter(c => c[0] === 'card.edit' || c[0] === 'chats.rename')).toHaveLength(0)
  })

  it('a leaving card that is still there after 6 s (the stop did not take it away) comes back; nothing was decided by that', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<PermissionCard card={card()} chatId="c1" interactive />)
      openChange()
      fireEvent.click(notNow())
      expect((container.querySelector('.au-plan') as HTMLElement).hasAttribute('data-leaving')).toBe(true)
      act(() => { vi.advanceTimersByTime(6100) })
      expect(container.querySelector('.au-plan[data-leaving]')).toBeNull()
      expect(applies()).toHaveLength(0)
    } finally { vi.useRealTimers() }
  })

  it('reduced motion: the stop is sent at once and no picture is made', () => {
    const { container } = render(<div className="app" data-reduced-motion="true"><PermissionCard card={card()} chatId="c1" interactive /></div>)
    openChange()
    fireEvent.click(notNow())
    expect(stops()).toHaveLength(1)
    expect(container.querySelector('[data-ghost]')).toBeNull()
  })
})
