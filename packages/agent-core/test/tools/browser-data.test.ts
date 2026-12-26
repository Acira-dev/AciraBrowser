// SPDX-License-Identifier: AGPL-3.0-only
// A2 / AC-18: history_search / bookmarks_search (agent-core side) and browser-data.cjs (the shell side, over fake window state).
import { createRequire } from 'node:module'
import { describe, expect, test } from 'vitest'
import type { ToolErr, ToolOk } from '../../src/contracts'
import { classify } from '../../src/policy/classify'
import { bookmarksSearchTool, historySearchTool } from '../../src/tools/browser-data'
import { createBrowserTools } from '../../src/tools'
import { makeCtx, makeHost } from './fakes'

const require = createRequire(import.meta.url)
const { createBrowserData } = require('../../../../desktop/agent/browser-data.cjs') as {
  createBrowserData: (d: { windows: Set<unknown>; usable: (a: unknown) => boolean; restrictedProfile: (p: unknown) => boolean }) => {
    searchHistory(q: { profileId: string; query: string; limit: number; sinceMs?: number }): Promise<Array<{ url: string; title: string; visitedAt: number }>>
    searchBookmarks(q: { profileId: string; query: string; limit: number }): Promise<Array<{ url: string; title: string; folder?: string }>>
  }
}

const NOW = Date.parse('2026-11-16T12:00:00Z')
const day = (n: number): string => new Date(NOW - n * 86_400_000).toISOString()

function shell() {
  const state = {
    browserProfiles: [
      { id: 'p-home', name: 'Home' },
      { id: 'p-work', name: 'Work' },
      { id: 'p-private', name: 'Private', private: true },
      { id: 'p-tor', name: 'Tor', tor: true },
    ],
    browsingHistory: [
      { id: 'v1', browserProfileId: 'p-home', url: 'https://blog.example/rust-ownership', title: 'Understanding Rust ownership', time: day(6) },
      { id: 'v2', browserProfileId: 'p-home', url: 'https://blog.example/rust-ownership', title: 'Understanding Rust ownership', time: day(1) },
      { id: 'v3', browserProfileId: 'p-home', url: 'https://news.example/article-1', title: 'Markets close higher', time: day(2) },
      { id: 'v4', browserProfileId: 'p-home', url: 'chrome://settings', title: 'Settings', time: day(0) },
      { id: 'v5', browserProfileId: 'p-home', url: 'file:///C:/secret.txt', title: 'secret', time: day(0) },
      { id: 'v6', browserProfileId: 'p-work', url: 'https://intranet.example/hr', title: 'HR portal', time: day(1) },
      { id: 'v7', browserProfileId: 'p-private', url: 'https://private.example/x', title: 'private thing', time: day(1) },
      { id: 'v8', browserProfileId: 'p-home', url: 'https://old.example/page', title: 'Very old page', time: day(200) },
    ],
    bookmarkNodes: [
      { id: 'f1', browserProfileId: 'p-home', parentId: null, title: 'Finance', position: 0 },
      { id: 'f2', browserProfileId: 'p-home', parentId: 'f1', title: 'Invoices', position: 0 },
      { id: 'b1', browserProfileId: 'p-home', parentId: 'f2', title: 'Acme invoices portal', url: 'https://billing.acme.example/login', position: 0, createdAt: day(30) },
      { id: 'b2', browserProfileId: 'p-home', parentId: null, title: 'Recipes', url: 'https://food.example/', position: 1, createdAt: day(10) },
      { id: 'b3', browserProfileId: 'p-work', parentId: null, title: 'Work wiki', url: 'https://wiki.work.example/', position: 0, createdAt: day(10) },
      { id: 'b4', browserProfileId: 'p-home', parentId: null, title: 'JS link', url: 'javascript:alert(1)', position: 2, createdAt: day(10) },
    ],
  }
  const adapter = { state: () => state }
  const windows = new Set<unknown>([adapter])
  const restricted = (p: unknown): boolean => {
    const x = p as { id?: string; private?: boolean; tor?: boolean } | undefined
    return !x || Boolean(x.private) || Boolean(x.tor) || String(x.id).startsWith('private-secured-')
  }
  return createBrowserData({ windows, usable: () => true, restrictedProfile: restricted })
}

describe('browser-data.cjs (the shell side)', () => {
  test('history: this profile only, newest first, one row per URL, web URLs only, words must all match', async () => {
    const data = shell()
    const all = await data.searchHistory({ profileId: 'p-home', query: '', limit: 20 })
    expect(all.map((r) => r.url)).toEqual(['https://blog.example/rust-ownership', 'https://news.example/article-1', 'https://old.example/page'])
    expect(all[0].visitedAt).toBe(NOW - 86_400_000) // the newer of the two visits
    expect((await data.searchHistory({ profileId: 'p-home', query: 'rust OWNERSHIP', limit: 5 })).map((r) => r.title)).toEqual(['Understanding Rust ownership'])
    expect(await data.searchHistory({ profileId: 'p-home', query: 'rust markets', limit: 5 })).toEqual([])
    expect((await data.searchHistory({ profileId: 'p-home', query: 'example', limit: 1 }))).toHaveLength(1)
    const recent = await data.searchHistory({ profileId: 'p-home', query: '', limit: 20, sinceMs: NOW - 7 * 86_400_000 })
    expect(recent.map((r) => r.url)).not.toContain('https://old.example/page')
  })

  test('another profile is never mixed in, restricted profiles are refused outright', async () => {
    const data = shell()
    expect((await data.searchHistory({ profileId: 'p-work', query: '', limit: 20 })).map((r) => r.url)).toEqual(['https://intranet.example/hr'])
    expect(await data.searchHistory({ profileId: 'p-private', query: '', limit: 20 })).toEqual([])
    expect(await data.searchHistory({ profileId: 'p-tor', query: '', limit: 20 })).toEqual([])
    expect(await data.searchHistory({ profileId: 'no-such', query: '', limit: 20 })).toEqual([])
    expect(await data.searchBookmarks({ profileId: 'p-private', query: '', limit: 20 })).toEqual([])
  })

  test('bookmarks: folder path, web URLs only, this profile only', async () => {
    const data = shell()
    const home = await data.searchBookmarks({ profileId: 'p-home', query: '', limit: 20 })
    expect(home.map((b) => b.url)).toEqual(['https://billing.acme.example/login', 'https://food.example/'])
    expect(home[0].folder).toBe('Finance / Invoices')
    expect((await data.searchBookmarks({ profileId: 'p-home', query: 'invoices acme', limit: 20 })).map((b) => b.title)).toEqual(['Acme invoices portal'])
    expect((await data.searchBookmarks({ profileId: 'p-home', query: 'finance', limit: 20 })).map((b) => b.title)).toEqual(['Acme invoices portal'])
    expect((await data.searchBookmarks({ profileId: 'p-home', query: 'wiki', limit: 20 }))).toEqual([])
  })

  test('limits are capped', async () => {
    const data = shell()
    expect(await data.searchHistory({ profileId: 'p-home', query: '', limit: 10_000 })).toHaveLength(3)
    expect(await data.searchHistory({ profileId: 'p-home', query: '', limit: 0 })).toHaveLength(1) // floor of 1
  })
})

describe('history_search / bookmarks_search (the tools)', () => {
  test('read effect, classified as a read (tier 0), results are untrusted, scoped to the home profile', async () => {
    for (const tool of [historySearchTool, bookmarksSearchTool]) {
      expect(tool.effect).toBe('read')
      const ctx = makeCtx(makeHost({}), [], {})
      const f = await tool.facts({ ...ctx, homeProfileId: 'p-home' }, tool.inputSchema.parse({}))
      expect(f).toMatchObject({ effect: 'read', kind: 'meta', untrusted: true, profileId: 'p-home' })
      expect(f.tabId).toBeUndefined()
      expect(classify(f)).toMatchObject({ actionClass: 'read', tier: 0 })
    }
    const names = createBrowserTools().map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['history_search', 'bookmarks_search']))
  })

  test('only the run\'s own profile is ever asked for, whatever the model passes', async () => {
    const asked: string[] = []
    const host = makeHost({}) as ReturnType<typeof makeHost> & { browserData?: unknown }
    host.browserData = {
      searchHistory: async (q: { profileId: string }) => {
        asked.push(q.profileId)
        return [{ url: 'https://a.example/', title: 'A', visitedAt: NOW }]
      },
      searchBookmarks: async (q: { profileId: string }) => {
        asked.push(q.profileId)
        return [{ url: 'https://b.example/', title: 'B', folder: 'F' }]
      },
    }
    const ctx = { ...makeCtx(host, [], {}), homeProfileId: 'p-home' }
    // a strict schema: there is no way to pass a profile
    expect(() => historySearchTool.inputSchema.parse({ query: 'x', profileId: 'p-work' })).toThrow()
    const h = (await historySearchTool.run(ctx, historySearchTool.inputSchema.parse({ query: 'a', days: 7 }), { tool: 'history_search', kind: 'meta', effect: 'read' })) as ToolOk<{ text: string; count: number }>
    expect(h.ok).toBe(true)
    expect(h.data.text).toContain('https://a.example/')
    expect(h.data.text).toContain('visited 2026-11-16 12:00 UTC')
    const b = (await bookmarksSearchTool.run(ctx, bookmarksSearchTool.inputSchema.parse({ query: 'b' }), { tool: 'bookmarks_search', kind: 'meta', effect: 'read' })) as ToolOk<{ text: string }>
    expect(b.data.text).toContain('[F]')
    expect(asked).toEqual(['p-home', 'p-home'])
  })

  test('a host without browserData answers plainly, never throws', async () => {
    const ctx = { ...makeCtx(makeHost({}), [], {}), homeProfileId: 'p-home' }
    const r = (await historySearchTool.run(ctx, historySearchTool.inputSchema.parse({}), { tool: 'history_search', kind: 'meta', effect: 'read' })) as ToolErr
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/does not expose history/)
  })
})
