// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 22 Dec 2026 (the drawing the founder approved on 21 Dec): the plan's first look is its steps, each with its own glyph, and two keys, "Change it" and "Run". "Add a step", what a reading task does,
// "What it may do" and "Not now" are one press away, behind "Change it", in the same box. Opening it decides nothing; Run from the first look runs the same card.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { stepIcon } from './stepIcon'

const card = (over: Partial<Card> = {}): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: [], profiles: [], hiddenDefaults: 0, state: 'draft', rows: [], reading: true,
  plan: ['Look through the sea prints', 'Keep the best three under €90', 'Choose a frame that fits a hallway', 'Order it, after your OK to pay'],
  ...over,
})
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the plan, first look', () => {
  it('Not now and the pencil are one press away on the first look, as in 14.11', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    fireEvent.click(screen.getByTestId('card-notnow'))
    expect(invoke.mock.calls.some(c => c[0] === 'card.apply')).toBe(false)
  })
  it('shows the steps with their own glyphs and only Change it and Run', () => {
    const { container } = render(<PermissionCard card={card()} chatId="c1" interactive />)
    const icons = [...container.querySelectorAll('.au-plan__step [data-icon]')].map(i => i.getAttribute('data-icon'))
    expect(icons).toEqual(['search', 'scale', 'frame', 'bag'])
    expect(container.querySelector('.au-plan__dot')).toBeNull()
    expect(screen.getByRole('button', { name: 'Change it' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy()
    expect(screen.getByTestId('card-notnow').textContent).toBe('Not now') // 14.11's one press, as a quiet link
    expect(screen.getByTestId('card-pencil')).toBeTruthy() // the task's own words, always
    for (const gone of ['Add a step', 'What it may do', 'Press a step to change it', 'Searches the web']) expect(screen.queryByText(gone)).toBeNull()
    expect(screen.queryByTestId('card-options-toggle')).toBeNull()
    expect(screen.queryByTestId('card-reading-only')).toBeNull()
  })
  it('Change it opens the plan that can be changed, and decides nothing', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    fireEvent.click(screen.getByRole('button', { name: 'Change it' }))
    for (const shown of ['Not now', 'Add a step', 'Press a step to change it', 'Searches the web']) expect(screen.getByText(shown)).toBeTruthy()
    expect(screen.getByTestId('card-options-toggle')).toBeTruthy()
    expect(screen.getByTestId('card-reading-only')).toBeTruthy()
    expect(invoke.mock.calls.some(c => c[0] === 'card.apply' || c[0] === 'stop')).toBe(false)
  })
  it('pressing a step opens it for rewriting in the plan that can be changed', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    fireEvent.click(screen.getByText('Keep the best three under €90'))
    expect((document.querySelector('input.au-plan__input') as HTMLInputElement).value).toBe('Keep the best three under €90')
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy()
  })
  it('Run from the first look applies the card', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(invoke.mock.calls.some(c => c[0] === 'card.apply')).toBe(true)
  })
  it('a step with words of no known kind has the plain list glyph', () => {
    expect(stepIcon('Wait for the answer')).toBe('clock')
    expect(stepIcon('Zzz')).toBe('list')
    expect(stepIcon('Send the room request to Harbour Rooms')).toBe('mail')
  })
})
