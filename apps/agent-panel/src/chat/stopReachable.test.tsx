// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// STOP HIDDEN (review, B5/B6, C10, A1): Stop is never absent while a task runs (ruled 12 Dec 2026). A sheet that takes the whole box ("Your AI", "This page")
// keeps Stop and Take over reachable by mouse and keyboard; Esc closes the sheet first and never counts towards the Esc-twice that stops a task;
// "Choose another AI" opens the AI list without stopping anything; Esc is not swallowed while the header menu plays its leave.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleKeyDown, resetEscForTests } from '../app/keyboard'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Composer, type ComposerProps } from './Composer'
import { openComposerSheet } from './sheetRequest'

function Harness(props: Partial<ComposerProps>) {
  const [value, setValue] = useState('')
  return (
    <Composer
      value={value} onChange={setValue} busy={false} onSubmit={() => undefined} onStop={props.onStop ?? (() => undefined)}
      tabs={[{ tabId: 't1', profileId: 'p', url: 'https://shop.example/', title: 'Shop', visible: true }]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined}
      onClearTag={() => undefined} onClearSkill={() => undefined}
      aiButton={p => <button type="button" data-model-chip="" aria-expanded={p.open} onClick={() => p.onToggle()}>Claude</button>}
      aiSheet={p => <div role="group" aria-label="Your AI"><button type="button" onClick={p.onBack}>Back</button></div>}
      pageButton={p => <button type="button" aria-expanded={p.open} onClick={() => p.onToggle()}>Shop</button>}
      pageSheet={p => <div role="group" aria-label="This page"><button type="button" onClick={p.onBack}>Back</button></div>}
      {...props}
    />
  )
}
const running = () => {
  resetRunsForTests(); resetEscForTests()
  appStore.set(s => ({ ...s, chatId: 'c1', replayRunId: undefined, activityRunId: undefined, settings: {} }))
  ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'running' }])
}
const visible = (el: Element | null) => { for (let n = el as HTMLElement | null; n; n = n.parentElement) if (n.hidden) return false; return !!el }
afterEach(() => { resetEscForTests(); resetRunsForTests(); vi.useRealTimers() })

describe('STOP HIDDEN: a sheet that takes the box keeps Stop', () => {
  for (const [name, opens] of [['Your AI', 'Claude'], ['This page', 'Shop']] as const) {
    it(`"${name}" open while a task runs: Stop and Take over stay visible and press`, () => {
      running()
      const onStop = vi.fn()
      render(<Harness busy onStop={onStop} rowEnd={<button type="button">Take over</button>} />)
      fireEvent.click(screen.getByRole('button', { name: opens }))
      expect(screen.getByRole('group', { name })).toBeInTheDocument()
      const stop = screen.getAllByRole('button', { name: 'Stop' }).find(visible)
      expect(stop, 'a visible Stop').toBeTruthy()
      expect(screen.getAllByRole('button', { name: 'Take over' }).filter(visible)).toHaveLength(1)
      fireEvent.click(stop!)
      expect(onStop).toHaveBeenCalledTimes(1)
    })
  }
  it('with no task the sheet takes the whole box as before (no Stop row)', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Claude' }))
    expect(screen.queryAllByRole('button', { name: 'Stop' }).filter(visible)).toHaveLength(0)
  })
  it('Esc closes the sheet first and never arms or fires the Esc-twice Stop', () => {
    running()
    const onStop = vi.fn()
    render(<Harness busy onStop={onStop} />)
    act(() => handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))) // armed: "Press Esc again to stop"
    expect(screen.getByText('Press Esc again to stop')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Claude' }))
    fireEvent.keyDown(document.body, { key: 'Escape' }) // closes the sheet: it does not stop, and it disarms
    expect(screen.queryByRole('group', { name: 'Your AI' })).toBeNull()
    expect(screen.queryByText('Press Esc again to stop')).toBeNull()
    expect(appStore.get().chatId).toBe('c1')
  })
})

describe('STOP HIDDEN: "Choose another AI" opens the list and stops nothing', () => {
  it('openComposerSheet("ai") opens the AI sheet without pressing the model key', () => {
    render(<Harness busy />)
    act(() => openComposerSheet('ai'))
    expect(screen.getByRole('group', { name: 'Your AI' })).toBeInTheDocument()
  })
  it('the focus moves into the sheet it opened, so the next Esc closes it', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] })
    render(<><button type="button">Elsewhere</button><Harness busy /></>)
    screen.getByRole('button', { name: 'Elsewhere' }).focus()
    act(() => openComposerSheet('ai'))
    act(() => { vi.advanceTimersToNextFrame() })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Your AI' })).toBeNull()
  })
  it('WorkLog: the action asks for the sheet and never calls stopChat or clicks the chip', () => {
    const src = readFileSync(path.resolve(__dirname, '../run/WorkLog.tsx'), 'utf8')
    const body = src.slice(src.indexOf('const another = ()'), src.indexOf('return (', src.indexOf('const another = ()')))
    expect(body).toContain("openComposerSheet('ai')")
    expect(body).not.toMatch(/stopChat|\.click\(\)/)
  })
})

describe('STOP HIDDEN: Esc is not swallowed while the header menu plays its leave', () => {
  it('a menu that is leaving (inert) is not an open layer: Esc arms Stop at once', () => {
    running()
    const menu = document.createElement('div'); menu.className = 'au-top ap-hmore__menu'; menu.setAttribute('data-open', ''); menu.setAttribute('inert', '')
    document.body.appendChild(menu)
    try {
      const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      act(() => handleKeyDown(e))
      expect(e.defaultPrevented).toBe(true)
      render(<Harness busy />)
      expect(screen.getByText('Press Esc again to stop')).toBeInTheDocument()
    } finally { menu.remove() }
  })
})
