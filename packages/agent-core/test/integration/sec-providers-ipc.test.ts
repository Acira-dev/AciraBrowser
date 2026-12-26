// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review (SEC-I6e): `providers.save` stores an API key and `providers.test` sends one to the provider's address. Like `providers.prepare`,
// only the Acira panel may call them through the composition's IPC table; any other sender ("not the panel", no context) is refused before anything is
// stored or sent.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAciraCore, createStore, type AciraCore, type AgentStore } from '../../src'
import { FakeHost, makeTools, World } from '../runtime/helpers'

const cores: AciraCore[] = []
const stores: AgentStore[] = []
const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function core(): AciraCore {
  const dir = mkdtempSync(join(tmpdir(), 'acira-sec-prov-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store)
  const c = createAciraCore({ host: new FakeHost(), store, secrets: { available: () => true, encrypt: (s) => `enc:${s}`, decrypt: (s) => s.slice(4) }, emit: () => undefined, emitChunk: () => undefined, browserTools: makeTools(new World(new FakeHost())), mcpPorts: [0] })
  cores.push(c)
  return c
}

const SAVE = { kind: 'openai', model: 'gpt-5-mini', apiKey: 'sk-test-0123456789abcdefghij' }

describe('providers.save and providers.test are panel-only', () => {
  it('without a context, or from a sender that is not the panel, they are refused and nothing is stored or sent', async () => {
    const c = core()
    const net = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', net)
    for (const ctx of [undefined, { via: 'phone' }, { senderIsPanel: false, via: 'panel' }] as const) {
      await expect(c.invoke('providers.save', SAVE, ctx as never), JSON.stringify(ctx)).rejects.toThrow(/forbidden/)
      await expect(c.invoke('providers.test', { ...SAVE }, ctx as never), JSON.stringify(ctx)).rejects.toThrow(/forbidden/)
    }
    expect(net).not.toHaveBeenCalled()
    expect(((await c.invoke('providers.list', {}, { via: 'panel' })) as unknown[]).length).toBe(0)
  })

  it('the panel still can', async () => {
    const c = core()
    const saved = (await c.invoke('providers.save', SAVE, { via: 'panel' })) as { id: string; hasKey?: boolean }
    expect(saved.id).toBeTruthy()
    expect(((await c.invoke('providers.list', {}, { via: 'panel' })) as unknown[]).length).toBe(1)
  })
})
