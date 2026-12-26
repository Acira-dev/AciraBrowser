// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-A2: ONE card, not two. A site the assistant proposes for what the person asked (a mail, a sheet) that their words did not name is a row of the plan card, said as the assistant's proposal, and the person
// can take it off until they press Run: the removal is a card edit (ruleId site:<host>, remove). A card without such a site shows no such block; after Run nothing can be removed.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'

const card = (over: Partial<Card> = {}): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://endoflife.date', 'https://docs.google.com', 'https://mail.google.com'], proposedSites: ['https://mail.google.com'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine', rows: [], ...over,
})

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('DEMO-A2: the sites the assistant proposes are rows of the plan card', () => {
  it('the proposed site is listed on the card, marked as the assistant\'s, with a way to remove it', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    const block = screen.getByTestId('card-proposed-sites')
    expect(block).toHaveAccessibleName('To do what you asked, the assistant also proposes:')
    expect(within(block).getByText('mail.google.com')).toBeTruthy()
    expect(within(block).getByRole('button', { name: 'Do not use mail.google.com in this task' })).toBeTruthy()
  })
  it('removing it is a card edit with the site id: the panel only asks, the core takes it out of the scope', async () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Do not use mail.google.com in this task' })) })
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1', edits: [{ ruleId: 'site:mail.google.com', remove: true }] })
  })
  it('a card whose sites are all the person\'s own words has no such block; a card already answered cannot remove one', () => {
    const { rerender } = render(<PermissionCard card={card({ proposedSites: undefined })} chatId="c1" interactive />)
    expect(screen.queryByTestId('card-proposed-sites')).toBeNull()
    rerender(<PermissionCard card={card()} chatId="c1" interactive={false} />)
    expect(screen.queryByRole('button', { name: 'Do not use mail.google.com in this task' })).toBeNull()
  })
})
