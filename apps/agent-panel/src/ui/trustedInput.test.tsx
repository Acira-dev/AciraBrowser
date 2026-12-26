// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A control that changes what Acira may do acts only on a REAL user input event (ui/trusted.ts): Apply on a rule-change card, Save on the Rules sheet, the Allow choice of a row, adding a site back.
// test-setup answers the check "yes" for every other test file; this one un-mocks it and proves that a synthetic event (isTrusted is false for every event a script dispatches, `element.click()`
// included) stages nothing and sends nothing. The channels main re-checks itself (SEC-1): plan.apply, card.apply, card.edit, rules.upsert.
import type { PermissionCard, PlanView } from '@contracts'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { RuleChangeCard } from '../features/rules/RuleChangeCard'
import { RulesSheetView } from '../features/rules/RulesSheet'
import { resetRunsForTests } from '../state/runs'
import { realInput } from './trusted'

vi.unmock('./trusted')

const plan: PlanView = {
  chatId: 'c1', live: true, sites: ['https://amazon.com'], removed: [], only: null, asks: 0, saved: [], floors: [],
  rows: [{ id: 'r-click', actionClass: 'click', label: 'Click buttons and links', site: 'https://amazon.com', decision: 'ask', locked: false, layer: 'task' }],
}
const card: PermissionCard = {
  cardId: 'rulechange_run1_1', runId: 'r1', revision: 1, sites: [], profiles: [], rows: [], hiddenDefaults: 0, state: 'draft', target: 'saved',
  change: { scope: 'task', removeSites: ['https://amazon.com'], rows: [], loosens: false },
}

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke = vi.fn(async (name: string) => (name === 'plan.get' ? plan : name === 'rules.list' ? { rules: [], defaults: [] } : { ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
})
afterEach(() => setIpcForTests(undefined))
const sent = (name: string) => invoke.mock.calls.filter((c) => c[0] === name)

describe('realInput', () => {
  it('is true only for an event the person made', () => {
    expect(realInput({ isTrusted: true })).toBe(true)
    expect(realInput({ nativeEvent: { isTrusted: true } })).toBe(true)
    expect(realInput({ isTrusted: false })).toBe(false)
    expect(realInput({ nativeEvent: { isTrusted: false } })).toBe(false)
    expect(realInput({ isTrusted: true, nativeEvent: { isTrusted: false } })).toBe(false) // the native event is the truth
    expect(realInput({})).toBe(false)
    expect(realInput(undefined)).toBe(false)
    expect(realInput(null)).toBe(false)
  })

  it('every event a script dispatches is synthetic', () => {
    const button = document.createElement('button')
    let seen: boolean | undefined
    button.addEventListener('click', (e) => { seen = realInput(e as unknown as { isTrusted?: boolean }) })
    button.click()
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(seen).toBe(false)
  })
})

describe('the controls ignore a synthetic event', () => {
  it('Apply on a rule-change card sends nothing', () => {
    render(<RuleChangeCard card={card} />)
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(sent('card.apply')).toEqual([])
    expect(screen.queryByTestId('rule-change-applied')).toBeNull()
  })

  it('Save on the Rules sheet sends nothing, and the Allow choice of a row stages nothing', async () => {
    render(<RulesSheetView chatId="c1" onClose={() => undefined} />)
    await screen.findByTestId('plan-sites')
    // a removal only tightens: it stages (one click), but Save, which sends it, needs a real click
    fireEvent.click(screen.getByRole('button', { name: 'Remove amazon.com' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent('plan.apply')).toEqual([])
    // the Allow choice of a row (a loosening) does not even become a draft
    fireEvent.click(screen.getByRole('button', { name: 'Keep amazon.com' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: /^On amazon.com: Click buttons and links/ })).getByRole('radio', { name: 'Allow' }))
    expect(screen.queryByTestId('rs-loosens')).toBeNull()
    expect(screen.queryByText('Was Ask')).toBeNull()
  })

  it('adding a site (a loosening) stages nothing', async () => {
    render(<RulesSheetView chatId="c1" onClose={() => undefined} />)
    await screen.findByTestId('plan-sites')
    const field = screen.getByRole('textbox', { name: 'Add a site' })
    fireEvent.change(field, { target: { value: 'wikipedia.org' } })
    fireEvent.submit(field.closest('form')!)
    expect(screen.queryByTestId('site-chip-added')).toBeNull()
    expect(sent('plan.apply')).toEqual([])
  })
})
