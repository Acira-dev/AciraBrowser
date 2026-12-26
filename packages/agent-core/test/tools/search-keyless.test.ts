// SPDX-License-Identifier: AGPL-3.0-only
// R101 EXEC3 port 1: the keyless API tier of the web search (after DuckDuckGo and Bing): order, the one provider table, a refusal or human check pauses a
// provider (never worked around), fall-through, parsing of the three answers (fixtures shaped like the real answers measured 25 Nov 2026), no key / cookie sent.
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ToolErr, ToolOk } from '../../src/contracts'
import {
  KEYLESS_SEARCH_PROVIDERS,
  configureSearch,
  parseExaMcpText,
  parseKeenableJson,
  parseMcpBody,
  parseParallelMcpText,
  searchContactedHosts,
  searchProviderHealth,
  searchTool,
  setSearchClock,
  setSearchFetch,
  setSearchKeylessProviders,
  setSearchTiming,
} from '../../src/tools/search'
import { makeCtx, makeHost } from './fakes'

const DDG_ANOMALY = '<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>'
const BING_CHALLENGE = '<html><body><h1>One last step</h1><p>Please solve the challenge below to continue</p></body></html>'
const EXA_TEXT = 'Title: Longest river | Guinness World Records\nURL: https://www.guinnessworldrecords.com/world-records/longest-river\nPublished: N/A\nAuthor: N/A\nHighlights:\n# Longest river\n\nThe River Nile 6,695 kilometre(s)\n\n---\n\nTitle: Nile River | Encyclopedia Britannica\nURL: https://www.britannica.com/place/Nile-River\nPublished: N/A\nHighlights:\nIt has a length of about 4,132 miles.\n\n---\n\nTitle: Bad link\nURL: javascript:alert(1)\nHighlights:\nx'
const exaSse = (text: string): string => `event: message\ndata: ${JSON.stringify({ result: { content: [{ type: 'text', text }] } })}\n\n`
const PARALLEL_BODY = (): string =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ text: JSON.stringify({ search_id: 's', results: [{ url: 'https://www.britannica.com/place/Nile-River', title: 'Nile River | Britannica', excerpts: ['The Nile is about 4,100 miles long.', 'Debate exists.'] }, { url: 'ftp://x.example/a', title: 'ftp is not a web link', excerpts: [] }] }) }] } })
const KEENABLE_BODY = { query: 'q', results: [{ title: 'Nile', url: 'https://en.wikipedia.org/wiki/Nile', description: '', snippet: 'The Nile is a major north-flowing river.' }, { title: '', url: 'https://notitle.example/', snippet: 'x' }] }

interface Call {
  host: string
  at: number
  url: string
  init: Record<string, unknown>
}
let t = 0
function install(handler: (host: string, n: number) => { status?: number; body?: string; json?: unknown; throws?: string }): Call[] {
  const calls: Call[] = []
  setSearchFetch(async (url, init) => {
    const host = new URL(url).hostname
    calls.push({ host, at: t, url, init: init ?? {} })
    const r = handler(host, calls.filter((c) => c.host === host).length)
    if (r.throws) throw new Error(r.throws)
    const status = r.status ?? 200
    return { ok: status >= 200 && status < 300, status, text: async () => r.body ?? '', json: async () => r.json ?? {} }
  })
  return calls
}
/** DuckDuckGo and Bing both ask for a human check; the API tier answers as told. */
const enginesBlocked = (api: (host: string, n: number) => { status?: number; body?: string; json?: unknown; throws?: string }) => (host: string, n: number) =>
  host === 'html.duckduckgo.com' ? { status: 202, body: DDG_ANOMALY } : host === 'www.bing.com' ? { body: BING_CHALLENGE } : api(host, n)

beforeEach(() => {
  t = 0
  setSearchClock({ now: () => t, sleep: async (ms) => void (t += ms) })
  setSearchTiming({ minGapMs: 2500, retryBackoffMs: 1500, cooldownMs: [45_000, 120_000, 300_000], budgetMs: 40_000 })
})
afterEach(() => {
  setSearchKeylessProviders(undefined)
  setSearchFetch(undefined)
  setSearchClock(undefined)
  setSearchTiming(undefined)
  configureSearch(undefined)
})

const ctxFor = (runId = 'run1') => ({ ...makeCtx(makeHost({}), []), runId })
const run = (query: string, runId = 'run1') => searchTool.run(ctxFor(runId), searchTool.inputSchema.parse({ query }), { tool: 'search', kind: 'meta', effect: 'read' })
type Data = { text: string; provider: string; count: number; diagnostic?: string }

describe('the provider table', () => {
  test('one table, fixed order: the two HTML engines first, then the free API endpoints; every row names its host', () => {
    expect(KEYLESS_SEARCH_PROVIDERS.map((p) => p.name)).toEqual(['DuckDuckGo', 'Bing', 'Exa (free)', 'Parallel (free)', 'Keenable (free)'])
    expect(searchContactedHosts()).toEqual(['html.duckduckgo.com', 'www.bing.com', 'mcp.exa.ai', 'search.parallel.ai', 'api.keenable.ai'])
  })
})

describe('parsing (fixtures shaped like the real answers)', () => {
  test('MCP body: SSE data lines and plain JSON both give the first text; an error answer throws; a rate limit is a pause, not a failure', () => {
    expect(parseMcpBody(exaSse('hello'))).toBe('hello')
    expect(parseMcpBody(JSON.stringify({ result: { content: [{ text: 'plain' }] } }))).toBe('plain')
    expect(() => parseMcpBody(JSON.stringify({ error: { message: 'boom' } }))).toThrow('boom')
    expect(() => parseMcpBody(JSON.stringify({ result: { isError: true, content: [{ text: 'Rate limit exceeded, slow down' }] } }))).toThrow(/rate limited/)
    expect(() => parseMcpBody('<html>not mcp</html>')).toThrow(/unrecognized/)
  })
  test('Exa blocks: title, plain https link, highlights as snippet; a non-web link is dropped', () => {
    const rows = parseExaMcpText(EXA_TEXT)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ title: 'Longest river | Guinness World Records', url: 'https://www.guinnessworldrecords.com/world-records/longest-river' })
    expect(rows[0].snippet).toContain('6,695')
    expect(rows[1].url).toBe('https://www.britannica.com/place/Nile-River')
  })
  test('Parallel and Keenable: titled web links only', () => {
    const rows = parseParallelMcpText(parseMcpBody(PARALLEL_BODY()))
    expect(rows).toEqual([{ title: 'Nile River | Britannica', url: 'https://www.britannica.com/place/Nile-River', snippet: 'The Nile is about 4,100 miles long. Debate exists.' }])
    expect(parseKeenableJson(KEENABLE_BODY)).toEqual([{ title: 'Nile', url: 'https://en.wikipedia.org/wiki/Nile', snippet: 'The Nile is a major north-flowing river.' }])
    expect(parseKeenableJson(null)).toEqual([])
  })
})

describe('the chain after the two HTML engines', () => {
  test('both engines ask for a human check: Exa answers; plain listed links; no key, no cookie, no authorization sent; provider shown', async () => {
    const calls = install(enginesBlocked(() => ({ body: exaSse(EXA_TEXT) })))
    const r = (await run('nile river length')) as ToolOk<Data>
    expect(r.ok).toBe(true)
    expect(r.data.provider).toBe('Exa (free)')
    expect(r.data.text).toContain('1. Longest river | Guinness World Records\n   https://www.guinnessworldrecords.com/world-records/longest-river')
    expect(r.data.diagnostic).toBe('DuckDuckGo 202 human_check; Bing 200 human_check; answered by Exa (free)')
    const exa = calls.find((c) => c.host === 'mcp.exa.ai')!
    expect(exa.init.credentials).toBe('omit')
    const headers = Object.keys((exa.init.headers ?? {}) as Record<string, string>).map((h) => h.toLowerCase())
    expect(headers).not.toEqual(expect.arrayContaining(['authorization']))
    expect(headers).not.toContain('cookie')
    expect(headers).not.toContain('x-api-key')
    expect(JSON.parse(String(exa.init.body))).toMatchObject({ method: 'tools/call', params: { name: 'web_search_exa', arguments: { query: 'nile river length' } } })
  })

  test('Exa says rate limit: paused for the next searches; Parallel answers, then Keenable when Parallel refuses; the paused one is not asked again', async () => {
    let parallelOpen = true
    const calls = install(
      enginesBlocked((host) => {
        if (host === 'mcp.exa.ai') return { body: JSON.stringify({ result: { isError: true, content: [{ text: 'Rate limit exceeded' }] } }) }
        if (host === 'search.parallel.ai') return parallelOpen ? { body: PARALLEL_BODY() } : { status: 403, body: 'forbidden' }
        return { json: KEENABLE_BODY }
      }),
    )
    const a = (await run('first question')) as ToolOk<Data>
    expect(a.data.provider).toBe('Parallel (free)')
    expect(a.data.diagnostic).toContain('Exa (free) 429 human_check')
    parallelOpen = false
    const b = (await run('second question')) as ToolOk<Data>
    expect(b.data.provider).toBe('Keenable (free)')
    expect(b.data.diagnostic).toContain('Exa (free) cooling')
    expect(calls.filter((c) => c.host === 'mcp.exa.ai')).toHaveLength(1) // paused after the first answer: not asked again
    expect(calls.filter((c) => c.host === 'html.duckduckgo.com')).toHaveLength(1)
    const h = Object.fromEntries(searchProviderHealth().map((x) => [x.provider, x]))
    expect(h['Exa (free)']).toMatchObject({ answered: 0, failed: 1, lastReason: 'human_check' })
    expect(h['Exa (free)'].pausedUntil).toBeGreaterThan(t)
    expect(h['Parallel (free)']).toMatchObject({ answered: 1, failed: 1 })
    expect(h['Keenable (free)']).toMatchObject({ answered: 1, failed: 0 })
  })

  test('the API tier is spaced and shared like the engines: two questions reach the same endpoint at least one gap apart', async () => {
    const calls = install(enginesBlocked(() => ({ body: exaSse(EXA_TEXT) })))
    await Promise.all([run('first question', 'a'), run('second question', 'b')])
    const exa = calls.filter((c) => c.host === 'mcp.exa.ai')
    expect(exa).toHaveLength(2)
    expect(exa[1].at - exa[0].at).toBeGreaterThanOrEqual(2500)
  })

  test('NEG: every provider refuses: nothing is invented; the plain failure sentence stays, naming each; the diagnostic keeps status + reason', async () => {
    install((host) => (host === 'html.duckduckgo.com' ? { status: 202, body: DDG_ANOMALY } : host === 'www.bing.com' ? { body: BING_CHALLENGE } : host === 'mcp.exa.ai' ? { status: 429 } : host === 'search.parallel.ai' ? { status: 403 } : { status: 401 }))
    const r = (await run('nobody answers')) as ToolErr
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/Web search results are unavailable right now/)
    expect(r.message).toMatch(/Exa \(free\): asked for a human check \(HTTP 429\)/)
    expect(r.message).toMatch(/Keenable \(free\): asked for a human check \(HTTP 401\)/)
    expect(r.message).toMatch(/Do NOT open web addresses from memory/)
    expect(r.diagnostic).toBe('DuckDuckGo 202 human_check; Bing 200 human_check; Exa (free) 429 human_check; Parallel (free) 403 human_check; Keenable (free) 401 human_check')
  })

  test('NEG: an endpoint that answers HTTP 5xx is retried once (not paused) and the next one answers; a 200 with no result items is "no results", never a pass', async () => {
    const calls = install(enginesBlocked((host) => (host === 'mcp.exa.ai' ? { status: 503 } : host === 'search.parallel.ai' ? { body: JSON.stringify({ result: { content: [{ text: JSON.stringify({ results: [] }) }] } }) } : { json: KEENABLE_BODY })))
    const r = (await run('flaky')) as ToolOk<Data>
    expect(r.data.provider).toBe('Keenable (free)')
    expect(calls.filter((c) => c.host === 'mcp.exa.ai')).toHaveLength(2)
    expect(r.data.diagnostic).toContain('Parallel (free) no_results')
  })

  test('the keyless table can be narrowed for a test, and a chosen Bing still goes first', async () => {
    setSearchKeylessProviders(['Bing', 'Keenable (free)'])
    configureSearch(() => ({ provider: 'bing' }))
    const calls = install((host) => (host === 'www.bing.com' ? { body: BING_CHALLENGE } : { json: KEENABLE_BODY }))
    const r = (await run('chosen bing')) as ToolOk<Data>
    expect(calls.map((c) => c.host)).toEqual(['www.bing.com', 'api.keenable.ai'])
    expect(r.data.provider).toBe('Keenable (free)')
  })
})
