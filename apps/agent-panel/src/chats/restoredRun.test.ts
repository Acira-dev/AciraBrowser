// SPDX-License-Identifier: AGPL-3.0-only
// NIGHT2-A row 6: after a restart a task that was running comes back stopped (interrupted): one row for the chat, no Stop control (the run is not live).
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '@contracts'
import { ingestEvents, resetRunsForTests, runsStore, activeRunOfChat, isTerminal } from '../state/runs'
import { groupChats } from './ChatsPopover'

const ev = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: seq })
const history: RunEvent[] = [
  { ...ev(1), type: 'run.state', state: 'running' },
  { ...ev(2), type: 'run.state', state: 'interrupted', reason: 'restart' } as RunEvent,
]
beforeEach(() => resetRunsForTests())

describe('a run restored after a restart', () => {
  it('is terminal, has no active run (no Stop), and the chat is ONE row in Recent, however often its history is replayed', () => {
    ingestEvents(history); ingestEvents(history) // chats.get events, then the replayed stream
    const s = runsStore.get()
    expect(s.order.length).toBe(1)
    expect(isTerminal(s.runs['r1']!.state)).toBe(true)
    expect(activeRunOfChat(s, 'c1')).toBeUndefined()
    const rows = groupChats([{ id: 'c1', title: 'restart test', updatedAt: 5, state: 'interrupted' }], s, '')
    expect(rows.map(r => [r.id, r.group])).toEqual([['c1', 'recent']])
  })
  it('a late event of the old run (running after interrupted) does not bring the Stop control back', () => {
    ingestEvents(history)
    ingestEvents([{ ...ev(1), type: 'run.state', state: 'running' }])
    expect(activeRunOfChat(runsStore.get(), 'c1')).toBeUndefined()
  })
})
