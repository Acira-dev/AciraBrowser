// SPDX-License-Identifier: AGPL-3.0-only
// A2: Settings > Web search (provider + write-only encrypted key + test) and Settings > Privacy "Let the agent search my history and
// bookmarks" (default ON; OFF = the tools are not offered to the model and a call that still arrives is refused).
import { afterEach, describe, expect, it } from 'vitest'
import { createSettings, settingsIpc } from '../../src/core/settings'
import { ToolRegistry } from '../../src/runtime/registry'
import type { ToolResult } from '../../src/contracts'
import { bookmarksSearchTool, configureBrowserDataAccess, historySearchTool } from '../../src/tools/browser-data'
import { searchConfigFromSettings, setSearchFetch, testSearchProvider } from '../../src/tools/search'
import { buildSystemPrompt } from '../../src/agent'
import { fakeAgentFactory, type Harness, makeHarness, MemStore, startIdleAgentRun } from '../runtime/helpers'
import { makeCtx, makeHost } from './fakes'

const secrets = { available: () => true, encrypt: (s: string) => `enc:${Buffer.from(s).toString('base64')}`, decrypt: (c: string) => Buffer.from(c.replace(/^enc:/, ''), 'base64').toString() }

function ipc(over: Partial<Parameters<typeof settingsIpc>[1]> = {}) {
  const store = new MemStore()
  const settings = createSettings(store)
  const tests: Array<{ cfg: unknown }> = []
  const handlers = settingsIpc(settings, {
    secrets,
    test: async (cfg) => {
      tests.push({ cfg })
      return { ok: true, provider: 'Brave Search', count: 1 }
    },
    ...over,
  })
  return { store, settings, handlers, tests }
}

afterEach(() => {
  configureBrowserDataAccess(undefined)
  setSearchFetch(undefined)
})

describe('search provider settings (panel IPC)', () => {
  it('the key is write-only: encrypted at rest, never returned, never listed; searchKeySet says whether one exists', async () => {
    const { handlers, settings } = ipc()
    expect(await handlers['settings.get']({ key: 'searchKeySet' })).toBe(false)
    await handlers['settings.set']({ key: 'searchProvider', value: 'brave' })
    expect(await handlers['settings.set']({ key: 'searchApiKey', value: '  BSA-secret-123  ' })).toEqual({ ok: true, keySet: true })
    const cipher = settings.get<string>('searchApiKeyEnc', '')
    expect(cipher).toMatch(/^enc:/)
    expect(cipher).not.toContain('BSA-secret-123')
    expect(secrets.decrypt(cipher)).toBe('BSA-secret-123')
    // reading: neither a direct get nor the full list ever carries it (plain or cipher)
    expect(await handlers['settings.get']({ key: 'searchApiKeyEnc' })).toBeNull()
    expect(await handlers['settings.get']({ key: 'searchApiKey' })).toBeNull()
    const all = (await handlers['settings.get']()) as Record<string, unknown>
    expect(JSON.stringify(all)).not.toContain('BSA-secret-123')
    expect(JSON.stringify(all)).not.toContain(cipher)
    expect(all.searchProvider).toBe('brave')
    expect(all.searchKeySet).toBe(true)
    expect(await handlers['settings.get']({ key: 'searchKeySet' })).toBe(true)
    // the composition reads it back for the tool
    expect(searchConfigFromSettings(settings, secrets)).toEqual({ provider: 'brave', apiKey: 'BSA-secret-123' })
  })

  it('an empty key clears it; the cipher cannot be written directly; bad values are refused', async () => {
    const { handlers, settings } = ipc()
    await handlers['settings.set']({ key: 'searchApiKey', value: 'k1' })
    expect(await handlers['settings.set']({ key: 'searchApiKey', value: '' })).toEqual({ ok: true, keySet: false })
    expect(settings.get('searchApiKeyEnc', 'x')).toBe('')
    await expect(handlers['settings.set']({ key: 'searchApiKeyEnc', value: 'plain-key' })).rejects.toThrow(/cannot be written directly/)
    await expect(handlers['settings.set']({ key: 'searchKeySet', value: true })).rejects.toThrow(/cannot be written directly/)
    await expect(handlers['settings.set']({ key: 'searchProvider', value: 'google' })).rejects.toThrow(/unknown search provider/)
    await expect(handlers['settings.set']({ key: 'searchApiKey', value: 'two words' })).rejects.toThrow(/does not look like an API key/)
    await expect(handlers['settings.set']({ key: 'searchApiKey', value: 'x'.repeat(500) })).rejects.toThrow(/does not look like an API key/)
    await expect(handlers['settings.set']({ key: 'agentBrowserData', value: 'yes' })).rejects.toThrow(/on or off/)
  })

  it('no secure storage on this computer: the key is refused, nothing stored in the clear', async () => {
    const { handlers, settings } = ipc({ secrets: { ...secrets, available: () => false } })
    await expect(handlers['settings.set']({ key: 'searchApiKey', value: 'k1' })).rejects.toThrow(/secure_storage_unavailable/)
    expect(settings.get('searchApiKeyEnc', '')).toBe('')
  })

  it('Test: uses the typed key without saving it, else the saved one; a provider without a key asks for one', async () => {
    const { handlers, settings, tests } = ipc()
    // typed key, not saved
    const typed = await handlers['settings.set']({ key: 'searchTest', value: { provider: 'tavily', apiKey: 'tvly-typed' } })
    expect(typed).toMatchObject({ ok: true, provider: 'Brave Search' })
    expect(tests[0].cfg).toEqual({ provider: 'tavily', apiKey: 'tvly-typed' })
    expect(settings.get('searchApiKeyEnc', '')).toBe('')
    // no key anywhere
    const none = (await handlers['settings.set']({ key: 'searchTest', value: { provider: 'exa' } })) as { ok: boolean; message: string }
    expect(none.ok).toBe(false)
    expect(none.message).toMatch(/Enter a key/)
    expect(tests).toHaveLength(1)
    // the saved key
    await handlers['settings.set']({ key: 'searchApiKey', value: 'saved-key' })
    await handlers['settings.set']({ key: 'searchTest', value: { provider: 'exa' } })
    expect(tests[1].cfg).toEqual({ provider: 'exa', apiKey: 'saved-key' })
    // keyless
    await handlers['settings.set']({ key: 'searchTest', value: { provider: '' } })
    expect(tests[2].cfg).toBeUndefined()
    await expect(handlers['settings.set']({ key: 'searchTest', value: { provider: 'bing' } })).rejects.toThrow(/unknown search provider/)
  })

  it('testSearchProvider: a keyed provider is tried ALONE (a wrong key is reported, not hidden by the fallback); the message never holds the key', async () => {
    const urls: string[] = []
    setSearchFetch(async (url) => {
      urls.push(url)
      return { ok: false, status: 401, text: async () => '', json: async () => ({}) }
    })
    const r = await testSearchProvider({ provider: 'brave', apiKey: 'BSA-secret-123' }, new AbortController().signal)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.message).toMatch(/Brave Search answered HTTP 401 \(the key was rejected\)/)
      expect(r.message).not.toContain('BSA-secret-123')
    }
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('api.search.brave.com')
    // working key
    setSearchFetch(async () => ({ ok: true, status: 200, text: async () => '', json: async () => ({ web: { results: [{ title: 'A', url: 'https://a.example/', description: 'd' }] } }) }))
    expect(await testSearchProvider({ provider: 'brave', apiKey: 'k' }, new AbortController().signal)).toEqual({ ok: true, provider: 'Brave Search', count: 1 })
  })
})

describe('Settings > Privacy: let the agent search my history and bookmarks', () => {
  it('default ON; the setting rides the normal settings channel (boolean only)', async () => {
    const { handlers, settings } = ipc()
    expect(settings.get<boolean>('agentBrowserData', true) !== false).toBe(true)
    await handlers['settings.set']({ key: 'agentBrowserData', value: false })
    expect(settings.get<boolean>('agentBrowserData', true)).toBe(false)
    expect(((await handlers['settings.get']()) as Record<string, unknown>).agentBrowserData).toBe(false)
  })

  it('OFF: the registry hides both tools (the model is never offered them) and the dispatcher does not know them; ON again brings them back', () => {
    let on = true
    configureBrowserDataAccess(() => on)
    const reg = new ToolRegistry([historySearchTool, bookmarksSearchTool])
    expect(reg.list().map((t) => t.name)).toEqual(['history_search', 'bookmarks_search'])
    on = false
    expect(reg.list()).toEqual([])
    expect(reg.has('history_search')).toBe(false)
    expect(reg.get('bookmarks_search')).toBeUndefined()
    expect(reg.without('x')).toEqual([])
    on = true
    expect(reg.get('history_search')).toBe(historySearchTool)
  })

  it('OFF: the system prompt of that run no longer mentions history / bookmarks', () => {
    configureBrowserDataAccess(() => false)
    const reg = new ToolRegistry([historySearchTool, bookmarksSearchTool])
    const prompt = buildSystemPrompt({ mode: 'agent', toolNames: ['snapshot', 'read', ...reg.list().map((t) => t.name)] })
    expect(prompt).not.toMatch(/history_search|bookmarks_search/)
    configureBrowserDataAccess(() => true)
    const on = buildSystemPrompt({ mode: 'agent', toolNames: ['snapshot', 'read', ...new ToolRegistry([historySearchTool, bookmarksSearchTool]).list().map((t) => t.name)] })
    expect(on).toMatch(/history_search and bookmarks_search/)
  })

  it('a call that still arrives while OFF is refused (facts) and never reaches the host', async () => {
    configureBrowserDataAccess(() => false)
    let asked = 0
    const host = makeHost({}) as ReturnType<typeof makeHost> & { browserData?: unknown }
    host.browserData = { searchHistory: async () => (asked++, []), searchBookmarks: async () => (asked++, []) }
    const ctx = { ...makeCtx(host, [], {}), homeProfileId: 'p-home' }
    await expect(historySearchTool.facts(ctx, historySearchTool.inputSchema.parse({}))).rejects.toMatchObject({ code: 'blocked_by_policy' })
    await expect(bookmarksSearchTool.facts(ctx, bookmarksSearchTool.inputSchema.parse({}))).rejects.toMatchObject({ code: 'blocked_by_policy' })
    expect(asked).toBe(0)
  })
})

describe('through the real dispatcher', () => {
  const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
  let h: Harness | undefined
  afterEach(async () => {
    await h?.rt.dispose()
    h = undefined
  })

  it('ON: allowed read; OFF: the dispatcher answers unknown tool and nothing is read', async () => {
    let on = true
    configureBrowserDataAccess(() => on)
    h = makeHarness({ agent: idleAgent(), extraTools: [historySearchTool, bookmarksSearchTool] })
    let asked = 0
    ;(h.host as unknown as { browserData: unknown }).browserData = { searchHistory: async () => (asked++, [{ url: 'https://a.example/', title: 'A', visitedAt: Date.now() }]), searchBookmarks: async () => [] }
    const { run } = await startIdleAgentRun(h)
    const call = (): Promise<ToolResult> => h!.rt.dispatcher.dispatch(run, { tool: 'history_search', args: { query: 'a' }, workerId: 'root', signal: new AbortController().signal })
    expect((await call()).ok).toBe(true)
    expect(asked).toBe(1)
    on = false
    const off = await call()
    expect(off).toMatchObject({ ok: false, code: 'invalid_args' })
    expect(asked).toBe(1)
  })
})
