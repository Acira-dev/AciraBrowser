// SPDX-License-Identifier: AGPL-3.0-only
// CREDIT1: `taskCredits` in the entitlements answer reaches the snapshot as `guardCredits`; an older server (no field) leaves it absent and the tasks as they were.
import { describe, expect, it } from 'vitest'
import { createAccountService, memorySnapshotCache } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

const TASKS = { limit: 20, used: 1, running: 0, remaining: 19, periodStart: 1_800_000_000_000, periodEnd: 1_802_600_000_000 }
const CREDITS = { limit: 400, used: 12, held: 0, left: 388, factor: 20, weights: { look: 1, change: 2, commit: 5, start: 3 }, periodStart: 1_800_000_000_000, periodEnd: 1_802_600_000_000 }
async function read(body: Record<string, unknown>) {
  const now = clock()
  const f = fakeFetch(() => json(body))
  const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
  return createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0 }).refresh({ force: true })
}
describe('task credits in the entitlements answer', () => {
  it('a good block reaches the snapshot beside the tasks; the old fields are untouched', async () => {
    const snap = await read(entitlementsBody({ tasks: TASKS, taskCredits: CREDITS }))
    expect(snap.guardCredits).toEqual(CREDITS)
    expect(snap.tasks).toEqual(expect.objectContaining({ limit: 20, remaining: 19 }))
  })
  it('an older server (no taskCredits) or a block that does not fit leaves it unknown, never unlimited', async () => {
    expect((await read(entitlementsBody({ tasks: TASKS }))).guardCredits).toBeUndefined()
    expect((await read(entitlementsBody({ tasks: TASKS, taskCredits: { ...CREDITS, limit: '400' } }))).guardCredits).toBeUndefined()
  })
})
