// SPDX-License-Identifier: AGPL-3.0-only
// CREDITUI2 (F2): the signed-out sentences' numbers equal the server's own seed. Reads services/acira-cloud/supabase/migrations/20261213000300_guard_credits.sql (or the file named by ACIRA_CREDIT_SEED).
// The seed is on branch guard/credit1-accounts: where it is not in the tree yet the cross-check is SKIPPED under a loud name, and the constants are still checked against each other.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CREDIT_FACTOR, FREE_ABOUT_TASKS, FREE_CREDITS, INSIDER_CREDITS } from './signedOutAllowance'

const SEED = process.env.ACIRA_CREDIT_SEED ?? path.resolve(__dirname, '../../../../../services/acira-cloud/supabase/migrations/20261213000300_guard_credits.sql')
const have = existsSync(SEED)

describe('signed-out allowance constants', () => {
  it('are whole and consistent', () => {
    expect(FREE_CREDITS % CREDIT_FACTOR).toBe(0)
    expect(FREE_ABOUT_TASKS).toBe(FREE_CREDITS / CREDIT_FACTOR)
    expect(INSIDER_CREDITS).toBeGreaterThan(FREE_CREDITS)
  })
  it.skipIf(have)('SKIPPED: the server seed guard_credits.sql is not in this tree (branch guard/credit1-accounts), so the cross-check did not run', () => { expect(have).toBe(false) })
  it.skipIf(!have)('equal the server seed: free and insider credits, credit_factor', () => {
    const sql = readFileSync(SEED, 'utf8')
    const rows = [...sql.matchAll(/\(\s*'([a-z]+)'\s*,\s*(\d+)\s*\)/g)].filter(m => /guard_credit_allowance/.test(sql.slice(Math.max(0, m.index! - 400), m.index!)))
    const allowance = Object.fromEntries(rows.map(m => [m[1], Number(m[2])]))
    expect(allowance.free).toBe(FREE_CREDITS)
    expect(allowance.insider).toBe(INSIDER_CREDITS)
    expect(Number(/'credit_factor'\s*,\s*'(\d+)'/.exec(sql)?.[1])).toBe(CREDIT_FACTOR)
  })
})
