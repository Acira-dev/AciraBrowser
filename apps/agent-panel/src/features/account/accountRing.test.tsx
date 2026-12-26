// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The usage ring around the account's picture (AccountRing.tsx): the plan card's own number and nothing else, no ring without one, one line on hover, the pop-up on a click.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tipTarget } from '../../ui/motion/d-tip'
import { AccountChip } from './AccountChip'
import { accountRing } from './AccountRing'
import { setGateSnapshot } from './gate'
import { creditsView, initialSnapshot, normalizeSnapshot, tasksView, type AccountSnapshot } from './model'

const JAN1 = Date.UTC(2027, 0, 1, 12)
const gc = (o: Record<string, unknown> = {}) => ({ limit: 400, used: 160, held: 0, left: 240, factor: 20, periodStart: 0, periodEnd: JAN1, ...o })
const snap = (o: Record<string, unknown> = {}, account: Record<string, unknown> = {}): AccountSnapshot => normalizeSnapshot({ account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'active', ...account }, entitlements: {}, reachable: true, ...o } as never)
const chip = (s: AccountSnapshot) => { act(() => setGateSnapshot(s, true)); render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />); return screen.queryByTestId('account-chip') as HTMLButtonElement }
beforeEach(() => act(() => setGateSnapshot(initialSnapshot(), true)))
afterEach(cleanup)

describe('the ring reads the plan card\'s own number', () => {
  it('used, set aside and percent are creditsView\'s, at every point; an older server\'s are tasksView\'s', () => {
    for (const [used, held] of [[0, 0], [160, 0], [160, 20], [300, 0], [360, 0], [352, 48], [400, 0]]) {
      const s = snap({ guardCredits: gc({ used, held, left: 400 - used! - held! }) }), v = creditsView(s)!, r = accountRing(s)!
      expect(r.percent, String(used)).toBe(v.level === 'out' ? 100 : v.percent)
      expect(r.used).toBeCloseTo(v.level === 'out' ? 1 : v.used / v.limit)
      expect(r.used + r.held).toBeLessThanOrEqual(1)
    }
    const old = snap({ tasks: { limit: 20, used: 8, remaining: 12, running: 0, periodStart: 0, periodEnd: JAN1 } })
    expect(accountRing(old)!.percent).toBe(tasksView(old)!.percent)
  })
  it('colours at the limits ring\'s points; credits that are only held never close it', () => {
    const tone = (used: number, held = 0) => accountRing(snap({ guardCredits: gc({ used, held, left: 400 - used - held }) }))!.tone
    expect([tone(160), tone(296), tone(300), tone(359), tone(360), tone(400)]).toEqual(['quiet', 'quiet', 'caution', 'caution', 'warning', 'limit'])
    const held = accountRing(snap({ guardCredits: gc({ used: 352, held: 48, left: 0 }) }))!
    expect([held.used < 1, held.tone]).toEqual([true, 'caution'])
  })
  it('signed out, or no number: no ring, and the picture keeps its size', () => {
    expect(accountRing(null)).toBeNull()
    expect(accountRing(snap({ guardCredits: gc() }, { signedIn: false }))).toBeNull()
    const button = chip(snap())
    expect(screen.queryByTestId('account-ring')).toBeNull()
    expect(button.querySelector('[data-there]')).toBeNull()
    expect(button.title).toBe('')
    fireEvent.click(button)
    expect(screen.queryByTestId('account-ring-pop')).toBeNull()
    expect(screen.getByTestId('chip-email')).toBeInTheDocument()
  })
})

describe('hover and click', () => {
  it('hover is one line in the panel\'s own tooltip; a click opens the pop-up with one count of tasks and one key to the plans, and the line steps aside', () => {
    const button = chip(snap({ guardCredits: gc() }))
    expect(screen.getByTestId('account-ring')).toBeInTheDocument()
    expect(button.title).toBe('12 tasks left, back to 20 on Jan 1')
    expect(button.title).not.toContain('\n')
    expect(tipTarget(button.querySelector('.ap-acc-avatar'))).toBe(button)
    fireEvent.click(button)
    expect(button.title).toBe('')
    const menu = screen.getByTestId('account-chip-menu')
    expect(screen.getByTestId('account-ring-pop')).toBeInTheDocument()
    expect(menu).toHaveTextContent('12 tasks leftof 20 this monthBack to 20 on Jan 1')
    expect(menu.textContent!.match(/\d+ of \d+|\d+ tasks?/g)).toEqual(['12 tasks'])
    expect(screen.getAllByText('See plans')).toHaveLength(1)
    for (const id of ['chip-plan', 'chip-signout', 'chip-email']) expect(screen.getByTestId(id)).toBeInTheDocument()
  })
  it('one task, none, and one set aside read right', () => {
    expect(chip(snap({ guardCredits: gc({ used: 380, left: 20 }) })).title).toBe('1 task left, back to 20 on Jan 1'); cleanup()
    expect(chip(snap({ guardCredits: gc({ used: 400, left: 0 }) })).title).toBe('No tasks left, back to 20 on Jan 1'); cleanup()
    chip(snap({ guardCredits: gc({ held: 20, left: 220 }) }))
    expect(screen.getByTestId('chip-held')).toHaveTextContent('1 is set aside for the task running now.')
    expect(screen.getByTestId('chip-left')).toHaveTextContent('11 tasks left')
  })
  it('the one key fills the pop-up, as drawn: its rule outweighs the account keys\' own size', () => {
    expect(readFileSync('src/features/account/account.css', 'utf8')).toMatch(/#root\.app \.ap-acc-chip__plans > \.au-key\.ap-acc-key \{ flex: 1; min-height: 32px;/)
  })
  it('nothing moves with reduced motion', () => {
    expect(readFileSync('src/features/account/account.css', 'utf8')).toMatch(/prefers-reduced-motion: reduce\) \{ \.app \.ap-acc-ring > \.ap-acc-avatar, \.app \.ap-acc-ring__svg circle \{ transition: none; \} \}/)
  })
})
