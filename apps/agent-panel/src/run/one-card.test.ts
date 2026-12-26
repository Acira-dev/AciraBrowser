// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD6: the person never sees two cards at the same time for one task. A "Connect <app>" suggestion waits while a question of the run is open and is drawn once per task.
import { describe, expect, it } from 'vitest'
import { hiddenNudges } from './RunBlock'

const nudge = (key: string) => ({ kind: 'event', key, event: { type: 'integration.nudge', runId: 'r1', chatId: 'c1', seq: 1, at: 1, appId: key, name: key, action: 'connect_account' } })
const plan = { kind: 'event', key: 'plan', event: { type: 'card' } }
const run = (state: string, timeline: unknown[]) => ({ state, timeline }) as never

describe('R101 CARD6: one card at a time', () => {
  it('while the plan card (or an approval, or a safety check) is open, the suggestion is not drawn', () => {
    for (const state of ['awaiting_rules', 'awaiting_approval', 'quarantined']) expect([...hiddenNudges(run(state, [plan, nudge('gmail')]))], state).toEqual(['gmail'])
  })
  it('once the run is working, a suggestion is drawn; a second one for the same task is not', () => {
    expect([...hiddenNudges(run('running', [nudge('google_docs'), nudge('google_sheets')]))]).toEqual(['google_sheets'])
    expect(hiddenNudges(run('running', [nudge('gmail')])).size).toBe(0)
    expect(hiddenNudges(run('done', [nudge('gmail')])).size).toBe(0)
  })
  it('LAND22: a plan card still waiting hides the suggestion even while the run state still says running (no draw, hide, draw again)', () => {
    const draft = { kind: 'event', key: 'plan', event: { type: 'card', card: { cardId: 'c1', state: 'draft' } } }
    const applied = { kind: 'event', key: 'plan', event: { type: 'card', card: { cardId: 'c1', state: 'draft' } } }
    expect([...hiddenNudges({ state: 'running', timeline: [nudge('notion'), draft] } as never)]).toEqual(['notion'])
    expect([...hiddenNudges({ state: 'running', timeline: [draft, nudge('notion')] } as never)]).toEqual(['notion'])
    expect(hiddenNudges({ state: 'running', cards: { c1: { cardId: 'c1', state: 'applied' } }, timeline: [nudge('notion'), applied] } as never).size).toBe(0)
  })
  it('NEG: the question itself is never held (only suggestions are), and a run without suggestions hides nothing', () => {
    expect(hiddenNudges(run('awaiting_rules', [plan])).size).toBe(0)
    expect(hiddenNudges(run('awaiting_rules', [plan, nudge('a'), nudge('b')])).size).toBe(2)
  })
})
