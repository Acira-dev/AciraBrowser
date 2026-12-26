// SPDX-License-Identifier: AGPL-3.0-only
// TELEM5: the report switch with the build's policy. An explicit choice always wins; the default is the policy's; the browser's "usage statistics off" blocks sending only.
import { describe, expect, it } from 'vitest'
import { readReportMode } from '../../src/guard/telemetry/reports'
import type { ReportMode } from '../../src/guard/telemetry/vocab'

const store = (v?: unknown) => ({ settings: { get: <T,>(k: string, f?: T): T => (k === 'decisionReports' && v !== undefined ? (v as T) : (f as T)) } })
const policy = (def: ReportMode, blocked: boolean) => ({ defaultMode: () => def, sendBlocked: () => blocked })

describe('TELEM5 report policy', () => {
  it('unset: the policy default (send when the build says so), else local', () => {
    expect(readReportMode(store(), policy('send', false))).toBe('send')
    expect(readReportMode(store(), policy('local', false))).toBe('local')
    expect(readReportMode(store())).toBe('local')
    expect(readReportMode(store(), { defaultMode: () => { throw new Error('x') } })).toBe('local')
    expect(readReportMode(store(), { defaultMode: () => 'everything' as never })).toBe('local')
  })
  it('an explicit off or local always wins over a default of send', () => {
    expect(readReportMode(store('off'), policy('send', false))).toBe('off')
    expect(readReportMode(store('local'), policy('send', false))).toBe('local')
    expect(readReportMode(store('send'), policy('local', false))).toBe('send')
  })
  it('usage statistics off in the browser: nothing is sent, whatever the setting or default; off stays off, local stays local', () => {
    expect(readReportMode(store('send'), policy('send', true))).toBe('local')
    expect(readReportMode(store(), policy('send', true))).toBe('local')
    expect(readReportMode(store('off'), policy('send', true))).toBe('off')
    expect(readReportMode(store('local'), policy('send', true))).toBe('local')
  })
  it('a policy that cannot answer blocks sending (the data-safe reading) and never throws', () => {
    expect(readReportMode(store('send'), { sendBlocked: () => { throw new Error('disk') } })).toBe('local')
  })
})

// an older server that does not know report_telemetry answers `refused` (any unknown call is the coarse refusal): final, dropped at once; a server that is only unreachable is tried a bounded number of times, never in a loop
import { createReportSender, MAX_TRIES } from '../../src/guard/telemetry/sender'
import { validateReport } from '../../src/guard/telemetry/schema'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'

describe('TELEM5 a server that does not know the call', () => {
  const body = () => {
    const report = collectReport({ events: [{ type: 'run.state', state: 'done', runId: 'r', chatId: 'c', seq: 1, at: 1 } as never], ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
    expect(validateReport(report).ok).toBe(true)
    return { task_id: 'task-1', level: 'T2' as const, token: 'A'.repeat(43), report }
  }
  it('an old server (refused): one try and the one TELEM9 retry in the old form (without the newer keys), dropped, no error, no third try', async () => {
    // TELEM9 (G) changes this contract ON PURPOSE: the report now holds keys an older server does not know, so a refusal is followed by exactly one more call with the old form; after that it is final as before
    const sent: unknown[] = []
    const s = createReportSender({ dir: null, mode: () => 'send', send: async (b) => { sent.push(b.report.rows.at(-1)); return 'refused' }, log: () => undefined })
    await s.enqueue(body()); await s.drain(); await s.drain()
    const calls = sent.length
    expect(calls).toBe(2)
    expect('cardNever' in (sent[0] as object)).toBe(true)
    expect('cardNever' in (sent[1] as object)).toBe(false)
    expect(await s.pending()).toBe(0)
  })
  it('an unreachable server: at most MAX_TRIES tries in all, over any number of task ends, then dropped; nothing throws', async () => {
    let calls = 0
    const s = createReportSender({ dir: null, mode: () => 'send', send: async () => { calls++; throw new Error('offline') }, log: () => undefined })
    await s.enqueue(body())
    for (let i = 0; i < 20; i++) await s.drain()
    expect(calls).toBe(MAX_TRIES)
    expect(await s.pending()).toBe(0)
  })
})
