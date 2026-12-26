// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7: the plan card shows a row for each connected app the task will use ("Notion: read pages", "Linear: create and update issues"), from the person's own words, with the floors their words reach
// ("Notion: delete pages: Will ask first"), the same Allow / Ask / Block menu as every rule; the choice goes to the core as a card edit (ruleId app:<name>). An app that is not Checked by Acira has no Allow.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardApp, PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { openMay } from './testMay'

const app = (over: Partial<CardApp> = {}): CardApp => ({ id: 'app:linear', app: 'linear', name: 'Linear', noun: 'issues', families: ['read', 'create', 'update'], floors: [], verified: true, decision: 'allow', ...over })
const card = (apps: CardApp[], over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: [], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine', rows: [], apps, ...over })

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('R101 CARD7: connected-app rows on the plan card', () => {
  it('"Linear: create and update issues", from "You asked", Allow; a read-only task says read', () => {
    render(<PermissionCard card={card([app(), app({ id: 'app:notion', app: 'notion', name: 'Notion', noun: 'pages', families: ['read'] })])} chatId="c1" interactive />)
    openMay()
    const block = screen.getByTestId('card-apps')
    expect(block).toHaveAccessibleName('Using your connected apps')
    const rows = within(block).getAllByTestId('app-row')
    expect(rows[0]?.textContent).toMatch(/Linear: create and update issues.*You asked.*Allow/)
    expect(rows[1]?.textContent).toMatch(/Notion: read pages.*You asked.*Allow/)
  })
  it('only create, only update: the verb of what the words asked', () => {
    render(<PermissionCard card={card([app({ families: ['read', 'create'] }), app({ id: 'app:notion', app: 'notion', name: 'Notion', noun: 'pages', families: ['read', 'update'] })])} chatId="c1" interactive />)
    openMay()
    const rows = screen.getAllByTestId('app-row')
    expect(rows[0]?.textContent).toMatch(/Linear: create issues/)
    expect(rows[1]?.textContent).toMatch(/Notion: update pages/)
  })
  it('a floor the words reach is shown as "Will ask first" and cannot be turned to Allow', () => {
    render(<PermissionCard card={card([app({ id: 'app:notion', app: 'notion', name: 'Notion', noun: 'pages', floors: ['delete', 'share'] })])} chatId="c1" interactive />)
    openMay()
    const floors = screen.getAllByTestId('app-floor')
    expect(floors[0]?.textContent).toMatch(/Notion: delete pages.*Will ask first.*Ask/)
    expect(floors[1]?.textContent).toMatch(/Notion: share or invite people.*Will ask first/)
    expect(within(floors[0]!).queryByRole('radio')).toBeNull()
  })
  it('turning it to Ask or Block is a card edit with the app id: the panel only proposes, the core keeps it', async () => {
    render(<PermissionCard card={card([app()])} chatId="c1" interactive />)
    openMay()
    await act(async () => { fireEvent.click(within(screen.getByTestId('app-row')).getByRole('radio', { name: 'Block' })) })
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1', edits: [{ ruleId: 'app:linear', decision: 'block' }] })
  })
  it('an app that is not Checked by Acira offers no Allow: it asks first for everything', () => {
    render(<PermissionCard card={card([app({ verified: false, decision: 'ask' })])} chatId="c1" interactive />)
    openMay()
    const row = screen.getByTestId('app-row')
    expect(row.textContent).toMatch(/Will ask first/)
    expect(within(row).getByRole('radio', { name: 'Allow' })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(row).getByRole('radio', { name: 'Allow' })) // the lock says why
    expect(within(row).getByTestId('row-why')).toBeInTheDocument()
    expect(within(row).getByRole('radio', { name: 'Ask' })).toHaveAttribute('aria-checked', 'true')
  })
  it('a card with no connected app has no such block; a flow between two apps is named by the apps', () => {
    const { rerender } = render(<PermissionCard card={card([app()], { flows: [{ id: 'flow:mcp:notion>mcp:linear', a: 'mcp:notion', b: 'mcp:linear', aName: 'Notion', bName: 'Linear', decision: 'allow' }] })} chatId="c1" interactive />)
    openMay()
    expect(screen.getByTestId('flow-row').textContent).toMatch(/Use what it reads on Notion on Linear, and the other way/)
    rerender(<PermissionCard card={card([])} chatId="c1" interactive />)
    expect(screen.queryByTestId('card-apps')).toBeNull()
  })
})
