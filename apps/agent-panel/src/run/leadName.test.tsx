// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P4 (audit): the approval's kicker said "Helper 0" for the lead worker, which reads as a broken counter. The lead is the agent itself: it carries the agent's own name and no helper label.
import { describe, expect, it } from 'vitest'
import { isLeadWorker } from '../approvals/HelperAskLabel'
import { helperName, helperNo } from './subagents'

describe('the lead worker is never "Helper 0"', () => {
  it('worker 0 (and root / main / none) is the lead', () => {
    for (const id of ['root', 'main', '', 'w0']) expect(isLeadWorker(id), id).toBe(true)
    for (const id of ['w1', 'w2', 'w12']) expect(isLeadWorker(id), id).toBe(false)
  })
  it('a label that ends in 0 is worded with the agent\'s name, a real helper keeps its number', () => {
    expect(helperNo({ label: 'Helper 0' })).toBe(0)
    expect(helperName({ label: 'Helper 0' })).not.toMatch(/\b0\b|Helper/)
    expect(helperName({ label: 'Helper 0' }).length).toBeGreaterThan(1)
    expect(helperName({ label: 'Helper 2' })).toBe('Helper 2')
  })
})
