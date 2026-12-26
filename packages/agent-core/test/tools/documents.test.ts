import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { clearPdfCache, extractPdfPages, parsePageRange, renderPdf } from '../../src/cdp/pdf'
import { fetchYouTubeTranscript, formatTimestamp, formatTranscript, isYouTubeWatchUrl } from '../../src/cdp/youtube-transcript'
import type { ToolErr, ToolOk } from '../../src/contracts'
import { readTool, grepTool } from '../../src/tools/observe'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'
// @ts-expect-error plain .mjs helper without types
import { buildPdf } from '../fixtures/make-pdfs.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PAPER = new Uint8Array(readFileSync(path.join(here, '..', 'fixtures', 'paper.pdf')))
const SCANNED = new Uint8Array(readFileSync(path.join(here, '..', 'fixtures', 'scanned.pdf')))

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  clearPdfCache()
})

/** A tab whose document is a PDF: detection says application/pdf, fetch + chunk reads hand out `bytes`. */
function pdfHost(url: string, bytes: Uint8Array | null, opts: { fetchError?: string } = {}) {
  const t = tab('t1', { url })
  const responder = pageResponder((method, params) => {
    if (method !== 'Runtime.evaluate') return undefined
    const expr = String(params?.expression ?? '')
    if (expr.includes('document.contentType')) return { result: { value: JSON.stringify({ ct: bytes ? 'application/pdf' : 'text/html', href: url, embed: true }) } }
    if (expr.includes('window.__acPdfBuf = new Uint8Array')) return { result: { value: opts.fetchError ? { error: opts.fetchError } : { size: bytes!.byteLength } } }
    if (expr.includes('btoa(')) {
      const m = /\)\((\d+),(\d+)\)$/.exec(expr)!
      return { result: { value: Buffer.from(bytes!.subarray(Number(m[1]), Number(m[2]))).toString('base64') } }
    }
    if (expr.includes('__acPdfBuf')) return { result: { value: true } }
    // the DOM text of a PDF viewer document is empty
    return { result: { value: '' } }
  })
  const host = makeHost({ tabs: [t], acquire: () => new FakeTransport(responder) })
  hosts.push(host)
  return { host, ctx: makeCtx(host, ['t1']) }
}

const read = async (ctx: ReturnType<typeof makeCtx>, args: Record<string, unknown>) => {
  const parsed = readTool.inputSchema.parse({ tab: 't1', ...args })
  return readTool.run(ctx, parsed, await readTool.facts(ctx, parsed)) as Promise<ToolOk<{ text: string; kind?: string; pages?: number; pagesShown?: string; nextOffset?: number }> | ToolErr>
}

describe('PDF: text extraction', () => {
  test('unpdf reads every page of the fixture with markers, title and page count', async () => {
    const pdf = await extractPdfPages(PAPER)
    expect(pdf).toBeDefined()
    expect(pdf!.numPages).toBe(3)
    expect(pdf!.title).toBe('Acira Fixture Paper')
    const view = renderPdf(pdf!)
    expect(view.hasText).toBe(true)
    expect(view.text).toContain('PDF "Acira Fixture Paper": 3 pages.')
    expect(view.text).toContain('--- page 1 ---')
    expect(view.text).toContain('The quick brown fox jumps over the lazy dog.')
    expect(view.text).toContain('--- page 3 ---')
    expect(view.text).toContain('PAGE-THREE-MARKER')
  })

  test('page selection narrows the text and the header says which pages are shown', async () => {
    const pdf = (await extractPdfPages(PAPER))!
    const two = renderPdf(pdf, '2')
    expect(two.text).toContain('showing pages 2-2')
    expect(two.text).toContain('42.7 percent')
    expect(two.text).not.toContain('quick brown fox')
    expect(parsePageRange('2-9', 3)).toEqual({ from: 2, to: 3 })
    expect(parsePageRange('nope', 3)).toBeUndefined()
  })

  test('a PDF with no text layer says so (and never claims content)', async () => {
    const pdf = (await extractPdfPages(SCANNED))!
    const view = renderPdf(pdf)
    expect(view.hasText).toBe(false)
    expect(view.text).toMatch(/no extractable text/)
  })

  test('not a PDF => undefined', async () => {
    expect(await extractPdfPages(new TextEncoder().encode('<html>hi</html>'))).toBeUndefined()
  })
})

describe('PDF: read / grep on a PDF tab', () => {
  test('read returns the PDF text (the viewer DOM is empty), with page markers and counts', async () => {
    const { ctx } = pdfHost('https://docs.example.com/paper.pdf', PAPER)
    const r = await read(ctx, {})
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.kind).toBe('pdf')
    expect(r.data.pages).toBe(3)
    expect(r.data.text).toContain('--- page 2 ---')
    expect(r.data.text).toContain('42.7 percent')
  })

  test('a PDF served without a .pdf address is found when the DOM text is empty', async () => {
    const { ctx } = pdfHost('https://docs.example.com/download?id=7', PAPER)
    const r = await read(ctx, {})
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.text).toContain('PAGE-THREE-MARKER')
  })

  test('pages narrows; a long PDF pages with offset from exactly where it stopped', async () => {
    const { ctx } = pdfHost('https://docs.example.com/paper.pdf', PAPER)
    const one = await read(ctx, { pages: '3' })
    expect(one.ok && one.data.pagesShown).toBe('3-3')
    expect(one.ok && one.data.text).toContain('PAGE-THREE-MARKER')

    // 200 pages (~34k characters of text): more than one read call at the default budget (20k chars)
    const long = new Uint8Array(buildPdf(Array.from({ length: 200 }, (_, i) => [`Long document page ${i + 1}`, 'filler '.repeat(80)]), 'Long'))
    const big = pdfHost('https://docs.example.com/long.pdf', long)
    const first = await read(big.ctx, {})
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.data.pages).toBe(200)
    expect(first.data.nextOffset).toBeGreaterThan(1000)
    expect(first.data.text).toContain('--- page 1 ---')
    expect(first.data.text).toMatch(/Content truncated: characters 0-\d+ of \d+\. Call read again with offset \d+/)
    // the continuation starts exactly where the first call stopped, and the file is not fetched again (cached)
    const next = await read(big.ctx, { offset: first.data.nextOffset })
    expect(next.ok).toBe(true)
    if (!next.ok) return
    expect(next.data.text).toContain('--- page')
    expect(next.data.text).not.toContain('--- page 1 ---')
    const transports = [...big.host.transports.values()]
    const fetches = transports.flatMap((t) => t.calls).filter((c) => String(c.params?.expression ?? '').includes('window.__acPdfBuf = new Uint8Array'))
    expect(fetches).toHaveLength(1)
  })

  test('scanned PDF: honest message', async () => {
    const { ctx } = pdfHost('https://docs.example.com/scan.pdf', SCANNED)
    const r = await read(ctx, {})
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.text).toMatch(/no extractable text/)
  })

  test('fetch failure is a retryable internal error, not a hang or an empty success', async () => {
    const { ctx } = pdfHost('file:///home/me/paper.pdf', PAPER, { fetchError: 'Failed to fetch' })
    const r = await read(ctx, {})
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/could not be fetched/)
  })

  test('a PDF the page cannot fetch itself falls back to the main process with the tab cookies, same-origin redirects only', async () => {
    const url = 'https://docs.example.com/paper.pdf'
    const t = tab('t1', { url })
    const responder = pageResponder((method, params) => {
      if (method === 'Network.getCookies') return { cookies: [{ name: 'sess', value: 'ok' }] }
      if (method !== 'Runtime.evaluate') return undefined
      const expr = String(params?.expression ?? '')
      if (expr.includes('document.contentType')) return { result: { value: JSON.stringify({ ct: 'application/pdf', href: url, embed: true }) } }
      if (expr.includes('window.__acPdfBuf = new Uint8Array')) return { result: { value: { error: 'Failed to fetch' } } }
      return { result: { value: '' } }
    })
    const host = makeHost({ tabs: [t], acquire: () => new FakeTransport(responder) })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const seen: Array<{ url: string; cookie?: string }> = []
    vi.stubGlobal('fetch', async (u: string, init: { headers?: Record<string, string> }) => {
      seen.push({ url: u, cookie: init.headers?.cookie })
      if (u === url) return new Response(null, { status: 302, headers: { location: '/download/paper.pdf' } })
      return new Response(Buffer.from(PAPER), { status: 200, headers: { 'content-type': 'application/pdf' } })
    })
    try {
      const ok = await read(ctx, {})
      expect(ok.ok).toBe(true)
      if (ok.ok) expect(ok.data.text).toContain('PAGE-THREE-MARKER')
      expect(seen.map((s) => s.url)).toEqual([url, 'https://docs.example.com/download/paper.pdf'])
      expect(seen.every((s) => s.cookie === 'sess=ok')).toBe(true)

      // a redirect to another site: the cookie never goes there and the read fails plainly
      clearPdfCache()
      seen.length = 0
      vi.stubGlobal('fetch', async (u: string, init: { headers?: Record<string, string> }) => {
        seen.push({ url: u, cookie: init.headers?.cookie })
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/steal.pdf' } })
      })
      const bad = await read(ctx, {})
      expect(bad.ok).toBe(false)
      if (!bad.ok) expect(bad.message).toMatch(/redirects to another site/)
      expect(seen.map((s) => s.url)).toEqual([url])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('grep over content searches the PDF text', async () => {
    const { ctx } = pdfHost('https://docs.example.com/paper.pdf', PAPER)
    const parsed = grepTool.inputSchema.parse({ tab: 't1', pattern: 'measured value', over: 'content' })
    const r = (await grepTool.run(ctx, parsed, await grepTool.facts(ctx, parsed))) as ToolOk<{ text: string; count: number }>
    expect(r.ok).toBe(true)
    expect(r.data.count).toBe(1)
    expect(r.data.text).toContain('42.7 percent')
  })
})

describe('YouTube transcript', () => {
  test('watch-page detection', () => {
    expect(isYouTubeWatchUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true)
    expect(isYouTubeWatchUrl('https://m.youtube.com/watch?v=abc123')).toBe(true)
    expect(isYouTubeWatchUrl('https://www.youtube.com/shorts/abcdef12345')).toBe(true)
    expect(isYouTubeWatchUrl('https://www.youtube.com/')).toBe(false)
    expect(isYouTubeWatchUrl('https://www.youtube.com.evil.example/watch?v=abc')).toBe(false)
    expect(isYouTubeWatchUrl('https://example.com/watch?v=abc')).toBe(false)
  })

  test('format: ~30 s paragraphs with m:ss timestamps; header names title, language, length', () => {
    const text = formatTranscript({
      title: 'How it works',
      author: 'Some Channel',
      lengthSeconds: 125,
      langs: ['en', 'fr (auto)'],
      chosen: { lang: 'en', auto: false },
      via: 'timedtext',
      segments: [
        [0, 'Hello'],
        [4000, 'and welcome'],
        [31_000, 'part two starts'],
        [95_000, 'ending now'],
      ],
    })
    expect(text).toContain('YouTube video: How it works - Some Channel (2:05)')
    expect(text).toContain('Transcript (en; other languages: en, fr (auto)), 4 caption lines')
    expect(text).toContain('[0:00] Hello and welcome')
    expect(text).toContain('[0:31] part two starts')
    expect(text).toContain('[1:35] ending now')
    expect(formatTimestamp(3725_000)).toBe('1:02:05')
  })

  test('no captions: falls back to the description and says so', () => {
    const text = formatTranscript({ title: 'Silent', author: 'X', description: 'A video about knitting.', langs: [], segments: [] })
    expect(text).toContain('No transcript: this video has no captions.')
    expect(text).toContain('A video about knitting.')
    expect(formatTranscript({ title: 'Live', isLive: true, segments: [] })).toMatch(/live stream/)
  })

  describe('the in-page code against fake YouTube markup (the page function itself runs here)', () => {
    /** Runs the exact expression the product sends to the page, with a fake window/document. */
    async function scrape(segments: Array<{ kind: 'modern' | 'legacy' | 'bare'; ts: string; text: string }>, opts: { directBody?: string } = {}) {
      const el = (s: (typeof segments)[number]) => {
        const text = (t: string) => ({ textContent: t, innerText: t })
        const parts: Record<string, { textContent: string; innerText: string }> =
          s.kind === 'modern'
            ? { '.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp': text(s.ts), 'span[class*="ttributedString"], .yt-core-attributed-string, .segment-text': text(s.text) }
            : s.kind === 'legacy'
              ? { '.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp': text(s.ts), 'span[class*="ttributedString"], .yt-core-attributed-string, .segment-text': text(s.text) }
              : {}
        return { querySelector: (sel: string) => parts[sel] ?? null, innerText: s.kind === 'bare' ? `${s.ts}\n${parseInt(s.ts.split(':').pop() ?? '0', 10)} seconds\n${s.text}` : '' }
      }
      const doc = {
        documentElement: { lang: 'en' },
        getElementById: () => null,
        querySelectorAll: (sel: string) => (sel.includes('transcript-segment-view-model') ? segments.map(el) : []),
      }
      const win: Record<string, unknown> = {
        ytInitialPlayerResponse: {
          videoDetails: { videoId: 'abc123xyz00', title: 'Talk', author: 'Chan', lengthSeconds: '1200', shortDescription: 'About the talk.' },
          captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=abc123xyz00', languageCode: 'en' }] } },
        },
      }
      const fetchFake = async () => ({ text: async () => opts.directBody ?? '', json: async () => ({}), status: 200 })
      const page = {
        api: {
          Runtime: {
            evaluate: async (p: { expression: string }) => {
              const run = new Function('document', 'window', 'location', 'navigator', 'fetch', `return ${p.expression}`)
              return { result: { value: await run(doc, win, { href: 'https://www.youtube.com/watch?v=abc123xyz00', origin: 'https://www.youtube.com' }, { language: 'en' }, fetchFake) } }
            },
          },
        },
      }
      return fetchYouTubeTranscript(page as never)
    }

    test('modern <transcript-segment-view-model> markup (checked live): timestamps and text', async () => {
      const raw = await scrape([
        { kind: 'modern', ts: '0:27', text: 'Good morning. How are you?' },
        { kind: 'modern', ts: '1:02:05', text: 'An hour in.' },
      ])
      expect(raw.via).toBe('panel')
      expect(raw.segments).toEqual([[27_000, 'Good morning. How are you?'], [3_725_000, 'An hour in.']])
      expect(raw.langs).toEqual(['en'])
      expect(formatTranscript(raw)).toContain('[0:27] Good morning. How are you?')
    })

    test('drifted markup: the segment\'s visible lines (m:ss, spoken label, text) still parse', async () => {
      const raw = await scrape([{ kind: 'bare', ts: '0:35', text: 'In fact, I am leaving.' }])
      expect(raw.segments).toEqual([[35_000, 'In fact, I am leaving.']])
    })

    test('a direct caption body wins over the panel; no segments anywhere => description fallback data', async () => {
      const direct = await scrape([{ kind: 'modern', ts: '0:01', text: 'panel text' }], { directBody: JSON.stringify({ events: [{ tStartMs: 5000, segs: [{ utf8: 'direct ' }, { utf8: 'text' }] }] }) })
      expect(direct.via).toBe('timedtext')
      expect(direct.segments).toEqual([[5000, 'direct text']])
      const none = await scrape([])
      expect(none.segments).toEqual([])
      expect(none.description).toBe('About the talk.')
    })
  })

  test('read on a watch page uses the transcript by default; format transcript elsewhere is refused', async () => {
    const url = 'https://www.youtube.com/watch?v=abc123xyz00'
    const t = tab('t1', { url })
    const payload = { title: 'T', author: 'A', lengthSeconds: 60, langs: ['en'], chosen: { lang: 'en', auto: true }, via: 'timedtext', segments: [[0, 'first words'], [40_000, 'later words']] }
    const responder = pageResponder((method, params) => {
      if (method !== 'Runtime.evaluate') return undefined
      const expr = String(params?.expression ?? '')
      if (expr.includes('getPlayerResponse')) return { result: { value: payload } }
      return { result: { value: 'DOM TEXT SHOULD NOT BE USED' } }
    })
    const host = makeHost({ tabs: [t], acquire: () => new FakeTransport(responder) })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const r = await read(ctx, {})
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.kind).toBe('youtube')
      expect(r.data.text).toContain('[0:00] first words')
      expect(r.data.text).toContain('[0:40] later words')
      expect(r.data.text).not.toContain('DOM TEXT')
    }
    // an explicit text read on the same page still gives the DOM text
    const text = await read(ctx, { format: 'text' })
    expect(text.ok && text.data.text).toContain('DOM TEXT SHOULD NOT BE USED')

    const other = tab('t2', { url: 'https://example.com/' })
    const host2 = makeHost({ tabs: [other], acquire: () => new FakeTransport(pageResponder()) })
    hosts.push(host2)
    const bad = (await readTool.run(makeCtx(host2, ['t2']), readTool.inputSchema.parse({ tab: 't2', format: 'transcript' }), { tool: 'read', kind: 'read', effect: 'read' })) as ToolErr
    expect(bad.ok).toBe(false)
    expect(bad.code).toBe('invalid_args')
  })
})
