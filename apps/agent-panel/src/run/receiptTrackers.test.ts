// SPDX-License-Identifier: AGPL-3.0-only
// WP-D R20: the control receipt says how many ad / tracker requests the quarantine trials dropped (counts only from the receipt, never a fixed string).
import type { Receipt } from '@contracts'
import { describe, expect, it } from 'vitest'
import { receiptLine } from './format'

const base: Receipt = { durationMs: 72_000, steps: 3, approvals: 0, blocked: 0, autoCleared: 1, asked: 0, profilesUsed: [], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 }

describe('receipt: trackers dropped by quarantine trials', () => {
  it('shows "N trackers blocked" only when the receipt has them', () => {
    expect(receiptLine(base).parts.join(' ')).not.toMatch(/tracker/)
    expect(receiptLine({ ...base, trackersDropped: { count: 1, hosts: ['www.google-analytics.com'] } }).parts).toContain('1 tracker blocked')
    expect(receiptLine({ ...base, trackersDropped: { count: 5, hosts: ['a.example'] } }).parts).toContain('5 trackers blocked')
    expect(receiptLine({ ...base, trackersDropped: { count: 0, hosts: [] } }).parts.join(' ')).not.toMatch(/tracker/)
  })
})
