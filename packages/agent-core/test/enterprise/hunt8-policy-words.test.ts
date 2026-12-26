// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (O3, O4, ruled 17 Dec 2026 by the team): the organisation's policy says what it ignores.
//   O3: a typo inside a section (`sites.blocked`, `limits.actionPerTask`) was accepted in silence: the rule simply did not exist. It now gets the same "Unknown setting ... ignored" warning as an unknown top-level key, and
//       the warnings of a loaded policy reach the agent's log (they were computed and read by nobody).
//   O4: a limit (and the audit sizes) of 0 is read as 1, as before; the words now say "1 or more", and a 0 is named in a warning.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createManagedPolicy, managedLocations, parseManagedPolicy } from '../../src/enterprise/managed-policy'

const parse = (o: Record<string, unknown>) => parseManagedPolicy(JSON.stringify({ version: 1, ...o }))

describe('HUNT8 (O3): unknown keys inside a section', () => {
  it('each is named in a warning, with its section; the policy is still read', () => {
    const r = parse({ sites: { block: ['a.example'], blocked: ['b.example'] }, limits: { actionPerTask: 3 }, actions: { blocks: ['purchase'] }, agent: { alowed: false }, masking: { categories: { cardz: true }, pattern: [] }, learning: { max: 3 } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.warnings).toEqual(expect.arrayContaining([
      'Unknown setting "sites.blocked" ignored', 'Unknown setting "limits.actionPerTask" ignored', 'Unknown setting "actions.blocks" ignored', 'Unknown setting "agent.alowed" ignored',
      'Unknown setting "masking.categories.cardz" ignored', 'Unknown setting "masking.pattern" ignored', 'Unknown setting "learning.max" ignored',
    ]))
    expect(r.policy.sites.block).toEqual(['a.example'])
  })
  it('a policy with only known keys has no warning', () => {
    const r = parse({ strict: false, note: 'n', agent: { allowed: true, background: false }, connections: { allow: ['local'] }, connectors: { directory: true, allowList: ['acira:google-drive'], localServers: false }, mode: { ceiling: 'ask_first' }, sites: { allow: ['a.example'], block: ['b.example'] }, actions: { block: ['purchase'], ask: ['delete'] }, vault: { agent: true, mailCodes: false, links: true, cardLimitMinor: 5000 }, recording: 'on', audit: { maxFileMB: 5, keepFiles: 9 }, content: { stayLocalSites: ['c.example'] }, privacy: { treatEverySiteAsPrivate: false, internalDomains: ['corp.example'] }, limits: { actionsPerTask: 9 }, masking: { categories: { cards: true }, patterns: [{ name: 'Order', regex: 'ORD-\\d+' }] }, learning: { allowed: true, maxRecords: 5 } })
    expect(r.ok && r.warnings).toEqual([])
  })
  it('an unknown top-level key keeps its warning as before', () => {
    const r = parse({ future: 1 })
    expect(r.ok && r.warnings).toEqual(['Unknown setting "future" ignored'])
  })
  it('the warnings of a loaded policy reach the log, once per policy file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hunt8-'))
    const locations = managedLocations({ testDir: dir })
    writeFileSync(locations.file, JSON.stringify({ version: 1, sites: { blocked: ['b.example'] } }))
    const lines: string[] = []
    const svc = createManagedPolicy({ locations, watch: false, log: (m) => lines.push(m), weakLocation: () => false })
    svc.reload()
    svc.reload()
    expect(lines.filter((l) => l.includes('Unknown setting "sites.blocked" ignored')).length).toBe(1)
    svc.dispose()
  })
})

describe('HUNT8 (O4): a limit of 0', () => {
  it('is read as 1 (as before), and named in a warning', () => {
    const r = parse({ limits: { spendApprovalsPerDay: 0 }, audit: { keepFiles: 0 } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.policy.limits.spendApprovalsPerDay).toBe(1)
    expect(r.policy.audit.keepFiles).toBe(1)
    expect(r.warnings).toEqual(expect.arrayContaining(['limits.spendApprovalsPerDay: 0 is read as 1', 'audit.keepFiles: 0 is read as 1']))
  })
  it('a value that is not a whole number says "1 or more"', () => {
    for (const [k, v] of [['limits', { actionsPerTask: -1 }], ['limits', { runMinutes: 2.5 }], ['audit', { maxFileMB: 'big' }]] as const) {
      const r = parse({ [k]: v })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error, JSON.stringify(v)).toMatch(/must be a whole number, 1 or more/)
    }
  })
  it('a setting that may be 0 keeps its own words', () => {
    const r = parse({ vault: { cardLimitMinor: -5 } })
    expect(!r.ok && r.error).toMatch(/whole number from 0 to/)
  })
})
