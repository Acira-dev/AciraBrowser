// SPDX-License-Identifier: AGPL-3.0-only
// CARD1: the core's one flag for the panel's "can't be reached" card: `guard.link` says whether the safety server is away right now (state only), follows the link's own away / back, and reading it sends
// nothing. A build with no guard server has nothing to be away from.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraCore, createStore, type AciraCore, type AgentStore } from '../../src'
import { createGuardNet } from '../../src/guard/net'
import { FakeHost, makeTools, scriptedModel, World } from '../runtime/helpers'

const dirs: string[] = []
const cores: AciraCore[] = []
const stores: AgentStore[] = []
afterEach(async () => {
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function make(withGuard: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'card1-')); dirs.push(dir)
  const store = createStore({ dir }); stores.push(store)
  const host = new FakeHost(); const world = new World(host)
  const wire: string[] = []
  const net = createGuardNet({ roots: [], endpoint: 'http://127.0.0.1:1', dir, keys: null, transportFactory: () => { wire.push('transport'); throw new Error('no network in this test') } })
  const { model } = scriptedModel([])
  const core = createAciraCore({
    host, store,
    secrets: { available: () => true, encrypt: (s) => `enc:${Buffer.from(s).toString('base64')}`, decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString() },
    emit: () => undefined, emitChunk: () => undefined, onError: () => undefined,
    browserTools: makeTools(world), models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }), mcpPorts: [0],
    ...(withGuard ? { guard: { net, mode: () => 'off' as const } } : {}),
  })
  cores.push(core)
  return { core, net, wire }
}

describe('CARD1 guard.link', () => {
  it('follows the link: online, away, back, away again; state only; reading it sends nothing', async () => {
    const { core, net, wire } = make(true)
    expect(await core.invoke('guard.link', undefined, { via: 'panel' } as never)).toEqual({ away: false })
    net.link.noteFailure()
    const away = await core.invoke('guard.link', undefined, { via: 'panel' } as never)
    expect(away).toEqual({ away: true })
    expect(Object.keys(away as object)).toEqual(['away'])
    net.link.noteSuccess()
    expect(await core.invoke('guard.link', undefined, { via: 'panel' } as never)).toEqual({ away: false })
    net.link.noteFailure()
    expect(await core.invoke('guard.link', undefined, { via: 'panel' } as never)).toEqual({ away: true })
    expect(wire).toEqual([]) // no connection was made by any read
  })

  it('a build with no guard server is never away', async () => {
    const { core } = make(false)
    expect(await core.invoke('guard.link', undefined, { via: 'panel' } as never)).toEqual({ away: false })
  })
})
