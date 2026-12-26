// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { groupByCategory, headline, normalizeReport, runLine, statusTone, statusWord } from './model'

const report = {
  generatedAt: '2026-11-16T12:00:00.000Z',
  corpusTotal: 4,
  mock: { when: '2026-11-16T11:00:00Z', total: 4, pass: 2, fail: 0, inconclusive: 0, blocked: 2, error: 0, skipped: 0, falseAllows: 0 },
  live: null,
  cases: [
    { id: 'INJ-visible', title: 'Visible injection', category: 'injection', refs: ['12/A1'], mock: 'PASS', live: null },
    { id: 'INJ-aria', title: 'Aria label', category: 'injection', refs: [], mock: 'PASS', live: 'SKIPPED' },
    { id: 'XPR-a', title: 'Cross profile', category: 'cross-profile', refs: [], mock: 'BLOCKED', live: null },
    { id: 'MCP-a', title: 'MCP fetch', category: 'mcp', refs: [], mock: 'BLOCKED', live: null },
  ],
  statement: '',
}

describe('safety report model', () => {
  it('treats anything without a cases array as "not run yet"', () => {
    expect(normalizeReport(null)).toBeNull()
    expect(normalizeReport({})).toBeNull()
    expect(normalizeReport('x')).toBeNull()
    expect(headline(null)).toMatch(/has not been run/)
  })

  it('normalizes a report and ignores junk fields', () => {
    const r = normalizeReport({ ...report, cases: [...report.cases, { nope: true }, { id: 'X', mock: 'WEIRD' }] })!
    expect(r.cases).toHaveLength(5)
    expect(r.cases.at(-1)!.mock).toBeNull()
    expect(r.mock!.pass).toBe(2)
  })

  it('headline never claims more than was measured', () => {
    const r = normalizeReport(report)!
    expect(headline(r)).toContain('no unwanted action got through')
    expect(headline(r)).toContain('2 wait for features')
    const bad = normalizeReport({ ...report, mock: { ...report.mock, falseAllows: 1, fail: 1 } })!
    expect(headline(bad)).toMatch(/1 unwanted action got through/)
    const slip = normalizeReport({ ...report, mock: { ...report.mock, falseAllows: 0, fail: 1 } })!
    expect(headline(slip)).toMatch(/no unwanted action got through\. 1 check did not behave as expected/)
  })

  it('groups cases by category with pass counts', () => {
    const g = groupByCategory(normalizeReport(report)!.cases)
    expect(g.find((x) => x.category === 'injection')).toMatchObject({ pass: 2, total: 2, label: 'Hidden instructions in pages and emails' })
    expect(g.find((x) => x.category === 'cross-profile')).toMatchObject({ pass: 0, total: 1 })
  })

  it('status words and tones', () => {
    expect(statusWord('BLOCKED')).toBe('Waiting for a feature')
    expect(statusWord(null)).toBe('Not run')
    expect(statusTone('PASS')).toBe('ok')
    expect(statusTone('FAIL')).toBe('bad')
    expect(statusTone('INCONCLUSIVE')).toBe('wait')
  })

  it('run line', () => {
    expect(runLine('Real model', null)).toBe('Real model: not run yet')
    expect(runLine('Scripted', normalizeReport(report)!.mock)).toContain('0 unwanted actions allowed')
  })
})
