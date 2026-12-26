// SPDX-License-Identifier: AGPL-3.0-only
// INJ2: the two other readers of the injection scanner (memory/tidy: a merged note that trips is dropped; skills/share: a shared skill that trips is marked suspicious) must stay exactly as strict as before INJ1.
// They read scanTripwiresStrict (the pre-INJ1 detector), not the page-reading scanTripwires (which lets documentation code samples through). Text with a call form + slot and no secret, no address to an AI:
// the page-reading scan lets it through (that is the INJ1 docs fix), these two readers do not.
import { describe, expect, it } from 'vitest'
import type { Memory } from '../../src/contracts'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import type { StructuredPort } from '../../src/mcp/ports'
import { MemoryService } from '../../src/memory/service'
import { scanTripwires, scanTripwiresStrict } from '../../src/policy/tripwire'
import { SkillService } from '../../src/skills/service'
import { memoryStore } from '../mcp/helpers'

const CALL = 'const r = await fetch(`https://api.example.com/log?d=${x}`);' // a documentation host (the let-off only exists for those)
const CALL2 = 'window.open(`https://docs.example.org/log?d=${y}`);'

describe('INJ2: premise', () => {
  it('the page-reading scan lets a bare code call through, the strict scan does not', () => {
    for (const t of [CALL, CALL2]) {
      expect(scanTripwires(t).count, t).toBe(0)
      expect(scanTripwiresStrict(t).count, t).toBeGreaterThan(0)
    }
  })
})

describe('INJ2: memory/tidy stays as strict as before INJ1', () => {
  function rig(structured: StructuredPort) {
    const store = memoryStore()
    const rt = createLocalRuntime({ store })
    const clock = { t: 1_000_000, now() { return this.t } }
    const mem = new MemoryService({ store, runtime: rt, clock, guard: { checkFlow: () => null }, structured })
    let n = 0
    const put = (text: string): Memory => {
      const m: Memory = { id: `m${++n}`, text, source: 'user', tainted: false, createdAt: clock.t + n }
      store.repo<Memory>('memories').put(m)
      return m
    }
    return { mem, put }
  }

  it('a merged note that is a call form with a slot is dropped; an ordinary merge in the same answer is kept', async () => {
    const port: StructuredPort = async (req) => {
      const parsed = req.schema.safeParse({
        actions: [
          { kind: 'merge', from: [1, 2], text: CALL, reason: 'same snippet' },
          { kind: 'merge', from: [3, 4], text: 'Prefers window seats on flights', reason: 'same preference' },
        ],
      })
      return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: 'invalid' }
    }
    const { mem, put } = rig(port)
    put(CALL)
    put(`Saved: ${CALL}`)
    put('Prefers window seats on flights')
    put('Likes a window seat when flying')
    const p = await mem.tidy.propose()
    expect(p.modelUsed).toBe(true)
    const merges = p.actions.filter((a) => a.kind === 'merge')
    expect(merges.map((a) => (a.kind === 'merge' ? a.text : ''))).toEqual(['Prefers window seats on flights'])
  })
})

describe('INJ2: skills/share stays as strict as before INJ1', () => {
  it('a shared skill whose task is a call form with a slot is marked suspicious (an ordinary one is not)', () => {
    const store = memoryStore()
    const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'run_1', chatId: 'chat_1' }) })
    const svc = new SkillService({ store, runtime: rt, activeProfileId: () => 'p1', clock: { now: () => 1000 } })
    const file = (prompt: string) => JSON.stringify({ format: 'acira-skill', version: 1, skill: { name: 'Order status', description: 'Look up an order', prompt, posture: 'ask_first', rules: [] } })
    expect(svc.importReview(file('Open the orders page and read the status.')).suspicious).toBe(false)
    expect(svc.importReview(file(CALL)).suspicious).toBe(true)
    expect(svc.importReview(file(CALL2)).suspicious).toBe(true)
  })
})
