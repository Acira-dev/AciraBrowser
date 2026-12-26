// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the local scorecard prints a golden table from a folder of reports: per reason code asked, allow / deny / always rates with Wilson intervals, the median card-open bucket, takeover or Stop after an allow,
// blocks with retry; the approval-fatigue candidates (asked and nearly always allowed) and the regret candidates (allowed then stopped), with a minimum-count rule. Failing-first.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'
import type { AskRow, BlockRow, DecisionReport, OutcomeRow, ReasonCode } from '../../src/guard/telemetry/vocab'

const script = path.resolve(__dirname, '..', '..', 'scripts', 'decision-scorecard.mjs')
type Card = { total: { reports: number; sentWithoutOk: number }; rows: Array<Record<string, any>>; fatigue: Array<{ code: string }>; regret: Array<{ code: string; allowAfter: number }> }
type Mod = { wilson(k: number, n: number): { p: number; lo: number; hi: number }; scorecardOf(r: DecisionReport[], o?: Record<string, number>): Card; renderScorecard(c: Card): string }
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const load = async (): Promise<Mod> => (await import(/* @vite-ignore */ pathToFileURL(script).href)) as Mod

const ask = (code: ReasonCode, ans: AskRow['ans'], o: Partial<AskRow> = {}): AskRow => ({ k: 'ask', n: 1, codes: [code], cls: 'submit_form', ans, via: 'panel', open: 's3_10', after: 'none', rule: false, streak: 1, site: { c: 'other', r: 'unlisted' }, pri: 'agent', nir: false, why5: 'acira_default', dom: 'other', ctl: 'button', tk: 'click', pos: 'first', rep: false, prev: 'none', next: 'continued', okAfter: true, ...o })
const block = (code: ReasonCode, retry: boolean): BlockRow => ({ k: 'block', n: 2, codes: [code], cls: 'purchase', by: 'rule', retry, take: false, site: { c: 'other', r: 'unlisted' }, dom: 'other', next: 'continued', lab: 'none' })
let n = 0
const report = (rows: OutcomeRow[], extra: Partial<{ swo: number; end: 'done' | 'stopped' }> = {}): DecisionReport => {
  const empty = collectReport({ events: [], ref: String(++n).padStart(32, '0'), health: emptyHealth(), codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
  const task = { ...empty.rows[empty.rows.length - 1]!, steps: 40, asks: rows.filter((r) => r.k === 'ask').length, end: extra.end ?? 'done', swo: extra.swo ?? 0 } as OutcomeRow
  const r = { ...empty, rows: [...rows, task] }
  expect(validateReport(r).ok, 'the fixture itself is a valid report').toBe(true)
  return r
}
/** a fleet: plan_miss asked 200 times, always allowed (a fatigue candidate); q_not_asked 40 times, 10 denied; egress_hard 25 allowed and 5 of them followed by a Stop; 10 blocks of plan_miss_sensitive, 4 retried */
const fleet = (): DecisionReport[] => {
  const reports: DecisionReport[] = []
  for (let i = 0; i < 20; i++) reports.push(report(Array.from({ length: 10 }, () => ask('plan_miss', 'allow_once'))))
  reports.push(report([...Array.from({ length: 30 }, () => ask('q_not_asked', 'allow_once', { open: 's1_3' })), ...Array.from({ length: 10 }, () => ask('q_not_asked', 'deny', { open: 'lt1s' }))]))
  reports.push(report([...Array.from({ length: 20 }, () => ask('egress_hard', 'allow_task')), ...Array.from({ length: 5 }, () => ask('egress_hard', 'allow_once', { after: 'stop' }))], { end: 'stopped' }))
  reports.push(report(Array.from({ length: 10 }, (_, i) => block('plan_miss_sensitive', i < 4))))
  return reports
}

describe('TELEM0 local scorecard', () => {
  it('the Wilson interval is the textbook one (and 0 of n is not "0 percent for sure")', async () => {
    const { wilson } = await load()
    const a = wilson(0, 10)
    expect([a.lo, +a.hi.toFixed(4)]).toEqual([0, 0.2775])
    const b = wilson(10, 10)
    expect(+b.lo.toFixed(4)).toBe(0.7225)
    const c = wilson(50, 100)
    expect([+c.lo.toFixed(3), +c.hi.toFixed(3)]).toEqual([0.404, 0.596])
    expect(wilson(0, 0)).toEqual({ p: 0, lo: 0, hi: 1 })
  })

  it('counts per reason code, with the rates, the medians and the two candidate lists', async () => {
    const { scorecardOf } = await load()
    const card = scorecardOf(fleet())
    expect(card.total.reports).toBe(23)
    const by = Object.fromEntries(card.rows.map((r) => [r.code, r]))
    expect(by.plan_miss).toMatchObject({ asked: 200, answered: 200, allow: 200, deny: 0, openMedian: 's3_10', trusted: true })
    expect(by.plan_miss.allowRate.lo).toBeGreaterThan(0.97)
    expect(by.q_not_asked).toMatchObject({ asked: 40, answered: 40, allow: 30, deny: 10, fast: 10 })
    expect(by.q_not_asked.allowRate.p).toBeCloseTo(0.75, 5)
    expect(by.egress_hard).toMatchObject({ asked: 25, allow: 25, always: 0, widen: 20, allowAfter: 5 })
    expect(by.plan_miss_sensitive).toMatchObject({ blocks: 10, blockRetry: 4 })
    expect(card.fatigue.map((r) => r.code)).toEqual(['plan_miss']) // asked 200, all allowed: lower bound 0.98
    expect(card.regret.map((r) => `${r.code}:${r.allowAfter}`)).toEqual(['egress_hard:5'])
  })

  it('a code with fewer answers than the minimum is never a fatigue candidate (100 of 100 allowed has a lower bound of 0.963)', async () => {
    const { scorecardOf } = await load()
    const few = [report(Array.from({ length: 10 }, () => ask('plan_miss', 'allow_once'))), report(Array.from({ length: 10 }, () => ask('plan_miss', 'allow_once')))]
    expect(scorecardOf(few).fatigue).toEqual([]) // 20 answered, lower bound far below 0.97
    expect(scorecardOf(few, { min: 30 }).rows[0]!.trusted).toBe(false)
    const hundred = Array.from({ length: 10 }, () => report(Array.from({ length: 10 }, () => ask('plan_miss', 'allow_once'))))
    expect(scorecardOf(hundred).fatigue).toEqual([])
    expect(scorecardOf(hundred, { approveLower: 0.95 }).fatigue).toEqual([]) // the upper bound of "denied or edited" is still 3.7 percent, above 2
    expect(scorecardOf(hundred, { approveLower: 0.95, yieldUpper: 0.05 }).fatigue.map((r) => r.code)).toEqual(['plan_miss'])
  })

  it('closed questions are not answers, and a P0 alarm (an effect that ran unasked) is printed loudly', async () => {
    const { scorecardOf, renderScorecard } = await load()
    const card = scorecardOf([report([ask('plan_miss', 'expired', { via: 'timeout' }), ask('plan_miss', 'stopped', { via: 'stop' }), ask('plan_miss', 'deny')], { swo: 2 })])
    expect(card.rows[0]).toMatchObject({ asked: 3, answered: 1, closed: 2 })
    expect(card.total.sentWithoutOk).toBe(2)
    expect(renderScorecard(card)).toContain('sentWithoutOk=2  <<< P0')
  })

  it('prints a golden table from a folder through the command line', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'telem0-card-'))
    dirs.push(dir)
    fleet().forEach((r, i) => writeFileSync(path.join(dir, `${String(i + 1).padStart(10, '0')}-${r.ref.slice(0, 8)}.json`), JSON.stringify(r)))
    writeFileSync(path.join(dir, 'notes.json'), '{"not":"a report"}')
    const out = execFileSync(process.execPath, [script, dir], { encoding: 'utf8' })
    expect(out).toContain('Decision scorecard: 23 reports')
    expect(out).toMatch(/reason code\s+asked answ allow% \[95% interval\]/)
    expect(out).toMatch(/plan_miss\s+200\s+200\s+100% \[98-100\]/)
    expect(out).toMatch(/q_not_asked\s+40\s+40\s+75% \[60-86\]/)
    expect(out).toMatch(/egress_hard\s+25\s+25\s+100% \[87-100\]\s+0%\s+0%\s+0%\s+0%\s+0%\s+s3_10\s+5\/25 20% \[9-39\]/)
    expect(out).toMatch(/plan_miss_sensitive\s+0\s+0\s+-.*\s10\s+40%/)
    expect(out).toContain('Asked and nearly always allowed')
    expect(out).toMatch(/\n {2}plan_miss\s+answered 200/)
    expect(out).toMatch(/egress_hard\s+5 of 25 allowed/)
    const empty = mkdtempSync(path.join(tmpdir(), 'telem0-card-'))
    dirs.push(empty)
    expect(spawnSync(process.execPath, [script, empty], { encoding: 'utf8' }).status).toBe(1)
    expect(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status).toBe(2)
  })
})
