// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import type { Rule } from '../../src/contracts'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { SkillError, SkillService } from '../../src/skills/service'
import { memoryStore } from '../mcp/helpers'

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: 'r1', revision: 3, layer: 'task', scope: 'website', origin: 'https://shop.example', actionClass: 'read', decision: 'allow', locked: false, source: 'from_approval', runId: 'run_old', profileId: 'p1', createdAt: 5, ...over,
})

function rig(extra: Partial<Parameters<typeof createLocalRuntime>[0]> = {}) {
  const started: StartRunInput[] = []
  const store = memoryStore()
  const rt = createLocalRuntime({ store, onStartRun: (i) => { started.push(i); return { runId: 'run_new', chatId: 'chat_new' } }, ...extra })
  const finished = {
    prompt: 'Check my order status on shop.example',
    startUrl: 'https://shop.example/orders',
    posture: 'skip_confirmations' as const,
    rules: [rule(), rule({ id: 'r2', layer: 'user', decision: 'ask' }), rule({ id: 'r3', actionClass: 'purchase', decision: 'block', locked: true, layer: 'task' })],
  }
  const svc = new SkillService({
    store,
    runtime: { startRun: rt.startRun, appliedCard: () => ({ rules: finished.rules }), runSummary: (id) => (id === 'run_old' ? { prompt: finished.prompt, startUrl: finished.startUrl, posture: finished.posture } : undefined) },
    activeProfileId: () => 'p-active',
    clock: { now: () => 42 },
  })
  return { svc, started, store }
}

describe('Save as skill', () => {
  it('keeps the prompt, start URL and the run\'s applied TASK rules, and clamps the posture', () => {
    const { svc } = rig()
    const s = svc.saveFromRun('run_old', { name: 'Order status', description: 'Look up an order' })
    expect(s).toMatchObject({ name: 'Order status', prompt: 'Check my order status on shop.example', startUrl: 'https://shop.example/orders', posture: 'ask_first', createdAt: 42 })
    expect(s.taskRules).toHaveLength(2) // the user-layer rule is not part of the task
    for (const r of s.taskRules) {
      expect(r.source).toBe('skill')
      expect(r.layer).toBe('task')
      expect(r.locked).toBe(false)
      expect(r.runId).toBeUndefined()
      expect(r.profileId).toBeUndefined()
      expect(r.id).not.toBe('r1')
    }
    expect(s.taskRules.find((r) => r.actionClass === 'purchase')!.decision).toBe('block') // a Block stays a Block
    expect(svc.list()).toHaveLength(1)
  })

  it('refuses an unknown run, duplicate names, and non-http start pages', () => {
    const { svc } = rig()
    expect(() => svc.saveFromRun('nope', { name: 'x' })).toThrow(SkillError)
    svc.save({ name: 'A', prompt: 'do a' })
    expect(() => svc.save({ name: 'a', prompt: 'do b' })).toThrow(/already exists/)
    expect(() => svc.save({ name: 'B', prompt: 'x', startUrl: 'javascript:alert(1)' })).toThrow(SkillError)
    expect(() => svc.save({ name: '', prompt: 'x' })).toThrow(SkillError)
  })
})

describe('slash list, edit, delete', () => {
  it('lists by name and filters by what is typed after "/"', () => {
    const { svc } = rig()
    svc.save({ name: 'Morning inbox', prompt: 'p1', description: 'unread mail' })
    svc.save({ name: 'Order status', prompt: 'p2' })
    expect(svc.slashList().map((s) => s.name)).toEqual(['Morning inbox', 'Order status'])
    expect(svc.slashList('ord').map((s) => s.name)).toEqual(['Order status'])
    expect(svc.slashList('zzz')).toEqual([])
  })
  it('edit keeps id and rules, delete removes', () => {
    const { svc } = rig()
    const s = svc.save({ name: 'X', prompt: 'p', taskRules: [rule()] })
    const e = svc.update(s.id, { name: 'Y', prompt: 'p2' })
    expect(e.id).toBe(s.id)
    expect(e.taskRules).toHaveLength(1)
    expect(e.name).toBe('Y')
    svc.save({ name: 'Z', prompt: 'p' })
    expect(() => svc.update(s.id, { name: 'Z' })).toThrow(/already exists/)
    svc.delete(s.id)
    expect(svc.get(s.id)).toBeUndefined()
  })
})

describe('run', () => {
  it('starts a run through R with the saved prompt, start URL, posture and seed rules marked "from skill"', async () => {
    const { svc, started } = rig()
    const s = svc.save({ name: 'Order status', prompt: 'Check order', startUrl: 'https://shop.example/orders', taskRules: [rule(), rule({ id: 'b', decision: 'block', actionClass: 'purchase' })], posture: 'read_only' })
    const out = await svc.run(s.id)
    expect(out).toEqual({ runId: 'run_new', chatId: 'chat_new' })
    expect(started).toHaveLength(1)
    const i = started[0]!
    expect(i).toMatchObject({ prompt: 'Check order', profileId: 'p-active', posture: 'read_only', skillId: s.id, startUrl: 'https://shop.example/orders', title: 'Order status' })
    expect(i.principal).toBeUndefined()
    expect(i.seedRules).toHaveLength(2)
    for (const r of i.seedRules!) {
      expect(r.source).toBe('skill')
      expect(r.layer).toBe('task')
      expect((r as any).id).toBeUndefined()
      expect((r as any).revision).toBeUndefined()
    }
    expect(i.seedRules!.find((r) => r.actionClass === 'purchase')!.decision).toBe('block')
  })
  it('runs inside an existing chat when asked, and fails cleanly for a missing skill', async () => {
    const { svc, started } = rig()
    const s = svc.save({ name: 'X', prompt: 'p' })
    await svc.run(s.id, { chatId: 'chat_9', profileId: 'p-b' })
    expect(started[0]!.principal).toEqual({ kind: 'agent', chatId: 'chat_9' })
    expect(started[0]!.profileId).toBe('p-b')
    expect(started[0]!.posture).toBe('ask_first')
    await expect(svc.run('nope')).rejects.toBeInstanceOf(SkillError)
  })
})
