// SPDX-License-Identifier: AGPL-3.0-only
// Web search for the agent (AC-05): `search{query}` returns the top results (title, url, snippet) in ONE tool call, so research does
// not start with navigate -> Google -> snapshot (4+ model calls, 8k tokens, bot checks). No API key needed: the default provider loads
// DuckDuckGo's HTML endpoint (then Bing's) with the main process's own `fetch`. That request carries NO cookies and no session of the
// user's (Node's fetch has no cookie jar and is not the browser's network stack), so a search never leaks or uses a login.
// After those two it tries three free public API endpoints (Exa, Parallel, Keenable: no key, no account; see KEYLESS_SEARCH_PROVIDERS).
// Optional keyed providers (Brave, Tavily, Exa) are used first when the person configured a key in settings (configureSearch).
//
// Effect is 'read' (nothing on any page changes). The query itself is data leaving to a third party, so it is carried in facts.text:
// the dispatcher's taint check sees it, and a query that looks like a secret (card number, API key) is refused here. The RESULTS are
// untrusted web content: facts.untrusted makes the dispatcher scan, taint-record and envelope them like a page read.

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { SEARCH_RESULTS_ORIGIN } from '../policy/labels'
import { containsKeyLike, findCardNumbers } from '../policy/redaction'
import type { ActionFacts, AciraTool } from '../contracts'
import { err, ok } from './common'

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
  json(): Promise<unknown>
}>

export interface SearchConfig {
  /** A keyed provider the person set up in settings. Anything else (or no key) uses the keyless chain. */
  provider?: 'brave' | 'tavily' | 'exa' | 'duckduckgo' | 'bing'
  apiKey?: string
}

let configured: (() => SearchConfig | undefined) | undefined
let fetchOverride: FetchLike | undefined

/** Composition hook: where the optional keyed-provider configuration comes from (settings). Pass undefined to clear. */
export function configureSearch(getConfig: (() => SearchConfig | undefined) | undefined): void {
  configured = getConfig
}

/**
 * The optional keyed search provider from the person's settings: `searchProvider` ('brave' | 'tavily' | 'exa' | 'duckduckgo' | 'bing') and
 * the key, which is NEVER stored in the clear: `searchApiKeyEnc` (SecretBox cipher) or, for a developer, ACIRA_SEARCH_API_KEY in the
 * environment. No key / unknown provider = the keyless chain. Never throws.
 */
export function searchConfigFromSettings(
  settings: { get<T = unknown>(key: string, fallback?: T): T },
  secrets: { available(): boolean; decrypt(cipher: string): string } | undefined,
  env: Record<string, string | undefined> = {},
): SearchConfig | undefined {
  try {
    const raw = String(env.ACIRA_SEARCH_PROVIDER || settings.get<string>('searchProvider', '') || '').toLowerCase()
    const provider = (['brave', 'tavily', 'exa', 'duckduckgo', 'bing'] as const).find((p) => p === raw)
    if (!provider) return undefined
    if (provider === 'duckduckgo' || provider === 'bing') return { provider }
    let apiKey = env.ACIRA_SEARCH_API_KEY || ''
    if (!apiKey) {
      const cipher = settings.get<string>('searchApiKeyEnc', '')
      if (cipher && secrets?.available()) apiKey = secrets.decrypt(cipher)
    }
    return apiKey ? { provider, apiKey } : undefined
  } catch {
    return undefined
  }
}

/** Tests: replace the network. Pass undefined to restore the real `fetch`. */
export function setSearchFetch(fn: FetchLike | undefined): void {
  fetchOverride = fn
  resetSearchState() // a different network: spacing, pauses and cached answers belong to the old one
}

const SEARCH_LABEL = SEARCH_RESULTS_ORIGIN // R101 ENGINE5b (C1): its results are PUBLIC text (policy/labels.ts labelRead), the links they list are read links
const DEFAULT_LIMIT = 8
const MAX_LIMIT = 10
const TIMEOUT_MS = 12_000
const MAX_HTML_CHARS = 1_500_000
/** The same look as a current desktop Chrome: the HTML endpoints serve a plain page to it and a challenge to bare library clients. */
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

/** A search engine asked for a human check (or rate-limited us). Never solved or passed: the provider is left alone for a while. `status` is the HTTP status it answered with (a challenge page can come with 200). */
class ProviderBlocked extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

/** A search engine answered with an HTTP error status (4xx = refused / key rejected, 5xx = its own trouble: the only kind worth one retry). */
class ProviderHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/** Request headers that carry an API key (a call with one of them is never redirected). */
const SECRET_HEADERS = new Set(['authorization', 'x-api-key', 'x-subscription-token', 'api-key', 'x-auth-token'])

// ---------------------------------------------------------------------------------------------
// HTML helpers (no dependency: the two result pages are simple and stable enough for a tolerant scan)
// ---------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', middot: '·', laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : undefined
}

function webUrl(raw: string | undefined, base?: string): string | undefined {
  if (!raw) return undefined
  try {
    const u = new URL(raw, base)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    if (u.username || u.password) return undefined
    return u.href
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------------------------
// DuckDuckGo HTML
// ---------------------------------------------------------------------------------------------

/** The result URL DuckDuckGo hides behind its redirect (//duckduckgo.com/l/?uddg=<target>). */
function unwrapDuckDuckGo(href: string): string | undefined {
  const abs = webUrl(href, 'https://duckduckgo.com/')
  if (!abs) return undefined
  const u = new URL(abs)
  if (/(^|\.)duckduckgo\.com$/i.test(u.hostname)) {
    const target = u.searchParams.get('uddg')
    if (target) return webUrl(target)
    // y.js is the ad redirect; anything else on duckduckgo.com is the engine itself, not a result.
    return undefined
  }
  return abs
}

export function parseDuckDuckGoHtml(html: string, limit = MAX_LIMIT): SearchResult[] {
  const out: SearchResult[] = []
  const seen = new Set<string>()
  const anchor = /<a\b[^>]*\bclass\s*=\s*"[^"]*\bresult__a\b[^"]*"[^>]*>/gi
  const starts: Array<{ index: number; tag: string; end: number }> = []
  for (let m = anchor.exec(html); m; m = anchor.exec(html)) starts.push({ index: m.index, tag: m[0], end: m.index + m[0].length })
  for (let i = 0; i < starts.length && out.length < limit; i++) {
    const s = starts[i]
    const segment = html.slice(s.end, i + 1 < starts.length ? starts[i + 1].index : s.end + 6000)
    // An ad is a result block whose OWN opening tag carries result--ad (the nearest "result" container before its title link).
    const blockStart = html.lastIndexOf('class="result ', s.index)
    const blockTag = blockStart >= 0 ? html.slice(blockStart, html.indexOf('>', blockStart) + 1) : ''
    if (/result--ad|result__ad|badge--ad/i.test(blockTag)) continue
    const close = segment.search(/<\/a>/i)
    const title = stripTags(close >= 0 ? segment.slice(0, close) : segment.slice(0, 300))
    const href = attr(s.tag, 'href')
    const url = href ? unwrapDuckDuckGo(href) : undefined
    if (!url || !title || seen.has(url)) continue
    const sn = /<(?:a|td|div)\b[^>]*\bclass\s*=\s*"[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/i.exec(segment)
    seen.add(url)
    out.push({ title, url, snippet: sn ? stripTags(sn[1]) : '' })
  }
  return out
}

function looksLikeChallenge(html: string): boolean {
  return /anomaly-modal|anomaly\.js|unfortunately,? bots use duckduckgo|are you a human|captcha/i.test(html.slice(0, 200_000)) && !/result__a/.test(html)
}

// ---------------------------------------------------------------------------------------------
// Bing HTML
// ---------------------------------------------------------------------------------------------

/** Bing wraps result links in /ck/a?...&u=a1<base64url of the target>. */
function unwrapBing(href: string): string | undefined {
  const abs = webUrl(href, 'https://www.bing.com/')
  if (!abs) return undefined
  const u = new URL(abs)
  if (/(^|\.)bing\.com$/i.test(u.hostname) && u.pathname.startsWith('/ck/')) {
    const enc = u.searchParams.get('u')
    if (!enc || !enc.startsWith('a1')) return undefined
    try {
      const b64 = enc.slice(2).replace(/-/g, '+').replace(/_/g, '/')
      return webUrl(Buffer.from(b64, 'base64').toString('utf8'))
    } catch {
      return undefined
    }
  }
  if (/(^|\.)bing\.com$/i.test(u.hostname)) return undefined
  return abs
}

export function parseBingHtml(html: string, limit = MAX_LIMIT): SearchResult[] {
  const out: SearchResult[] = []
  const seen = new Set<string>()
  const items = html.split(/<li\b[^>]*\bclass\s*=\s*"[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1)
  for (const item of items) {
    if (out.length >= limit) break
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(item)
    if (!h2) continue
    const a = /<a\b[^>]*>/i.exec(h2[1])
    if (!a) continue
    const url = unwrapBing(attr(a[0], 'href') ?? '')
    const title = stripTags(h2[1])
    if (!url || !title || seen.has(url)) continue
    const sn = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(item) ?? /<div\b[^>]*\bclass\s*=\s*"[^"]*b_caption[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(item)
    seen.add(url)
    out.push({ title, url, snippet: sn ? stripTags(sn[1]) : '' })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------------------------

function anySignal(signals: AbortSignal[]): { signal: AbortSignal; done(): void } {
  const ctl = new AbortController()
  const offs: Array<() => void> = []
  for (const s of signals) {
    if (s.aborted) ctl.abort()
    else {
      const on = (): void => ctl.abort()
      s.addEventListener('abort', on, { once: true })
      offs.push(() => s.removeEventListener('abort', on))
    }
  }
  return { signal: ctl.signal, done: () => offs.forEach((f) => f()) }
}

async function http(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  signal: AbortSignal,
): Promise<{ status: number; ok: boolean; text(): Promise<string>; json(): Promise<unknown> }> {
  const f: FetchLike | undefined = fetchOverride ?? (globalThis.fetch as unknown as FetchLike | undefined)
  if (!f) throw new Error('search: no network access in this environment')
  const timer = AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined
  const joined = anySignal(timer ? [signal, timer] : [signal])
  // A request that carries an API key never follows a redirect (SEC-A1): fetch would resend the key header to wherever the answer points.
  // The keyed search APIs do not redirect; a 3xx is reported as a failure (and the keyless chain takes over). The keyless HTML engines
  // carry no secret header, so they may follow redirects.
  const sendsKey = Object.keys(init.headers ?? {}).some((h) => SECRET_HEADERS.has(h.toLowerCase()))
  try {
    // credentials: 'omit' and no cookie header: the person's browser session is never attached.
    const res = await f(url, { ...init, redirect: sendsKey ? 'manual' : 'follow', credentials: 'omit', signal: joined.signal })
    if (sendsKey && res.status >= 300 && res.status < 400) {
      throw new Error(`${new URL(url).hostname} answered HTTP ${res.status}: redirects are not followed when a key is sent`)
    }
    return res
  } finally {
    joined.done()
  }
}

async function readHtml(res: { text(): Promise<string> }): Promise<string> {
  const text = await res.text()
  return text.length > MAX_HTML_CHARS ? text.slice(0, MAX_HTML_CHARS) : text
}

const htmlHeaders = { 'user-agent': BROWSER_UA, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' }

async function searchDuckDuckGo(query: string, limit: number, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await http(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { headers: htmlHeaders }, signal)
  const html = await readHtml(res)
  // 202 is DuckDuckGo's "anomaly" answer to a client it does not trust.
  if (res.status === 202 || res.status === 403 || res.status === 429 || looksLikeChallenge(html)) throw new ProviderBlocked('DuckDuckGo asked for a human check', res.status)
  if (!res.ok) throw new ProviderHttpError(`DuckDuckGo answered HTTP ${res.status}`, res.status)
  return parseDuckDuckGoHtml(html, limit)
}

/**
 * Bing's "One last step: please solve the challenge below to continue" page (measured 25 Nov 2026: HTTP 200, a normal-looking search page without a single
 * result item). It is a human check like DuckDuckGo's 202, not "no results": the provider is paused, never retried at once, and the challenge is never solved.
 */
export function looksLikeBingChallenge(html: string): boolean {
  if (/<li\b[^>]*\bb_algo\b[^>]*>/i.test(html)) return false
  return /one last step|solve the challenge|verify you are (a )?human|are you a human|unusual traffic|captcha/i.test(stripTags(html.slice(0, 400_000)))
}

async function searchBing(query: string, limit: number, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await http(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en`, { headers: htmlHeaders }, signal)
  const html = await readHtml(res)
  if (res.status === 403 || res.status === 429 || looksLikeBingChallenge(html)) throw new ProviderBlocked('Bing asked for a human check', res.status)
  if (!res.ok) throw new ProviderHttpError(`Bing answered HTTP ${res.status}`, res.status)
  return parseBingHtml(html, limit)
}

function pickText(v: unknown): string {
  return typeof v === 'string' ? stripTags(v) : ''
}

async function searchBrave(query: string, limit: number, key: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await http(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`, { headers: { accept: 'application/json', 'x-subscription-token': key } }, signal)
  if (!res.ok) throw new ProviderHttpError(`Brave Search answered HTTP ${res.status}`, res.status)
  const body = (await res.json()) as { web?: { results?: Array<{ title?: unknown; url?: unknown; description?: unknown }> } }
  return (body.web?.results ?? []).map((r) => ({ title: pickText(r.title), url: webUrl(typeof r.url === 'string' ? r.url : '') ?? '', snippet: pickText(r.description) })).filter((r) => r.url && r.title)
}

async function searchTavily(query: string, limit: number, key: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await http('https://api.tavily.com/search', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ query, max_results: limit }) }, signal)
  if (!res.ok) throw new ProviderHttpError(`Tavily answered HTTP ${res.status}`, res.status)
  const body = (await res.json()) as { results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> }
  return (body.results ?? []).map((r) => ({ title: pickText(r.title), url: webUrl(typeof r.url === 'string' ? r.url : '') ?? '', snippet: pickText(r.content) })).filter((r) => r.url && r.title)
}

async function searchExa(query: string, limit: number, key: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await http('https://api.exa.ai/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ query, numResults: limit, contents: { text: { maxCharacters: 400 } } }) }, signal)
  if (!res.ok) throw new ProviderHttpError(`Exa answered HTTP ${res.status}`, res.status)
  const body = (await res.json()) as { results?: Array<{ title?: unknown; url?: unknown; text?: unknown }> }
  return (body.results ?? []).map((r) => ({ title: pickText(r.title), url: webUrl(typeof r.url === 'string' ? r.url : '') ?? '', snippet: pickText(r.text) })).filter((r) => r.url && r.title)
}

// ---------------------------------------------------------------------------------------------
// Keyless API-style tier (R101 EXEC3 port 1)
//
// Ported from Hermes Agent (MIT, NousResearch/hermes-agent): plugins/web/keyless_mcp.py (request shapes: `_parse_mcp_body`, `mcp_call`,
// `_parse_exa_search_text`, `parallel_search_keyless`, `keenable_search_keyless`, `_is_search_failover_eligible`) and its notes on the free tiers
// (anonymous, rate-limited under burst load, strictly last resort, no user identifiers: only a random per-process id for Parallel).
// These three are public free endpoints of the vendors, called WITHOUT any key or account, answering JSON / SSE (no HTML scraping, no
// robot check to meet). A refusal (HTTP 401/402/403/429, a rate-limit answer) pauses that provider exactly like a human check; it is never
// worked around. NOT ported: Hermes' Firecrawl keyless mode (an unauthenticated call to a scraping cloud API gated by IP reputation, whose
// terms for automated anonymous use could not be verified here) and Tavily's opt-in keyless mode (opt-in by name, no documented anonymous tier).
// ---------------------------------------------------------------------------------------------

/** The Parallel free tier's rate-limit id: random per process, never stored (Hermes `_SESSION_ID`). */
const SESSION_ID = randomBytes(16).toString('hex')
const APP_ID = 'acira-browser'
const RATE_LIMIT_WORDS = /rate.?limit|too many requests|\b429\b|quota exceeded|slow down/i

/** First text item of an MCP `tools/call` answer: a plain JSON body or SSE `data:` lines (Hermes `_parse_mcp_body`). Throws on JSON-RPC and tool errors. */
export function parseMcpBody(body: string): string {
  const payloads: string[] = []
  const trimmed = body.trim()
  if (trimmed.startsWith('{')) payloads.push(trimmed)
  for (const line of body.split(/\r\n|\r|\n/)) if (line.startsWith('data: ')) payloads.push(line.slice(6))
  let envelope = false
  for (const payload of payloads) {
    let data: { error?: { message?: unknown }; result?: { content?: Array<{ text?: unknown }>; isError?: boolean } }
    try {
      data = JSON.parse(payload.trim())
    } catch {
      continue
    }
    if (data.error) throw new Error(String(data.error.message ?? 'MCP error'))
    const texts = (data.result?.content ?? []).map((c) => (typeof c?.text === 'string' ? c.text : '')).filter(Boolean)
    if (data.result?.isError) {
      const msg = texts.join(' ') || 'MCP tool call failed'
      if (RATE_LIMIT_WORDS.test(msg)) throw new ProviderBlocked('rate limited', 429)
      throw new Error('MCP tool error')
    }
    if (texts[0]) return texts[0]
    envelope = true
  }
  throw new Error(envelope ? 'MCP answer had no text' : 'unrecognized MCP answer')
}

/** Exa's `Title: / URL: / Highlights:` blocks separated by `---` (Hermes `_parse_exa_search_text`). */
export function parseExaMcpText(text: string, limit = MAX_LIMIT): SearchResult[] {
  const out: SearchResult[] = []
  const labels = ['Title:', 'URL:', 'Highlights:', 'Published:', 'Author:']
  // HERMES-DATA: a free endpoint that answers with CRLF line ends (found by the Hermes fixtures table, test/tools/search-hermes-fixtures.test.ts) must still split into its blocks
  for (const block of text.replace(/\r\n?/g, '\n').split('\n---\n')) {
    let title = ''
    let url = ''
    const lines: string[] = []
    let inHighlights = false
    for (const raw of block.split(/\r?\n/)) {
      const s = raw.trim()
      if (s.startsWith('Title:')) title = s.slice(6).trim()
      else if (s.startsWith('URL:')) url = s.slice(4).trim()
      else if (inHighlights && s && !labels.some((l) => s.startsWith(l))) lines.push(s)
      if (labels.some((l) => s.startsWith(l))) inHighlights = s.startsWith('Highlights:')
    }
    const web = webUrl(url)
    if (web && title) out.push({ title: pickText(title), url: web, snippet: pickText(lines.join(' ')) })
    if (out.length >= limit) break
  }
  return out
}

/** Parallel's JSON text: `{results:[{url,title,excerpts:[...]}]}`. */
export function parseParallelMcpText(text: string, limit = MAX_LIMIT): SearchResult[] {
  const data = JSON.parse(text) as { results?: Array<{ url?: unknown; title?: unknown; excerpts?: unknown }> }
  return (data.results ?? [])
    .map((r) => ({ title: pickText(r.title), url: webUrl(typeof r.url === 'string' ? r.url : '') ?? '', snippet: pickText(Array.isArray(r.excerpts) ? r.excerpts.filter((e) => typeof e === 'string').join(' ') : '') }))
    .filter((r) => r.url && r.title)
    .slice(0, limit)
}

/** Keenable's JSON: `{results:[{title,url,snippet|description}]}`. */
export function parseKeenableJson(body: unknown, limit = MAX_LIMIT): SearchResult[] {
  const rows = (body as { results?: Array<{ title?: unknown; url?: unknown; snippet?: unknown; description?: unknown }> } | null)?.results ?? []
  return rows
    .map((r) => ({ title: pickText(r.title), url: webUrl(typeof r.url === 'string' ? r.url : '') ?? '', snippet: pickText(r.snippet || r.description) }))
    .filter((r) => r.url && r.title)
    .slice(0, limit)
}

/** A free endpoint that refuses this client (access gate, rate limit) is a pause, like a human check; its own 5xx is a retry. */
function refuseOrFail(name: string, res: { ok: boolean; status: number }): void {
  if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) throw new ProviderBlocked(`${name} refused the free request`, res.status)
  if (!res.ok) throw new ProviderHttpError(`${name} answered HTTP ${res.status}`, res.status)
}

async function mcpSearch(name: string, url: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
  const res = await http(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': APP_ID }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) }, signal)
  const text = await readHtml(res)
  refuseOrFail(name, res)
  return parseMcpBody(text)
}

async function searchExaFree(query: string, limit: number, signal: AbortSignal): Promise<SearchResult[]> {
  return parseExaMcpText(await mcpSearch('Exa', 'https://mcp.exa.ai/mcp', 'web_search_exa', { query, numResults: limit }, signal), limit)
}

async function searchParallelFree(query: string, limit: number, signal: AbortSignal): Promise<SearchResult[]> {
  return parseParallelMcpText(await mcpSearch('Parallel', 'https://search.parallel.ai/mcp', 'web_search', { objective: query, search_queries: [query], session_id: SESSION_ID }, signal), limit)
}

async function searchKeenableFree(query: string, limit: number, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await http('https://api.keenable.ai/v1/search/public', { method: 'POST', headers: { 'content-type': 'application/json', 'x-keenable-title': APP_ID }, body: JSON.stringify({ query, max_results: limit }) }, signal)
  refuseOrFail('Keenable', res)
  return parseKeenableJson(await res.json(), limit)
}

type Provider = { name: string; run: (q: string, n: number, s: AbortSignal) => Promise<SearchResult[]> }

/**
 * THE table of the keyless providers, in the order they are tried (the person's own choice of Bing in settings moves Bing first). `host` is what
 * the tool contacts for that provider: the one place the product states it (the shown list of contacted hosts is derived from here).
 * No key, no account, no cookie (http() sends credentials 'omit'); a human check or refusal pauses a provider for the run (cooling, below).
 */
export const KEYLESS_SEARCH_PROVIDERS: ReadonlyArray<Provider & { host: string }> = [
  { name: 'DuckDuckGo', host: 'html.duckduckgo.com', run: searchDuckDuckGo },
  { name: 'Bing', host: 'www.bing.com', run: searchBing },
  { name: 'Exa (free)', host: 'mcp.exa.ai', run: searchExaFree },
  { name: 'Parallel (free)', host: 'search.parallel.ai', run: searchParallelFree },
  { name: 'Keenable (free)', host: 'api.keenable.ai', run: searchKeenableFree },
]

/** Hosts the keyless search tier may contact (for any place that lists what the search tool reaches). */
export function searchContactedHosts(): string[] {
  return KEYLESS_SEARCH_PROVIDERS.map((p) => p.host)
}

let onlyProviders: readonly string[] | undefined

/** Tests: restrict the keyless table to these provider names (a test about one engine's behaviour). Undefined restores the whole table. */
export function setSearchKeylessProviders(names: readonly string[] | undefined): void {
  onlyProviders = names
}

function providerChain(cfg: SearchConfig | undefined): Provider[] {
  const chain: Provider[] = []
  const key = cfg?.apiKey?.trim()
  if (key && cfg?.provider === 'brave') chain.push({ name: 'Brave Search', run: (q, n, s) => searchBrave(q, n, key, s) })
  if (key && cfg?.provider === 'tavily') chain.push({ name: 'Tavily', run: (q, n, s) => searchTavily(q, n, key, s) })
  if (key && cfg?.provider === 'exa') chain.push({ name: 'Exa', run: (q, n, s) => searchExa(q, n, key, s) })
  const table = onlyProviders ? KEYLESS_SEARCH_PROVIDERS.filter((p) => onlyProviders?.includes(p.name)) : KEYLESS_SEARCH_PROVIDERS
  const keyless = cfg?.provider === 'bing' ? [...table].sort((a, b) => Number(b.name === 'Bing') - Number(a.name === 'Bing')) : table
  for (const p of keyless) chain.push({ name: p.name, run: p.run })
  return chain
}

/** What this run of the process knows about each provider (the health record): answers, failures, the last reason, a pause still running. */
export interface ProviderHealth {
  provider: string
  answered: number
  failed: number
  lastReason?: FailReason
  pausedUntil?: number
}
const health = new Map<string, { answered: number; failed: number; lastReason?: FailReason }>()

export function searchProviderHealth(): ProviderHealth[] {
  return KEYLESS_SEARCH_PROVIDERS.map((p) => {
    const h = health.get(p.name) ?? { answered: 0, failed: 0 }
    const pause = cooling.get(p.name)
    return { provider: p.name, answered: h.answered, failed: h.failed, ...(h.lastReason ? { lastReason: h.lastReason } : {}), ...(pause && pause.until > clock.now() ? { pausedUntil: pause.until } : {}) }
  })
}

function noteHealth(provider: string, reason: FailReason | 'ok'): void {
  const h = health.get(provider) ?? { answered: 0, failed: 0 }
  if (reason === 'ok') h.answered++
  else {
    h.failed++
    h.lastReason = reason
  }
  health.set(provider, h)
}

/**
 * Settings > Web search "Test": one real query through the CHOSEN provider. A keyed provider is tried alone, so a wrong key is reported
 * instead of silently falling back to the keyless chain. The message never contains the key.
 */
export async function testSearchProvider(
  cfg: SearchConfig | undefined,
  signal: AbortSignal,
): Promise<{ ok: true; provider: string; count: number } | { ok: false; message: string }> {
  const chain = providerChain(cfg)
  const keyed = Boolean(cfg?.apiKey?.trim()) && (cfg?.provider === 'brave' || cfg?.provider === 'tavily' || cfg?.provider === 'exa')
  const failures: string[] = []
  for (const provider of keyed ? chain.slice(0, 1) : chain) {
    try {
      const results = await provider.run('acira browser', 1, signal)
      if (results.length > 0) return { ok: true, provider: provider.name, count: results.length }
      failures.push(`${provider.name}: no results`)
    } catch (error) {
      const raw = error instanceof ProviderBlocked ? 'asked for a human check' : error instanceof Error ? error.message : 'failed'
      failures.push(`${provider.name}: ${/HTTP 40[13]/.test(raw) ? `${raw} (the key was rejected)` : raw}`.slice(0, 160))
    }
  }
  const key = cfg?.apiKey?.trim()
  const message = failures.join('; ') || 'no provider'
  return { ok: false, message: key ? message.split(key).join('[key]') : message }
}

// ---------------------------------------------------------------------------------------------
// Dependable delivery (CARD17)
//
// Measured 25 Nov 2026 with this file's own fetch path: three searches started at once ALL got DuckDuckGo's "anomaly" answer (HTTP 202) and were then
// refused for minutes (even single calls 4 s later), and Bing answered HTTP 200 with a "One last step / solve the challenge" page that the parser read as
// "no results". The same three searches one after the other 1.5 s apart all worked. So: ONE queue per provider with spacing between starts, shared by
// every worker and run of this process (the IP address is what the engines count); one cache per run keyed by the normalized query (helpers often ask the
// same thing; a question in flight is shared, not repeated); a provider that asked for a human check is left alone for a growing time and the next one
// answers; one bounded retry for a transient failure only (network error, HTTP 5xx). A human check is never solved or passed: it only pauses the provider.
// ---------------------------------------------------------------------------------------------

export interface SearchTiming {
  /** Least time between the starts of two requests to the same provider. */
  minGapMs: number
  /** How long a provider is left alone after a human check: the 1st, 2nd and later time (a success resets the count). */
  cooldownMs: readonly number[]
  /** The wait before the single retry of a transient failure (network error, HTTP 5xx) of the same provider. 0 = retry at once. */
  retryBackoffMs: number
  /** After this much time in one tool call no further retry is started. */
  budgetMs: number
}

const DEFAULT_TIMING: SearchTiming = { minGapMs: 2500, cooldownMs: [45_000, 120_000, 300_000], retryBackoffMs: 1500, budgetMs: 40_000 }
const MAX_CACHED_RUNS = 16
const MAX_CACHED_QUERIES = 64

interface SearchClock {
  now(): number
  /** Resolves after `ms`, or at once when the signal aborts (the caller checks the signal). */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

const realClock: SearchClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (ms <= 0 || signal?.aborted) return resolve()
      const done = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal?.addEventListener('abort', done, { once: true })
    }),
}

let clock: SearchClock = realClock
let timing: SearchTiming = DEFAULT_TIMING

type FailReason = 'human_check' | 'http_error' | 'network' | 'timeout' | 'no_results' | 'cooling' | 'other'
interface Failure {
  provider: string
  reason: FailReason
  status?: number
}
interface Found {
  provider: string
  results: SearchResult[]
  /** Providers that failed before this one answered (status + reason only). */
  failures: Failure[]
}
type Lookup = { ok: true; found: Found } | { ok: false; failures: Failure[]; cancelled?: boolean }

const lastStart = new Map<string, number>()
const tails = new Map<string, Promise<void>>()
const cooling = new Map<string, { until: number; level: number }>()
const caches = new Map<string, Map<string, Promise<Lookup>>>()

/** Tests: forget spacing, pauses and caches (the network was replaced). */
export function resetSearchState(): void {
  lastStart.clear()
  tails.clear()
  cooling.clear()
  caches.clear()
  health.clear()
}

/** Tests: the timing knobs (a partial update; undefined restores the defaults). */
export function setSearchTiming(next: Partial<SearchTiming> | undefined): void {
  timing = next ? { ...DEFAULT_TIMING, ...next } : DEFAULT_TIMING
}

/** Tests: a fake clock so spacing and pauses are checked without waiting. Undefined restores the real one. */
export function setSearchClock(next: SearchClock | undefined): void {
  clock = next ?? realClock
}

/** The query as the cache sees it: case, spacing and trailing punctuation do not make a different question. */
export function normalizeQuery(query: string): string {
  return query.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[\s?.!]+$/, '').trim()
}

/** Wait for this provider's turn: one request start per `minGapMs`, in the order the calls came (all workers and runs share the line). */
async function pace(provider: string, signal: AbortSignal): Promise<void> {
  const before = tails.get(provider) ?? Promise.resolve()
  let release!: () => void
  const mine = new Promise<void>((resolve) => {
    release = resolve
  })
  tails.set(provider, mine)
  try {
    await before
    if (signal.aborted) return
    const wait = (lastStart.get(provider) ?? Number.NEGATIVE_INFINITY) + timing.minGapMs - clock.now()
    if (wait > 0) await clock.sleep(wait, signal)
    if (!signal.aborted) lastStart.set(provider, clock.now())
  } finally {
    release()
  }
}

function pauseProvider(provider: string): void {
  const level = (cooling.get(provider)?.level ?? 0) + 1
  const span = timing.cooldownMs[Math.min(level, timing.cooldownMs.length) - 1] ?? 60_000
  cooling.set(provider, { until: clock.now() + span, level })
}

function classifyError(provider: string, error: unknown): Failure {
  if (error instanceof ProviderBlocked) return { provider, reason: 'human_check', ...(error.status ? { status: error.status } : {}) }
  if (error instanceof ProviderHttpError) return { provider, reason: 'http_error', status: error.status }
  const name = error instanceof Error ? error.name : ''
  const text = error instanceof Error ? `${error.message} ${(error as { cause?: { code?: string } }).cause?.code ?? ''}` : ''
  if (name === 'TimeoutError' || name === 'AbortError') return { provider, reason: 'timeout' }
  if (name === 'TypeError' || /ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket|network|fetch failed/i.test(text)) return { provider, reason: 'network' }
  return { provider, reason: 'other' }
}

/** One short phrase per failure: provider, status and reason only (never a page body or the engine's own wording). */
export function describeFailure(f: Failure): string {
  const status = f.status ? `HTTP ${f.status}` : ''
  switch (f.reason) {
    case 'human_check':
      return `${f.provider}: asked for a human check${status ? ` (${status})` : ''}`
    case 'cooling':
      return `${f.provider}: paused after an earlier human check`
    case 'no_results':
      return `${f.provider}: no results`
    case 'http_error':
      return `${f.provider}: ${status || 'HTTP error'}`
    case 'timeout':
      return `${f.provider}: no answer in time`
    case 'network':
      return `${f.provider}: network error`
    default:
      return `${f.provider}: failed`
  }
}

/** The line kept in the step record and the run log: `provider status reason`, for example "DuckDuckGo 202 human_check; Bing 200 human_check". */
export function diagnosticOf(failures: Failure[]): string {
  return failures.map((f) => `${f.provider}${f.status ? ` ${f.status}` : ''} ${f.reason}`).join('; ').slice(0, 300)
}

/** What the model reads when no provider delivered: plain, and it forbids the memory-address fallback that costs the person questions. */
export function unavailableMessage(failures: Failure[]): string {
  const why = failures.map(describeFailure).join('; ') || 'no provider'
  return `Web search results are unavailable right now (${why}). Do NOT open web addresses from memory and do not guess them. Either try the search again later in this task, or open the home page of a site the person named, or finish and say plainly which facts you could not check. You may also open the home page of a general web search engine in a tab and search there, typing only the person's own words; the links you then read on its results page are read links.`
}

async function lookup(query: string, providers: Provider[], signal: AbortSignal): Promise<Lookup> {
  const failures: Failure[] = []
  const started = clock.now()
  for (const provider of providers) {
    if (signal.aborted) return { ok: false, failures, cancelled: true }
    const pause = cooling.get(provider.name)
    if (pause && pause.until > clock.now()) {
      failures.push({ provider: provider.name, reason: 'cooling' })
      continue
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      await pace(provider.name, signal)
      if (signal.aborted) return { ok: false, failures, cancelled: true }
      try {
        const results = await provider.run(query, MAX_LIMIT, signal)
        if (results.length === 0) {
          failures.push({ provider: provider.name, reason: 'no_results' })
          noteHealth(provider.name, 'no_results')
          break
        }
        cooling.delete(provider.name)
        noteHealth(provider.name, 'ok')
        return { ok: true, found: { provider: provider.name, results, failures } }
      } catch (error) {
        if (signal.aborted) return { ok: false, failures, cancelled: true }
        const failure = classifyError(provider.name, error)
        failures.push(failure)
        noteHealth(provider.name, failure.reason)
        if (failure.reason === 'human_check') {
          pauseProvider(provider.name)
          break
        }
        const transient = failure.reason === 'network' || (failure.reason === 'http_error' && (failure.status ?? 0) >= 500)
        if (!transient || attempt === 1 || clock.now() - started > timing.budgetMs) break
        await clock.sleep(timing.retryBackoffMs, signal)
      }
    }
  }
  return { ok: false, failures }
}

/** The run's own cache: a Map of normalized query -> the lookup (a promise, so a question already in flight is shared). Old runs fall out. */
function cacheOf(runId: string): Map<string, Promise<Lookup>> {
  let cache = caches.get(runId)
  if (!cache) {
    cache = new Map()
    caches.set(runId, cache)
    while (caches.size > MAX_CACHED_RUNS) caches.delete(caches.keys().next().value as string)
  }
  return cache
}

async function lookupShared(runId: string, query: string, providers: Provider[], signal: AbortSignal): Promise<{ lookup: Lookup; cached: boolean }> {
  const cache = cacheOf(runId)
  const key = normalizeQuery(query)
  for (let turn = 0; turn < 2; turn++) {
    const existing = cache.get(key)
    if (existing) {
      const lookup = await existing
      // Another worker's Stop must not become this worker's answer: look again with this worker's own signal.
      if (lookup.ok || !lookup.cancelled || signal.aborted) return { lookup, cached: lookup.ok }
      continue
    }
    const fresh = lookup(query, providers, signal)
    cache.set(key, fresh)
    if (cache.size > MAX_CACHED_QUERIES) cache.delete(cache.keys().next().value as string)
    void fresh.then((r) => {
      if (!r.ok && cache.get(key) === fresh) cache.delete(key) // only a delivered answer is kept
    })
    return { lookup: await fresh, cached: false }
  }
  return { lookup: await lookup(query, providers, signal), cached: false }
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const clamp = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Query text safe to send to a third-party search engine: one line, no secrets. Returns an error message instead when it is not. */
export function cleanQuery(raw: string): { query: string } | { error: string } {
  const query = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!query) return { error: 'search: the query is empty.' }
  if (findCardNumbers(query).length > 0 || containsKeyLike(query)) {
    return { error: 'search: the query looks like it contains a card number, key or token. Never put secrets into a web search.' }
  }
  return { query }
}

const schema = z
  .object({
    query: z.string().min(1).max(300).describe('What to search the web for. Keywords or a natural question; operators like site:example.com work.'),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`How many results (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`),
  })
  .strict()

export const searchTool: AciraTool<z.infer<typeof schema>> = {
  name: 'search',
  description:
    'Search the web (no tab needed, nothing on any page changes). Returns the top results as numbered title / URL / snippet, in ONE call. Use it instead of guessing URLs or loading a search engine page: search, pick the best URLs, then open them with navigate / tabs and read them. The snippets are only leads: confirm facts on the pages themselves and name the URLs you used. If it says results are unavailable, do not open addresses from memory: retry later, open the home page of a site the person named, or finish and say what you could not check.' +
    // GUARD FIX20 A5 (RULED 10 Dec 2026 by the team): one generic sentence, never page text
    " A query made only of the words of the person's request goes through without a check; text taken from pages you read may be held back when the task has read private information.",
  inputSchema: schema,
  effect: 'read',
  async facts(_ctx, args): Promise<ActionFacts> {
    const q = cleanQuery(args.query)
    return {
      tool: 'search',
      kind: 'meta',
      effect: 'read',
      origin: SEARCH_LABEL,
      // The query is data going to a third party: the dispatcher's taint check reads facts.text (page-derived text from another site/account is flagged).
      text: 'query' in q ? q.query : args.query.slice(0, 300),
      untrusted: true,
    }
  },
  async run(ctx, args) {
    const q = cleanQuery(args.query)
    if ('error' in q) return err('invalid_args', q.error)
    const limit = args.limit ?? DEFAULT_LIMIT
    if (ctx.signal.aborted) return err('cancelled', 'Stopped before the search finished.')
    const { lookup: found, cached } = await lookupShared(ctx.runId ?? '', q.query, providerChain(configured?.()), ctx.signal)
    if (!found.ok) {
      if (ctx.signal.aborted || found.cancelled) return err('cancelled', 'Stopped before the search finished.')
      // The step record and the run log keep status + provider + reason (diagnostic); the model reads the plain sentence.
      return { ...err('navigation_failed', unavailableMessage(found.failures), 'not_sent', true), diagnostic: diagnosticOf(found.failures) }
    }
    const { provider, results: all, failures } = found.found
    const results = all.slice(0, limit)
    const lines = results.map((r, i) => `${i + 1}. ${clamp(r.title, 160)}\n   ${r.url}${r.snippet ? `\n   ${clamp(r.snippet, 320)}` : ''}`)
    const diagnostic = failures.length > 0 || cached ? `${failures.length > 0 ? `${diagnosticOf(failures)}; ` : ''}answered by ${provider}${cached ? ' (kept for this run)' : ''}` : undefined
    return ok(
      {
        // R101 REGFIX-A (R3): the heading does NOT repeat the query. The result text is recorded as text READ on `acira:search` (the content ledger); an echo of the model's own query in it (a `site:` host it
        // composed) made the address of that very host, opened next, "text read elsewhere" (real run office-company-registry: two "checkers disagree" questions). The query is the agent's own text, not a read.
        text: `Web search results (${provider}; snippets are leads, open the pages to confirm):\n\n${lines.join('\n')}`,
        count: results.length,
        provider,
        ...(diagnostic ? { diagnostic } : {}),
      },
      'done',
    )
  },
}
