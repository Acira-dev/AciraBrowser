// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LABEL1 (RULED 14 Dec 2026, the team; independent security review): "Allow relevant sites for this chat" holds for the CHAT (up to 6 hours), so Rules for this task shows it as its own row with the
// consequence in plain words, and one click takes it away at once (no Save: a tightening) and sends only { dropAnySites: true }. No row when the grant is not in force.
import type { PlanReport, PlanView } from '@contracts'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { RulesSheetView } from './RulesSheet'

const view = (over: Partial<PlanView> = {}): PlanView => ({
  chatId: 'c1', runId: 'r1', live: true, sites: ['https://amazon.com'], removed: [], only: null, rows: [], saved: [], floors: [], asks: 0, ...over,
})
let current: PlanView
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  current = view({ anySites: true })
  invoke = vi.fn(async (name: string, payload?: unknown) => {
    if (name === 'plan.get') return current
    if (name === 'plan.apply') {
      const change = (payload as { change: { dropAnySites?: boolean } }).change
      if (change.dropAnySites) current = view()
      return { ok: true, tightened: [], rows: 0, refused: [], loosened: false, view: current } satisfies PlanReport
    }
    if (name === 'rules.list') return { rules: [], defaults: [] }
    return { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set((s) => ({ ...s, rulesSheetChatId: undefined }))
})
afterEach(() => setIpcForTests(undefined))
const calls = (name: string) => invoke.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Record<string, unknown>)

describe('LABEL1: the chat-wide site grant in Rules for this task', () => {
  it('POS: shows "Allow relevant sites for this chat" with what it covers; one click removes it at once and sends only dropAnySites', async () => {
    render(<RulesSheetView chatId="c1" onClose={() => undefined} />)
    const row = await screen.findByTestId('plan-any-sites')
    expect(row).toHaveTextContent('Allow relevant sites for this chat')
    expect(row).toHaveTextContent('Any site it needs here: open, read, search. Sign-in, payments and downloads still ask.')
    expect(row.textContent).not.toMatch(/for this task/i)
    fireEvent.click(screen.getByTestId('plan-any-sites-remove'))
    await waitFor(() => expect(screen.queryByTestId('plan-any-sites')).toBeNull())
    expect(calls('plan.apply')).toEqual([{ chatId: 'c1', change: { dropAnySites: true } }])
  })

  it('NEG: no row when the grant is not in force', async () => {
    current = view()
    render(<RulesSheetView chatId="c1" onClose={() => undefined} />)
    await screen.findByTestId('plan-sites')
    expect(screen.queryByTestId('plan-any-sites')).toBeNull()
    expect(calls('plan.apply')).toEqual([])
  })
})
