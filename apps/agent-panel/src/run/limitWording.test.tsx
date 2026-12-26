// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LIM1 B (RULED 14 Dec 2026, founder: the card said "this task reached its token limit" while his account menu said "194 of 400 credits used"; he read it as "my credits ran out"): three different limits, each named truthfully,
// none with the word "token"; the card and the account menu read the same numbers.
import { act, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountRing } from '../features/account/AccountRing'
import { AccountChip } from '../features/account/AccountChip'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot, type AccountSnapshot, type GuardCredits } from '../features/account/model'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { creditsOutLine, isBrakeLimit, limitTitle, type StopLimit } from './endState'

const FEB1 = Date.UTC(2027, 1, 1)
const snap = (c?: Partial<GuardCredits>): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'active' }, fetchedAt: 1, reachable: true,
    ...(c ? { guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: Date.UTC(2027, 0, 1), periodEnd: FEB1, ...c } } : {}) }
}
beforeEach(() => { resetGateForTests(); setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'] }) })
afterEach(async () => { setIpcForTests(undefined); vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('the three limits, each named truthfully', () => {
  it('1 and 2 are told apart: Acira\'s own per-task brake says the task ran long, a spend limit the person set keeps its plain name', () => {
    for (const l of ['max_steps', 'max_tokens', 'max_wall_ms', 'max_tool_calls'] as StopLimit[]) {
      expect(isBrakeLimit(l)).toBe(true)
      expect(limitTitle(l)).toBe('This task ran long, so Acira paused it for you to check.')
      expect(limitTitle(l)).not.toMatch(/token|credit/i)
    }
    expect(isBrakeLimit('max_cost')).toBe(false)
    expect(limitTitle('max_cost')).toBe('Paused: this task reached the cost limit you set')
    expect(limitTitle('max_daily_cost')).toBe('Paused: this task reached your daily cost limit')
  })

  it('the credits-out sentence carries the numbers and the date the account menu shows, never a different figure', () => {
    const s = snap({})
    act(() => setGateSnapshot(s, true))
    render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    const menu = screen.getByTestId('chip-left').textContent ?? '' // PLANS (24 Dec): the menu counts in tasks
    expect(menu).toBe('No tasks left')
    expect(accountRing(s)).toMatchObject({ used: 1, percent: 100, tone: 'limit' }) // RULED 2026-12-23: PAY2 spec 3.4: plan and number in the menu, the day in the card
    const card = creditsOutLine(s)
    expect(card).toBe('Paused: 400 of 400 credits used. Acira stopped after the last step it secured. Continue in this chat when they come back on Feb 1, or see plans.')
    expect(card).not.toMatch(/token/i)
  })

  it('a reserve still pending is the menu\'s "+N pending", and the sentence uses the same settled number (no figure of its own)', () => {
    const s = snap({ used: 340, held: 60, left: 0 })
    act(() => setGateSnapshot(s, true))
    render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    expect(accountRing(s)).toMatchObject({ used: 340 / 400, held: 60 / 400, percent: 85 }) // RULED 2026-12-23: PAY2 spec 3.4
    expect(creditsOutLine(s)).toContain('340 of 400 credits used')
  })

  it('without credit figures from the server the shorter sentence (no numbers) is used, still not "token"', () => {
    expect(creditsOutLine(snap())).toBe('Paused: this month’s credits are used up. What it did so far is kept.')
    expect(creditsOutLine(null)).toBe('Paused: this month’s credits are used up. What it did so far is kept.')
  })

  it('in all 13 languages the brake sentence and the run-out line exist, say nothing of tokens, and the credits line keeps its numbers', () => {
    const langs = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'tr', 'zh-CN']
    const token = /token|jeton|令牌|トークン|토큰|टोकन|رموز|токен/i
    for (const l of langs) {
      const cat = JSON.parse(readFileSync(resolve(process.cwd(), '../../src/i18n', `${l}.json`), 'utf8')) as Record<string, string>
      for (const k of ['pn.run.LimitCard.titleBrake', 'pn.run.WorkLog.limitTokens', 'pn.run.WorkLog.limitSteps', 'pn.run.WorkLog.limitTime', 'pn.run.WorkLog.limitActions', 'pn.run.end.pausedCredits', 'pn.credits.outMidTask', 'pn.credits.outMidTaskDate']) {
        expect(cat[k], `${l} ${k}`).toBeTruthy()
        expect(cat[k], `${l} ${k}`).not.toMatch(token)
      }
      for (const k of ['pn.credits.outMidTask', 'pn.credits.outMidTaskDate']) { expect(cat[k], `${l} ${k}`).toContain('{used}'); expect(cat[k], `${l} ${k}`).toContain('{limit}') }
      expect(cat['pn.credits.outMidTaskDate'], l).toContain('{date}')
    }
  })
})
