// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// S2 round 5: Settings > Rules "when Acira asks" (skip rule review, reviewed sites, approval lifetime); the "Ask again" status after a rules card or
// account request waited too long; the compact follow-up card line.
import type { PermissionCard as PermissionCardData, ProfileRef } from '@contracts'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { PermissionCard } from '../../permissions/PermissionCard'
import { statusLineFor } from '../../run/labels'
import { ingestEvents, resetRunsForTests, runsStore } from '../../state/runs'
import { ReviewSettings } from './ReviewSettings'

function mockIpc(values: Record<string, unknown>) {
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    const p = (payload ?? {}) as { key?: string; value?: unknown }
    if (name === 'settings.get') return p.key ? (values[p.key] ?? null) : values
    if (name === 'settings.set') {
      if (p.key === 'approvalExpiryMinutes' && ![5, 10, 30].includes(p.value as number)) throw new Error('invalid_value')
      values[p.key as string] = p.value
      return { ok: true }
    }
    return { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
  return invoke
}

afterEach(() => setIpcForTests(undefined))

describe('Settings > Rules: when Acira asks', () => {
  it('skip rule review is OFF by default; turning it on saves the setting', async () => {
    const invoke = mockIpc({})
    render(<ReviewSettings />)
    const box = (await screen.findByTestId('skip-review')) as HTMLInputElement
    await waitFor(() => expect(box.disabled).toBe(false))
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'skipRuleReviewWhenCovered', value: true })
    // 90 r1 review: a two-line row description; the full rule is in the Rules page's "How this works"
    expect(screen.getByText(/Payments, passwords and deletes still ask/)).toBeInTheDocument()
  })

  it('lists the reviewed sites; "Show again" removes one', async () => {
    const invoke = mockIpc({ reviewedSites: ['https://shop.test', 'https://bank.test'] })
    render(<ReviewSettings />)
    const list = await screen.findByTestId('reviewed-sites')
    expect(list.textContent).toContain('shop.test')
    fireEvent.click(screen.getByLabelText('Show the rules card again for shop.test'))
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'reviewedSites', value: ['https://bank.test'] })
    await waitFor(() => expect(screen.getByTestId('reviewed-sites').textContent).not.toContain('shop.test'))
  })

  it('the approval lifetime offers 5 / 10 / 30 minutes (10 by default)', async () => {
    const invoke = mockIpc({})
    render(<ReviewSettings />)
    const select = (await screen.findByTestId('approval-lifetime')) as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    expect(select.value).toBe('10')
    expect([...select.options].map((o) => o.value)).toEqual(['5', '10', '30'])
    fireEvent.change(select, { target: { value: '30' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'approvalExpiryMinutes', value: 30 })
  })
})

describe('NG-6: a stopped task whose card waited too long offers "Ask again"', () => {
  const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
  it('the status line says why and offers Ask again instead of Run again', () => {
    resetRunsForTests()
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'warn', tpl: 'notice.wait_expired', values: { what: 'rules', minutes: 30 } }, { ...b(3), type: 'run.state', state: 'stopped', reason: 'wait_expired' }] as never)
    const run = runsStore.get().runs.r1!
    expect(statusLineFor(run, undefined, '')).toMatchObject({ kind: 'stopped', controls: ['ask_again'] })
    resetRunsForTests()
    ingestEvents([{ ...b(1), type: 'run.state', state: 'stopped' }] as never)
    expect(statusLineFor(runsStore.get().runs.r1!, undefined, '')).toMatchObject({ controls: ['run_again'] })
  })
})

describe('NG-9: compact follow-up card', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Me', home: true }
  it('says the earlier rules still apply and only what is new is shown', () => {
    mockIpc({})
    const card: PermissionCardData = { cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://shop.test'], profiles: [HOME], rows: [], hiddenDefaults: 0, state: 'draft', target: 'task', followUp: { reviewedSites: ['https://shop.test'] } }
    render(<PermissionCard card={card} chatId="c1" interactive />)
    expect(screen.getByTestId('card-followup').textContent).toMatch(/reviewed earlier in this chat for shop\.test still apply/)
  })
})
