// SPDX-License-Identifier: AGPL-3.0-only
// Reading a PDF that is open in a tab (AC-06). In Chromium's PDF viewer `document.body` is an <embed> with no text, so `read` used to
// return "(empty)". Here the bytes are fetched THROUGH THE PAGE (same origin, the tab's own cookies: a logged-in PDF works), moved to
// the main process in base64 chunks and turned into per-page text with `unpdf` (pure JS). Read-only: the page is only asked for the
// URL it is already showing, and the temporary copy kept in the page is removed again.

import type { PageSession } from './page-sessions'
import { extractPdfIsolated } from './pdf-isolate'
import { privateResolvedHosts } from '../policy/egress'

/** Largest PDF taken from a tab, in bytes. */
export const MAX_PDF_BYTES = 40 * 1024 * 1024
/** Pages extracted at most (the text of later pages is simply not offered). */
export const MAX_PDF_PAGES = 400
const EXTRACT_TIMEOUT_MS = 45_000
const CHUNK_BYTES = 1_500_000
const CACHE_MAX = 3
const CACHE_TTL_MS = 5 * 60_000

export interface PdfTabInfo {
  url: string
}

export interface PdfText {
  /** Text per page, in order (empty string for a page without a text layer). */
  pages: string[]
  /** Pages in the document (may exceed pages.length when capped). */
  numPages: number
  title?: string
  /** True when numPages > MAX_PDF_PAGES. */
  capped: boolean
}

export type PdfLoad = { ok: true; pdf: PdfText; url: string } | { ok: false; reason: 'not_pdf' | 'too_large' | 'fetch_failed' | 'unreadable'; detail?: string }

/** Is the tab's main document a PDF (the PDF viewer or a plugin document)? */
export async function detectPdfTab(page: PageSession): Promise<PdfTabInfo | undefined> {
  try {
    const r = await page.api.Runtime.evaluate({
      expression: `(function(){var ct=document.contentType||'';var emb=document.querySelector('embed[type="application/pdf"]');return JSON.stringify({ct:ct,href:location.href,embed:!!emb&&document.body&&document.body.children.length<=2})})()`,
      returnByValue: true,
    })
    const v = typeof r?.result?.value === 'string' ? (JSON.parse(r.result.value) as { ct: string; href: string; embed: boolean }) : undefined
    if (!v) return undefined
    if (/^application\/pdf\b/i.test(v.ct) || (v.embed && /\.pdf(\?|#|$)/i.test(v.href))) return { url: v.href }
    return undefined
  } catch {
    return undefined
  }
}

/** What navigate / tabs open / snapshot say about a PDF tab instead of an empty outline. */
export const PDF_TAB_NOTE =
  'This tab shows a PDF document (the viewer has no page outline). Call read to get its text with page markers (pages:"N-M" picks pages, offset continues a long one) or grep over "content" to search it.'

const FETCH_EXPR =`(async function(max){
  try {
    var r = await fetch(location.href, {credentials:'include', cache:'force-cache'});
    if (!r.ok) return {error:'HTTP '+r.status};
    var len = Number(r.headers.get('content-length')||0);
    if (len > max) return {error:'too_large', size:len};
    var buf = await r.arrayBuffer();
    if (buf.byteLength > max) return {error:'too_large', size:buf.byteLength};
    window.__acPdfBuf = new Uint8Array(buf);
    return {size:buf.byteLength};
  } catch (e) { return {error:String(e&&e.message||e)}; }
})(${MAX_PDF_BYTES})`

async function fetchViaPage(page: PageSession): Promise<{ bytes: Uint8Array } | { error: string; tooLarge?: boolean }> {
  const first = await page.api.Runtime.evaluate({ expression: FETCH_EXPR, awaitPromise: true, returnByValue: true })
  const v = first?.result?.value as { size?: number; error?: string } | undefined
  if (!v || v.error || typeof v.size !== 'number') {
    return { error: v?.error ?? 'no answer from the page', ...(v?.error === 'too_large' ? { tooLarge: true } : {}) }
  }
  const out = new Uint8Array(v.size)
  try {
    for (let at = 0; at < v.size; at += CHUNK_BYTES) {
      const end = Math.min(v.size, at + CHUNK_BYTES)
      const part = await page.api.Runtime.evaluate({
        expression: `(function(a,b){var u=window.__acPdfBuf;if(!u)return null;var s='';for(var i=a;i<b;i+=8192){s+=String.fromCharCode.apply(null,u.subarray(i,Math.min(b,i+8192)))}return btoa(s)})(${at},${end})`,
        returnByValue: true,
      })
      const b64 = part?.result?.value
      if (typeof b64 !== 'string') return { error: 'the page dropped the PDF while it was being copied' }
      out.set(Buffer.from(b64, 'base64'), at)
    }
    return { bytes: out }
  } finally {
    void page.api.Runtime.evaluate({ expression: 'delete window.__acPdfBuf', returnByValue: true }).catch(() => undefined)
  }
}

/** SEC-REAL-1 r2: the system resolver (hosts file + DNS) for main-process fetches; replaceable in tests. */
export const pdfNet = {
  async lookup(hostname: string): Promise<string[]> {
    const dns = await import('node:dns')
    return (await dns.promises.lookup(hostname, { all: true })).map((a) => a.address)
  },
}
export const pdfResolvedPrivate = (urls: string[]): Promise<string[]> => privateResolvedHosts(urls, (h) => pdfNet.lookup(h))

/** Fallback for a PDF the page cannot fetch itself (sandboxed response, odd CSP): the main process asks for the same URL with the tab's cookies. */
async function fetchViaCookies(page: PageSession, url: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array } | { error: string; tooLarge?: boolean }> {
  if (!/^https?:\/\//i.test(url)) return { error: 'not an http(s) PDF' }
  try {
    const cookies = (await page.api.Network.getCookies({ urls: [url] }).catch(() => undefined))?.cookies as Array<{ name: string; value: string }> | undefined
    // Redirects are followed by hand and only within the same origin: the tab's cookies must never travel to another site.
    let current = url
    let res: Response | undefined
    for (let hop = 0; hop < 4; hop++) {
      // SEC-REAL-1 r2: this is a main-process request (not the tab's): a public-looking name that answers a private address is refused
      // on every hop (a page that is itself on the private network by name was already allowed by the person's rule)
      if ((await pdfResolvedPrivate([current])).length) return { error: 'the PDF address is on the private network' }
      res = await fetch(current, {
        headers: { ...(cookies?.length ? { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') } : {}), referer: url, accept: 'application/pdf,*/*' },
        redirect: 'manual',
        ...(signal ? { signal } : {}),
      })
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        const next = new URL(res.headers.get('location') as string, current)
        if (next.origin !== new URL(url).origin) return { error: 'the PDF redirects to another site' }
        current = next.href
        continue
      }
      break
    }
    if (!res) return { error: 'no answer' }
    if (!res.ok) return { error: `HTTP ${res.status}` }
    const len = Number(res.headers.get('content-length') ?? 0)
    if (len > MAX_PDF_BYTES) return { error: 'too_large', tooLarge: true }
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > MAX_PDF_BYTES) return { error: 'too_large', tooLarge: true }
    return { bytes: buf }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Per-page text of PDF bytes with `unpdf`, parsed in a WORKER THREAD with a hard timeout, a memory limit and a kill (pdf-isolate.ts, SEC-A2):
 * a hostile or huge PDF can never freeze the Electron main thread. Resolves undefined when the file is not a readable PDF within the limits.
 * The caller's buffer is copied unless `transfer` is set (then it is handed to the worker and detached).
 */
export async function extractPdfPages(bytes: Uint8Array, signal?: AbortSignal, opts: { transfer?: boolean } = {}): Promise<PdfText | undefined> {
  if (bytes.byteLength > MAX_PDF_BYTES) return undefined
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1')
  if (!head.includes('%PDF-')) return undefined
  const r = await extractPdfIsolated(opts.transfer ? bytes : new Uint8Array(bytes), { ...(signal ? { signal } : {}), maxPages: MAX_PDF_PAGES, timeoutMs: EXTRACT_TIMEOUT_MS })
  if (!r) return undefined
  const pages = r.pages.slice(0, MAX_PDF_PAGES).map((t) => t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim())
  return { pages, numPages: r.numPages, ...(r.title ? { title: r.title } : {}), capped: r.numPages > MAX_PDF_PAGES }
}

// A paged read calls again with an offset: do not fetch and parse the file every time.
const cache = new Map<string, { at: number; pdf: PdfText; url: string }>()

/** Text of the PDF the tab shows. Cached briefly per tab+URL (offset paging). */
export async function loadTabPdf(page: PageSession, tabId: string, signal?: AbortSignal): Promise<PdfLoad> {
  const info = await detectPdfTab(page)
  if (!info) return { ok: false, reason: 'not_pdf' }
  const key = `${tabId}|${info.url}`
  const now = Date.now()
  for (const [k, v] of cache) if (now - v.at > CACHE_TTL_MS) cache.delete(k)
  const hit = cache.get(key)
  if (hit) return { ok: true, pdf: hit.pdf, url: hit.url }

  let got = await fetchViaPage(page)
  if ('error' in got && !got.tooLarge) got = await fetchViaCookies(page, info.url, signal)
  if ('error' in got) return got.tooLarge ? { ok: false, reason: 'too_large', detail: `over ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB` } : { ok: false, reason: 'fetch_failed', detail: got.error }
  const pdf = await extractPdfPages(got.bytes, signal, { transfer: true })
  if (!pdf) return { ok: false, reason: 'unreadable' }
  cache.set(key, { at: now, pdf, url: info.url })
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
  return { ok: true, pdf, url: info.url }
}

/** Test hook. */
export function clearPdfCache(): void {
  cache.clear()
}

export interface PdfRender {
  text: string
  /** Pages whose text is included, 1-based inclusive; undefined when the selection is empty. */
  range?: { from: number; to: number }
  totalPages: number
  hasText: boolean
}

/** "3", "3-5" -> {from,to} clamped to the document; undefined for anything else. */
export function parsePageRange(spec: string | undefined, total: number): { from: number; to: number } | undefined {
  if (!spec) return undefined
  const m = /^\s*(\d{1,5})(?:\s*-\s*(\d{1,5}))?\s*$/.exec(spec)
  if (!m) return undefined
  const from = Math.max(1, Math.min(total, Number(m[1])))
  const to = Math.max(from, Math.min(total, Number(m[2] ?? m[1])))
  return { from, to }
}

/** The text a `read` returns for a PDF: a header (pages, title) and "--- page N ---" markers so the model can say which pages it read. */
export function renderPdf(pdf: PdfText, pageSpec?: string): PdfRender {
  const range = parsePageRange(pageSpec, pdf.pages.length) ?? (pdf.pages.length ? { from: 1, to: pdf.pages.length } : undefined)
  const hasText = pdf.pages.some((p) => p.length > 0)
  const header = `PDF${pdf.title ? ` "${pdf.title}"` : ''}: ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}${pdf.capped ? ` (text of the first ${MAX_PDF_PAGES} pages only)` : ''}${range && pageSpec ? `; showing pages ${range.from}-${range.to}` : ''}.`
  if (!range || !hasText) {
    return { text: `${header}\nThis PDF has no extractable text (it looks like a scanned or image-only document). The visible page can be looked at with screenshot, but its text cannot be read here.`, totalPages: pdf.numPages, hasText: false }
  }
  const body = pdf.pages
    .slice(range.from - 1, range.to)
    .map((t, i) => `--- page ${range.from + i} ---\n${t || '(no text on this page)'}`)
    .join('\n\n')
  return { text: `${header}\n\n${body}`, range, totalPages: pdf.numPages, hasText: true }
}
