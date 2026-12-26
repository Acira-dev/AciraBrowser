// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (O10, ruled 17 Dec 2026 by the team): a usage window under an hour is worded with its real length ("30-minute limit"); it read "1-hour limit".
import { describe, expect, it } from 'vitest'
import { readReports, windowSentence } from '@browser/features/usage/usage'
import { tr } from '../../ui/tr'

const NOW = Date.now()
const view = (label: Record<string, unknown>) => readReports({ reports: [{ key: 'k', view: { state: 'ok', canRefresh: false, windows: [{ id: 'w', label, scope: 'quota', unit: 'percent', usedFraction: 0.4 }] } }] }).get('k')!.view!.windows[0]!

describe('HUNT10: the words of a window under an hour', () => {
  it('"30-minute limit", and with the provider\'s own name', () => {
    expect(windowSentence(tr as never, view({ kind: 'minutes', n: 30 }), NOW)).toMatch(/^30-minute limit: 40% used/)
    expect(windowSentence(tr as never, view({ kind: 'minutes', n: 45, name: 'Spark' }), NOW)).toMatch(/^45-minute limit/)
    expect(windowSentence(tr as never, view({ kind: 'minutes', n: 45, name: 'Spark' }), NOW)).toContain('Spark')
  })
  it('an hour and longer read as before', () => {
    expect(windowSentence(tr as never, view({ kind: 'hours', n: 5 }), NOW)).toMatch(/^5-hour limit: 40% used/)
  })
})
