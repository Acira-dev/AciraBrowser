// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 final (founder question: "why have Ask first / Act freely if the card appears anyway?"): the posture decides whether the task card shows, and says so:
//   the posture menu's lines, and ONE quiet line on the card, "You see this because you're on Ask first.", whose "Ask first" opens that menu.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore, patchPrefs } from '../state/app'
import { useState } from 'react'
import { ModeButton, ModeSheet, openPostureMenu, POSTURE_LINE } from '../chat/ChipRow'
import { PermissionCard } from './PermissionCard'
import { openMay } from './testMay'

/** the mode's button and its sheet, as the message box holds them */
function Mode({ posture }: { posture: 'ask_first' | 'read_only' }) {
  const [open, setOpen] = useState(false)
  return <><ModeButton posture={posture} open={open} onToggle={next => setOpen(o => next ?? !o)} />{open && <ModeSheet posture={posture} onChange={() => undefined} onDone={() => setOpen(false)} />}</>
}

const card = (): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://shop.test'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine',
  rows: [{ rule: { id: 'r1', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0 }, provenance: 'acira_default', suggested: false }],
})

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  appStore.set(s => ({ ...s, chatId: 'c1', settingsSection: undefined }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the posture and the task card say the same thing', () => {
  it('the three lines say when the plan card appears', () => {
    expect(POSTURE_LINE).toEqual({
      read_only: 'Reads and answers. Never clicks or types.',
      ask_first: 'Shows you the plan and its rules before it acts.',
      skip_confirmations: 'Starts right away, no plan card. Payments and passwords still ask you.',
    })
  })

  it('on Ask first the card says why it is there, once, and its "Ask first" opens the posture menu', () => {
    patchPrefs('c1', { posture: 'ask_first' })
    render(<><Mode posture="ask_first" /><PermissionCard card={card()} chatId="c1" interactive /></>)
    openMay()
    const line = screen.getByTestId('card-because')
    expect(line).toHaveTextContent('You see this because you’re on Ask first.')
    expect(screen.queryByRole('menuitemradio', { name: /Act freely/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask first' }))
    expect(screen.getByRole('menuitemradio', { name: /Act freely/ })).toHaveTextContent('Starts right away, no plan card. Payments and passwords still ask you.')
    expect(screen.getByRole('menuitemradio', { name: /Ask first/ })).toHaveTextContent('Shows you the plan and its rules before it acts.')
  })

  it('with no posture menu on screen the link goes to the settings that hold the default instead of doing nothing', () => {
    patchPrefs('c1', { posture: 'ask_first' })
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    expect(openPostureMenu()).toBe(false)
    openMay()
    fireEvent.click(screen.getByRole('button', { name: 'Ask first' }))
    expect(appStore.get().settingsSection).toBe('behaviour')
  })

  it('on Act freely and Read only no task card is raised, and a card that is on screen does not claim the posture asked for it', () => {
    for (const posture of ['skip_confirmations', 'read_only'] as const) {
      patchPrefs('c1', { posture })
      const { unmount } = render(<PermissionCard card={card()} chatId="c1" interactive />)
      expect(screen.queryByTestId('card-because')).toBeNull()
      unmount()
    }
  })

  it('a card that goes from draft to applied, covered or superseded keeps rendering (the hook runs before every early return: "This chat couldn’t be shown" otherwise)', () => {
    patchPrefs('c1', { posture: 'ask_first' })
    const { rerender, container } = render(<PermissionCard card={card()} chatId="c1" interactive />)
    openMay()
    expect(screen.getByTestId('card-because')).toBeInTheDocument()
    for (const state of ['applied', 'covered', 'superseded'] as const) {
      expect(() => rerender(<PermissionCard card={{ ...card(), state }} chatId="c1" interactive />)).not.toThrow()
      expect(screen.queryByTestId('card-because')).toBeNull()
      rerender(<PermissionCard card={card()} chatId="c1" interactive />)
    }
    expect(container).toBeTruthy()
  })

  it('the open event is answered by the chip (handled) and ignored when nothing listens', () => {
    expect(openPostureMenu()).toBe(false)
    render(<Mode posture="read_only" />)
    let handled = false
    act(() => { handled = openPostureMenu() })
    expect(handled).toBe(true)
    expect(screen.getByRole('menuitemradio', { name: /Read only/ })).toBeInTheDocument()
  })
})
