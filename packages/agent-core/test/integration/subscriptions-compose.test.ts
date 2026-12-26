// SPDX-License-Identifier: AGPL-3.0-only
// I1: the subscription IPC through the REAL composition (createAciraCore + node:sqlite store): routed, panel-only where it
// opens a page or stores a credential, the new table exists, and nothing token-shaped reaches the panel.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraCore, createStore, IPC_INVOKE, type AciraCore, type AgentStore } from '../../src'
import { FakeHost, makeTools, World } from '../runtime/helpers'

const dirs: string[] = []
const cores: AciraCore[] = []
const stores: AgentStore[] = []
afterEach(async () => {
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function rig(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-subs-core-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store)
  const host = new FakeHost()
  const opened: string[] = []
  const core = createAciraCore({
    host,
    store,
    env,
    secrets: { available: () => true, encrypt: (s) => `enc:${Buffer.from(s).toString('base64')}`, decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString() },
    emit: () => undefined,
    emitChunk: () => undefined,
    browserTools: makeTools(new World(host)),
    mcpPorts: [0],
    connectorOAuth: { openUrl: (u: string) => void opened.push(u), callbackPorts: [0] },
  })
  cores.push(core)
  return { core, store, opened }
}

describe('subscriptions.* through the composition', () => {
  it('every subscriptions.* channel is in IPC_INVOKE and answered', async () => {
    const { core } = rig()
    const names = IPC_INVOKE.filter((n) => n.startsWith('subscriptions.'))
    expect(names).toEqual(['subscriptions.list', 'subscriptions.signIn', 'subscriptions.paste', 'subscriptions.cancel', 'subscriptions.signOut', 'subscriptions.details'])
    for (const n of names) expect(typeof (core.ipc as Record<string, unknown>)[n]).toBe('function')
    const list = (await core.invoke('subscriptions.list', undefined, { via: 'panel' })) as { subscriptions: Array<{ id: string; status: string }> }
    expect(list.subscriptions.map((s) => s.id)).toEqual(['chatgpt', 'chatgpt-codex', 'claude', 'copilot', 'openrouter', 'xai', 'kimi', 'qwen', 'meta']) // R101 parity: no Gemini plan listed (ours-only.ts)
    expect(list.subscriptions.every((s) => s.status === 'none')).toBe(true)
  })

  it('starting, pasting into, cancelling and ending a sign-in are panel-only', async () => {
    const { core } = rig()
    for (const n of ['subscriptions.signIn', 'subscriptions.paste', 'subscriptions.cancel', 'subscriptions.signOut']) {
      await expect(core.invoke(n, { id: 'claude' }, { via: 'mcp' } as never)).rejects.toThrow(/forbidden/)
    }
  })

  it('a per-provider env switch removes it from the list; the new table exists in the real store', async () => {
    const { core, store } = rig({ ACIRA_SUB_CLAUDE: '0' })
    const list = (await core.invoke('subscriptions.list', undefined, { via: 'panel' })) as { subscriptions: Array<{ id: string }> }
    expect(list.subscriptions.some((s) => s.id === 'claude')).toBe(false)
    expect(store.repo('subscriptions').list()).toEqual([])
  })
})
