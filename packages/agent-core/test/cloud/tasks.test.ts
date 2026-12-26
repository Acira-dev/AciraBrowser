// SPDX-License-Identifier: AGPL-3.0-only
// GUARD: the monthly task allowance in the entitlements answer: strict parsing, "unknown" for an older server (never unlimited), plus / pro / team plans.
import { describe, expect, it, vi } from 'vitest'
import { createAccountService, memorySnapshotCache, parseTasks } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

const TASKS = { limit: 500, used: 12, running: 1, remaining: 487, periodStart: 1_800_000_000_000, periodEnd: 1_802_600_000_000 }

async function read(body: Record<string, unknown>) {
  const now = clock()
  const f = fakeFetch(() => json(body))
  const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
  const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0 })
  return account.refresh({ force: true })
}

describe('tasks in the entitlements answer', () => {
  it('parses a good allowance and keeps it in the snapshot', async () => {
    const snap = await read(entitlementsBody({ tasks: TASKS, account: { signedIn: true, plan: 'plus', status: 'active', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false } }))
    expect(snap.account.plan).toBe('plus')
    expect(snap.tasks).toEqual(TASKS)
    expect(snap.reachable).toBe(true)
  })

  it('an answer without tasks (an older server) leaves the allowance unknown, not unlimited', async () => {
    const snap = await read(entitlementsBody())
    expect(snap.tasks).toBeUndefined()
    expect(snap.reachable).toBe(true)
  })

  it('malformed tasks are dropped (unknown), never trusted; remaining cannot exceed what the parts allow', () => {
    expect(parseTasks(null)).toBeUndefined()
    expect(parseTasks({ ...TASKS, limit: '500' })).toBeUndefined()
    expect(parseTasks({ ...TASKS, used: -1 })).toBeUndefined()
    expect(parseTasks({ ...TASKS, running: Number.NaN })).toBeUndefined()
    expect(parseTasks({ ...TASKS, periodEnd: TASKS.periodStart - 1 })).toBeUndefined()
    expect(parseTasks({ limit: 20 })).toBeUndefined()
    expect(parseTasks({ ...TASKS, remaining: 9999 })?.remaining).toBe(488) // COUNT1: `used` already counts the running task, so left = limit - used (it used to take `running` off again: 487)
    expect(parseTasks({ ...TASKS, limit: 20, used: 20, running: 0, remaining: 0 })?.remaining).toBe(0)
  })

  it('COUNT1: the number left is the accounts\' own: a running task is in `used` already and is never taken off twice (20 - 7 used, one of them running = 13, not 12)', () => {
    const real = { limit: 20, used: 7, running: 1, remaining: 13, periodStart: TASKS.periodStart, periodEnd: TASKS.periodEnd }
    expect(parseTasks(real)).toEqual(real)
    expect(parseTasks({ ...real, remaining: 20 })?.remaining).toBe(13) // an answer that claims more than the parts allow
    expect(parseTasks({ ...real, used: 20, running: 1, remaining: 0 })?.remaining).toBe(0)
  })

  it('COUNT1: a forced read asked while another is under way shows what changed after that one began (it waits, then reads once more; every forced ask meanwhile shares that read)', async () => {
    const now = clock()
    let used = 0
    const gates: Array<() => void> = []
    const f = fakeFetch(async () => { const mine = used; await new Promise<void>((r) => gates.push(r)); return json(entitlementsBody({ tasks: { ...TASKS, limit: 20, used: mine, running: mine, remaining: 20 - mine } })) })
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0 })
    const first = account.refresh({ force: true }) // a task starts: the panel reads
    await vi.waitFor(() => expect(gates.length).toBe(1))
    used = 1 // the accounts took the unit of a task that started after that read began
    const second = account.refresh({ force: true }) // the task ends: the panel reads again
    const third = account.refresh({ force: true })
    gates[0]!() // the first read ends with the number from before
    await vi.waitFor(() => expect(gates.length).toBe(2))
    gates[1]!()
    expect((await first).tasks?.used).toBe(0)
    expect((await second).tasks?.used).toBe(1) // not the stale 0: one number behind is what the live app showed
    expect((await third).tasks?.used).toBe(1)
    expect(f.calls.length).toBe(2) // one read under way, one shared follow-up
    expect(account.snapshot().tasks?.used).toBe(1)
  })

  it('an unknown plan name is refused as an invalid answer (the last good plan or Free stands)', async () => {
    const snap = await read(entitlementsBody({ account: { signedIn: true, plan: 'platinum', status: 'active', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false } }))
    expect(snap.reachable).toBe(false)
    expect(snap.account.plan).toBe('free')
  })
})
