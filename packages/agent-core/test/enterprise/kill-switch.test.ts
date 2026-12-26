// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 3a: one action stops everything and keeps the agent paused until a person resumes.
import { describe, expect, it } from 'vitest'
import { createKillSwitch, type KillState } from '../../src/enterprise/kill-switch'
import { AgentRuntimeImpl, RuntimeError } from '../../src/runtime/run-manager'

const make = (over: Partial<Parameters<typeof createKillSwitch>[0]> = {}) => {
  const log: string[] = []
  const saved: KillState[] = []
  const sw = createKillSwitch({ now: () => 5, stopRuns: (r) => { log.push(`runs:${r}`); return 3 }, stopHosted: () => { log.push('hosted'); return 1 }, stopExternal: () => { log.push('external'); return 2 }, save: (s) => saved.push(s), ...over })
  return { sw, log, saved }
}

describe('the kill switch', () => {
  it('stops every run, the hosted coding agents and the outside apps, and pauses', () => {
    const { sw, log, saved } = make()
    const r = sw.pause('tray')
    expect(r).toEqual({ runsStopped: 3, hostedStopped: 1, externalDisconnected: 2, alreadyPaused: false })
    expect(log).toEqual(['runs:kill:tray', 'hosted', 'external'])
    expect(sw.isPaused()).toBe(true)
    expect(saved.at(-1)).toMatchObject({ paused: true, source: 'tray' })
  })
  it('from every entry point, and it stops whatever started since when pressed again', () => {
    for (const source of ['tray', 'shortcut', 'panel', 'menu', 'phone', 'settings', 'api'] as const) {
      const { sw, log } = make()
      sw.pause(source)
      expect(log[0]).toBe(`runs:kill:${source}`)
    }
    const { sw, log } = make()
    sw.pause('shortcut')
    expect(sw.pause('phone').alreadyPaused).toBe(true)
    expect(log.filter((l) => l.startsWith('runs:')).length).toBe(2)
  })
  it('one part failing never stops the others', () => {
    const { sw, log } = make({ stopHosted: () => { throw new Error('boom') } })
    const r = sw.pause('panel')
    expect(r.hostedStopped).toBe(0)
    expect(r.externalDisconnected).toBe(2)
    expect(log).toContain('external')
    expect(sw.isPaused()).toBe(true)
  })
  it('stays paused until a person resumes, and a restart does not undo it', () => {
    const first = make()
    first.sw.pause('shortcut')
    const again = createKillSwitch({ now: () => 9, load: () => first.saved.at(-1), stopRuns: () => 0 })
    expect(again.isPaused()).toBe(true)
    expect(again.resume('tray')).toBe(true)
    expect(again.isPaused()).toBe(false)
    expect(again.resume('tray')).toBe(false) // nothing to resume
  })
  it('the phone and the policy can pause but never resume', () => {
    const { sw } = make()
    sw.pause('phone')
    // @ts-expect-error the phone is not a source that may resume
    expect(sw.resume('phone')).toBe(false)
    // @ts-expect-error nor is an outside app or the policy
    expect(sw.resume('managed')).toBe(false)
    expect(sw.isPaused()).toBe(true)
  })
  it('an organisation that forbids the agent keeps it paused, and a person cannot resume past it; when the policy allows it again nothing is stuck', () => {
    let forbids = true
    const { sw, saved } = make({ managedForbids: () => forbids })
    sw.pause('managed')
    expect(sw.isPaused()).toBe(true)
    expect(saved.length).toBe(0) // a policy pause is followed live, never written down
    sw.pause('tray')
    expect(sw.resume('panel')).toBe(false)
    forbids = false
    expect(sw.state().paused).toBe(true) // the person's own pause stays until they resume
    expect(sw.resume('panel')).toBe(true)
    expect(sw.isPaused()).toBe(false)
  })
  it('tells its listeners', () => {
    const { sw } = make()
    const seen: boolean[] = []
    sw.onChange((s) => seen.push(s.paused))
    sw.pause('panel'); sw.resume('panel')
    expect(seen).toEqual([true, false])
  })
})

describe('nothing starts while paused (the runtime)', () => {
  const rt = Object.create(AgentRuntimeImpl.prototype) as AgentRuntimeImpl
  ;(rt as unknown as { deps: unknown }).deps = { enterprise: { paused: () => true, clampPosture: (p: string) => p } }
  const refused = async (p: Promise<unknown>) => { await expect(p).rejects.toBeInstanceOf(RuntimeError); await expect(p).rejects.toMatchObject({ code: 'paused' }) }
  it('a message, a schedule or outside app task, and a hosted coding agent are all refused', async () => {
    await refused(rt.send({ chatId: 'c', text: 'hello' } as never))
    await refused(rt.startRun({ principal: { kind: 'schedule', scheduleId: 's' }, prompt: 'x' } as never))
    await refused(rt.startRun({ principal: { kind: 'mcp', client: 'x', pairingId: 'p' }, prompt: 'x' } as never))
    await refused(rt.startExternalRun({ principal: { kind: 'agent', chatId: 'c', via: 'claude' }, origins: [], allowActions: true } as never))
  })
})
