// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the report's strict schema (closed enums, bounded counts, max size, nothing else can be written), its canonical text, and the "never collected" proof: a run full of secrets
// leaves no trace of any of them in any row. Failing-first.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { canonicalJson, encodeReport, MAX_REPORT_BYTES, validateReport } from '../../src/guard/telemetry/schema'
import { COUNTER_KEYS } from '../../src/guard/telemetry/vocab'

const SECRETS = ['hunter2-PASSWORD-9931', 'jane.doe@example-secret.test', 'https://secret-host.example/private/path?token=SEKRET', 'Quarterly-Salary-Review.xlsx', 'MY-PRIVATE-WORDS-123', 'sk-live-AAAABBBBCCCCDDDD', 'Pat Q. Person', '4111 1111 1111 1111', 'secret-host.example']
let seq = 0
const T0 = 1_800_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-9', chatId: 'chat-9', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent

function secretRun(): RunEvent[] {
  seq = 0
  const [pw, mail, url, file, words, key, name, card, host] = SECRETS as [string, string, string, string, string, string, string, string, string]
  const profile = { id: 'prof-secret', name }
  const approval = (id: string): Record<string, unknown> => ({
    id, runId: 'run-9', workerId: 'root', principal: { kind: 'agent', chatId: 'chat-9', via: key }, profile, actionClass: 'send_message', tpl: `approval.${words}`, values: { recipient: mail, amount: card, site: host, file },
    origin: url, tabId: file, ruleIds: [`rule_${mail}`, `default.${words}`, `${key}`], whyTpl: `why.${words}`, digest: pw, choices: ['allow_once'], notInRequest: true, agentSays: words, caseId: url,
    cardFacts: { typed: pw, file }, changedSinceApproval: card, group: { items: [{ digest: pw, label: mail }] },
  })
  return [
    ev(0, { type: 'run.state', state: 'running' }),
    ev(10, { type: 'approval.requested', approval: approval('a1') }),
    ev(900, { type: 'approval.resolved', id: 'a1', choice: 'edit', via: 'panel' }),
    ev(1000, { type: 'step', step: { workerId: 'root', tool: `tool-${words}`, kind: 'type', profile, actionClass: 'input_text', verdict: 'block', decidedBy: 'rule', ruleIds: [`rule_${mail}`, key], summary: `Typed ${pw} into ${mail}`, delivery: 'done', origin: url, path: '/private/path', dest: url, destPath: '/x', target: { role: 'textbox', name: pw }, errorCode: words, sent: { host, typedBytes: 9, urlBytes: 4 }, qa: { args: pw, result: card }, why: { code: 'x', word: words, addr: url }, file: { name: file, path: `C:\\Users\\${name}\\${file}`, format: 'xlsx', bytes: 5 } } }),
    ev(1100, { type: 'quarantine.decided', summary: { caseId: url, workerId: words, profile, triggers: ['injection_tripwire', words], decision: { outcome: 'block', ruleIds: [mail], tpl: words, reasonCodes: [words] }, decidedBy: 'engine', latencyMs: 12, trackersDropped: [host] } }),
    ev(1200, { type: 'takeover', tabId: url, profile, state: 'user_control', reason: words, site: host, says: [{ id: words }] }),
    ev(1300, { type: 'notice', level: 'warn', tpl: `notice.${words}`, values: { site: host, text: pw } }),
    ev(1400, { type: 'run.state', state: 'stopping', reason: `${words} ${mail}` }),
    ev(1500, { type: 'run.state', state: 'stopped' }),
    ev(1600, { type: 'receipt', receipt: { durationMs: 1600, steps: 1, approvals: 1, blocked: 1, autoCleared: 0, asked: 1, profilesUsed: [profile], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, answerCheck: { says: [], commands: [pw] }, leaves: { sites: [{ host, actions: 1, typedBytes: 1, urlBytes: 1, savedLogins: 0, savedCards: 0 }] } } }),
  ]
}
const input = (events: RunEvent[], more: Partial<CollectInput> = {}): CollectInput => ({ events, ref: 'abcdef0123456789abcdef0123456789', health: emptyHealth(), codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [], ...more })

describe('TELEM0 never collected: a run full of secrets leaves none of them in a report', () => {
  it('no secret, address, file name, e-mail, name, key, wording or card number reaches any row (checked in the encoded text, in every case)', () => {
    const report = collectReport(input(secretRun(), {
      // even a code table or site resolver that returned the raw id / origin could not put it in: the schema holds only closed words
      codeOf: (id) => id as never,
      siteOf: (origin) => ({ c: origin as never, r: 'unlisted' }),
      revisions: [{ at: T0 + 1050, change: 'created', decision: 'allow', scope: 'website', actionClass: 'send_message', source: SECRETS[4] as never }],
    }))
    const text = encodeReport(report)
    for (const s of SECRETS) expect(text.includes(s), `leaked: ${s}`).toBe(false)
    expect(text.toLowerCase().includes('secret')).toBe(false)
    expect(validateReport(JSON.parse(text)).ok).toBe(true)
  })

  it('every string leaf of a report is a member of a closed list (or the one random reference); nothing else is writable', () => {
    const report = collectReport(input(secretRun()))
    const seen = new Set<string>()
    const walk = (v: unknown, path: string): void => {
      if (typeof v === 'string') { seen.add(`${path}=${v}`); return }
      if (Array.isArray(v)) return v.forEach((x) => walk(x, path))
      if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`)
    }
    walk(report, '')
    for (const entry of seen) for (const s of SECRETS) expect(entry.includes(s)).toBe(false)
    // and the validator refuses a free string in any enum position
    const bad = JSON.parse(encodeReport(report)) as { rows: Array<Record<string, unknown>> }
    for (const row of bad.rows) {
      for (const [k, v] of Object.entries(row)) {
        if (typeof v !== 'string') continue
        const probe = JSON.parse(JSON.stringify(bad)) as typeof bad
        probe.rows[bad.rows.indexOf(row)]![k] = 'free text: ' + SECRETS[4]
        expect(validateReport(probe).ok, `a free string was accepted in ${String(row.k)}.${k}`).toBe(false)
      }
    }
  })
})

describe('TELEM0 the report envelope', () => {
  const good = (): ReturnType<typeof collectReport> => collectReport(input(secretRun()))

  it('has a schema version, a random 32-hex task reference, rows and the closed counters', () => {
    const r = good()
    expect(r.v).toBe(1)
    expect(r.ref).toMatch(/^[0-9a-f]{32}$/)
    expect(Object.keys(r.counters).sort()).toEqual([...COUNTER_KEYS].sort())
    expect(Object.keys(r).sort()).toEqual(['counters', 'ref', 'rows', 'v'])
  })

  it('an invalid report is refused: unknown field, unknown enum value, a count out of bounds, a bad reference, a wrong version, too many rows, too big', () => {
    const base = JSON.parse(encodeReport(good())) as Record<string, any>
    const clone = (): Record<string, any> => JSON.parse(JSON.stringify(base))
    const refused = (mut: (r: Record<string, any>) => void): string => { const r = clone(); mut(r); const out = validateReport(r); return out.ok ? 'ACCEPTED' : out.why }
    expect(validateReport(base).ok).toBe(true)
    expect(refused((r) => { r.extra = 1 })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.v = 2 })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.ref = 'not-hex' })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.ref = r.ref.toUpperCase() })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.rows[0].extraField = 'x' })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.rows[0].k = 'secret' })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.rows = [] })).not.toBe('ACCEPTED') // the task row is required
    expect(refused((r) => { r.rows.push(r.rows[r.rows.length - 1]) })).not.toBe('ACCEPTED') // one task row
    expect(refused((r) => { r.counters.floorChanged = -1 })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.counters.floorChanged = 1.5 })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.counters.floorChanged = 2_000_000 })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.counters.unknownCounter = 1 })).not.toBe('ACCEPTED')
    expect(refused((r) => { delete r.counters.floorChanged })).not.toBe('ACCEPTED')
    expect(refused((r) => { const t = r.rows[r.rows.length - 1]; r.rows = Array.from({ length: 200 }, () => ({ ...r.rows[0] })).concat([t]) })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.rows[0].codes = ['plan_miss', 'plan_miss', 'plan_miss', 'plan_miss', 'plan_miss'] })).not.toBe('ACCEPTED')
    expect(refused((r) => { r.rows[0].n = 1_000_000 })).not.toBe('ACCEPTED')
    expect(validateReport(null).ok).toBe(false)
    expect(validateReport('text').ok).toBe(false)
    expect(validateReport([]).ok).toBe(false)
  })

  it('a report is at most 16 KB; a run with far more events than fit is cut down (lowest value first), the task row stays, and the cut is counted', () => {
    seq = 0
    const events: RunEvent[] = []
    for (let i = 0; i < 400; i++) {
      events.push(ev(i * 10, { type: 'approval.requested', approval: { id: `a${i}`, runId: 'run-9', workerId: 'root', principal: { kind: 'agent', chatId: 'c' }, profile: { id: 'p', name: 'n' }, actionClass: 'submit_form', tpl: 't', values: {}, origin: 'https://x.example', ruleIds: ['a', 'b', 'c', 'd'], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false } }))
      events.push(ev(i * 10 + 5, { type: 'approval.resolved', id: `a${i}`, choice: 'allow_once', via: 'panel' }))
      events.push(ev(i * 10 + 6, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'n' }, actionClass: 'click', verdict: 'block', decidedBy: 'rule', ruleIds: ['a'], summary: 's', delivery: 'done' } }))
    }
    events.push(ev(5000, { type: 'run.state', state: 'done' }))
    const r = collectReport(input(events, { codeOf: () => 'plan_miss_sensitive' }))
    const text = encodeReport(r)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_REPORT_BYTES)
    expect(r.rows[r.rows.length - 1]!.k).toBe('task')
    expect(r.counters.rowsDropped).toBeGreaterThan(0)
    expect(validateReport(JSON.parse(text)).ok).toBe(true)
  })

  it('the canonical text is stable: sorted keys, no spaces, the same bytes for the same report whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 'x' }] })).toBe('{"a":[{"c":"x","d":2}],"b":1}')
    const r = good()
    const shuffled = JSON.parse(JSON.stringify({ counters: r.counters, rows: r.rows, ref: r.ref, v: r.v }))
    expect(encodeReport(shuffled)).toBe(encodeReport(r))
    expect(() => canonicalJson({ a: Number.NaN })).toThrow()
    expect(() => canonicalJson({ a: 1.5 })).toThrow() // integers only
  })
})
