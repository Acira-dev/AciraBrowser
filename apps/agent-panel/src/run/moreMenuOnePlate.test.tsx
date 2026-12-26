// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// review C2: More > Send to / Save as skill opened its form in a second plate while the menu's own was still leaving (two plates showed), and a second press on More opened the menu again
// instead of closing. ONE plate now: the menu turns into the form in place, and a second press on the key closes it.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setRegistryForTests, type Registry } from '../app/registry'
import { MoreMenu } from './MoreMenu'
import type { RunView } from '../state/runs'

const SendTo = ({ view, onOpen, onClose }: { view: 'row' | 'form'; onOpen?: () => void; onClose?: () => void }) =>
  view === 'row' ? <button type="button" className="acira-menu-row" onClick={onOpen}>Send to…</button> : <div data-testid="the-form">The form <button type="button" onClick={onClose}>Done</button></div>
afterEach(() => setRegistryForTests(undefined))

describe('More: one plate for the menu and its forms', () => {
  it('Send to turns the menu into its form in the same plate; a second press on More closes it', () => {
    setRegistryForTests({ settings: [], eventRenderers: {}, approvalExtras: [], composerChips: [], resultActions: [SendTo as never] } as unknown as Registry)
    render(<MoreMenu run={{ runId: 'r1', chatId: 'c1' } as unknown as RunView} replay={false} older={false} />)
    const more = screen.getByRole('button', { name: 'More' })
    fireEvent.click(more)
    expect(document.querySelectorAll('.ap-pop')).toHaveLength(1)
    fireEvent.click(screen.getByText('Send to…'))
    const plates = document.querySelectorAll('.ap-pop')
    expect(plates).toHaveLength(1)
    expect(plates[0]!.className).toMatch(/ap-pop--form/)
    expect(screen.getByTestId('the-form')).toBeTruthy()
    fireEvent.click(more)
    expect(document.querySelectorAll('.ap-pop')).toHaveLength(0)
  })
})
