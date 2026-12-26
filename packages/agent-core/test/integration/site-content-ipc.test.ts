// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2: the person's per-site answers about where page content goes ("a model in the cloud may read pages from <site>" / "stays on this computer") are listed and revoked
// through the core's IPC (siteContent.list / siteContent.revoke), panel only, through the whole composition (mock model only).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraCore, createStore, type AciraCore, type AgentStore } from '../../src'
import { FakeHost, makeTools, scriptedModel, World } from '../runtime/helpers'

const dirs: string[] = []
const stores: AgentStore[] = []
const cores: AciraCore[] = []
afterEach(async () => {
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'acira-site-content-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store)
  const host = new FakeHost()
  const world = new World(host)
  const { model } = scriptedModel([{ text: 'ok' }])
  const core = createAciraCore({
    host,
    store,
    secrets: { available: () => true, encrypt: (s) => s, decrypt: (s) => s },
    emit: () => undefined,
    emitChunk: () => undefined,
    browserTools: makeTools(world),
    models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
    mcpPorts: [0],
  })
  cores.push(core)
  const guards = (core.runtime as unknown as { taskGuards: { sites: { set(site: string, d: 'allow_cloud' | 'local_only'): boolean }; content: { stays(site: string, run?: object): string } } }).taskGuards
  const ipc = core.ipc as unknown as Record<string, (p?: unknown, ctx?: unknown) => Promise<any>>
  return { guards, ipc }
}
const panel = { via: 'panel', senderIsPanel: true }

describe('siteContent.list / siteContent.revoke', () => {
  it('lists the answers (sorted by site) for the person\'s panel and removes one; the site goes back to its default at once', async () => {
    const { guards, ipc } = rig()
    guards.sites.set('chase.com', 'allow_cloud')
    guards.sites.set('wiki.example', 'local_only')
    const run = {}
    expect(guards.content.stays('chase.com', run)).toBe('no')
    const listed = await ipc['siteContent.list']({}, panel)
    expect(listed.rows.map((r: { site: string; decision: string }) => [r.site, r.decision])).toEqual([['chase.com', 'allow_cloud'], ['wiki.example', 'local_only']])
    expect(await ipc['siteContent.revoke']({ site: 'chase.com' }, panel)).toMatchObject({ ok: true, site: 'chase.com' })
    expect((await ipc['siteContent.list']({}, panel)).rows.map((r: { site: string }) => r.site)).toEqual(['wiki.example'])
    expect(guards.content.stays('chase.com', run)).toBe('ask') // the default of a bank site: asked again (also for a task that is running)
    await ipc['siteContent.revoke']({ site: 'wiki.example' }, panel)
    expect(guards.content.stays('wiki.example')).toBe('no')
  })

  it('is for the person\'s own panel only: an outside caller can neither read nor change it', async () => {
    const { guards, ipc } = rig()
    guards.sites.set('chase.com', 'allow_cloud')
    for (const ctx of [undefined, { via: 'mcp' }, { via: 'panel', senderIsPanel: false }]) {
      await expect(ipc['siteContent.list']({}, ctx)).rejects.toThrow(/forbidden/)
      await expect(ipc['siteContent.revoke']({ site: 'chase.com' }, ctx)).rejects.toThrow(/forbidden/)
    }
    expect(guards.content.stays('chase.com')).toBe('no') // untouched
  })

  it('refuses a payload that is not a site', async () => {
    const { ipc } = rig()
    for (const bad of [{}, { site: '' }, { site: 'a b' }, { site: 42 }, { site: 'x/../y' }]) await expect(ipc['siteContent.revoke'](bad, panel)).rejects.toThrow(/invalid_site/)
  })
})
