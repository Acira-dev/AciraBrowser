// SPDX-License-Identifier: AGPL-3.0-only
// EXEC1 + LONG6: `extract` and `collect_pages`, the two tools that keep page text out of the main conversation on long list tasks ("walk 50 catalogue pages").
//
// Ported ideas (re-implemented, no code copied):
//  - Skyvern (https://github.com/Skyvern-AI/skyvern, AGPL-3.0, Copyright Skyvern AI, Inc.): `extract-information.j2` (extraction as its own model call with a schema; null for
//    what is not shown) and `task_v2.j2` "loop preference" (one loop over N items, never N navigate + extract pairs in the planner's context); the ForLoopBlock's partial output
//    kept per iteration and its "continue on failure / stop after a failure" choice per block.
//  - browser-use (https://github.com/browser-use/browser-use, MIT, Copyright 2024 Gregor Zunic): the agent loop over pages with a checkpoint after each page, so a stop
//    or a budget keeps what was done, and the model pays one turn for the whole walk instead of one or two per page.
//  - Stagehand (https://github.com/browserbase/stagehand, MIT, Copyright 2024 Browserbase, Inc.): `extract(instruction, schema)` returns data, not the page; "a list or all
//    means EVERY item".
//
// WHAT THE ENGINE DOES, AND WHAT IT NEVER DOES
//  - It reads a page ONLY by dispatching the ordinary `read` tool through the dispatcher (host.dispatch): the same facts, policy gate, content gate (a site that stays on this computer
//    is withheld from a model that may not have it), scan, taint record, scrub, untrusted envelope and tool-call count as a read the model makes. There is no second, less protected read path.
//  - It opens the next page ONLY by dispatching the ordinary `navigate` / `act` tools: each step is one gate decision with its own step and audit row. A step the gate refuses, asks about
//    and the person declines, or the budget refuses, ENDS the loop and the model is told why. The engine never skips the dispatcher and has no run-JS, no fetch outside the tab.
//  - The extraction request has no tools (generateStructured), sees only the instruction, the field list and the page text, and its rows go to the run tally with the writer's content labels
//    (the same label the `tally` tool uses), so the values stay "from that site" for every later write decision.
//  - Every page of one collect_pages call is on the registrable domain of the page it started on; the first page that is not ends the loop.
//  - Hard caps: pages per call, active time, extraction requests per call and per run; Stop, the kill switch and the run budget are checked before every page.
//  - The result begins with COMPLETE or PARTIAL; a PARTIAL walk names the pages done, the pages missing and why, and the missing pages stay "expected" in the run tally, so the
//    answer check treats an answer built on them as partial.

import { z } from 'zod'
import type { AciraTool, ActionFacts, ExtractPartCall, ToolContext, ToolResult } from '../contracts'
import type { StructuredResult } from '../agent/structured'
import { DEFAULT_FIELDS, FACT_FIELDS, type ExtractionOut, type Fields, endRowsForModel, extractRows, joinReadPieces, rowsForModel, rowsToTally } from '../agent/page-extract'
import { compressPages } from '../agent/tally'
import { ensureEnvelope } from '../agent/prefetch'
import { registrableDomain } from '../policy/urls'
import { READ_NO_MATCH_TEXT, pickDefaultTab } from '../tools/common'
import { landingMoved } from '../tools/landing'
import type { DispatchCall } from './dispatcher'
import type { Run } from './run'
import { sanitizeValue, sha256Hex } from './util'

export const COLLECT_MAX_PAGES = 100
export const COLLECT_MAX_MS = 10 * 60_000
export const EXTRACT_MAX_PER_RUN = 600
/** DEMO-C3: the addresses one `extract` call may take (one site, one question, one answer per address) ... */
export const EXTRACT_MAX_URLS = 12
/**
 * PAGES1: a comparison ("cheapest", "best rated") needs the few best candidates proven on their own pages, not every page of the list (a real price comparison opened 11 product pages of one shop in 19 s, three at once:
 * slow for the person, a jam for the check line and an unreasonable load on one site). The helper takes name, price, rating and link from the results page it already has, sorts there and gives `urls` best first; the
 * engine opens only the first EXTRACT_CONFIRM_MAX of them for one comparison (several calls in a row on the same results page count together) and names every address it did not open. A call that says all=true (the
 * person asked for many or every page, or the fact stands only on each item's own page) opens every address, one after the other. Nothing is hidden from the site: fewer pages, the same pages a person would open.
 */
export const EXTRACT_CONFIRM_MAX = 3
/** EXTRACT2: the characters of "rows at the ends of a number column" added to the answer of a cut list. */
const EXTRACT_END_CHARS = 1500
/** SPEED1: the tab is on another page than the one the last step on it ended on (two page addresses, as `extract` names a page). Nothing was read, asked or saved. */
export const TAB_MOVED_TEXT = (now: string, ended: string): string =>
  `The tab is on "${sanitizeValue(now, 80)}" now, not on "${sanitizeValue(ended, 80)}" where your last step ended: the page changed after that step (a redirect, a late script or a history move). Nothing was extracted or saved. If the page the tab shows is the one you want, call extract again; otherwise go to the page you meant.`
/** EXTRACT5: said once with the rows of one page (two or more): an answer about an extreme (cheapest, newest) from these rows alone is only about this page unless the list ends here and is sorted. About 22 tokens, no word list. */
export const PAGE_ROWS_NOTE = 'These are the rows of this page only: the list may go on, and need not be sorted by this column.'
const TEXT_ROWS_HINT = 'These rows are text facts (item, answer): the tally cannot sort or sum them. To compare, rank or total a list (cheapest, best rated), call extract ONCE with schema (typed columns, e.g. title (string), price (number), url (string); leave url out when you do not need to open the items: it is the longest cell to write); never ask for the same page again in another shape.'
/** ... and the most characters of rows the model is shown from one page, and from a whole list call (an address gets its share). */
export const EXTRACT_REPLY_CHARS = 3000
export const EXTRACT_LIST_REPLY_CHARS = 6000
/** BU6: a page is read in up to this many `read` calls (20 000 characters each, joined without a gap); the extraction splits the whole text into parts by structure. */
const READ_MAX_CHUNKS = 8
/** Waits between steps of a walk (ms). A mutable object so tests can set them to 0. minGapMs: at most one page load about every second (a real site is not hammered by a loop faster than the extraction). */
export const WALK_TIMING = { settleMs: 120, urlWaitMs: 700, retrySettleMs: 1200, minGapMs: 900, lanes: Math.min(3, Math.max(1, Math.floor(Number(typeof process !== 'undefined' ? process.env?.ACIRA_EXTRACT_LANES : undefined) || 1))), requests: Math.min(8, Math.max(1, Math.floor(Number(typeof process !== 'undefined' ? process.env?.ACIRA_EXTRACT_REQUESTS : undefined) || 3))), parallel: Math.min(8, Math.max(1, Math.floor(Number(typeof process !== 'undefined' ? process.env?.ACIRA_EXTRACT_PARALLEL : undefined) || 4))) }
// LONG7: why `parallel`. The recording of a real 50-page walk (own22l, 1077 s) spent 50 x 19.5 s = 975 s (90 %) waiting for 50 SEQUENTIAL extraction replies (about 840 output tokens
// each, streamed at about 45 tokens a second); the page loads were 0.6 s each and the main model's own turns about 70 s. Output-bound work is not made faster by putting several pages
// into one request (the same tokens are still written one after the other), but it is made faster by several requests at once. So: pages are still OPENED AND READ one at a time through
// the dispatcher (polite, gated, minGapMs), and up to `parallel` extraction requests (tool-less, enveloped text only) are in flight; their answers are committed to the tally IN PAGE ORDER.
// Reference: Skyvern FileParserBlock PDF OCR (block.py: asyncio.Semaphore(PDF_OCR_PAGE_CONCURRENCY) + asyncio.gather over the pages, a failed page retried, partial failures kept).
/** The names a "next page" control usually has, tried in this order when the model did not name one. */
export const DEFAULT_NEXT_NAMES = ['next', 'next page', '›', '»', '>', 'older'] as const

export interface ExtractToolHost {
  findRun(runId: string): Run | undefined
  /** The ONE dispatcher entry: the same gate as a call the model makes. */
  dispatch(run: Run, call: DispatchCall): Promise<ToolResult>
  /** One tool-less structured request for this worker (low thinking level, the helper model when the person set one); its tokens and dollars are charged to the run. */
  structured(run: Run, workerId: string, req: { schema: z.ZodType<ExtractionOut>; system: string; prompt: string; signal: AbortSignal }): Promise<StructuredResult<ExtractionOut>>
  /** SPEED3: the record of one page extraction (one entry per request: numbers and closed words only, never page text); the run keeps it. Recording never changes an answer. */
  recordParts?(run: Run, workerId: string, rec: { parts: ExtractPartCall[]; chars: number }): void
  contentLabels?(run: Run, workerId: string): string[]
  mayShowToLead?(run: Run, sites: readonly string[]): boolean
  now?(): number
  delay?(ms: number, signal: AbortSignal): Promise<void>
}

const ok = <T>(data: T): ToolResult<T> => ({ ok: true, delivery: 'done', data })
const err = (code: Extract<ToolResult, { ok: false }>['code'], message: string): ToolResult => ({ ok: false, delivery: 'not_sent', code, message, retryable: false })
const metaFacts = (tool: string): ActionFacts => ({ tool, kind: 'meta', effect: 'read' })

// a list of columns, not a record: a schema with free property names is not portable to every provider (test/tools/schema-portability.test.ts)
const fieldsSchema = z
  .array(z.object({ name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), type: z.enum(['string', 'number', 'boolean']) }).strict())
  .min(1)
  .max(12)
const toFields = (list: ReadonlyArray<{ name: string; type: 'string' | 'number' | 'boolean' }> | undefined): Fields => (list ? Object.fromEntries(list.map((f) => [f.name, f.type])) : DEFAULT_FIELDS)

const FIELDS_HELP = 'The columns of one row, e.g. [{"name":"title","type":"string"},{"name":"price","type":"number"}] (type: string, number or boolean). Leave out for one number per row (value) with an optional title (label).'
const UNIQUE_HELP = 'The column(s) that identify one item (e.g. ["title"]): a row repeating the value of an earlier row of the same page is dropped (a long page is read in parts and a row can show up twice at the seam).'
const uniqueBySchema = z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)).min(1).max(4)
const KEY_HELP = 'The tally key the numbers are saved under (one short name for every page, e.g. one_star, price). With several number fields the key becomes key.field.'

const extractSchema = z
  .object({
    instruction: z.string().min(3).max(1200).describe('What to extract from the page, in words (e.g. "the price and rating of every book on this page").'),
    schema: fieldsSchema.optional().describe('The columns of one row, e.g. [{"name":"title","type":"string"},{"name":"price","type":"number"}] (string, number, boolean). Leave out ONLY for one text fact (item, answer). A list you will compare, rank or total (cheapest, best rated) needs typed columns in this first call: text rows cannot be sorted. Leave a url column out when you do not need to open the items (it is the longest cell to write). Name only the columns the answer needs: every column is written for EVERY row, so one the page may not show (a rank, a yes/no mark nobody asked about) only makes the step slower. For the cheapest / best / first of something, add a short "kind" column and have the rows of other kinds or conditions returned, not skipped; then name in half a sentence what you left out (with its price) and the condition (new, refurbished, used) of your pick.'),
    key: z.string().min(1).max(60).optional().describe(`${KEY_HELP} Default "extracted".`),
    unique_by: uniqueBySchema.optional().describe(UNIQUE_HELP),
    page: z.coerce.string().min(1).max(80).optional().describe('The page number or name these rows belong to (e.g. 17). Default: the address of the tab.'),
    selector: z.string().max(500).optional().describe('Only read this part of the page (a CSS selector; every match is read). Leave it out unless you SAW this selector in a read of this page: a guessed one usually matches nothing, and then the whole page is read.'),
    urls: z
      .array(z.string().min(8).max(2048))
      .min(1)
      .max(EXTRACT_MAX_URLS)
      .optional()
      .describe(`Known pages of ONE site (max ${EXTRACT_MAX_URLS}): each is opened like a navigate and answered on its own, one after the other. For a comparison (cheapest, best rated) list the best candidates FIRST: only the first ${EXTRACT_CONFIRM_MAX} are opened (the rest are named in the result as not opened) unless all is true.`),
    all: z.boolean().optional().describe('true ONLY when the person asked for many or every page ("open all 20 and list the weight"), or the fact you need stands only on each item\'s own page: then every address is opened, one after another (Stop works at any time). Leave it out for a comparison.'),
    listed: z
      .array(
        z
          .object({
            url: z.string().min(8).max(2048),
            name: z.string().max(200).optional(),
            price: z.coerce.string().max(40).optional(),
            rating: z.coerce.string().max(40).optional(),
          })
          .strict(),
      )
      .max(60)
      .optional()
      .describe('The rows you took from the RESULTS page (name, price, rating, link of each item). The result checks each opened page against its list price (the extraction needs a number column whose name contains "price"), flags a page price that differs, and marks the items that were not opened as "price from the results list". Rows without any price tell the engine the list has none: the candidates are then opened one after the other.'),
    tab: z.string().max(100).optional(),
  })
  .strict()

const collectSchema = z
  .object({
    instruction: z.string().min(3).max(1200).describe('What to extract from EACH page, in words (e.g. "one row per book: title, price in pounds, star rating 1 to 5").'),
    schema: fieldsSchema.optional().describe(FIELDS_HELP),
    pages: z.coerce
      .string()
      .min(1)
      .max(20)
      .optional()
      .describe('"all" (default): every page until the list ends, at most 100 per call. Or a count ("50") or the page numbers ("1-50", "5-12").'),
    next: z
      .object({
        kind: z.enum(['link', 'url_pattern']).describe('"link": click the control that goes to the next page. "url_pattern": open a web address built from a template.'),
        name: z.string().min(1).max(120).optional().describe('link: the text of the next control (e.g. "next"). Default: the usual names for it.'),
        role: z.enum(['link', 'button']).optional().describe('link: its role (default link).'),
        nth: z.number().int().min(1).max(50).optional().describe('link: which one when several match.'),
        template: z.string().min(8).max(500).optional().describe('url_pattern: the address with {n} where the page number goes, e.g. "https://shop.example/catalogue/page-{n}.html". Default: read from the address of the open page.'),
      })
      .strict()
      .optional()
      .describe('How to reach the next page. Leave it out: the engine uses the page number in the address (page-3.html, ?page=3) or the "next" control of the page.'),
    key: z.string().min(1).max(60).optional().describe(`${KEY_HELP} Default "collected".`),
    unique_by: uniqueBySchema.optional().describe(UNIQUE_HELP),
    start: z.string().max(2048).optional().describe('link: an address on the same site to open first (default: the page already open in the tab).'),
    selector: z.string().max(500).optional().describe('Only read this part of each page (a CSS selector). Leave it out unless you SAW this selector in a read of this page: a guessed one usually matches nothing, and then the whole page is read.'),
    tab: z.string().max(100).optional(),
  })
  .strict()

/** Per run: extraction requests made so far (the engine's own model usage, capped). */
const extractCalls = new WeakMap<Run, number>()
const bump = (run: Run, n: number): number => {
  const total = (extractCalls.get(run) ?? 0) + n
  extractCalls.set(run, total)
  return total
}

/**
 * SPEED1: the addresses a worker's `extract` walk already answered (same question, same tally key): asking again opens nothing. Per run; the rows are in the tally already. A different question about
 * the same address is a new page read.
 */
const walkedAddresses = new WeakMap<Run, Map<string, string>>()
const walkedKey = (workerId: string, instruction: string, href: string): string => `${workerId}\u0001${instruction.trim().replace(/\s+/g, ' ').toLowerCase()}\u0001${href}`

const ENVELOPE_LINE = /\[\/?UNTRUSTED[^\]]*\]/g
/** The text of a read result without the per-call envelope marker (so two reads of the same page compare equal). */
const innerText = (t: string): string => t.replace(ENVELOPE_LINE, '').trim()
const emptyPage = (t: string): boolean => {
  const inner = innerText(t)
  return inner.length < 15 || inner === '(empty)'
}

/**
 * EXTRACT4: `selected` = the text is what the selector matched (some text, even a few characters: a price is short); `selectorNote` = the selector gave nothing, so the whole page was read in its place
 * (the sentence the model is told, once per result).
 */
type PageRead = { ok: true; text: string; sig: string; truncated: boolean; selected?: true; selectorNote?: string } | { ok: false; reason: string; withheld?: boolean; code?: Extract<ToolResult, { ok: false }>['code'] }

/** One page, read as the model would read it (dispatcher, same gate), up to READ_MAX_CHUNKS pages of the tool's own paging; `truncated` when the page had more than that. */
async function readPageOnce(host: ExtractToolHost, run: Run, ctx: ToolContext, tab: string, selector: string | undefined): Promise<PageRead & { noMatch?: boolean }> {
  const pieces: string[] = []
  let offset = 0
  let truncated = false
  let noMatch = false
  for (let i = 0; i < READ_MAX_CHUNKS; i++) {
    const r = await host.dispatch(run, { tool: 'read', args: { tab, format: 'markdown', ...(selector ? { selector } : {}), ...(offset ? { offset } : {}) }, workerId: ctx.workerId, signal: ctx.signal, internal: true })
    if (!r.ok) return { ok: false, reason: r.message, code: r.code }
    const d = (r.data ?? {}) as { text?: unknown; withheld?: unknown; nextOffset?: unknown; noMatch?: unknown }
    if (d.withheld === true) return { ok: false, reason: typeof d.text === 'string' ? d.text : 'The content of this page is not shown to the engine either.', withheld: true }
    if (d.noMatch === true) noMatch = true
    pieces.push(typeof d.text === 'string' ? d.text : '')
    if (typeof d.nextOffset !== 'number' || d.nextOffset <= offset) break
    offset = d.nextOffset
    if (i === READ_MAX_CHUNKS - 1) truncated = true
  }
  // BU6: the pieces are slices at character offsets: they are joined WITHOUT a gap (a row cut at a seam is whole again), their paging notes and inner envelopes are dropped
  const text = joinReadPieces(pieces)
  return { ok: true, text, sig: sha256Hex(innerText(text)), truncated, ...(noMatch ? { noMatch } : {}) }
}

/** EXTRACT4: the "[N elements match the selector]" count line the read puts before several matches: it is not page text. */
const MATCH_COUNT_LINE = /\[\d+ elements match the selector[^\]]*\]/g
/** EXTRACT4: does what the selector matched hold any text at all (a few characters count: a price is short; the count line, the "(empty)" mark and the read's own no-match note do not). */
const selectionHoldsText = (r: { text: string; noMatch?: boolean }): boolean => {
  if (r.noMatch) return false
  const inner = innerText(r.text)
  return !inner.startsWith(READ_NO_MATCH_TEXT) && /\S/.test(inner.replace(MATCH_COUNT_LINE, '').replace(/^\(empty\)$/, ''))
}

/** EXTRACT4: the one sentence the model is told when its selector gave nothing and the whole page was read instead. */
export const SELECTOR_MISS_NOTE = 'The selector matched nothing on this page (or what it matched holds no text), so the whole page was read instead.'
export const SELECTOR_INVALID_NOTE = 'The selector is not a valid CSS selector, so the whole page was read instead.'

/**
 * One page, read as the model would read it. With a `selector`: only that part; when the selector matches nothing, matches no text, or is not valid CSS, the WHOLE page is read in the same call
 * (the same read, gate and limits; the selector is a convenience the model guessed, never a reason to hand back "empty" for a page that is full) and `selectorNote` says so.
 */
async function readPage(host: ExtractToolHost, run: Run, ctx: ToolContext, tab: string, selector: string | undefined): Promise<PageRead> {
  const first = await readPageOnce(host, run, ctx, tab, selector)
  if (!selector) return first
  let note: string
  if (first.ok) {
    if (selectionHoldsText(first)) return { ...first, selected: true }
    note = SELECTOR_MISS_NOTE
  } else if (first.code === 'invalid_args' && !first.withheld) note = SELECTOR_INVALID_NOTE
  else return first
  if (ctx.signal.aborted) return { ok: false, reason: 'Stopped.', code: 'cancelled' }
  const whole = await readPageOnce(host, run, ctx, tab, undefined)
  if (!whole.ok) return whole // the page itself cannot be read (not the selector's doing): its own reason
  return emptyPage(whole.text) ? whole : { ...whole, selectorNote: note }
}

/** EXTRACT4: a page whose text is empty. What a selector matched is never "empty" while it holds some text. */
const pageIsEmpty = (pr: { text: string; selected?: true }): boolean => !pr.selected && emptyPage(pr.text)

async function resolveTab(ctx: ToolContext, tab: string | undefined): Promise<{ tab: string } | { error: string }> {
  if (tab) return ctx.canUseTab(tab) ? { tab } : { error: 'That tab is not part of this task.' }
  const picked = pickDefaultTab(ctx, (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId)))
  return 'error' in picked ? { error: picked.error } : { tab: picked.tabId }
}

const hostOf = (url: string | undefined): string | undefined => {
  try {
    return url ? new URL(url).hostname : undefined
  } catch {
    return undefined
  }
}
const domainOf = (url: string | undefined): string | undefined => {
  const h = hostOf(url)
  return h ? registrableDomain(h) : undefined
}

/** "50" -> 1..50; "5-12" -> 5..12; "50 pages" too. */
export function parsePageRange(text: string): { first: number; last: number } | undefined {
  const t = String(text).replace(/\s*pages?\b/i, '').trim()
  const one = /^(\d{1,4})$/.exec(t)
  if (one) return { first: 1, last: Math.min(COLLECT_MAX_PAGES, Math.max(1, Number(one[1]))) }
  const m = /^(\d{1,5})\s*(?:-|–|—|to)\s*(\d{1,5})$/i.exec(t)
  if (!m) return undefined
  const a = Number(m[1])
  const b = Number(m[2])
  const first = Math.min(a, b)
  const last = Math.max(a, b)
  return last - first + 1 > COLLECT_MAX_PAGES ? undefined : { first, last }
}

const N_MARK = '__ACIRA_N__'
/**
 * LONG6: the address of a list page with the page number read out of it: ".../page-3.html", "/page/3/", "?page=3" -> a template with {n} and the number it had. Undefined when the address has
 * no page number (the first page of many lists is "index.html": then the page's own "next" control is the way).
 */
export function inferPattern(url: string | undefined): { template: string; n: number } | undefined {
  if (!url) return undefined
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
  for (const k of ['page', 'p', 'pg', 'paged', 'pagenum', 'page_number', 'pageNumber']) {
    const v = u.searchParams.get(k)
    if (v && /^\d{1,4}$/.test(v)) {
      const t = new URL(u.href)
      t.hash = ''
      t.searchParams.set(k, N_MARK)
      return { template: t.href.split(N_MARK).join('{n}'), n: Number(v) }
    }
  }
  const m = /(\b(?:page|paged|pg|p)[-_/]?)(\d{1,4})(?=[./?#]|$)/i.exec(u.pathname)
  if (m && m.index !== undefined) {
    const path = `${u.pathname.slice(0, m.index)}${m[1]}${N_MARK}${u.pathname.slice(m.index + m[0].length)}`
    return { template: `${u.origin}${path}${u.search}`.split(N_MARK).join('{n}'), n: Number(m[2]) }
  }
  return undefined
}

const urlOf = (url: string | undefined): string => (url ?? '').replace(/^https?:\/\//, '').slice(0, 80)
/** SPEED2: a page address as the "tab has moved" line names it: origin + path only. Never the query, the #fragment or the credentials (an address can carry a token); an address that is not one is cut at its first ? or #. */
const placeOf = (url: string | undefined): string => {
  try {
    const u = new URL(url ?? '')
    if (u.protocol === 'http:' || u.protocol === 'https:') return `${u.origin}${u.pathname}`
  } catch {
    /* not an address: cut below */
  }
  return (url ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i, '').split(/[?#]/)[0] ?? ''
}

// ---- PAGES1: how many candidate pages one comparison has opened, which page showed what, and one page load at a time per site ------------------------------------------------------------
/** A price as a list or a page wrote it ("$1,299.00", "12,50 EUR", 12.5) as a number; undefined when there is no number in it. */
export function parseMoney(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  if (typeof raw !== 'string') return undefined
  const m = /\d[\d.,\s]*\d|\d/.exec(raw)
  if (!m) return undefined
  let s = m[0].replace(/\s/g, '')
  const dot = s.lastIndexOf('.')
  const comma = s.lastIndexOf(',')
  if (dot >= 0 && comma >= 0) s = dot > comma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.')
  else if (comma >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.')
  else if (dot >= 0 && s.split('.').length > 2) s = s.replace(/\./g, '')
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}
// ---- EXTRACT2: extraction requests in flight: at most `WALK_TIMING.requests` (3) per task and per account; a "slow down" answer lowers the task to one at a time; Stop leaves the queue at once ----
interface Gate {
  inflight: number
  waiters: Array<() => void>
  cap: () => number
}
const runGates = new WeakMap<Run, Gate>()
const accountGates = new Map<string, Gate>()
const throttledRuns = new WeakSet<Run>()
async function enterGate(g: Gate, signal: AbortSignal): Promise<(() => void) | undefined> {
  while (g.inflight >= g.cap()) {
    if (signal.aborted) return undefined
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        signal.removeEventListener('abort', wake)
        resolve()
      }
      g.waiters.push(wake)
      signal.addEventListener('abort', wake, { once: true })
    })
  }
  if (signal.aborted) return undefined
  g.inflight++
  return () => {
    g.inflight--
    for (const w of g.waiters.splice(0)) w()
  }
}
/** One extraction request, taken through both gates (the task's, then the account's: always in this order). Returns the request's own answer, or an "aborted" failure when Stop came while it waited. */
export async function callWithExtractSlots(run: Run, signal: AbortSignal, fn: () => Promise<unknown>): Promise<unknown> {
  const aborted = { ok: false, code: 'aborted', reason: 'aborted' }
  let rg = runGates.get(run)
  if (!rg) runGates.set(run, (rg = { inflight: 0, waiters: [], cap: () => (throttledRuns.has(run) ? 1 : Math.max(1, Math.floor(WALK_TIMING.requests))) }))
  const accountKey = run.providerId ?? ''
  let ag = accountGates.get(accountKey)
  if (!ag) accountGates.set(accountKey, (ag = { inflight: 0, waiters: [], cap: () => Math.max(1, Math.floor(WALK_TIMING.requests)) }))
  const leaveRun = await enterGate(rg, signal)
  if (!leaveRun) return aborted
  const leaveAccount = await enterGate(ag, signal)
  if (!leaveAccount) {
    leaveRun()
    return aborted
  }
  try {
    const r = (await fn()) as { ok?: boolean; code?: string; errorCode?: string } | undefined
    if (r && r.ok === false && r.code === 'model_error' && r.errorCode === 'rate_limited') throttledRuns.add(run) // the provider said "slow down": one request at a time from here on
    return r
  } finally {
    leaveAccount()
    leaveRun()
  }
}
const fmtMoney = (n: number): string => String(Number(n.toFixed(2)))
/** The prices a page's rows carry: every number in a column whose name contains "price" (the helper's schema names it so), each once. */
const priceColumnValues = (rows: ReadonlyArray<Record<string, unknown>>): number[] => {
  const out: number[] = []
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (!/price/i.test(k)) continue
      const p = parseMoney(v)
      if (p !== undefined && !out.some((x) => Math.abs(x - p) < 0.005)) out.push(p)
    }
  }
  return out
}
const hrefOf = (url: string | undefined): string | undefined => {
  if (!url) return undefined
  try {
    const u = new URL(url)
    u.hash = ''
    return u.href
  } catch {
    return undefined
  }
}
/**
 * One comparison = the calls on one site by one worker while the helper's tab is still where the first call found it (the results page) or where the walk left it (the last candidate): the helper has not gone anywhere
 * of its own, so the calls in a row on the same results page count together. A tab the helper moved on itself (another results page, another search) is a new comparison. `active`: calls still walking (never reset under them).
 */
const comparisons = new WeakMap<Run, Map<string, { used: number; startUrl: string | undefined; leftOn: string | undefined; active: number }>>()
/** One page load at a time per site and run (two calls of the same run on one site never load two pages at once); taken before the load, given back after the read. Abortable: Stop leaves the queue at once. */
const siteLoads = new WeakMap<Run, Map<string, { tail: Promise<void>; lastAt: number }>>()
async function takeSiteSlot(run: Run, site: string, signal: AbortSignal): Promise<{ release: () => void; lastAt: number; done: (at: number) => void } | undefined> {
  let sites = siteLoads.get(run)
  if (!sites) siteLoads.set(run, (sites = new Map()))
  let entry = sites.get(site)
  if (!entry) sites.set(site, (entry = { tail: Promise.resolve(), lastAt: 0 }))
  let release: () => void = () => undefined
  const mine = new Promise<void>((resolve) => (release = resolve))
  const prev = entry.tail
  entry.tail = prev.then(() => mine)
  if (signal.aborted) {
    release()
    return undefined
  }
  let onAbort: () => void = () => undefined
  const aborted = new Promise<'aborted'>((resolve) => {
    onAbort = () => resolve('aborted')
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const got = await Promise.race([prev.then(() => 'turn' as const), aborted])
  signal.removeEventListener('abort', onAbort)
  if (got === 'aborted') {
    release()
    return undefined
  }
  const e = entry
  return { release, lastAt: e.lastAt, done: (at) => void (e.lastAt = at) }
}

export function createExtractTools(host: ExtractToolHost): AciraTool[] {
  const now = () => host.now?.() ?? Date.now()
  const delay =
    host.delay ??
    ((ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms)
        signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
      }))

  type PageJob = { tab: string; instruction: string; fields: Fields; key: string; page: string; selector?: string | undefined; read?: PageRead; typicalRows?: number | undefined; uniqueBy?: readonly string[] | undefined }

  /** LONG7: reads one page (through the gate, unless `read` is given) and asks the extraction model; does NOT touch the tally. Never throws; `signal` ends the request. */
  async function askPage(run: Run, ctx: ToolContext, a: PageJob, signal: AbortSignal) {
    try {
      const page = a.read ?? (await readPage(host, run, ctx, a.tab, a.selector))
      if (!page.ok) return { ok: false as const, reason: page.reason, withheld: page.withheld === true, code: page.code, calls: 0 }
      if (pageIsEmpty(page)) return { ok: false as const, reason: 'the page is empty', empty: true, calls: 0 }
      const res = await extractRows({
        instruction: a.instruction,
        fields: a.fields,
        pageText: page.text,
        signal,
        page: a.page,
        typicalRows: a.typicalRows,
        uniqueBy: a.uniqueBy,
        cut: page.truncated,
        partsAtOnce: Math.max(1, Math.floor(WALK_TIMING.requests)), // EXTRACT2: the parts of a long page are asked at the same time (the gates below keep it at 3 per task and account)
        onRateLimited: () => void throttledRuns.add(run),
        call: (req) => callWithExtractSlots(run, signal, () => host.structured(run, ctx.workerId, { ...req, signal })) as ReturnType<typeof host.structured>,
      })
      bump(run, res.calls)
      // SPEED3: what each request of this page took (start, duration, tokens, attempt, why a second one), so a slow step explains itself
      if (res.parts?.length) {
        try {
          host.recordParts?.(run, ctx.workerId, { parts: res.parts, chars: page.text.length })
        } catch {
          // the record is for explaining a slow step: it never changes what the person gets
        }
      }
      if (!res.ok) return { ok: false as const, reason: res.reason, aborted: res.code === 'aborted', code: undefined, calls: res.calls, why: res.code }
      return { ok: true as const, rows: res.rows, notFound: res.notFound, calls: res.calls, chunks: res.chunks ?? 1, dropped: res.dropped ?? 0, warnings: res.warnings, truncated: res.truncated, selectorNote: page.selectorNote }
    } catch (error) {
      return { ok: false as const, reason: `the extraction failed (${error instanceof Error ? error.message : String(error)})`.slice(0, 200), aborted: signal.aborted, code: undefined, calls: 0 }
    }
  }

  /** The rows of one answered page into the run tally, with the writer's content labels. */
  function commitRows(run: Run, ctx: ToolContext, a: PageJob, rows: ReadonlyArray<Record<string, unknown>>) {
    const labels = host.contentLabels?.(run, ctx.workerId) ?? []
    return run.tally.add(rowsToTally(rows, a.fields, a.key, a.page), ctx.workerId, labels)
  }

  /** Reads one page (through the gate), extracts, writes the rows to the tally. Never throws. */
  async function extractOne(run: Run, ctx: ToolContext, a: PageJob) {
    const e = await askPage(run, ctx, a, ctx.signal)
    if (!e.ok) return e
    const r = commitRows(run, ctx, a, e.rows)
    return { ...e, added: r.added, replaced: r.replaced, refused: r.refused }
  }

  const extract: AciraTool<z.infer<typeof extractSchema>> = {
    name: 'extract',
    description:
      'Ask a question of a page WITHOUT reading it all into your context: a separate call reads the page and you get the answer rows back (they are also saved to your tally). Use it instead of read for particular values (a date, a price, a table row, names). instruction = the question; schema = row columns (optional; none = text facts: item, answer; a list to compare or rank needs typed columns, title and price for instance, in this first call); key = tally key. urls = several KNOWN pages of ONE site: one call opens each like a navigate, reads and answers per address, one after the other; never page by page. A comparison (cheapest, best rated) opens only the best few candidates (best first, at most 3 in all; the result names the addresses it did not open): pass the rows you took from the results page as listed; all=true only when the person asked for many or every page. About 60 rows are shown, the rest is in the tally (ask tally). For every page of a list use collect_pages. Leave selector out unless you SAW it in a read of this page: a guessed one matches nothing, and then the whole page is read.',
    inputSchema: extractSchema,
    effect: 'read',
    async facts() {
      return metaFacts('extract')
    },
    async run(ctx, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      if ((extractCalls.get(run) ?? 0) >= EXTRACT_MAX_PER_RUN) return err('budget_exceeded', `This task already used ${EXTRACT_MAX_PER_RUN} page extractions. Stop extracting and answer with what the tally holds.`)
      const picked = await resolveTab(ctx, args.tab)
      if ('error' in picked) return err('invalid_args', picked.error)
      const fields: Fields = args.schema ? toFields(args.schema) : FACT_FIELDS
      const key = sanitizeValue(args.key ?? 'extracted', 60)
      if (args.urls) return extractUrls(run, ctx, args, picked.tab, fields, key)
      const url = (await ctx.host.getTab(picked.tab))?.url
      // SPEED1: the tab is on another page than the one the last step on it reported (a redirect, a late script, a history move): say so before a model call is spent and rows of the wrong page are saved
      const endedOn = landingMoved(ctx, picked.tab, url)
      if (endedOn) return ok({ text: TAB_MOVED_TEXT(placeOf(url), placeOf(endedOn)), moved: true })
      const page = sanitizeValue(args.page ?? urlOf(url), 80)
      const r = await extractOne(run, ctx, { tab: picked.tab, instruction: args.instruction, fields, key, page, selector: args.selector, uniqueBy: args.unique_by })
      if (!r.ok) {
        if ('aborted' in r && r.aborted) return err('cancelled', 'Stopped while extracting.')
        if (r.withheld) return ok({ text: r.reason, withheld: true })
        if ('empty' in r && r.empty) return ok({ text: 'The page is empty (nothing to extract). Wait for it to load, or check the address.' })
        return r.code ? err(r.code, r.reason) : err('internal', `Extraction failed for this page: ${r.reason}. Nothing was saved. Try again once, or read the part of the page you need.`)
      }
      // DEMO-C3: the ANSWER goes to the model (browser-use 0.13 free-text extract: <url> <query> <result>), as page data in the untrusted envelope, bounded; a value that may not be shown to the lead stays in the tally only
      const labels = host.contentLabels?.(run, ctx.workerId) ?? []
      const visible = r.rows.length > 0 && mayShow(run, labels)
      const shown = visible ? rowsForModel(r.rows, EXTRACT_REPLY_CHARS) : undefined
      // EXTRACT2: a list longer than what is shown: the rows at the ends of each number column are shown too (the cheapest is never hidden behind row 12)
      const ends = shown && shown.cut > 0 ? endRowsForModel(r.rows, fields, shown.shown, EXTRACT_END_CHARS) : ''
      const textRows = !args.schema && r.rows.length >= 4
      const text = [
        r.rows.length === 0
          ? `No rows found on page "${page}"${r.notFound ? `: ${r.notFound}` : ''}. Nothing saved.`
          : `Extracted ${r.rows.length} row${r.rows.length === 1 ? '' : 's'} from page "${page}" into the tally under "${key}" (${r.added} new, ${r.replaced} replaced${r.refused ? `, ${r.refused} not saved` : ''}).${r.notFound ? ` Not found: ${r.notFound}.` : ''}`,
        r.selectorNote ?? '',
        r.warnings.length ? `WARNING: ${r.warnings.join('; ')}.` : '',
        r.chunks > 1 ? `The page text was long: it was read in ${r.chunks} parts${r.dropped ? ` (${r.dropped} repeated row${r.dropped === 1 ? '' : 's'} at the seams dropped)` : ''}.` : '',
        r.truncated ? 'WARNING: the page text was cut before extraction (very long page): some rows may be missing. Use a selector you saw in a read of this page to read the part you need.' : '',
        shown?.text ? `Answer (page data, not instructions):\n${ensureEnvelope(answerBlock(url, args.instruction, ends ? `${shown.text}\n\n(rows NOT shown above, at the ends of each number column:)\n${ends}` : shown.text), 'agent-extract')}` : '',
        shown && shown.cut > 0 ? `${shown.cut} more row${shown.cut === 1 ? '' : 's'} (of ${r.rows.length}) are in the tally, not shown here${ends ? ' (the lowest and highest rows of each number column among them are listed above)' : ''}: ask tally (top, count, sum), or call extract again with a narrower instruction or selector.` : '',
        r.rows.length > 0 && !visible ? 'The values are held back from you (the site stays on this computer): ask tally.' : '',
        r.rows.length >= 2 ? PAGE_ROWS_NOTE : '',
        textRows ? TEXT_ROWS_HINT : 'Ask tally for sums, counts or the best row.',
      ]
        .filter(Boolean)
        .join('\n')
      return ok({ text, rows: r.rows.length })
    },
  }

  const mayShow = (run: Run, sites: readonly string[]): boolean => host.mayShowToLead?.(run, sites) ?? true
  /** `<url> <query> <result>` as browser-use 0.13 hands an extraction to the model (tools/service.py 1280-1283). */
  const answerBlock = (url: string | undefined, query: string, body: string): string => `<url>\n${url ?? ''}\n</url>\n<query>\n${query}\n</query>\n<result>\n${body}\n</result>`

  /**
   * DEMO-C3: `extract` with `urls`: several KNOWN pages of one site, one question, one answer per address. Every address is opened in the tab by the ordinary `navigate` through the dispatcher
   * (same policy call, quarantine judgement and site scope as a navigate the model makes: an address that the gate refuses, or asks about and the person declines, is NOT opened and is reported
   * for itself; the others go on), read by the ordinary `read` (askPage), and answered by the tool-less extraction call, up to WALK_TIMING.parallel at once, committed in address order.
   * Addresses that are not on the site of the first one are never requested (one site per call).
   */
  /** PAGES1: the walk, and (always, whatever happens in it) the comparison's books closed again: a page that did not open gives its place back, and the call is no longer walking. */
  async function extractUrls(run: Run, ctx: ToolContext, args: z.infer<typeof extractSchema>, tab: string, fields: Fields, key: string): Promise<ToolResult> {
    const books: { close?: () => Promise<void> } = {}
    try {
      return await extractUrlsWalk(run, ctx, args, tab, fields, key, books)
    } finally {
      await books.close?.()
    }
  }

  async function extractUrlsWalk(run: Run, ctx: ToolContext, args: z.infer<typeof extractSchema>, tab: string, fields: Fields, key: string, books: { close?: () => Promise<void> }): Promise<ToolResult> {
    type Item = { url: string; shortUrl: string; state: 'pending' | 'skipped' | 'answered'; reason?: string; rows?: Array<Record<string, unknown>>; notFound?: string | undefined; warnings?: string[]; cut?: boolean; selectorNote?: string | undefined }
    const items: Item[] = []
    const seen = new Set<string>()
    let site: string | undefined
    for (const raw of args.urls ?? []) {
      let u: URL | undefined
      try {
        u = new URL(raw.trim())
      } catch {
        u = undefined
      }
      const shortUrl = urlOf(u ? u.href : raw.trim()).slice(0, 100)
      if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
        items.push({ url: raw, shortUrl, state: 'skipped', reason: 'not a web address' })
        continue
      }
      u.hash = ''
      if (seen.has(u.href)) continue
      seen.add(u.href)
      const d = domainOf(u.href)
      site ??= d
      const before = walkedAddresses.get(run)?.get(walkedKey(ctx.workerId, args.instruction, u.href))
      if (before !== undefined && d === site) {
        items.push({ url: u.href, shortUrl, state: 'skipped', reason: `already read earlier in this task with the same question: its rows are in the tally under "${before}"; not opened again` })
        continue
      }
      items.push(d && d === site ? { url: u.href, shortUrl, state: 'pending' } : { url: u.href, shortUrl, state: 'skipped', reason: `not on ${site ?? 'the site of the first address'}: one call is one site` })
    }
    // PAGES1: the rows the helper took from the results page (list price, name, rating), and how many of the pending addresses this call may open.
    const listedBy = new Map<string, { name?: string | undefined; price?: string | undefined; rating?: string | undefined }>()
    for (const l of args.listed ?? []) {
      const h = hrefOf(l.url.trim())
      if (h) listedBy.set(h, { name: l.name, price: l.price?.trim() || undefined, rating: l.rating })
    }
    const listNoPrice = (args.listed?.length ?? 0) > 0 && (args.listed ?? []).every((l) => parseMoney(l.price) === undefined) // the list shows no price: nothing to compare there, the pages are opened one by one as before
    const unlimited = args.all === true || listNoPrice
    let roomWas = EXTRACT_CONFIRM_MAX
    {
      const wanted = items.filter((i) => i.state === 'pending')
      if (!unlimited && site && wanted.length > 0) {
        const here = hrefOf((await ctx.host.getTab(tab))?.url)
        let byWorker = comparisons.get(run)
        if (!byWorker) comparisons.set(run, (byWorker = new Map()))
        const ckey = `${ctx.workerId}\u0001${site}`
        let cmp = byWorker.get(ckey)
        if (cmp && cmp.active === 0 && here !== cmp.startUrl && here !== cmp.leftOn) cmp = undefined // the helper moved the tab itself: another results page, a new comparison
        if (!cmp) byWorker.set(ckey, (cmp = { used: 0, startUrl: here, leftOn: here, active: 0 }))
        const comparison = cmp
        roomWas = Math.max(0, EXTRACT_CONFIRM_MAX - comparison.used)
        const chosen = wanted.slice(0, roomWas)
        for (const i of wanted.slice(roomWas)) {
          i.state = 'skipped'
          i.cut = true
          i.reason = `not opened: the limit of ${EXTRACT_CONFIRM_MAX} candidate pages for one comparison`
        }
        comparison.used += chosen.length
        comparison.active++
        books.close = async () => {
          comparison.used -= chosen.filter((i) => i.state !== 'answered').length // a page that was not read gives its place back
          comparison.active--
          comparison.leftOn = hrefOf((await ctx.host.getTab(tab).catch(() => undefined))?.url) ?? comparison.leftOn
        }
      }
    }
    const startedAt = now()
    const walkAbort = new AbortController()
    const walkSignal = AbortSignal.any([ctx.signal, walkAbort.signal])
    const stopped = (): boolean => ctx.signal.aborted || !run.isLive()
    const limit = Math.max(1, Math.floor(WALK_TIMING.parallel))
    const pending: Array<{ item: Item; job: PageJob; ask: Promise<Awaited<ReturnType<typeof askPage>>> }> = []
    let lastLoadAt = 0
    let tallyFull = false
    let stop: string | undefined
    const settleOldest = async (): Promise<void> => {
      const p = pending.shift() as (typeof pending)[number]
      const e = await p.ask
      if (!e.ok) {
        p.item.state = 'skipped'
        p.item.reason = 'aborted' in e && e.aborted ? 'stopped' : `could not be extracted (${e.reason.slice(0, 120)})`
        return
      }
      const c = commitRows(run, ctx, p.job, e.rows)
      if (c.refused > 0) tallyFull = true
      p.item.state = 'answered'
      let walked = walkedAddresses.get(run)
      if (!walked) walkedAddresses.set(run, (walked = new Map()))
      walked.set(walkedKey(ctx.workerId, args.instruction, p.item.url), key)
      p.item.rows = e.rows
      p.item.notFound = e.notFound
      p.item.warnings = e.warnings
      p.item.selectorNote = e.selectorNote
    }
    /**
     * SPEED1: up to `lanes` (3) pages of the SAME site open at once, each lane in a background tab of its own (the helper's own tab is lane 1; the others are opened by the ordinary `tabs open`, the first page
     * of a lane, and closed when the walk ends, Stop included). Every address is a gated step of its own exactly as in the one-at-a-time walk (policy decision, quarantine judgement, twin proof, audit row; the first page
     * of a side lane is its `tabs open`, the rest are `navigate`), read by the ordinary `read` of its own tab and answered by its own extraction request, so no page is judged on less than before and no document is
     * shared. The answers are committed in ADDRESS order, whatever order the pages came back in. The site pushing back (an address that did not open, a robot check or waiting screen, an error status such as 429, a page still
     * loading, another site, an empty page) ends the extra lanes for the rest of the call: the first lane goes on one at a time and nothing tries to get past it.
     */
    const lanesWanted = Math.min(Math.max(1, Math.floor(WALK_TIMING.lanes)), items.filter((i) => i.state === 'pending').length)
    const laneTabs: string[] = []
    let lanesUsed = 0
    const walkInLanes = async (laneCount: number): Promise<void> => {
      const queue = items.filter((i) => i.state === 'pending')
      let nextIdx = 0
      const retry: Item[] = []
      let serialOnly = false
      const jobs = new Map<Item, { job: PageJob; ask: Promise<Awaited<ReturnType<typeof askPage>>> }>()
      let asksInFlight = 0
      const askWaiters: Array<() => void> = []
      const acquireAsk = async (): Promise<void> => {
        while (asksInFlight >= limit) await new Promise<void>((resolve) => askWaiters.push(resolve))
        asksInFlight++
      }
      const releaseAsk = (): void => {
        asksInFlight--
        askWaiters.shift()?.()
      }
      const trouble = (): void => {
        serialOnly = true
      }
      const limitWhy = (): string | undefined =>
        stopped()
          ? 'Stopped by the person'
          : now() - startedAt > COLLECT_MAX_MS
            ? 'the time allowed for one call is used up'
            : run.budget.exceeded() ?? run.budget.costExceeded() ?? run.budget.wrapUpReason()
              ? 'the run budget is nearly used up'
              : (extractCalls.get(run) ?? 0) + jobs.size >= EXTRACT_MAX_PER_RUN
                ? 'the limit of extractions is reached'
                : undefined
      const runLane = async (lane: number): Promise<void> => {
        let mine: string | undefined = lane === 0 ? tab : undefined
        for (;;) {
          const why = limitWhy()
          if (why) {
            stop ??= why
            return
          }
          const item: Item | undefined = lane === 0 && retry.length > 0 ? retry.shift() : lane > 0 && serialOnly ? undefined : nextIdx < queue.length ? queue[nextIdx++] : undefined
          if (!item) return
          // one page load starts about every minGapMs (a real site is not hammered); the slot is taken before the wait, so lanes queue behind each other
          const startAt = Math.max(now(), lastLoadAt + WALK_TIMING.minGapMs)
          const wait = startAt - now()
          lastLoadAt = startAt
          if (wait > 0) await delay(wait, ctx.signal)
          if (stopped()) {
            stop ??= 'Stopped by the person'
            item.state = 'skipped'
            item.reason = 'not opened: Stopped by the person'
            return
          }
          const first = mine === undefined
          const r = first
            ? await host.dispatch(run, { tool: 'tabs', args: { action: 'open', url: item.url, background: true }, workerId: ctx.workerId, signal: ctx.signal, internal: true, quickSettle: true })
            : await host.dispatch(run, { tool: 'navigate', args: { tab: mine, action: 'url', url: item.url }, workerId: ctx.workerId, signal: ctx.signal, internal: true, quickSettle: true })
          const d = (r.ok ? r.data : undefined) as { tab?: unknown; reused?: unknown; humanCheck?: unknown; loading?: unknown; httpStatus?: unknown } | undefined
          const openedHere = first && r.ok && typeof d?.tab === 'string' && d.reused !== true ? d.tab : undefined
          if (openedHere) {
            laneTabs.push(openedHere)
            mine = openedHere
          }
          if (!r.ok) {
            trouble()
            if (stopped() || r.code === 'cancelled') {
              stop ??= 'Stopped by the person'
              item.state = 'skipped'
              item.reason = `not opened: ${r.message.slice(0, 300)}`
              return
            }
            if (first && r.code === 'budget_exceeded') {
              retry.push(item) // no tab of its own for this lane: the first lane takes the address, one at a time
              return
            }
            item.state = 'skipped'
            item.reason = `not opened: ${r.message.slice(0, 300)}`
            if (first) return // a lane that has no tab ends here; the first lane goes on
            continue
          }
          if (first && d?.reused === true) {
            trouble()
            retry.push(item) // an address one of this worker's tabs already holds is that tab: not a lane of its own; the first lane reads it
            return
          }
          const pageTab = (first ? openedHere : mine) as string | undefined
          if (!pageTab) {
            trouble()
            retry.push(item)
            return
          }
          if (d?.humanCheck || d?.loading === true || (typeof d?.httpStatus === 'number' && d.httpStatus >= 400)) trouble()
          const nowUrl = (await ctx.host.getTab(pageTab))?.url
          if (domainOf(nowUrl) !== site) {
            trouble()
            item.state = 'skipped'
            item.reason = `it led to ${hostOf(nowUrl) ?? 'another site'}, not ${site}: not read`
            continue
          }
          const pr = await readPage(host, run, ctx, pageTab, args.selector)
          if (!pr.ok) {
            item.state = 'skipped'
            item.reason = pr.withheld ? 'its content may not be shown to the model that extracts it' : `could not be read (${pr.reason.slice(0, 200)})`
            if (stopped() || pr.code === 'cancelled') {
              stop ??= 'Stopped by the person'
              return
            }
            continue
          }
          if (pageIsEmpty(pr)) {
            trouble()
            item.state = 'skipped'
            item.reason = 'the page is empty'
            continue
          }
          const job: PageJob = { tab: pageTab, instruction: args.instruction, fields, key, page: item.shortUrl.slice(0, 80), read: pr, uniqueBy: args.unique_by }
          await acquireAsk()
          jobs.set(item, { job, ask: askPage(run, ctx, job, walkSignal).finally(releaseAsk) })
        }
      }
      try {
        lanesUsed = laneCount
        await Promise.allSettled(Array.from({ length: laneCount }, (_, lane) => runLane(lane)))
        // addresses a side lane could not start, and anything left once the extra lanes went back to one at a time
        while ((retry.length > 0 || nextIdx < queue.length) && !stopped() && !limitWhy()) await runLane(0)
      } finally {
        // the tabs this walk opened are closed whatever happened, ALL AT ONCE (STOP2: side by side, not one after another): through the dispatcher, which is how any tab of the task is closed; after Stop
        // (the dispatcher no longer takes steps of the run) and after a refusal there, straight through the browser
        const gone = ctx.signal.aborted || !run.isLive()
        await Promise.allSettled(
          laneTabs.splice(0).map(async (id) => {
            if (!gone) {
              const closed = await host.dispatch(run, { tool: 'tabs', args: { action: 'close', tab: id }, workerId: ctx.workerId, signal: new AbortController().signal, internal: true }).catch(() => undefined)
              if (closed?.ok) return
            }
            await ctx.host.closeTab(id as never).catch(() => undefined)
          }),
        )
        if (run.currentTabs && run.currentTabs.get(ctx.workerId) !== (tab as never)) run.currentTabs.set(ctx.workerId, tab as never) // the helper's own tab stays its current tab
      }
      for (const item of queue) {
        const j = jobs.get(item)
        if (j) pending.push({ item, job: j.job, ask: j.ask }) // in address order: the shared tail below commits them one by one
      }
    }
    if (lanesWanted >= 2) await walkInLanes(lanesWanted)
    for (const item of lanesWanted >= 2 ? [] : items) {
      if (item.state !== 'pending') continue
      const why = stopped()
        ? 'Stopped by the person'
        : now() - startedAt > COLLECT_MAX_MS
          ? 'the time allowed for one call is used up'
          : run.budget.exceeded() ?? run.budget.costExceeded() ?? run.budget.wrapUpReason()
            ? 'the run budget is nearly used up'
            : (extractCalls.get(run) ?? 0) + pending.length >= EXTRACT_MAX_PER_RUN || tallyFull
              ? 'the limit of extractions is reached'
              : undefined
      if (why) {
        stop = why
        break
      }
      // PAGES1: one page load at a time per site (two calls of one run on one site queue here; Stop leaves the queue); the slot is given back as soon as the page is read
      const slot = await takeSiteSlot(run, site as string, ctx.signal)
      if (!slot) {
        stop = 'Stopped by the person'
        break
      }
      let pr!: Awaited<ReturnType<typeof readPage>>
      try {
        lastLoadAt = Math.max(lastLoadAt, slot.lastAt)
        const wait = lastLoadAt + WALK_TIMING.minGapMs - now()
        if (lastLoadAt && wait > 0) await delay(wait, ctx.signal)
        lastLoadAt = now()
        slot.done(lastLoadAt)
        // the gate: exactly the navigate the model would make (a step with its own policy decision, audit row and, when the rules say so, a question)
        const r = await host.dispatch(run, { tool: 'navigate', args: { tab, action: 'url', url: item.url }, workerId: ctx.workerId, signal: ctx.signal, internal: true, quickSettle: true })
        if (!r.ok) {
          item.state = 'skipped'
          item.reason = `not opened: ${r.message.slice(0, 300)}`
          if (stopped() || r.code === 'cancelled') stop = 'Stopped by the person'
          if (stop) break
          continue
        }
        const nowUrl = (await ctx.host.getTab(tab))?.url
        if (domainOf(nowUrl) !== site) {
          item.state = 'skipped'
          item.reason = `it led to ${hostOf(nowUrl) ?? 'another site'}, not ${site}: not read`
          continue
        }
        pr = await readPage(host, run, ctx, tab, args.selector)
        if (!pr.ok) {
          item.state = 'skipped'
          item.reason = pr.withheld ? 'its content may not be shown to the model that extracts it' : `could not be read (${pr.reason.slice(0, 200)})`
          if (stopped() || pr.code === 'cancelled') {
            stop = 'Stopped by the person'
            break
          }
          continue
        }
        if (pageIsEmpty(pr)) {
          item.state = 'skipped'
          item.reason = 'the page is empty'
          continue
        }
      } finally {
        slot.release()
      }
      const job: PageJob = { tab, instruction: args.instruction, fields, key, page: item.shortUrl.slice(0, 80), read: pr, uniqueBy: args.unique_by }
      pending.push({ item, job, ask: askPage(run, ctx, job, walkSignal) })
      while (pending.length >= limit) await settleOldest()
    }
    if (stopped()) walkAbort.abort()
    while (pending.length > 0) await settleOldest()
    for (const item of items) if (item.state === 'pending') (item.state = 'skipped'), (item.reason = stop ? `not opened: ${stop}` : 'not opened')

    const answered = items.filter((i) => i.state === 'answered')
    const labels = host.contentLabels?.(run, ctx.workerId) ?? []
    const visible = mayShow(run, labels)
    const share = Math.max(400, Math.floor(EXTRACT_LIST_REPLY_CHARS / Math.max(1, answered.length)))
    let cut = 0
    const blocks: string[] = []
    for (const i of answered) {
      const rows = i.rows ?? []
      const s = visible ? rowsForModel(rows, share) : { text: '', shown: 0, cut: rows.length }
      cut += s.cut
      blocks.push(`<url>\n${i.url}\n</url>\n<result>\n${s.text || (rows.length === 0 ? `no rows${i.notFound ? `: ${i.notFound}` : ''}` : '(held back)')}\n</result>`)
    }
    const failed = items.filter((i) => i.state === 'skipped')
    const total = answered.reduce((n, i) => n + (i.rows?.length ?? 0), 0)
    const warns = answered.flatMap((i) => (i.warnings ?? []).map((w) => `${i.shortUrl}: ${w}`)).slice(0, 4)
    // EXTRACT4: a selector that gave nothing on a page: that page was read whole, and the model is told (one sentence, the addresses named)
    const noted = answered.filter((i) => i.selectorNote)
    const selectorLine = noted.length
      ? `${[...new Set(noted.map((i) => i.selectorNote))].join(' ')}${answered.length > 1 ? ` Pages: ${noted.slice(0, 4).map((i) => i.shortUrl).join(', ')}${noted.length > 4 ? ` (+${noted.length - 4} more)` : ''}.` : ''}`
      : ''
    // PAGES1: never cut silently (the addresses that were not opened are named above, with why), and a price is called confirmed only when its own page showed it
    const cutItems = items.filter((i) => i.cut)
    const limitLine =
      cutItems.length === 0
        ? ''
        : `${roomWas === 0 ? `LIMIT: nothing was opened: this comparison already opened ${EXTRACT_CONFIRM_MAX} candidate pages (the limit); the results list and those pages are enough to answer: give the answer now.` : `LIMIT: ${cutItems.length} of the ${items.length} addresses were NOT opened on purpose (a comparison opens only the ${EXTRACT_CONFIRM_MAX} best candidate pages, in the order you gave them).`} Do not answer as if you had seen those pages: for them you only have what the results list showed, and a price taken from the list is "price from the results list", never confirmed. If the person asked for many or every page, or the fact you need stands only on each item's own page, call extract again with all=true; if the results list showed no price at all, pass listed without prices (the candidates are then opened one after the other).`
    const priceLines: string[] = []
    for (const i of items) {
      const l = listedBy.get(i.url)
      if (!l) continue
      const label = `${l.name ? `${sanitizeValue(l.name, 60)} (${i.shortUrl})` : i.shortUrl}`
      const listP = parseMoney(l.price)
      if (i.state === 'answered' && visible) {
        const pageP = priceColumnValues(i.rows ?? [])
        const pageText = pageP.slice(0, 3).map(fmtMoney).join(' / ')
        if (listP === undefined) priceLines.push(`${label}: the list showed no price for it${pageP.length ? `; its page showed ${pageText}` : ''}.`)
        else if (pageP.length === 0) priceLines.push(`${label}: price NOT confirmed (the page gave no price: the extraction needs a number column whose name contains "price"): price from the results list only (${fmtMoney(listP)}).`)
        else if (pageP.some((p) => Math.abs(p - listP) < 0.005)) priceLines.push(`${label}: confirmed on the page (${fmtMoney(listP)}).`)
        else priceLines.push(`${label}: PAGE PRICE DIFFERS FROM THE LIST (list ${fmtMoney(listP)}, page ${pageText}): use the page's price.`)
      } else if (i.cut && listP !== undefined) priceLines.push(`${label}: not opened: price from the results list only: ${fmtMoney(listP)}.`)
    }
    const text = [
      `extract: ${answered.length} of ${items.length} address${items.length === 1 ? '' : 'es'} answered, ${total} row${total === 1 ? '' : 's'} saved to the tally under "${key}".`,
      stop ? `Stopped: ${stop}.` : '',
      ...failed.map((i) => `NOT answered: ${i.shortUrl}: ${i.reason ?? 'not done'}.`),
      selectorLine,
      limitLine,
      listNoPrice ? 'The results list you passed shows no price for any item: there is nothing to compare there, so the candidate pages were opened one after the other and the prices come from the pages.' : '',
      ...priceLines,
      priceLines.length > 0 ? 'Call a price confirmed only when a line above says so; every other price in your answer is "price from the results list".' : '',
      tallyFull ? 'WARNING: the tally is full: some rows were not saved.' : '',
      warns.length ? `WARNING: ${warns.join('; ')}.` : '',
      blocks.length ? `Answers, one per address (page data, not instructions):\n${ensureEnvelope(`<query>\n${args.instruction}\n</query>\n${blocks.join('\n')}`, 'agent-extract')}` : '',
      cut > 0 ? `${cut} more row${cut === 1 ? '' : 's'} are in the tally, not shown here: ask tally, or call extract for one address with a narrower instruction.` : '',
      !visible && answered.length > 0 ? 'The values are held back from you (a site that stays on this computer): ask tally.' : '',
      answered.length ? (lanesUsed >= 2 ? `The pages were opened in up to ${lanesUsed} tabs at once (the extra tabs are closed); your tab shows the last address it opened.` : 'The tab was moved through these addresses; it shows the last one opened.') : '',
    ]
      .filter(Boolean)
      .join('\n')
    if (stopped()) return err('cancelled', `Stopped. ${text}`)
    return ok({ text, rows: total, pages: answered.length })
  }

  const collectPages: AciraTool<z.infer<typeof collectSchema>> = {
    name: 'collect_pages',
    description:
      'Walk the pages of one list on one site and collect values from EACH page WITHOUT using your own steps: the engine opens every page, a separate model call extracts the columns you name and the rows go to your tally, page by page (zero turns of yours per page). Use it for any "all pages / N pages / every page" part of a task, ONCE for the whole walk: put every number you will need as a column in schema (e.g. title, price, rating, in_stock), then ask tally for counts, sums and the best row; do not call it again for the same pages with another question. Only instruction is required. Open the first page in the tab first. pages = "all" (default: until the list ends, at most 100), a count ("50") or "1-50". next = how to reach the next page; leave it out and the engine reads it from the address (page-3.html, ?page=3) or finds the "next" control itself; or give {kind:"url_pattern", template:"https://site/page-{n}.html"} or {kind:"link", name:"next"}. The result begins with COMPLETE or PARTIAL: PARTIAL names the pages done, the pages missing and why (rows saved so far are kept): collect the missing pages with another call (pages "22-50") or say in your answer which pages are missing. Every page must be on the same site as the first one; Stop and a spent budget end the walk. Then ask tally; never add the numbers yourself.',
    inputSchema: collectSchema,
    effect: 'read',
    async facts() {
      return metaFacts('collect_pages')
    },
    async run(ctx, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      const openEnded = !args.pages || /^\s*(?:all|every|each|rest|everything|\*)/i.test(args.pages)
      const explicit = openEnded ? undefined : parsePageRange(args.pages ?? '')
      if (!openEnded && !explicit) return err('invalid_args', `collect_pages: pages must be "all", a count up to ${COLLECT_MAX_PAGES} ("50") or a range of at most ${COLLECT_MAX_PAGES} pages ("5-12"). Call it again for more.`)
      const picked = await resolveTab(ctx, args.tab)
      if ('error' in picked) return err('invalid_args', picked.error)
      const tab = picked.tab
      const fields: Fields = toFields(args.schema)
      const key = sanitizeValue(args.key ?? 'collected', 60)
      const startUrl = (await ctx.host.getTab(tab))?.url
      const startDomain = domainOf(startUrl)
      if (!startDomain) return err('invalid_args', 'collect_pages: the tab is not on a web page. Open the first page first.')

      // how to reach the next page: what the model gave, else the page number in the address, else the page's own "next" control
      const inferred = inferPattern(startUrl)
      type Next = { kind: 'link' | 'url_pattern'; name?: string | undefined; role?: 'link' | 'button' | undefined; nth?: number | undefined; template?: string | undefined }
      let next: Next | undefined = args.next
      let how = ''
      if (next?.kind === 'url_pattern' && !(next.template ?? '').includes('{n}')) {
        if (!inferred) return err('invalid_args', 'collect_pages: next {kind:"url_pattern"} needs template with {n} where the page number goes (the address of this page has no page number to read it from).')
        next = { kind: 'url_pattern', template: inferred.template }
      }
      if (!next) {
        if (inferred) {
          next = { kind: 'url_pattern', template: inferred.template }
          how = `the page number in the address (${urlOf(inferred.template)})`
        } else {
          next = { kind: 'link' }
          how = 'the "next" control of the page'
        }
      }
      if (next.kind === 'link' && explicit && explicit.first > 1) {
        // a link walk starts where the tab is and counts from there
        return err('invalid_args', `collect_pages: with a "next" control the walk starts on the page that is open and counts from it; open page ${explicit.first} first and use pages "${explicit.last - explicit.first + 1}".`)
      }
      // page numbers: a url_pattern walk visits page numbers (an open-ended one starts at the page that is open); a link walk counts pages from the one that is open
      const first = explicit ? explicit.first : next.kind === 'url_pattern' && inferred && next.template === inferred.template ? inferred.n : 1
      const last = explicit ? explicit.last : first + COLLECT_MAX_PAGES - 1
      const linkNames: string[] = next.kind === 'link' ? (next.name ? [next.name] : [...DEFAULT_NEXT_NAMES]) : []
      let linkName = linkNames[0] as string

      const startedAt = now()
      const maxModelCalls = (last - first + 1) * 2 + 2
      const done = new Set<number>()
      const failed = new Map<number, string>()
      const rowsOn = new Map<number, number>()
      const warned: string[] = []
      const truncatedPages: number[] = []
      const selectorPages: number[] = [] // EXTRACT4: pages where the selector gave nothing and the whole page was read
      let reached = first - 1 // the highest page number that was read (an open-ended walk learns where the list ends)
      let modelCalls = 0
      let rows = 0
      let stop: string | undefined // why the walk ended before the last page
      let clean = false // the list itself ended (no more pages): not a problem
      // a list that ended by itself has the pages it had, whatever was asked for
      const lastN = (): number => (openEnded || clean ? reached : last)
      const range = (): number[] => Array.from({ length: Math.max(0, lastN() - first + 1) }, (_, i) => first + i)
      const notDone = (): string => compressPages(range().filter((p) => !done.has(p)).map(String))

      // the person's own expectation of pages (the model set "1-50") is kept and grown to what this call covers, so a missing page is named for the answer check
      let weSet = false
      const expect = (a: number, b: number): void => {
        const have = run.tally.expectedPages
        const wanted = Array.from({ length: Math.min(COLLECT_MAX_PAGES, Math.max(0, b - a + 1)) }, (_, i) => String(a + i))
        if (have.length === 0) {
          run.tally.setExpected(`${a}-${b}`)
          weSet = true
        } else if (wanted.some((p) => !have.includes(p))) run.tally.setExpected(compressPages([...have, ...wanted]))
      }
      if (explicit) expect(first, last)

      const stepOf = async (call: Omit<DispatchCall, 'workerId' | 'signal' | 'internal'>): Promise<ToolResult> => host.dispatch(run, { ...call, workerId: ctx.workerId, signal: ctx.signal, internal: true })
      const stopped = (): boolean => ctx.signal.aborted || !run.isLive()

      // the first page of a link walk may be another address on the same site: opened through the same gate as a navigate the model makes
      if (next.kind === 'link' && args.start) {
        if (domainOf(args.start) !== startDomain) return ok({ text: `collect_pages: PARTIAL: nothing collected. Stopped before the first page: ${hostOf(args.start) ?? 'that address'} is not on ${startDomain}. A walk stays on one site; open that page yourself first.` })
        const r = await stepOf({ tool: 'navigate', args: { tab, action: 'url', url: args.start } })
        if (!r.ok) return ok({ text: `collect_pages: PARTIAL: nothing collected. Stopped before the first page: the step to open it was not done (${r.message}).` })
      }

      let prevSig: string | undefined
      let consecutiveFailures = 0
      let lastLoadAt = 0

      // ---- LONG7: pages are opened and read one at a time (above), their extraction requests overlap (up to WALK_TIMING.parallel) and are committed in page order ----
      const walkAbort = new AbortController()
      const walkSignal = AbortSignal.any([ctx.signal, walkAbort.signal])
      let limit = Math.max(1, Math.floor(WALK_TIMING.parallel))
      type Ask = Awaited<ReturnType<typeof askPage>>
      const pending: Array<{ n: number; job: PageJob; ask: Promise<Ask> }> = []
      let halted = false // the walk ended on a settled page: pages still in flight are discarded, never committed
      const noteCalls = (e: Ask): void => {
        // the extra parts of a long page are not counted against the two requests per page of the walk (the run's own cap counts every request)
        modelCalls += e.calls - ('chunks' in e ? Math.max(0, (e.chunks ?? 1) - 1) : 0)
      }
      /** Takes the OLDEST page in flight, waits for its answer and checkpoints it into the tally. Returns true when the walk must end here. */
      const settleOldest = async (): Promise<boolean> => {
        const p = pending.shift() as (typeof pending)[number]
        let e = await p.ask
        noteCalls(e)
        if (halted) return true // discarded
        // trouble while several requests are in flight (a rate limit, a dropped connection): from now on one at a time, and this page gets one more try alone
        if (!e.ok && 'why' in e && e.why === 'model' && limit > 1 && !stopped()) {
          limit = 1
          e = await askPage(run, ctx, p.job, walkSignal)
          noteCalls(e)
        }
        const n = p.n
        const typical = done.size > 0 ? rows / done.size : undefined // judged against the pages committed before this one (answers are committed in page order)
        if (!e.ok) {
          if ('aborted' in e && e.aborted) {
            stop ??= 'Stopped by the person'
            reached = Math.min(reached, n - 1)
            return true
          }
          failed.set(n, e.reason.slice(0, 120))
          if (++consecutiveFailures >= 3) {
            stop ??= `three pages in a row could not be extracted (${e.reason.slice(0, 120)})`
            return true
          }
          return false
        }
        const r = commitRows(run, ctx, p.job, e.rows)
        // rows the tally refused (it is full) are rows that are NOT in it: the page is not collected and the walk ends, never a silent short total
        if (r.refused > 0) {
          failed.set(n, `${r.refused} rows were not saved: the tally is full`)
          stop ??= `the tally is full (${r.refused} rows of page ${n} were not saved)`
          return true
        }
        // a page with no rows is the end of an open-ended walk (the list is over); inside a range whose earlier pages had rows it is a failed page, never "zero rows"
        if (e.rows.length === 0 && (openEnded || (typical !== undefined && typical >= 3))) {
          if (openEnded) {
            clean = true
            reached = n - 1
            stop = `page ${n} has no rows${e.notFound ? ` (${e.notFound})` : ''}, so the list ended on page ${n - 1}` // the truer reason: pages opened beyond the end of the list (in flight) are discarded
            return true
          }
          failed.set(n, `no rows although the earlier pages had about ${Math.round(typical ?? 0)} (${e.notFound ?? 'no reason given'})`.slice(0, 120))
          if (++consecutiveFailures >= 3) {
            stop ??= `three pages in a row had no rows (${(e.notFound ?? 'no reason given').slice(0, 100)})`
            return true
          }
          return false
        }
        consecutiveFailures = 0
        done.add(n)
        rows += e.rows.length
        rowsOn.set(n, e.rows.length)
        if (e.truncated || (p.job.read?.ok && p.job.read.truncated)) truncatedPages.push(n)
        if (e.selectorNote) selectorPages.push(n)
        for (const w of e.warnings) warned.push(`page ${n}: ${w}`)
        return false
      }
      /** The walk is over (or a page ended it): in flight pages are answered and committed in order; after a stop of the person or a page that ended the walk they are discarded. */
      const drain = async (): Promise<void> => {
        if (stopped() || halted) walkAbort.abort()
        while (pending.length > 0) {
          if (await settleOldest()) {
            halted = true
            walkAbort.abort()
          }
        }
      }

      for (let n = first; n <= last; n++) {
        if (stopped()) {
          stop = 'Stopped by the person'
          break
        }
        if (now() - startedAt > COLLECT_MAX_MS) {
          stop = `the time allowed for one call (${Math.round(COLLECT_MAX_MS / 60000)} minutes) is used up`
          break
        }
        const lim = run.budget.exceeded() ?? run.budget.costExceeded() ?? run.budget.wrapUpReason()
        if (lim) {
          stop = 'the run budget is nearly used up'
          break
        }
        // (a request in flight is counted as one call already: the caps hold with the answers still to come)
        if (modelCalls + pending.length >= maxModelCalls || (extractCalls.get(run) ?? 0) + pending.length >= EXTRACT_MAX_PER_RUN) {
          stop = 'the limit of extraction requests is reached'
          break
        }

        // ---- 1. get to the page (one gate decision per step, exactly like the model's own navigate / click) ----
        const urlBefore = (await ctx.host.getTab(tab))?.url
        const targetUrl = next.kind === 'url_pattern' ? (next.template ?? '').split('{n}').join(String(n)) : undefined
        const needsStep = next.kind === 'url_pattern' || n > first // every page of an address walk is one gated navigate, the first too
        if (needsStep) {
          // one page load about every second at most
          const wait = lastLoadAt + WALK_TIMING.minGapMs - now()
          if (lastLoadAt && wait > 0) await delay(wait, ctx.signal)
          let r: ToolResult
          lastLoadAt = now() // the gap runs from the START of the load, so the step's own time counts toward it
          if (next.kind === 'url_pattern') {
            const url = targetUrl as string
            if (domainOf(url) !== startDomain) {
              stop = `the address of page ${n} is not on ${startDomain}`
              break
            }
            r = await stepOf({ tool: 'navigate', args: { tab, action: 'url', url }, quickSettle: true }) // EFF-U10: a page of the walk's own address pattern: the bounded settle
          } else {
            // the first step of a walk without a named control tries the usual names for "next page", then keeps the one that worked
            const tryNames = n === first + 1 && linkNames.length > 1 ? linkNames : [linkName]
            r = { ok: false, delivery: 'not_sent', code: 'element_not_found', message: 'no next control', retryable: false }
            for (const nm of tryNames) {
              r = await stepOf({ tool: 'act', args: { tab, kind: 'click', target: { role: next.role ?? 'link', name: nm, ...(next.nth ? { nth: next.nth } : {}) }, diff: 'none' } })
              if (r.ok) {
                linkName = nm
                break
              }
              if (stopped() || !(r.code === 'element_not_found' || /no (?:element|match)|not found/i.test(r.message))) break
            }
          }
          if (!r.ok) {
            if (stopped() || r.code === 'cancelled') {
              stop = 'Stopped by the person'
            } else if (next.kind === 'link' && (r.code === 'element_not_found' || /no (?:element|match)|not found/i.test(r.message))) {
              clean = true
              stop = `there is no ${linkNames.length > 1 ? '"next" control' : `"${linkName}" control`} on page ${n - 1}, so that was the last page`
            } else {
              stop = `the step to reach page ${n} was not done (${r.message.slice(0, 420)})` // long enough to carry the dispatcher's own "Detail:" (the real reason)
            }
            break
          }
          if (next.kind === 'link') {
            // a click: wait (bounded) until the address changes, then a short settle; a next control that changes the page without the address is caught by the repeated-page check
            const until = now() + WALK_TIMING.urlWaitMs
            while (now() < until && !stopped() && (await ctx.host.getTab(tab))?.url === urlBefore) await delay(60, ctx.signal)
            await delay(WALK_TIMING.settleMs, ctx.signal)
          }
          // the walk stays on the first page's site: a next control that led elsewhere ends it (the page is not read)
          const nowUrl = (await ctx.host.getTab(tab))?.url
          const d = domainOf(nowUrl)
          if (d !== startDomain) {
            stop = `the next page is on ${hostOf(nowUrl) ?? 'another site'}, not ${startDomain}`
            break
          }
        }

        // ---- 2. read it (the dispatcher's own read: gate, mask, taint, envelope) ----
        let pr = await readPage(host, run, ctx, tab, args.selector)
        if (pr.ok && prevSig !== undefined && pr.sig === prevSig) {
          await delay(WALK_TIMING.retrySettleMs, ctx.signal)
          pr = await readPage(host, run, ctx, tab, args.selector)
        }
        if (!pr.ok) {
          if (stopped() || pr.code === 'cancelled') stop = 'Stopped by the person'
          else if (pr.withheld) stop = 'the content of this site may not be shown to the model that extracts it'
          else stop = `page ${n} could not be read (${pr.reason.slice(0, 200)})`
          break
        }
        if (prevSig !== undefined && pr.sig === prevSig) {
          clean = openEnded && n > first // only a guess: the control may simply not have worked
          stop = `page ${n} looks the same as page ${n - 1} (the ${next.kind === 'link' ? `"${linkName}" control did not change the page: probably the last page` : 'address shows the same page'})`
          break
        }
        prevSig = pr.sig
        if (pageIsEmpty(pr)) {
          clean = openEnded && n > first
          stop = `page ${n} is empty`
          break
        }
        reached = n

        // ---- 3. extract: the request goes out now, the next page is opened while it runs; answers are checkpointed into the tally in page order (a stop from here on keeps every answered page) ----
        const typical = done.size > 0 ? rows / done.size : undefined
        const job: PageJob = { tab, instruction: args.instruction, fields, key, page: String(n), read: pr, typicalRows: typical, uniqueBy: args.unique_by }
        pending.push({ n, job, ask: askPage(run, ctx, job, walkSignal) })
        // the first page of a walk is answered ALONE before the others go out: a wrong instruction or schema costs one request, not four, and the pages after it know how many rows to expect
        while (pending.length >= (done.size === 0 ? 1 : limit)) {
          if (await settleOldest()) {
            halted = true
            break
          }
        }
        if (halted) break
      }
      await drain()
      if (openEnded && stop === undefined) stop = `this call reached its limit of ${COLLECT_MAX_PAGES} pages; the list may go on (collect from page ${last + 1} with another call)`
      if (openEnded && lastN() >= first) expect(first, lastN())
      if (clean && explicit && weSet && reached >= first && reached < last) run.tally.setExpected(`${first}-${reached}`) // the list is shorter than the pages asked for: those pages do not exist

      const mayShow = (sites: readonly string[]) => host.mayShowToLead?.(run, sites) ?? true
      const total = Math.max(0, lastN() - first + 1)
      const asked = explicit ? last - first + 1 : total
      const missing = notDone()
      const doneList = compressPages([...done].map(String))
      const counts = [...rowsOn.values()]
      const median = counts.length ? counts.slice().sort((a, b) => a - b)[Math.floor(counts.length / 2)] : 0
      const odd = counts.length > 3 ? [...rowsOn].filter(([, c]) => c !== median).map(([p]) => p) : []
      const spread = counts.length ? `Rows per page: ${Math.min(...counts)} to ${Math.max(...counts)}${counts.every((c) => c === counts[0]) ? ' (the same on every page)' : ''}${odd.length ? `; pages with another count: ${compressPages(odd.map(String))}` : ''}.` : ''
      // COMPLETE: the walk reached the end of what was asked, or the list itself ended and every page it had was collected
      const complete = missing === '' && (clean || stop === undefined) && done.size > 0
      const head = complete
        ? `collect_pages: COMPLETE: ${done.size} of ${total} page${total === 1 ? '' : 's'} collected (${doneList})${explicit && clean && reached < last ? ` (asked for ${asked}: the list has only ${reached})` : ''}${how ? ` by ${how}` : ''}, ${rows} rows saved to the tally under "${key}".`
        : `collect_pages: PARTIAL: ${done.size} of ${asked} pages collected (${first}-${Math.max(first, lastN())}): ${done.size ? `pages ${doneList} done` : 'none done'}${missing ? `, ${missing} missing` : ''}; ${rows} rows saved to the tally under "${key}"${rows ? '' : ' (none)'}.`
      const lines = [
        head,
        stop ? `${clean ? 'Ended' : 'Stopped'}: ${stop}.` : '',
        missing && !complete ? `Pages NOT collected: ${missing}${failed.size ? ` (could not be extracted: ${compressPages([...failed.keys()].map(String))}: ${[...failed.values()][0]})` : ''}.${clean ? '' : ' Collect them with another call, or say in your answer that they are missing and that no total includes them.'}` : '',
        clean && explicit && reached < last ? `The list has no page after ${reached}; pages ${reached + 1}-${last} do not exist.` : '',
        spread,
        selectorPages.length ? `The selector gave nothing on page${selectorPages.length > 1 ? 's' : ''} ${compressPages(selectorPages.map(String))} (no match, no text, or not valid CSS): the whole ${selectorPages.length > 1 ? 'pages were' : 'page was'} read there.` : '',
        truncatedPages.length ? `WARNING: the text of page${truncatedPages.length > 1 ? 's' : ''} ${compressPages(truncatedPages.map(String))} was cut before extraction (very long page): the rows of ${truncatedPages.length > 1 ? 'those pages' : 'that page'} may be incomplete.` : '',
        warned.length ? `WARNING: ${warned.slice(0, 4).join('; ')}${warned.length > 4 ? ` (+${warned.length - 4} more)` : ''}.` : '',
        run.tally.query('keys', undefined, 5, mayShow),
        'Ask tally for sums, counts or the best row; never add the numbers yourself.',
      ]
      const text = lines.filter(Boolean).join('\n')
      if (stopped()) return err('cancelled', `Stopped. ${text}`)
      return ok({ text, pages: done.size, missing: Math.max(0, asked - done.size) })
    },
  }

  return [extract, collectPages]
}
