// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD17 item 1: the web search is dependable. Fake fetch + fake clock: spacing of the queue, the per-run cache, a robot-check page is a failure of that
// provider (never solved, never "no results"), the fallback, the bounded retry, the pause after a human check, and the plain failure sentence.
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ToolErr, ToolOk } from '../../src/contracts'
import {
  configureSearch,
  looksLikeBingChallenge,
  normalizeQuery,
  searchTool,
  setSearchClock,
  setSearchFetch,
  setSearchKeylessProviders,
  setSearchTiming,
} from '../../src/tools/search'
import { makeCtx, makeHost } from './fakes'

const DDG_OK = (n: string): string =>
  `<div class="results"><div class="result web-result"><h2 class="result__title"><a class="result__a" href="https://example.org/${n}">Result ${n}</a></h2><a class="result__snippet" href="https://example.org/${n}">Snippet ${n}</a></div></div>`
const BING_OK = `<ol id="b_results"><li class="b_algo"><h2><a href="https://direct.example.org/x">Direct result</a></h2><p>Direct snippet</p></li></ol>`
/** What Bing really answered on 25 Nov 2026 (HTTP 200): a search page frame with a challenge instead of results (the CSS names a .b_algo class, there is no result item). */
const BING_CHALLENGE = `<html><head><title>nile river length - Search</title><style>#b_results>.b_algo:not(.b_algoBorder){content-visibility:auto}.captcha{padding:80px}</style></head><body><h1>One last step</h1><p>Please solve the challenge below to continue</p><script>var b_algo=1</script></body></html>`
const DDG_ANOMALY = '<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>'

interface Call {
  host: string
  at: number
  url: string
}

let t = 0
const slept: number[] = []

function install(handler: (host: string, url: string, n: number) => { status?: number; body?: string; throws?: string }): Call[] {
  const calls: Call[] = []
  setSearchFetch(async (url) => {
    const host = new URL(url).hostname
    calls.push({ host, at: t, url })
    const r = handler(host, url, calls.filter((c) => c.host === host).length)
    if (r.throws) throw new Error(r.throws)
    const status = r.status ?? 200
    return { ok: status >= 200 && status < 300, status, text: async () => r.body ?? '', json: async () => ({}) }
  })
  return calls
}

beforeEach(() => {
  setSearchKeylessProviders(['DuckDuckGo', 'Bing']) // these tests are about the two HTML engines; the API tier has its own file (search-keyless.test.ts)
  t = 0
  slept.length = 0
  setSearchClock({
    now: () => t,
    sleep: async (ms) => {
      slept.push(ms)
      t += ms
    },
  })
  setSearchTiming({ minGapMs: 2500, retryBackoffMs: 1500, cooldownMs: [45_000, 120_000, 300_000], budgetMs: 40_000 })
})

afterEach(() => {
  setSearchKeylessProviders(undefined)
  setSearchFetch(undefined)
  setSearchClock(undefined)
  setSearchTiming(undefined)
  configureSearch(undefined)
})

const ctxFor = (runId = 'run1', signal?: AbortSignal) => ({ ...makeCtx(makeHost({}), []), runId, ...(signal ? { signal } : {}) })
const run = (query: string, c = ctxFor()) => searchTool.run(c, searchTool.inputSchema.parse({ query }), { tool: 'search', kind: 'meta', effect: 'read' })
type Data = { text: string; provider: string; count: number; diagnostic?: string }

describe('search queue: spacing between calls to the same provider', () => {
  // Spacing is measured on the real clock with a small gap (a fake clock cannot order concurrent sleepers); the pauses and retries below use the fake one.
  const GAP = 60
  const realInstall = (): Call[] => {
    setSearchClock(undefined)
    setSearchTiming({ minGapMs: GAP, retryBackoffMs: 0 })
    const calls: Call[] = []
    setSearchFetch(async (url) => {
      calls.push({ host: new URL(url).hostname, at: Date.now(), url })
      return { ok: true, status: 200, text: async () => DDG_OK('a'), json: async () => ({}) }
    })
    return calls
  }

  test('three helpers searching at once reach the engine one gap apart, in the order they came', async () => {
    const calls = realInstall()
    const results = await Promise.all([run('nile river length'), run('nile river basin countries'), run('nile delta population')])
    expect(results.every((r) => r.ok)).toBe(true)
    expect(calls).toHaveLength(3)
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(GAP - 5)
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(GAP - 5)
    expect(calls.map((c) => decodeURIComponent(c.url.split('q=')[1]))).toEqual(['nile river length', 'nile river basin countries', 'nile delta population'])
    expect(calls.every((c) => c.host === 'html.duckduckgo.com')).toBe(true)
  })

  test('another run shares the same line (the address is what an engine counts); a later call after the gap waits for nothing', async () => {
    const calls = realInstall()
    await Promise.all([run('first question', ctxFor('runA')), run('second question', ctxFor('runB'))])
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(GAP - 5)
    await new Promise((r) => setTimeout(r, GAP + 20))
    const before = Date.now()
    await run('third question', ctxFor('runA'))
    expect(calls[2].at - before).toBeLessThan(GAP - 10)
  })

  test('Stop while waiting for the turn: nothing is fetched and the queue is not stuck for the next call', async () => {
    const calls = install(() => ({ body: DDG_OK('a') }))
    const ctl = new AbortController()
    setSearchClock({
      now: () => t,
      sleep: async (ms, signal) => {
        if (ms > 0) ctl.abort()
        t += signal?.aborted ? 0 : ms
      },
    })
    await run('one', ctxFor('r1')) // takes the first slot at t=0
    const stopped = await run('two', ctxFor('r1', ctl.signal))
    expect(stopped.ok).toBe(false)
    if (!stopped.ok) expect(stopped.code).toBe('cancelled')
    expect(calls).toHaveLength(1)
    setSearchClock({ now: () => t, sleep: async (ms) => void (t += ms) })
    const next = await run('three', ctxFor('r2'))
    expect(next.ok).toBe(true)
  })
})

describe('search cache: one answer per question per run', () => {
  test('the same question again (case, spacing, trailing ? ignored) is answered from the run, no new request', async () => {
    const calls = install(() => ({ body: DDG_OK('a') }))
    const a = (await run('Nile river length')) as ToolOk<Data>
    const b = (await run('  nile   river length? ')) as ToolOk<Data>
    expect(calls).toHaveLength(1)
    expect(b.data.text).toContain('https://example.org/a')
    expect(b.data.provider).toBe(a.data.provider)
    expect(b.data.diagnostic).toMatch(/kept for this run/)
    expect(normalizeQuery('  Nile   River length?? ')).toBe('nile river length')
  })

  test('three helpers asking the same thing at the same moment share one request', async () => {
    const calls = install(() => ({ body: DDG_OK('a') }))
    const all = await Promise.all([run('nile length'), run('Nile length'), run('nile length ?')])
    expect(all.every((r) => r.ok)).toBe(true)
    expect(calls).toHaveLength(1)
  })

  test('another run does not read this run\'s answers; a different question is a new request; the limit is applied to the kept list', async () => {
    const calls = install(() => ({ body: DDG_OK('a') + DDG_OK('b') + DDG_OK('c') }))
    await run('nile length', ctxFor('runA'))
    await run('nile length', ctxFor('runB'))
    await run('nile basin', ctxFor('runA'))
    expect(calls).toHaveLength(3)
    const one = (await searchTool.run(ctxFor('runA'), searchTool.inputSchema.parse({ query: 'nile length', limit: 1 }), { tool: 'search', kind: 'meta', effect: 'read' })) as ToolOk<Data>
    expect(one.data.count).toBe(1)
    expect(calls).toHaveLength(3)
  })

  test('a failure is never kept: the next ask tries again', async () => {
    const calls = install((host, _u, n) => (host.includes('duckduckgo') ? { status: 202, body: DDG_ANOMALY } : n === 1 ? { status: 200, body: BING_CHALLENGE } : { body: BING_OK }))
    const first = await run('nile length')
    expect(first.ok).toBe(false)
    t += 400_000 // both pauses are over
    const second = (await run('nile length')) as ToolOk<Data>
    expect(second.ok).toBe(true)
    expect(calls.map((c) => c.host)).toEqual(['html.duckduckgo.com', 'www.bing.com', 'html.duckduckgo.com', 'www.bing.com'])
  })
})

describe('search: a robot-check page is a failure of that provider', () => {
  test('Bing answers HTTP 200 with "One last step / solve the challenge": detected, not "no results"; its status and reason are recorded; nothing is solved', async () => {
    expect(looksLikeBingChallenge(BING_CHALLENGE)).toBe(true)
    expect(looksLikeBingChallenge(BING_OK)).toBe(false)
    // a normal results page that mentions a captcha in its own scripts or CSS is not a challenge
    expect(looksLikeBingChallenge(`${BING_OK}<style>.captcha{padding:80px}</style><script>var c="captcha"</script>`)).toBe(false)
    install((host) => (host.includes('duckduckgo') ? { status: 202, body: DDG_ANOMALY } : { status: 200, body: BING_CHALLENGE }))
    const r = await run('nile river length')
    expect(r.ok).toBe(false)
    const err = r as ToolErr
    expect(err.diagnostic).toBe('DuckDuckGo 202 human_check; Bing 200 human_check')
    expect(err.message).toMatch(/Bing: asked for a human check \(HTTP 200\)/)
    expect(err.message).not.toMatch(/no results/i)
  })

  test('DuckDuckGo 429 / 403 and a 200 page with the anomaly text are human checks too, and the message holds no page text', async () => {
    for (const reply of [{ status: 429, body: 'secret-looking-body-12345' }, { status: 403, body: 'x' }, { status: 200, body: DDG_ANOMALY }]) {
      install((host) => (host.includes('duckduckgo') ? reply : { status: 200, body: BING_CHALLENGE }))
      const r = (await run(`q ${reply.status}`)) as ToolErr
      expect(r.ok).toBe(false)
      expect(r.diagnostic).toMatch(/^DuckDuckGo \d+ human_check/)
      expect(r.message).not.toMatch(/secret-looking|anomaly-modal|Please solve/)
      t += 400_000
    }
  })
})

describe('search fallback and pauses', () => {
  test('DuckDuckGo asks for a human check: Bing answers, the run log line says so, and DuckDuckGo is left alone for the next question', async () => {
    const calls = install((host) => (host.includes('duckduckgo') ? { status: 202, body: DDG_ANOMALY } : { body: BING_OK }))
    const a = (await run('nile length')) as ToolOk<Data>
    expect(a.data.provider).toBe('Bing')
    expect(a.data.diagnostic).toBe('DuckDuckGo 202 human_check; answered by Bing')
    const b = (await run('nile basin')) as ToolOk<Data>
    expect(b.data.provider).toBe('Bing')
    expect(b.data.diagnostic).toMatch(/DuckDuckGo cooling; answered by Bing/)
    expect(calls.map((c) => c.host)).toEqual(['html.duckduckgo.com', 'www.bing.com', 'www.bing.com']) // no second poke at the paused engine
    t += 50_000 // the first pause (45 s) is over
    await run('nile delta')
    expect(calls.at(-2)?.host).toBe('html.duckduckgo.com')
  })

  test('a repeated human check pauses longer (45 s, then 2 minutes); a delivered answer resets it', async () => {
    let blocked = true
    const calls = install((host) => (host.includes('duckduckgo') ? (blocked ? { status: 202, body: DDG_ANOMALY } : { body: DDG_OK('z') }) : { body: BING_OK }))
    await run('q one')
    t += 46_000
    await run('q two') // DuckDuckGo tried again, blocked again: level 2 = 120 s
    const before = calls.filter((c) => c.host.includes('duckduckgo')).length
    expect(before).toBe(2)
    t += 100_000
    await run('q three') // still paused (120 s)
    expect(calls.filter((c) => c.host.includes('duckduckgo')).length).toBe(2)
    blocked = false
    t += 30_000
    const ok = (await run('q four')) as ToolOk<Data>
    expect(ok.data.provider).toBe('DuckDuckGo')
  })

  test('a configured keyed provider is tried first; a human check from the keyless ones still falls through to the next', async () => {
    configureSearch(() => ({ provider: 'bing' }))
    const calls = install((host) => (host.includes('bing') ? { status: 200, body: BING_CHALLENGE } : { body: DDG_OK('k') }))
    const r = (await run('anything')) as ToolOk<Data>
    expect(r.data.provider).toBe('DuckDuckGo')
    expect(calls.map((c) => c.host)).toEqual(['www.bing.com', 'html.duckduckgo.com'])
  })
})

describe('search: one bounded retry for a transient failure only', () => {
  test('a network error or HTTP 503 is retried once after the backoff; the second answer is used', async () => {
    const calls = install((_h, _u, n) => (n === 1 ? { status: 503 } : { body: DDG_OK('r') }))
    const r = (await run('nile length')) as ToolOk<Data>
    expect(r.ok).toBe(true)
    expect(r.data.provider).toBe('DuckDuckGo')
    expect(calls).toHaveLength(2)
    expect(slept).toContain(1500)
    const net = install((_h, _u, n) => (n === 1 ? { throws: 'ECONNRESET' } : { body: DDG_OK('r2') }))
    const r2 = await run('nile basin')
    expect(r2.ok).toBe(true)
    expect(net).toHaveLength(2)
  })

  test('never more than two requests per provider; a human check, a 4xx or no results is not retried', async () => {
    const calls = install(() => ({ status: 503 }))
    const r = (await run('nile length')) as ToolErr
    expect(r.ok).toBe(false)
    expect(calls.filter((c) => c.host.includes('duckduckgo'))).toHaveLength(2)
    expect(calls.filter((c) => c.host.includes('bing'))).toHaveLength(2)
    expect(r.diagnostic).toBe('DuckDuckGo 503 http_error; DuckDuckGo 503 http_error; Bing 503 http_error; Bing 503 http_error')
    const four = install(() => ({ status: 404 }))
    await run('another question')
    expect(four).toHaveLength(2) // one per provider
    const empty = install((host) => (host.includes('duckduckgo') ? { body: '<html>nothing</html>' } : { body: BING_OK }))
    const e = (await run('empty one')) as ToolOk<Data>
    expect(e.data.provider).toBe('Bing')
    expect(empty).toHaveLength(2)
  })
})

describe('search: when nothing answers, the model is told plainly', () => {
  test('the sentence forbids addresses from memory and names the three honest ways on; retryable, not sent, diagnostic recorded', async () => {
    const calls = install((host) => (host.includes('duckduckgo') ? { status: 202, body: DDG_ANOMALY } : { status: 200, body: BING_CHALLENGE }))
    const r = (await run('nile river length')) as ToolErr
    expect(r.ok).toBe(false)
    expect(r.code).toBe('navigation_failed')
    expect(r.retryable).toBe(true)
    expect(r.delivery).toBe('not_sent')
    expect(r.message).toMatch(/^Web search results are unavailable right now/)
    expect(r.message).toMatch(/Do NOT open web addresses from memory and do not guess them/)
    expect(r.message).toMatch(/try the search again later in this task/)
    expect(r.message).toMatch(/open the home page of a site the person named/)
    expect(r.message).toMatch(/finish and say plainly which facts you could not check/)
    expect(r.message).toMatch(/open the home page of a general web search engine in a tab and search there, typing only the person's own words; the links you then read on its results page are read links/) // CARD18: the working way out
    expect(r.message).not.toMatch(/likely URL|site's own search/) // the old advice that led to addresses from memory
    expect(r.diagnostic).toBe('DuckDuckGo 202 human_check; Bing 200 human_check')
    // and right away again: both paused, no request at all
    const used = calls.length
    const again = (await run('nile basin')) as ToolErr
    expect(again.ok).toBe(false)
    expect(again.message).toMatch(/paused after an earlier human check/)
    expect(calls).toHaveLength(used)
  })

  test('Stop is not a failure sentence: a cancelled search says it was stopped', async () => {
    const ctl = new AbortController()
    ctl.abort()
    const calls = install(() => ({ body: DDG_OK('a') }))
    const r = await run('nile length', ctxFor('run1', ctl.signal))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('cancelled')
    expect(calls).toHaveLength(0)
  })
})
