// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 APQ-10 (B3): a request for the same account that the person already refused in the run is a repeat; one they allowed, or another account, is not.
import { describe, expect, it } from 'vitest'
import type { GrantRequest, ProfileRef, RunEvent } from '@contracts'
import { isRepeatOfRefusal } from './model'

const WORK: ProfileRef = { profileId: 'p2', label: 'B', name: 'Work', home: false }
const OTHER: ProfileRef = { profileId: 'p3', label: 'C', name: 'Other', home: false }
const req = (requestId: string, target: ProfileRef): GrantRequest => ({ requestId, target, sites: ['mail.example'], ops: ['read'], source: 'agent', inUserRequest: false } as unknown as GrantRequest)
const asked = (seq: number, r: GrantRequest): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: seq, type: 'grant.requested', request: r } as unknown as RunEvent)
const closed = (seq: number, requestId: string, outcome: string): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: seq, type: 'notice', level: 'info', tpl: 'profile.request_closed', values: { requestId, outcome } } as RunEvent)

describe('isRepeatOfRefusal', () => {
  it('is a repeat when the same account was refused (or closed) earlier in the run', () => {
    const a = req('a', WORK), b = req('b', WORK)
    expect(isRepeatOfRefusal(b, [asked(1, a), closed(2, 'a', 'denied'), asked(3, b)])).toBe(true)
    expect(isRepeatOfRefusal(b, [asked(1, a), closed(2, 'a', 'closed'), asked(3, b)])).toBe(true)
  })
  it('is not a repeat for the first request, another account, or after an allow', () => {
    const a = req('a', WORK), b = req('b', WORK), c = req('c', OTHER)
    expect(isRepeatOfRefusal(a, [asked(1, a)])).toBe(false)
    expect(isRepeatOfRefusal(c, [asked(1, a), closed(2, 'a', 'denied'), asked(3, c)])).toBe(false)
    const granted = { runId: 'r1', chatId: 'c1', seq: 2, at: 2, type: 'grant.changed', change: 'created', grant: { id: 'g1', target: WORK } } as unknown as RunEvent
    expect(isRepeatOfRefusal(b, [asked(1, a), granted, asked(3, b)])).toBe(false)
  })
})
