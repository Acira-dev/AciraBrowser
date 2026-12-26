// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 2: what the history, the audit and the replay keep. A page can copy a vault-filled value into a button's name or a title; the step sentence that says "Clicked button ..." must
// not keep it, in any event, in the stored copy or the one the panel gets.
import { describe, expect, it } from 'vitest'
import type { RunEvent, Store } from '../../src/contracts'
import { createContentGuard } from '../../src/policy/guard'
import { Ledger, scrubDeep } from '../../src/runtime/ledger'

const PW = 'Mirr0r-pass-4471!'

describe('scrubDeep', () => {
  it('changes only the strings that need it and keeps every other object as it was', () => {
    const keep = { a: 1, b: ['x', 'y'] }
    const input = { keep, step: { summary: `Clicked button \u201cCopy ${PW}\u201d`, say: { p: { el: { name: `Copy ${PW}` } } }, n: 3 } }
    const g = createContentGuard()
    g.registerSecret('run-1', PW, { tabId: 'tab-1' })
    const out = scrubDeep(input, (t) => g.scrubFilled!(t))
    expect(JSON.stringify(out)).not.toContain('Mirr0r')
    expect(out.keep).toBe(keep)
    expect(out.step.n).toBe(3)
    expect(scrubDeep(keep, (t) => g.scrubFilled!(t))).toBe(keep)
  })
  it('leaves very long strings (pictures) alone and stops at a sane depth', () => {
    const big = 'A'.repeat(60_000)
    expect(scrubDeep({ image: big }, () => 'x').image).toBe(big)
    let deep: any = { v: 'a' }
    for (let i = 0; i < 20; i++) deep = { in: deep }
    expect(() => scrubDeep(deep, (t) => t)).not.toThrow()
  })
})

describe('the ledger', () => {
  const make = (typed: boolean) => {
    const stored: RunEvent[] = []
    const pushed: RunEvent[] = []
    const guard = createContentGuard()
    if (typed) guard.registerSecret('run-1', PW, { tabId: 'tab-1' })
    const ledger = new Ledger({ appendEvent: (e: RunEvent) => stored.push(e) } as unknown as Store, (e) => pushed.push(e), () => 1)
    ledger.sanitizer = { active: () => guard.hasFilled?.() === true, scrub: (t) => guard.scrubFilled?.(t) ?? t }
    return { ledger, stored, pushed }
  }
  const run = { id: 'run-1', chatId: 'chat-1', seq: 0 } as never
  const step = { type: 'step', step: { tool: 'act', summary: `Clicked button \u201cCopy ${PW.toLowerCase()}\u201d` } } as never

  it('a step that names a value the vault typed is stored and pushed without it (case-changed too)', () => {
    const t = make(true)
    t.ledger.emit(run, step)
    expect(JSON.stringify(t.stored)).not.toMatch(/mirr0r/i)
    expect(JSON.stringify(t.pushed)).not.toMatch(/mirr0r/i)
    expect(JSON.stringify(t.stored)).toContain('Clicked button')
  })
  it('with nothing typed the event is exactly what was emitted', () => {
    const t = make(false)
    t.ledger.emit(run, step)
    expect((t.stored[0] as any).step.summary).toContain(PW.toLowerCase())
  })
})
