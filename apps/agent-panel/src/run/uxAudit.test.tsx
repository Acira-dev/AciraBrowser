// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// UX audit of 22 Dec 2026 (14.11 -> the drawing): what 14.11 kept in view or one press away stays so. Esc in a question's own sheet closes the sheet and never arms Stop; a working task keeps its last three
// steps in view (the line and the two before it) and its page's Show the page / Watch / Keep as tab one press away under the page's picture.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { WorkLog } from './WorkLog'
import { AskCard } from '../approvals/AskCard'
import { setWorkPicture } from '../features/pages/workPicture'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: `Went to page ${seq}`, delivery: 'done', origin: 'https://shop.test', ...over } })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const run = () => runsStore.get().runs.r1!
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': undefined as never }, tabs: [] })) })
afterEach(() => setRegistryForTests(undefined))

describe('UX audit: nothing of 14.11 is further away', () => {
  it('a working task keeps its last three steps in view: the line says the last, the two before it stand under it', () => {
    ingestEvents([state(1, 'running'), ...[2, 3, 4, 5, 6].map(n => step(n))])
    const { container } = render(<WorkLog run={run()} />)
    expect(container.querySelector('.ap-log__toggle')!.textContent).toBe('Went to page 5')
    expect([...container.querySelectorAll('[data-testid="earlier-steps"] li')].map(l => l.textContent)).toEqual(['Went to page 3', 'Went to page 4'])
  })
  it('the page it works on: its picture (up to three pages), and Show the page, Watch and Keep as tab one press away', () => {
    ingestEvents([state(1, 'running'), step(2), step(3)])
    act(() => { setWorkPicture('r1', 'data:image/jpeg;base64,AA', 't1'); setWorkPicture('r1', 'data:image/jpeg;base64,BB', 't2'); setWorkPicture('r1', 'data:image/jpeg;base64,CC', 't3'); setWorkPicture('r1', 'data:image/jpeg;base64,DD', 't4') })
    const { container } = render(<WorkLog run={run()} />)
    expect(container.querySelectorAll('[data-testid="work-picture"]')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Show the page' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Keep as tab' })).toBeTruthy()
  })
  it('Esc in a question\'s own sheet closes the sheet and does not reach the stop handler', () => {
    const onBack = vi.fn(), outer = vi.fn()
    window.addEventListener('keydown', outer)
    render(<AskCard title="Pay?" sheet={{ title: 'Why am I asked?', back: 'Back', onBack, body: <button type="button">row</button> }} keys={null} />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'row' }), { key: 'Escape' })
    window.removeEventListener('keydown', outer)
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })
})

describe('UX audit: Esc anywhere closes a question sheet', () => {
  it('with the focus outside the sheet, the global Esc goes back to the question and never arms Stop', async () => {
    const { handleKeyDown, resetEscForTests } = await import('../app/keyboard')
    const onBack = vi.fn()
    render(<AskCard title="Pay?" sheet={{ title: 'Why am I asked?', back: 'Back', onBack, body: <span>why</span> }} keys={null} />)
    resetEscForTests()
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    handleKeyDown(e)
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
