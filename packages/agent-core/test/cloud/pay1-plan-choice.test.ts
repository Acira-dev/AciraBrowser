// SPDX-License-Identifier: AGPL-3.0-only
// The plan the person pressed reaches the checkout call unchanged, on both handlers of account.upgrade (the composed core and the desktop fallback). Anything else is refused.
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAciraCore, createCloud, createStore } from '../../src'
import { FakeHost, makeTools, scriptedModel, World } from '../runtime/helpers'

const require = createRequire(import.meta.url)
const PANEL = { via: 'panel' }
const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pay1-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch { /* left for the OS */ } })

const spyCloud = (upgrade: (...a: unknown[]) => Promise<void>) => {
  const base = createCloud({ env: {}, store: { load: () => null, save: () => undefined, clear: () => undefined }, openExternal: async () => undefined })
  const snap = base.account.snapshot()
  return { ...base, configured: true, upgrade, account: { ...base.account, snapshot: () => ({ ...snap, account: { ...snap.account, signedIn: true } }) } }
}

describe('account.upgrade, composed core', () => {
  const core = (upgrade: (...a: unknown[]) => Promise<void>) => {
    const host = new FakeHost()
    const world = new World(host)
    const dir = tmp()
    const { model } = scriptedModel([{ text: 'ok' }])
    return createAciraCore({
      host, store: createStore({ dir }), secrets: { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s },
      emit: () => undefined, emitChunk: () => undefined, onError: () => undefined, browserTools: makeTools(world),
      models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
      cloud: spyCloud(upgrade) as never,
    } as never)
  }

  it.each(['plus', 'pro', 'team'])('sends %s unchanged', async (plan) => {
    const upgrade = vi.fn(async () => undefined)
    await core(upgrade).invoke('account.upgrade', { plan }, PANEL as never)
    expect(upgrade).toHaveBeenCalledWith(plan)
  })

  it('PAY5: a refusal reaches the panel with its code', async () => {
    const upgrade = vi.fn(async () => { throw Object.assign(new Error('A payment page is already being opened.'), { code: 'checkout_in_progress' }) })
    await expect(core(upgrade).invoke('account.upgrade', { plan: 'plus' }, PANEL as never)).rejects.toThrow('CHECKOUT_IN_PROGRESS: A payment page is already being opened.')
  })

  it('no plan named means Pro', async () => {
    const upgrade = vi.fn(async () => undefined)
    await core(upgrade).invoke('account.upgrade', {}, PANEL as never)
    expect(upgrade).toHaveBeenCalledWith('pro')
  })

  it.each(['free', 'enterprise', 'price_123', '', 3, null])('refuses %j with a clear error and opens nothing', async (plan) => {
    const upgrade = vi.fn(async () => undefined)
    await expect(core(upgrade).invoke('account.upgrade', { plan }, PANEL as never)).rejects.toThrow(/Choose Plus, Pro or Team/)
    expect(upgrade).not.toHaveBeenCalled()
  })
})

describe('account.upgrade, desktop fallback handler', () => {
  const { createProfileAccount } = require('../../../../desktop/agent/cloud-auth.cjs')
  const handlers = (upgrade: (...a: unknown[]) => Promise<void>) => createProfileAccount({
    core: { createCloud: () => spyCloud(upgrade) }, userDataDir: tmp(), env: { ACIRA_CLOUD_URL: 'http://127.0.0.1:1', ACIRA_CLOUD_ANON_KEY: 'anon-test' },
    secretBox: { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s }, shell: { openExternal: () => undefined }, log: { warn: () => undefined },
  }, null).ipcHandlers()

  it.each(['plus', 'pro', 'team'])('sends %s unchanged', async (plan) => {
    const upgrade = vi.fn(async () => undefined)
    await handlers(upgrade)['account.upgrade']({ plan })
    expect(upgrade).toHaveBeenCalledWith(plan)
  })

  it('no plan named means Pro', async () => {
    const upgrade = vi.fn(async () => undefined)
    await handlers(upgrade)['account.upgrade']({})
    expect(upgrade).toHaveBeenCalledWith('pro')
  })

  it.each(['free', 'enterprise', ''])('refuses %j and opens nothing', async (plan) => {
    const upgrade = vi.fn(async () => undefined)
    await expect(handlers(upgrade)['account.upgrade']({ plan })).rejects.toThrow(/Choose Plus, Pro or Team/)
    expect(upgrade).not.toHaveBeenCalled()
  })
})
