// SPDX-License-Identifier: AGPL-3.0-only
// agent review: rules of "which chat does an open panel show on 'new chat'" that must hold for ANY mix of chats, runs and unread marks (a seeded random walk over 4000 situations).
import { describe, expect, it } from 'vitest'
import type { RunState } from '@contracts'
import type { ChatSummary } from '../ipc/types'
import { arrivalOf, type LandingFacts } from './landing'
import { isTerminal, type RunView, type RunsState } from './runs'

let s = 12345
const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
const STATES: RunState[] = ['planning', 'running', 'awaiting_approval', 'awaiting_rules', 'stopping', 'stopped', 'done', 'error', 'interrupted']
const IDS = ['a', 'b', 'c', 'd', 'e']

function situation(): LandingFacts {
  const runs: Record<string, RunView> = {}
  const order: string[] = []
  for (let i = 0; i < Math.floor(rnd() * 6); i++) {
    const id = `r${i}`
    runs[id] = { runId: id, chatId: pick(IDS), state: pick(STATES), startedAt: Math.floor(rnd() * 100) } as RunView
    order.push(id)
  }
  const chats: ChatSummary[] = IDS.filter(() => rnd() < 0.7).map(id => ({ id, title: id, updatedAt: Math.floor(rnd() * 100), state: pick(['idle', 'running', 'done', 'awaiting_approval'] as const), ...(rnd() < 0.2 ? { needsYou: true } : {}) }) as ChatSummary)
  const unread = IDS.filter(() => rnd() < 0.25)
  return { current: pick([...IDS, 'fresh']), currentIsEmpty: rnd() < 0.5, chats, runs: { runs, order, runByMessage: {} } as RunsState, unread }
}

describe('arrivalOf: invariants over many situations', () => {
  it('holds for 4000 random situations', () => {
    for (let n = 0; n < 4000; n++) {
      const f = situation()
      const out = arrivalOf(f)
      const live = f.runs.order.map(id => f.runs.runs[id]!).filter(r => !isTerminal(r.state))
      const currentLive = live.some(r => r.chatId === f.current)
      const label = JSON.stringify({ n, out, current: f.current, empty: f.currentIsEmpty, unread: f.unread, runs: f.runs.order.map(id => [f.runs.runs[id]!.chatId, f.runs.runs[id]!.state]), chats: f.chats.map(c => [c.id, c.state, c.needsYou]) })
      if (out === 'stay') { expect(currentLive || f.unread.includes(f.current), label).toBe(true); continue }
      // the chat on screen that is running or ended unseen is never left
      expect(currentLive || f.unread.includes(f.current), label).toBe(false)
      if (out === undefined) {
        // an empty chat is right only when nothing else is live, unread or waiting on the person
        expect(live.filter(r => r.chatId !== f.current), label).toEqual([])
        expect(f.unread.filter(id => id !== f.current), label).toEqual([])
        expect(f.chats.filter(c => c.id !== f.current && c.needsYou && f.currentIsEmpty), label).toEqual([])
        continue
      }
      expect(out.chatId, label).not.toBe(f.current)
      if (out.why === 'needs-you') { expect(f.currentIsEmpty, label).toBe(true); expect(out.atCard, label).toBe(true) } else expect(out.atCard, label).toBe(false)
      if (out.why === 'unread') expect(live.filter(r => r.chatId !== f.current), label).toEqual([])
      if (out.why === 'running') expect(live.some(r => r.chatId === out.chatId) || f.chats.some(c => c.id === out.chatId && !isTerminal(c.state)), label).toBe(true)
      if (out.why === 'unread') expect(f.unread, label).toContain(out.chatId)
    }
  })
})
