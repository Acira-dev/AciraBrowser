// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PLAN-FIRST (the founder, 19 Dec 2026): a task that only reads gets the plan card first. The card is the same card; for such a task it says where it will go (the named sites, or "Searches the web"
// when it names none) and that it only reads, in the same line style as the sites. A card that is not a reading card shows neither line.
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const card = (over: Partial<Card> = {}): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://reddit.com'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine', rows: [], reading: true, ...over,
})

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('PLAN-FIRST: the reading card says where it goes and that it only reads', () => {
  it('a named site: the site line, then "Only reads" (no web-search line)', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(screen.getByTestId('card-sites').textContent).toBe('reddit.com')
    expect(screen.queryByTestId('card-reading-web')).toBeNull()
    expect(screen.getByTestId('card-reading-only').textContent).toBe('Only reads. Asks you before it sends, buys or posts anything.')
    expect(screen.queryByTestId('card-proposed-sites')).toBeNull()
  })
  it('no site named: "Searches the web" in the site line, then "Only reads"', () => {
    render(<PermissionCard card={card({ sites: [] })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-sites')).toBeNull()
    expect(screen.getByTestId('card-reading-web').textContent).toBe('Searches the web')
    expect(screen.getByTestId('card-reading-only')).toBeTruthy()
  })
  it('the "Only reads" line wraps instead of being cut (a sentence, not a list of sites)', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(screen.getByTestId('card-reading-only').className).toBe('au-plan__fact')
  })
  it('a card that is not a reading card (a task that acts, a card the model raised) shows neither line', () => {
    const { rerender } = render(<PermissionCard card={card({ reading: undefined })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-reading-only')).toBeNull()
    expect(screen.queryByTestId('card-reading-web')).toBeNull()
    rerender(<PermissionCard card={card({ reading: undefined, raisedBy: 'model', sites: [] })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-reading-web')).toBeNull()
  })
})
