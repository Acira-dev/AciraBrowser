// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD5: the plan card shows a row for each flow the person's own words name ("Use what it reads on A on B, and the other way"), with the same Allow / Ask / Block menu as every rule;
// the choice goes to the core as a card edit (ruleId flow:a>b). A task that names no flow shows no such block. Strings come from the catalog (say.flow.*).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { openMay } from './testMay'

const card = (over: Partial<Card> = {}): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com', 'https://sheets.google.com'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine', rows: [],
  flows: [{ id: 'flow:amazon.com>google.com', a: 'amazon.com', b: 'google.com', decision: 'allow' }], ...over,
})

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('R101 CARD5: flow rows on the plan card', () => {
  it('a flow the words name is a row in its own block, said in plain words, Allow as named, from "You asked"', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openMay()
    const block = screen.getByTestId('card-flows')
    expect(block).toHaveAccessibleName('Using what it reads on one site on another')
    const row = within(block).getByTestId('flow-row')
    expect(row.textContent).toMatch(/Use what it reads on amazon\.com on google\.com, and the other way.*You asked.*Allow/)
  })
  it('turning it to Ask or Block is a card edit with the flow id: the panel only proposes, the core keeps it', async () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openMay()
    await act(async () => { fireEvent.click(within(screen.getByTestId('flow-row')).getByRole('radio', { name: 'Block' })) })
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1', edits: [{ ruleId: 'flow:amazon.com>google.com', decision: 'block' }] })
  })
  it('a Block the core sent back is drawn as it is; a card with no flow has no block', () => {
    const { rerender } = render(<PermissionCard card={card({ flows: [{ id: 'flow:amazon.com>google.com', a: 'amazon.com', b: 'google.com', decision: 'block' }] })} chatId="c1" interactive />)
    openMay()
    expect(screen.getByTestId('flow-row')).toHaveAttribute('data-decision', 'block')
    rerender(<PermissionCard card={card({ flows: undefined })} chatId="c1" interactive />)
    expect(screen.queryByTestId('card-flows')).toBeNull()
  })
})
