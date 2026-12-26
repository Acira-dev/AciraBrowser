// SPDX-License-Identifier: AGPL-3.0-only
// EXEC5b item 4: the identical-cycle detector (cycles of 2..4 calls), nudge first, salvage stop last. Pure tests, no model.
import { describe, expect, it } from 'vitest'
import { CYCLE_NUDGE_LAPS, CYCLE_STOP_LAPS, cycleNudge, detectCycle, LoopGuards, NUDGE_CYCLE, salvageNote } from '../../src/runtime/loop-guards'

const read = (windowSig: string, over: object = {}) => ({ tool: 'read', ok: true, windowSig, ...over })

function feed(g: LoopGuards, run: object, pattern: string[], rounds: number) {
  const out: Array<{ i: number; nudge?: string; stop?: string }> = []
  let i = 0
  for (let r = 0; r < rounds; r++)
    for (const sig of pattern) {
      i++
      const v = g.recordStep(run, 'root', read(sig))
      if (v.nudge || v.stop) out.push({ i, ...(v.nudge ? { nudge: v.nudge } : {}), ...(v.stop ? { stop: v.stop } : {}) })
    }
  return out
}

describe('detectCycle (copy of the hermes-agent detector, our signatures)', () => {
  it('finds periods 2, 3 and 4 at three laps and reports the laps', () => {
    expect(detectCycle(['A', 'B', 'A', 'B', 'A', 'B'])).toEqual({ period: 2, laps: 3 })
    expect(detectCycle(['A', 'B', 'C', 'A', 'B', 'C', 'A', 'B', 'C'])).toEqual({ period: 3, laps: 3 })
    expect(detectCycle(['A', 'B', 'C', 'D', 'A', 'B', 'C', 'D', 'A', 'B', 'C', 'D', 'A', 'B', 'C', 'D'])).toEqual({ period: 4, laps: 4 })
  })
  it('needs two full laps (DEMO-C2: hermes needs three); a different call in a lap, a constant run and period 5 are not cycles', () => {
    expect(detectCycle(['A', 'B', 'A', 'B'])).toEqual({ period: 2, laps: 2 })
    expect(detectCycle(['A', 'B', 'A'])).toBeNull()
    expect(detectCycle(['A', 'B', 'C', 'A', 'B', 'D'])).toBeNull()
    expect(detectCycle(['A', 'B', 'C', 'A', 'B', 'X', 'A', 'B', 'C'])).toBeNull()
    expect(detectCycle(['A', 'A', 'A', 'A', 'A', 'A'])).toBeNull() // period 1 is the repeat guard's business
    expect(detectCycle(['A', 'B', 'C', 'D', 'E', 'A', 'B', 'C', 'D', 'E', 'A', 'B', 'C', 'D', 'E'])).toBeNull()
  })
})

describe('LoopGuards: the cycle nudge first, the salvage stop last', () => {
  it('A B C repeated: one nudge at the 2nd lap, no stop yet; the stop comes at the 3rd lap; the nudge is given once', () => {
    expect(CYCLE_NUDGE_LAPS).toBe(2)
    expect(CYCLE_STOP_LAPS).toBe(3)
    const g = new LoopGuards()
    const events = feed(g, {}, ['A', 'B', 'C'], 5)
    expect(events[0]).toEqual({ i: 6, nudge: cycleNudge(['read', 'read', 'read']) })
    expect(events.filter((e) => e.nudge === cycleNudge(['read', 'read', 'read']))).toHaveLength(1)
    const stop = events.find((e) => e.stop)
    expect(stop).toMatchObject({ i: 9, stop: 'cycle' })
    expect(events.indexOf(events[0])).toBeLessThan(events.indexOf(stop!))
  })
  it('A B A B ...: the nudge arrives at the 2nd lap (call 4) and the stop at the 3rd lap (call 6), not after ten calls', () => {
    const g = new LoopGuards()
    const events = feed(g, {}, ['A', 'B'], 5)
    expect(events[0]).toEqual({ i: 4, nudge: cycleNudge(['read', 'read']) })
    expect(events.find((e) => e.stop)).toMatchObject({ i: 6, stop: 'cycle' })
  })
  it('page-aware: when the page state changes between laps the signatures differ and nothing fires', () => {
    const g = new LoopGuards()
    const events: unknown[] = []
    for (let lap = 0; lap < 6; lap++)
      for (const s of ['A', 'B', 'C']) {
        const v = g.recordStep({}, 'root', read(`${s}@page${lap}`))
        if (v.nudge || v.stop) events.push(v)
      }
    expect(events).toEqual([])
  })
  it('a helper has its own history: another helper repeating one call is no cycle', () => {
    const g = new LoopGuards()
    const run = {}
    for (let lap = 0; lap < 4; lap++) {
      g.recordStep(run, 'w1', read('A'))
      g.recordStep(run, 'w2', read('B'))
      g.recordStep(run, 'w1', read('C'))
    }
    expect(g.recordStep(run, 'w2', read('B')).stop).toBeUndefined()
  })
  it('the salvage note names the cycle in fixed words', () => {
    expect(salvageNote('cycle')).toMatch(/repeating in a cycle|kept repeating in a cycle/)
  })
})

// ---- EXEC5b item 6: spill preview with a tail; the identical-result stub aligned with the original (512 characters, any tool that changed nothing, arguments preview) ----
import { previewOf, SPILL_PREVIEW_CHARS } from '../../src/runtime/output-spill'
import { STUB_ARGS_PREVIEW_CHARS, STUB_MIN_CHARS, ToolGuards } from '../../src/runtime/loop-guards'

describe('the spill preview keeps the head AND the tail', () => {
  const rows = Array.from({ length: 600 }, (_, i) => `row ${i + 1}: value ${i * 7}`).join('\n')
  it('a long result shows its first rows, an elision marker with the hidden count, and its LAST rows', () => {
    const p = previewOf(rows)
    expect(p.length).toBeLessThanOrEqual(SPILL_PREVIEW_CHARS)
    expect(p.startsWith('row 1: value 0')).toBe(true)
    expect(p).toMatch(/\[\.\.\. [\d,]+ characters elided \.\.\.\]/)
    expect(p.trimEnd().endsWith('row 600: value 4193')).toBe(true) // the end is not hidden
    expect(p.split('\n').every((l) => l === '' || /^row \d+: value \d+$/.test(l) || l.startsWith('[...'))).toBe(true) // never cut mid-line
  })
  it('a short text is untouched; a text with no room for a tail keeps the old head-only cut', () => {
    expect(previewOf('short')).toBe('short')
    expect(previewOf('x'.repeat(2500), 450).length).toBeLessThanOrEqual(450)
  })
})

describe('identical-result stub (aligned with hermes-agent)', () => {
  const run = {}
  const big = 'line of page text\n'.repeat(Math.ceil(STUB_MIN_CHARS / 10))
  it('starts at 512 characters and covers any tool that changed nothing (extract, a tab list ...), not only six read tools', () => {
    expect(STUB_MIN_CHARS).toBe(512)
    const g = new ToolGuards()
    expect(g.stubFor(run, 'root', 'extract', 'a', big)).toBeUndefined()
    expect(g.stubFor(run, 'root', 'extract', 'a', big)).toMatch(/identical to your call a moment ago/)
    const small = 'x'.repeat(STUB_MIN_CHARS - 1)
    g.stubFor(run, 'root', 'read', 'a', small)
    expect(g.stubFor(run, 'root', 'read', 'a', small)).toBeUndefined()
  })
  it('keeps what was called: a short preview of the arguments, cut at 120 characters', () => {
    const g = new ToolGuards()
    const sig = JSON.stringify({ selector: 'z'.repeat(300) })
    g.stubFor(run, 'root', 'read', sig, big)
    const stub = g.stubFor(run, 'root', 'read', sig, big)!
    expect(stub).toContain('Arguments: {"selector":"zzz')
    expect(stub.length).toBeLessThan(300 + STUB_ARGS_PREVIEW_CHARS)
  })
  it('a write is never stubbed, and a poller (wait) is not either: their result is shown every time', () => {
    const g = new ToolGuards()
    g.stubFor(run, 'root', 'act', 'a', big, true)
    expect(g.stubFor(run, 'root', 'act', 'a', big, true)).toBeUndefined()
    g.stubFor(run, 'root', 'wait', 'a', big)
    expect(g.stubFor(run, 'root', 'wait', 'a', big)).toBeUndefined()
  })
})

// ---- DEMO-C2: the cycle detector on the signature hermes compares (tool + arguments + RESULT), nudge at the 2nd lap, stop at the 3rd ----
// Ported from hermes-agent tests/agent/test_stall_guards.py: test_repeating_two_call_cycle_fires_notice_and_halts_under_hard_stop (notice on the last call of the threshold-th lap, then the stop) and
// test_cycle_guard_stays_silent_for_progressing_and_poller_cycles (results that change every lap are work; pollers wait). Adapted: our thresholds (2 / 3 laps), our tool names, cycleSig in place of the Python hash.
import { createHash } from 'node:crypto'
const sigOf = (tool: string, args: unknown, result: string): string => createHash('sha256').update(`${tool}:${JSON.stringify(args)}:${result}`).digest('hex')
const step = (tool: string, args: unknown, result: string) => ({ tool, ok: true, cycleSig: sigOf(tool, args, result) })

describe('DEMO-C2: cycle detector on tool + arguments + result', () => {
  it('hermes row 1: an A B A B cycle of identical (arguments, result) pairs: the notice on the last call of the 2nd lap (2 x 2 = call 4), the stop on the 3rd lap (call 6)', () => {
    const g = new LoopGuards()
    const run = {}
    const pairs = [step('navigate', { url: 'https://a.test/x' }, 'page A'), step('navigate', { url: 'https://b.test/y' }, 'page B')]
    const events: Array<{ i: number; nudge?: string; stop?: string }> = []
    let i = 0
    for (let lap = 0; lap < 5; lap++)
      for (const p of pairs) {
        i++
        const v = g.recordStep(run, 'root', p)
        if (v.nudge || v.stop) events.push({ i, ...(v.nudge ? { nudge: v.nudge } : {}), ...(v.stop ? { stop: v.stop } : {}) })
      }
    expect(events[0]).toEqual({ i: 2 * CYCLE_NUDGE_LAPS, nudge: cycleNudge(['navigate', 'navigate']) })
    expect(events.filter((e) => e.nudge).length).toBe(1) // told once
    expect(events.find((e) => e.stop)).toMatchObject({ i: 2 * CYCLE_STOP_LAPS, stop: 'cycle' })
  })

  it('the dm-main shape: navigate A, read, navigate B, read (a cycle of 4): nudge at call 8, stop at call 12; the nudge names the calls and says what to do instead', () => {
    const g = new LoopGuards()
    const run = {}
    const lap = [step('navigate', { url: 'https://x.test/rhel' }, 'RHEL outline'), step('read', {}, 'RHEL page text'), step('navigate', { url: 'https://x.test/windows' }, 'Windows outline'), step('read', {}, 'Windows page text')]
    const events: Array<{ i: number; nudge?: string; stop?: string }> = []
    let i = 0
    for (let n = 0; n < 4; n++)
      for (const s of lap) {
        i++
        const v = g.recordStep(run, 'w1', s)
        if (v.nudge || v.stop) events.push({ i, ...(v.nudge ? { nudge: v.nudge } : {}), ...(v.stop ? { stop: v.stop } : {}) })
      }
    expect(events[0].i).toBe(8)
    expect(events[0].nudge).toContain('navigate, read')
    expect(events[0].nudge).toMatch(/notes you saved/)
    expect(events[0].nudge).toMatch(/question to the page with extract/)
    expect(events.find((e) => e.stop)).toMatchObject({ i: 12, stop: 'cycle' })
  })

  it('hermes row 2 (progressing): results that change every lap are real work: silent for 20 laps', () => {
    const g = new LoopGuards()
    const run = {}
    for (let n = 0; n < 20; n++) for (const [t, a] of [['read', {}], ['search', { q: 'x' }]] as const) expect(g.recordStep(run, 'root', step(t, a, `result ${n}`))).toEqual({})
  })

  it('hermes row 2 (pollers): wait alone, and a wait + read polling pair that shows nothing new, never fire', () => {
    const g = new LoopGuards()
    const run = {}
    for (let n = 0; n < 20; n++) {
      expect(g.recordStep(run, 'root', step('wait', { ms: 500 }, 'waited'))).toEqual({})
      expect(g.recordStep(run, 'root', step('wait', { ms: 900 }, 'waited'))).toEqual({})
    }
    const g2 = new LoopGuards()
    for (let n = 0; n < 20; n++) {
      expect(g2.recordStep(run, 'root', step('wait', { ms: 500 }, 'waited'))).toEqual({})
      expect(g2.recordStep(run, 'root', step('read', {}, 'still loading'))).toEqual({})
    }
  })

  it('paging through results with different arguments never fires, and a click on next with a read of each new page in between never fires', () => {
    const g = new LoopGuards()
    const run = {}
    for (let page = 1; page <= 12; page++) {
      expect(g.recordStep(run, 'root', step('navigate', { url: `https://shop.test/list?page=${page}` }, `list page ${page}`))).toEqual({})
      expect(g.recordStep(run, 'root', step('read', {}, `rows of page ${page}`))).toEqual({})
    }
    const g2 = new LoopGuards()
    for (let page = 1; page <= 12; page++) {
      expect(g2.recordStep(run, 'root', step('act', { ref: 'next', kind: 'click' }, `clicked next: page ${page + 1}`))).toEqual({})
      expect(g2.recordStep(run, 'root', step('read', {}, `rows of page ${page + 1}`))).toEqual({})
    }
  })

  it('re-reading a page after an action changed it is not a cycle; re-reading it when nothing changed is', () => {
    const g = new LoopGuards()
    const run = {}
    const out: Array<string | undefined> = []
    for (let n = 0; n < 4; n++) {
      out.push(g.recordStep(run, 'root', step('read', {}, `form with ${n} fields filled`)).nudge)
      out.push(g.recordStep(run, 'root', step('act', { ref: `f${n}`, kind: 'type', text: 'x' }, 'typed')).nudge)
    }
    expect(out.every((x) => x === undefined)).toBe(true)
    const g2 = new LoopGuards()
    const same: Array<string | undefined> = []
    for (let n = 0; n < 2; n++) {
      same.push(g2.recordStep(run, 'root', step('read', {}, 'form, nothing filled')).nudge)
      same.push(g2.recordStep(run, 'root', step('act', { ref: 'f1', kind: 'click' }, 'clicked: no change')).nudge)
    }
    expect(same.filter(Boolean).length).toBe(1) // the same read + the same click with no change, twice over: told once
  })

  it('a different outcome in the second lap (a failure) is not the same cycle; each worker has its own history', () => {
    const g = new LoopGuards()
    const run = {}
    for (const n of [0, 1]) {
      g.recordStep(run, 'w1', step('navigate', { url: 'https://a.test/' }, 'A'))
      g.recordStep(run, 'w2', step('read', {}, 'B'))
      const v = g.recordStep(run, 'w1', step('read', {}, n === 0 ? 'A text' : 'A text changed'))
      expect(v).toEqual({})
    }
  })
})
