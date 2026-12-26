// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), from the guard review (security). The generic `settings.set` wrote any `enterprise.*` key unchecked: the day's spend count (`enterprise.spendToday`) could be put back to 0 from
// the panel, the person's limits (`enterprise.limits`) written past their own checks, and the kill switch's state (`enterprise.paused`) cleared. Those keys are written only by the enterprise module (its own
// checked calls: enterprise.setUser, pause, resume, and its spend counter); the generic setter refuses every `enterprise.*` key.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraCore, createStore, type AciraCore } from '../../src'
import { createSettings, settingsIpc } from '../../src/core/settings'
import { FakeHost, makeTools, MemStore, scriptedModel, World } from '../runtime/helpers'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c() })

const ENTERPRISE_KEYS = ['enterprise.spendToday', 'enterprise.limits', 'enterprise.paused', 'enterprise.masking', 'enterprise.anything']
const errorOf = async (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: Error) => e.message)

describe('settings.set refuses every enterprise.* key', () => {
  it('the handler itself: each key is refused and the stored value is unchanged', async () => {
    const settings = createSettings(new MemStore() as never)
    settings.set('enterprise.spendToday', { day: '2026-12-17', n: 41 })
    settings.set('enterprise.limits', { actionsPerTask: 20 })
    settings.set('enterprise.paused', { paused: true, source: 'tray' })
    const ipc = settingsIpc(settings)
    for (const key of ENTERPRISE_KEYS) expect(await errorOf(ipc['settings.set']({ key, value: key === 'enterprise.spendToday' ? { day: '2026-12-17', n: 0 } : {} })), key).toMatch(/^invalid_key/)
    expect(settings.get('enterprise.spendToday')).toEqual({ day: '2026-12-17', n: 41 })
    expect(settings.get('enterprise.limits')).toEqual({ actionsPerTask: 20 })
    expect(settings.get('enterprise.paused')).toEqual({ paused: true, source: 'tray' })
  })

  it('guard: an ordinary setting is still written, and the enterprise module\'s own port still writes its keys', async () => {
    const settings = createSettings(new MemStore() as never)
    const ipc = settingsIpc(settings)
    expect(await ipc['settings.set']({ key: 'mailCodes', value: true })).toEqual({ ok: true })
    expect(settings.get('mailCodes')).toBe(true)
    settings.set('enterprise.spendToday', { day: '2026-12-17', n: 3 })
    expect(settings.get('enterprise.spendToday')).toEqual({ day: '2026-12-17', n: 3 })
    // a name that only looks alike is an ordinary setting (the check is on the enterprise prefix)
    expect(await ipc['settings.set']({ key: 'enterprisey.note', value: 'x' })).toEqual({ ok: true })
  })

  it('through the composed core (what the panel calls): the spend count of the day cannot be put back to 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-hunt-ent-'))
    const store = createStore({ dir })
    const host = new FakeHost()
    const core: AciraCore = createAciraCore({
      host, store,
      secrets: { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s },
      emit: () => undefined, emitChunk: () => undefined,
      browserTools: makeTools(new World(host)) as never,
      models: async () => ({ ok: true, model: scriptedModel([{ text: 'ok' }]).model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
      mcpPorts: [0],
    } as never)
    cleanups.push(async () => { await core.dispose(); store.close(); rmSync(dir, { recursive: true, force: true }) })
    core.settings.set('enterprise.spendToday', { day: '2026-12-17', n: 41 })
    for (const key of ENTERPRISE_KEYS) expect(await errorOf((core.ipc as Record<string, (p: unknown, ctx?: unknown) => Promise<unknown>>)['settings.set']!({ key, value: { day: '2026-12-17', n: 0 } }, { via: 'panel' })), key).toMatch(/invalid_key/)
    expect(core.settings.get('enterprise.spendToday')).toEqual({ day: '2026-12-17', n: 41 })
  })
})
