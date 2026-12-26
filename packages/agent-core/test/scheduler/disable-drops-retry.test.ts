// SPDX-License-Identifier: AGPL-3.0-only
// Switching a schedule off also drops the run of it that is still waiting for a free run slot: an off schedule never starts later. A one-off, which switches itself off the
// moment it comes due, still waits for its slot and runs.
import { describe, expect, it } from 'vitest'
import type { Skill } from '../../src/contracts'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)

function rig() {
  const clock = { t: T(2026, 11, 16, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const slot = { free: false, started: 0 }
  const rt = createLocalRuntime({ store, now: () => clock.t, onStartRun: () => { if (!slot.free) throw Object.assign(new Error('busy'), { code: 'too_many_runs' }); slot.started++; return { runId: `run_${slot.started}`, chatId: 'chat_1' } } })
  const sch = new Scheduler({ store, runtime: rt, clock, tz, skills: { get: (): Skill | undefined => undefined }, tickMs: 5 })
  return { clock, sch, slot }
}
const base = { title: 'Morning summary', prompt: 'Summarize my inbox', profileId: 'p-home' }

describe('a waiting run of a schedule that is switched off', () => {
  for (const [how, off] of [
    ['the switch', (r: ReturnType<typeof rig>, id: string) => void r.sch.setEnabled(id, false)],
    ['saving it as off', (r: ReturnType<typeof rig>, id: string) => void r.sch.upsert({ ...base, id, spec: { kind: 'daily', hour: 8, minute: 0 }, enabled: false })],
  ] as const) {
    it(`never starts (${how})`, async () => {
      const r = rig()
      const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
      r.clock.t = T(2026, 11, 16, 8, 0)
      await r.sch.tick()
      expect(r.sch.history(s.id)[0]).toMatchObject({ status: 'pending', note: 'busy' })
      off(r, s.id)
      r.slot.free = true
      r.clock.t += 30_000
      expect(await r.sch.tick()).toBe(0)
      expect(r.slot.started).toBe(0)
      expect(r.sch.history(s.id).filter((x) => x.status === 'pending')).toHaveLength(0)
    })
  }

  it('a one-off still waits for its slot and runs; switching it off while it waits drops it', async () => {
    for (const switchOff of [false, true]) {
      const r = rig()
      const s = r.sch.upsert({ ...base, spec: { kind: 'once', date: { y: 2026, mo: 11, d: 16 }, hour: 8, minute: 0 } })
      r.clock.t = T(2026, 11, 16, 8, 0)
      await r.sch.tick()
      expect(r.sch.get(s.id)!.enabled).toBe(false) // it switched itself off when it came due
      if (switchOff) r.sch.setEnabled(s.id, false)
      r.slot.free = true
      r.clock.t += 30_000
      expect(await r.sch.tick()).toBe(switchOff ? 0 : 1)
      expect(r.slot.started).toBe(switchOff ? 0 : 1)
    }
  })
})
