// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ESC_ARM_MS, handleKeyDown, resetEscForTests } from '../app/keyboard'
import type { TabsListItem } from '../ipc/types'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Composer, type ComposerProps } from './Composer'
import { composerStops } from './ChatView'

const tabs: TabsListItem[] = [
  { tabId: 't1', profileId: 'p', url: 'https://mail.example.com/inbox', title: 'Inbox - Gmail', visible: true },
  { tabId: 't2', profileId: 'p', url: 'https://bluebottle.com/', title: 'Blue Bottle Coffee', visible: false },
]

function Harness(props: Partial<ComposerProps> & { initial?: string }) {
  const [value, setValue] = useState(props.initial ?? '')
  return (
    <Composer
      value={value} onChange={setValue} busy={false} onSubmit={props.onSubmit ?? (() => undefined)} onStop={props.onStop ?? (() => undefined)}
      tabs={tabs} attached={[]} onToggleTab={props.onToggleTab ?? (() => undefined)} skills={props.skills ?? []} onPickSkill={props.onPickSkill ?? (() => undefined)}
      onClearTag={() => undefined} onClearSkill={() => undefined} {...props}
    />
  )
}
const box = () => screen.getByLabelText('Message to Acira') as HTMLTextAreaElement

describe('Composer', () => {
  it('Enter sends, Shift+Enter does not, and an IME composition Enter does not', () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} initial="Compare prices" />)
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('Compare prices')
  })

  it('does not send an empty message', () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} initial="   " />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('while a run is active: an empty draft shows Stop, a typed draft queues on Enter', () => {
    const onStop = vi.fn()
    const onSubmit = vi.fn()
    const { rerender } = render(<Composer value="" onChange={() => undefined} busy onSubmit={onSubmit} onStop={onStop} tabs={tabs} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(box().placeholder).toBe("Add a message for when it's done…")
    rerender(<Composer value="also check store C" onChange={() => undefined} busy onSubmit={onSubmit} onStop={onStop} tabs={tabs} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Queue message' })).toBeInTheDocument()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('also check store C')
  })

  it('typing @ opens the tab picker; Enter attaches the highlighted tab and removes the @', () => {
    const onToggleTab = vi.fn()
    render(<Harness onToggleTab={onToggleTab} />)
    fireEvent.change(box(), { target: { value: '@', selectionStart: 1 } })
    const list = screen.getByRole('listbox', { name: 'Attach a tab' })
    expect(list.querySelectorAll('li')).toHaveLength(2)
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onToggleTab).toHaveBeenCalledWith(expect.objectContaining({ tabId: 't2' }))
    expect(box().value).toBe('')
  })

  it('Esc inside the tab picker closes the picker and does not reach the panel-level Stop handler', () => {
    const outer = vi.fn()
    window.addEventListener('keydown', outer)
    render(<Harness />)
    fireEvent.change(box(), { target: { value: '@', selectionStart: 1 } })
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(outer).not.toHaveBeenCalled()
    window.removeEventListener('keydown', outer)
  })

  it('STP-1: the first Esc of a running task shows "Press Esc again to stop" in the composer row for 2 seconds, then it is gone', () => {
    vi.useFakeTimers()
    try {
      resetRunsForTests(); resetEscForTests()
      appStore.set(s => ({ ...s, chatId: 'c1', replayRunId: undefined, activityRunId: undefined, settings: {} }))
      ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'running' }])
      render(<Harness busy />)
      expect(screen.queryByText('Press Esc again to stop')).toBeNull()
      act(() => handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
      expect(screen.getByText('Press Esc again to stop')).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(ESC_ARM_MS + 50) })
      expect(screen.queryByText('Press Esc again to stop')).toBeNull()
    } finally { resetEscForTests(); resetRunsForTests(); vi.useRealTimers() }
  })

  it('R101 E6: while a run is live (an answer streaming or a task working) the words go to the queue', () => {
    const { rerender } = render(<Harness busy answering />)
    expect(box().placeholder).toBe("Add a message for when it's done…")
    rerender(<Harness busy />)
    expect(box().placeholder).toBe("Add a message for when it's done…")
  })

  it('ATT-2: a tab in the picker shows its host and path, so three tabs of one site can be told apart', () => {
    const same: TabsListItem[] = [1, 2, 3].map(n => ({ tabId: `s${n}`, profileId: 'p', url: `https://docs.example.com/guide/step-${n}?utm=1`, title: 'Install guide', visible: false }))
    render(<Harness tabs={same} />)
    fireEvent.change(box(), { target: { value: '@', selectionStart: 1 } })
    const subs = Array.from(document.querySelectorAll('.ap-mention__sub')).map(el => el.textContent)
    expect(subs).toEqual(['docs.example.com/guide/step-1', 'docs.example.com/guide/step-2', 'docs.example.com/guide/step-3'])
  })

  it('/ at the start lists skills and picking one tags the composer', () => {
    const onPickSkill = vi.fn()
    render(<Harness skills={[{ id: 's1', name: 'Morning news' }, { id: 's2', name: 'Price check' }]} onPickSkill={onPickSkill} />)
    fireEvent.change(box(), { target: { value: '/', selectionStart: 1 } })
    expect(screen.getByRole('listbox', { name: 'Skills' }).querySelectorAll('li')).toHaveLength(2)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onPickSkill).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }))
  })

  it('is disabled with "Connect a model" copy when no model is connected', () => {
    render(<Harness disabled />)
    expect(box()).toBeDisabled()
    expect(box().placeholder).toBe('Connect a model to start')
  })

  it('the design of 21 Dec: what is attached, the words, then one row: +, the AI, the mode, the one key; what opens lies above them (DOM order is the visual order)', () => {
    const { container } = render(<Harness modeButton={open => <button type="button" onClick={() => open.onToggle()}>Mode</button>} modeSheet={() => <p>The three modes</p>} />)
    const main = container.querySelector('.ap-composer__main')!, field = main.querySelector('textarea')!, row = main.querySelector('.ap-composer__row')!
    expect(main.querySelector('.ap-composer__context')!.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(field.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row.querySelector('.ap-plus__btn')).not.toBeNull()
    expect(row.lastElementChild!.matches('.au-send') || !!row.lastElementChild!.querySelector('.au-send')).toBe(true)
    // MOTION.md: a menu is a sibling above; the words and the row are the same elements before, while it is open and after, and what was typed stays
    fireEvent.change(field, { target: { value: 'half a thought' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mode' }))
    const sheet = container.querySelector('[data-sheet="mode"]')!
    expect(sheet.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(container.querySelector('.ap-plus__btn')!)
    expect(container.querySelector('[data-sheet="mode"]')).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-sheet="plus"]')!.hidden).toBe(false)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(container.querySelector<HTMLElement>('[data-sheet="plus"]')!.hidden).toBe(true)
    expect(container.querySelector('.ap-composer__main')).toBe(main)
    expect(main.querySelector('textarea')).toBe(field)
    expect(field.value).toBe('half a thought')
  })

  it('98 D23: the send slot is Send while the plan card waits (awaiting_rules), Stop in every other live state', () => {
    expect(composerStops('awaiting_rules')).toBe(false)
    for (const s of ['planning', 'running', 'quarantined', 'awaiting_approval', 'user_control', 'stopping']) expect(composerStops(s), s).toBe(true)
    for (const s of ['done', 'stopped', 'error', 'interrupted', undefined]) expect(composerStops(s), String(s)).toBe(false)
    // with the plan card open the composer offers Send (refine the rules), not Stop
    render(<Harness busy={composerStops('awaiting_rules')} discussRules initial="" />)
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(box().placeholder).toBe('Or just tell me what to change')
  })
})
