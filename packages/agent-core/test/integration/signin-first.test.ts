// SPDX-License-Identifier: AGPL-3.0-only
// INS4 (founder ruling 13 Dec 2026): before anything of the agent works the person signs in. At main, on a build WITH an account service, a signed-out person is refused
// (SIGN_IN_FIRST) for starting a task, connecting a model or coding agent, and changing connectors, schedules, skills and the outside-app settings; reads stay open.
// A build without an account service, and a signed-in person (also an offline one with a kept session), are not affected.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraCore, createCloud, createStore } from '../../src'
import { FakeHost, makeTools, scriptedModel, World } from '../runtime/helpers'

const PANEL = { via: 'panel' } as const
const dirs: string[] = []
const cores: Array<{ dispose(): Promise<void> | void }> = []
const stores: Array<{ close(): void }> = []
afterEach(async () => { for (const c of cores.splice(0)) await c.dispose(); for (const s of stores.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function rig(opts: { configured: boolean; signedIn: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-signinfirst-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store as never)
  const host = new FakeHost()
  const world = new World(host)
  const { model } = scriptedModel([{ text: 'ok' }])
  const base = createCloud({ env: {}, store: { load: () => null, save: () => undefined, clear: () => undefined }, openExternal: async () => undefined })
  const snap = base.account.snapshot()
  const cloud = { ...base, configured: opts.configured, account: { ...base.account, snapshot: () => ({ ...snap, account: { ...snap.account, signedIn: opts.signedIn } }) } }
  const core = createAciraCore({
    host, store, secrets: { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s },
    emit: () => undefined, emitChunk: () => undefined, onError: () => undefined, browserTools: makeTools(world),
    models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
    cloud: cloud as never,
  } as never)
  cores.push(core)
  return core
}
const GATED: Array<[string, unknown]> = [
  ['send', { text: 'hello', chatId: 'c1' }],
  ['providers.save', { kind: 'anthropic', apiKey: 'k' }],
  ['providers.prepare', { kind: 'anthropic' }],
  ['acp.select', { id: 'codex' }],
  ['schedules.upsert', {}],
  ['skills.run', {}],
  ['connectors.add', {}],
  ['mcp.toggle', { enabled: true }],
]

describe('INS4: sign in first, at main', () => {
  it('configured build + signed out: every gated channel is refused with SIGN_IN_FIRST, before anything happens', async () => {
    const core = rig({ configured: true, signedIn: false })
    for (const [name, payload] of GATED) await expect(core.invoke(name, payload, PANEL), name).rejects.toThrow(/^SIGN_IN_FIRST: Sign in to Acira first/)
  })
  it('INS5: a sign-in payload that still carries a password is refused by the core (the shell derives the key first), never forwarded', async () => {
    const core = rig({ configured: true, signedIn: false })
    await expect(core.invoke('account.signIn', { kind: 'password', email: 'a@b.co', password: 'plum-kettle-lantern-92' }, PANEL)).rejects.toThrow(/^AUTH_FAILED:/)
  })
  it('reads stay open (the sign-in step has to draw)', async () => {
    const core = rig({ configured: true, signedIn: false })
    await expect(core.invoke('mcp.status', {}, PANEL)).resolves.toBeDefined()
    await expect(core.invoke('providers.list', {}, PANEL)).resolves.toBeDefined()
    await expect(core.invoke('account.state', {}, PANEL)).resolves.toBeDefined()
  })
  it('signed in, or a build with no account service: not refused by this check', async () => {
    for (const o of [{ configured: true, signedIn: true }, { configured: false, signedIn: false }]) {
      const core = rig(o)
      for (const [name, payload] of GATED) {
        const out = await core.invoke(name, payload, PANEL).then(() => 'ok', (e: Error) => e.message)
        expect(out, `${name} ${JSON.stringify(o)}`).not.toMatch(/SIGN_IN_FIRST/)
      }
    }
  })
})
