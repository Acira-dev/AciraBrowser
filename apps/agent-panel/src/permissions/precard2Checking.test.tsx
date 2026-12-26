// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PRECARD2 (RULED 14 Dec 2026, founder): the ONE card of a task waits for the model's check of the sites: Run is disabled while the check runs, for at most the cap; the sites the check adds arrive as a revision of the
// same card; after the cap Run is enabled with what is known and the line says so.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { CHECK_CAP_MS, PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })
const ROWS: CardRow[] = [row({ id: 'w', layer: 'default', actionClass: 'nav_new_origin', decision: 'ask' }, { role: 'where', what: 'other_sites', source: 'default', label: 'Open a new website' })]
const card = (over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://walmart.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: ROWS, title: 'Find a skillet', proposal: { state: 'checking', count: 0 }, ...over } as Card)
beforeEach(() => {
  vi.useFakeTimers()
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const run = (): HTMLButtonElement => screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement

describe('PRECARD2: Run waits for the check, up to the cap', () => {
  it('POS: Run is disabled while the check runs; the answer (a revision of the same card with its sites) enables it at once', () => {
    const { rerender } = render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(run().disabled).toBe(true)
    expect(screen.getByTestId('card-checking')).toBeInTheDocument()
    rerender(<PermissionCard card={card({ revision: 2, sites: ['https://walmart.com', 'https://target.com', 'https://homedepot.com'], proposal: { state: 'done', count: 2 } })} chatId="c1" interactive />)
    openChange()
    expect(run().disabled).toBe(false)
    expect(screen.queryByTestId('card-checking')).toBeNull()
    expect(screen.getByTestId('card-sites').textContent).toContain('target.com')
  })

  it('CAP: with no answer, Run is still disabled just before the cap, enabled after it, and the line says it runs with what is known', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    act(() => { vi.advanceTimersByTime(CHECK_CAP_MS - 100) })
    expect(run().disabled).toBe(true)
    act(() => { vi.advanceTimersByTime(200) })
    expect(run().disabled).toBe(false)
    expect(screen.getByTestId('card-checking').textContent).toContain('Still checking')
  })

  it('NEG: a card with no check running has Run enabled at once', () => {
    render(<PermissionCard card={card({ proposal: undefined })} chatId="c1" interactive />)
    openChange()
    expect(run().disabled).toBe(false)
  })
})
