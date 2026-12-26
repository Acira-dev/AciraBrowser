// SPDX-License-Identifier: AGPL-3.0-only
// INT2: no shebang line (run it with `node scripts/decision-scorecard.mjs <folder>`): in a CRLF checkout (core.autocrlf=true) the test's import of a shebang file ending in "\r" fails to parse.
// TELEM0 (U0 of TELEM1): the LOCAL scorecard. Reads a folder of decision reports (<data dir>/decision-reports/*.json, the ring the device keeps) and prints, per reason code: how often Acira asked, what the person
// answered, how long the card stayed open, what followed an "allow", and how blocks went; then two short lists: the questions that are asked and nearly always allowed (approval-fatigue candidates) and the
// "allowed, then stopped or taken over" codes (regret candidates). Pure node, no dependency. It only reads: it changes nothing and sends nothing.
//   node scripts/decision-scorecard.mjs <folder> [--min 20] [--approve-lower 0.97] [--yield-upper 0.02] [--json]
// Statistics (TELEM1 2.2): rates carry a Wilson 95 percent interval (the plain interval is poor for small counts); a rate is only trusted at `--min` answered questions (default 20: a single install; the fleet table
// uses 200 answered from 20 installs); the fatigue list needs the LOWER bound of the approve rate at or above --approve-lower AND the UPPER bound of the "ask yield" (deny + edit + never) at or below --yield-upper
// (starting values, not research results); with zero events the 95 percent upper bound of a rate is about 3/n (the rule of three).
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const Z = 1.96
const BUCKETS = ['lt1s', 's1_3', 's3_10', 's10_60', 'gt60s']
const ALLOW = new Set(['allow_once', 'allow_task', 'always_site', 'repeat_once'])
const DENY = new Set(['deny', 'deny_note', 'never_element'])
const CLOSED = new Set(['expired', 'stopped', 'stale', 'withdrawn'])

/** Wilson score interval for k of n (z = 1.96). n = 0 gives [0, 1]. */
export function wilson(k, n, z = Z) {
  if (!(n > 0)) return { p: 0, lo: 0, hi: 1 }
  const p = k / n
  const d = 1 + (z * z) / n
  const c = (p + (z * z) / (2 * n)) / d
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d
  return { p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) }
}

const isReport = (r) => r && typeof r === 'object' && r.v === 1 && Array.isArray(r.rows) && r.counters && typeof r.counters === 'object'

/** the reports in a folder (files that are not reports are counted, never read further) */
export function readReports(dir) {
  const reports = []
  let skipped = 0
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      const r = JSON.parse(readFileSync(path.join(dir, f), 'utf8'))
      if (isReport(r)) reports.push(r)
      else skipped++
    } catch { skipped++ }
  }
  return { reports, skipped }
}

const median = (buckets) => {
  if (!buckets.length) return '-'
  const sorted = [...buckets].sort((a, b) => BUCKETS.indexOf(a) - BUCKETS.indexOf(b))
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

/** the scorecard of a list of reports, as data (the printer below renders it) */
export function scorecardOf(reports, opts = {}) {
  const min = opts.min ?? 20
  const approveLower = opts.approveLower ?? 0.97
  const yieldUpper = opts.yieldUpper ?? 0.02
  const by = new Map()
  const slot = (code) => {
    let s = by.get(code)
    if (!s) by.set(code, (s = { code, asked: 0, answered: 0, allow: 0, deny: 0, edit: 0, always: 0, widen: 0, closed: 0, fast: 0, opens: [], allowAfter: 0, blocks: 0, blockRetry: 0, blockTake: 0 }))
    return s
  }
  const total = { reports: reports.length, tasks: { done: 0, stopped: 0, failed: 0, abandoned: 0 }, asks: 0, steps: 0, sentWithoutOk: 0, secretsToAi: 0, counters: {} }
  for (const r of reports) {
    for (const row of r.rows) {
      if (row.k === 'task') {
        total.tasks[row.end] = (total.tasks[row.end] ?? 0) + 1
        total.asks += row.asks; total.steps += row.steps; total.sentWithoutOk += row.swo; total.secretsToAi += row.sec
      } else if (row.k === 'ask') {
        const s = slot(row.codes[0])
        s.asked++
        if (CLOSED.has(row.ans)) { s.closed++; continue }
        s.answered++
        s.opens.push(row.open)
        if (row.open === 'lt1s' || row.streak >= 5) s.fast++
        if (ALLOW.has(row.ans)) { s.allow++; if (row.after !== 'none') s.allowAfter++ }
        if (DENY.has(row.ans)) s.deny++
        if (row.ans === 'edit') s.edit++
        if (row.ans === 'always_site') s.always++
        if (row.ans === 'always_site' || row.ans === 'allow_task' || row.rule) s.widen++
      } else if (row.k === 'block') {
        const s = slot(row.codes[0])
        s.blocks++
        if (row.retry) s.blockRetry++
        if (row.take) s.blockTake++
      }
    }
    for (const [k, v] of Object.entries(r.counters)) total.counters[k] = (total.counters[k] ?? 0) + v
  }
  const rows = [...by.values()].sort((a, b) => b.asked + b.blocks - (a.asked + a.blocks) || a.code.localeCompare(b.code)).map((s) => {
    const allow = wilson(s.allow, s.answered)
    const yieldK = s.deny + s.edit
    const yld = wilson(yieldK, s.answered)
    return { ...s, trusted: s.answered >= min, allowRate: allow, denyRate: wilson(s.deny, s.answered), editRate: wilson(s.edit, s.answered), alwaysRate: wilson(s.always, s.answered), widenRate: wilson(s.widen, s.answered), closedRate: wilson(s.closed, s.asked), yieldRate: yld, fastRate: wilson(s.fast, s.answered), openMedian: median(s.opens), afterRate: wilson(s.allowAfter, s.allow), retryRate: wilson(s.blockRetry, s.blocks), takeRate: wilson(s.blockTake, s.blocks) }
  })
  const fatigue = rows.filter((s) => s.trusted && s.allowRate.lo >= approveLower && s.yieldRate.hi <= yieldUpper)
  const regret = rows.filter((s) => s.allowAfter > 0).sort((a, b) => b.allowAfter - a.allowAfter || b.afterRate.lo - a.afterRate.lo).slice(0, 10)
  return { options: { min, approveLower, yieldUpper }, total, rows, fatigue, regret }
}

const pct = (w, trust = true) => (trust ? `${(w.p * 100).toFixed(0)}% [${(w.lo * 100).toFixed(0)}-${(w.hi * 100).toFixed(0)}]` : `${(w.p * 100).toFixed(0)}%*`)
const pad = (s, n) => String(s).padEnd(n)

export function renderScorecard(card) {
  const { total, rows, options } = card
  const out = []
  out.push(`Decision scorecard: ${total.reports} reports (${Object.entries(total.tasks).map(([k, v]) => `${v} ${k}`).join(', ')}); ${total.asks} questions in ${total.steps} steps${total.steps ? ` (${((total.asks / total.steps) * 100).toFixed(1)} per 100 steps)` : ''}`)
  out.push(`Alarms that must be 0: sentWithoutOk=${total.sentWithoutOk}${total.sentWithoutOk ? '  <<< P0: an effect ran that should have asked' : ''}, secretsToAi=${total.secretsToAi}${total.secretsToAi ? '  <<< P0' : ''}`)
  const health = Object.entries(total.counters).filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`)
  out.push(`Health: ${health.length ? health.join(' ') : 'nothing to report'}`)
  out.push('')
  out.push(['reason code'.padEnd(24), 'asked', 'answ', 'allow% [95% interval]'.padEnd(22), 'deny%'.padEnd(6), 'edit%'.padEnd(6), 'always%'.padEnd(8), 'closed%'.padEnd(8), 'fast%'.padEnd(6), 'open p50'.padEnd(9), 'allow->stop/take'.padEnd(18), 'blocks', 'retry%', 'take%'].join(' '))
  for (const s of rows) {
    const t = s.trusted
    out.push([
      pad(s.code, 24), pad(s.asked, 5), pad(s.answered, 4), pad(s.answered ? pct(s.allowRate, t) : '-', 22), pad(s.answered ? pct(s.denyRate, false).replace('*', '') : '-', 6), pad(s.answered ? pct(s.editRate, false).replace('*', '') : '-', 6),
      pad(s.answered ? pct(s.alwaysRate, false).replace('*', '') : '-', 8), pad(s.asked ? pct(s.closedRate, false).replace('*', '') : '-', 8), pad(s.answered ? pct(s.fastRate, false).replace('*', '') : '-', 6), pad(s.openMedian, 9),
      pad(s.allow ? `${s.allowAfter}/${s.allow} ${pct(s.afterRate, t)}` : '-', 18), pad(s.blocks, 6), pad(s.blocks ? pct(s.retryRate, false).replace('*', '') : '-', 6), s.blocks ? pct(s.takeRate, false).replace('*', '') : '-',
    ].join(' '))
  }
  out.push(`(* or no interval: fewer than ${options.min} answered questions, too few to trust; the interval is Wilson 95 percent)`)
  out.push('')
  out.push(`Asked and nearly always allowed (approval-fatigue candidates: answered >= ${options.min}, lower bound of allow >= ${options.approveLower}, upper bound of deny+edit <= ${options.yieldUpper}):`)
  if (!card.fatigue.length) out.push('  none yet (a code needs about 190 answered questions, none of them denied or edited, to pass these bounds)')
  for (const s of card.fatigue) out.push(`  ${pad(s.code, 24)} answered ${s.answered}, allow ${pct(s.allowRate)}, deny+edit ${pct(s.yieldRate)}, fast ${pct(s.fastRate, false).replace('*', '')}`)
  out.push('Allowed, then stopped or taken over within two steps (regret candidates: read these first, they are signals, not proof):')
  if (!card.regret.length) out.push('  none')
  for (const s of card.regret) out.push(`  ${pad(s.code, 24)} ${s.allowAfter} of ${s.allow} allowed ${pct(s.afterRate, s.trusted)}${s.trusted ? '' : ' (few answers)'}`)
  return out.join('\n')
}

function main(argv) {
  const args = argv.slice(2)
  const flag = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : dflt }
  const dir = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && args[i - 1] !== '--json'))
  if (!dir) { console.error('usage: node scripts/decision-scorecard.mjs <folder of decision reports> [--min 20] [--approve-lower 0.97] [--yield-upper 0.02] [--json]'); return 2 }
  const { reports, skipped } = readReports(dir)
  const card = scorecardOf(reports, { min: flag('min', 20), approveLower: flag('approve-lower', 0.97), yieldUpper: flag('yield-upper', 0.02) })
  console.log(args.includes('--json') ? JSON.stringify(card, null, 2) : renderScorecard(card))
  if (skipped) console.error(`(${skipped} file(s) in the folder were not decision reports and were ignored)`)
  return reports.length ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv)
