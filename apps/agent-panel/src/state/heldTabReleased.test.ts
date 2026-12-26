// SPDX-License-Identifier: AGPL-3.0-only
// A "your turn" prompt goes when its tab leaves the task (a stopped helper's tab): nobody is waiting for the person any more.
import { beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef } from '@contracts'
import { ingestEvents, resetRunsForTests, runsStore } from './runs'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })

beforeEach(() => resetRunsForTests())

describe('a released tab', () => {
  it('takes its own hand-over prompt with it, not another tab\'s', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'takeover', tabId: 'tab-1', profile: HOME, state: 'requested', reason: 'login' }, { ...b(3), type: 'tab.released', tabId: 'tab-2' }])
    expect(runsStore.get().runs.r1!.takeover?.tabId).toBe('tab-1')
    ingestEvents([{ ...b(4), type: 'tab.released', tabId: 'tab-1' }])
    expect(runsStore.get().runs.r1!.takeover).toBeUndefined()
  })
})
