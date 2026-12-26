// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-mcp/src/tools/{snapshot,diff,read,grep,wait}.ts, AGPL-3.0-or-later; modified for Acira.
//
// Read-only observation tools. They return RAW page text; the dispatcher envelopes it (ContentGuard.envelope).

import { z } from 'zod'
import { buildContentMarkdownExpression } from '../cdp/content-markdown'
import { detectHumanCheckOnPage } from '../cdp/human-check'
import { OVERLAY_TEXT_JS } from '../cdp/overlay-exclude'
import { canvasEditorFromUrl, canvasEditorGuide, detectCanvasEditor, googleExportUrl, readGoogleExport } from '../cdp/canvas-editor'
import { consentHint } from '../cdp/consent'
import { detectPdfTab, loadTabPdf, PDF_TAB_NOTE, renderPdf } from '../cdp/pdf'
import { fetchYouTubeTranscript, formatTranscript, isYouTubeWatchUrl } from '../cdp/youtube-transcript'
import { DEFAULT_SNAPSHOT_TOKENS, MAX_SNAPSHOT_TOKENS, MIN_SNAPSHOT_TOKENS } from '../cdp/snapshot/view'
import { budgetsFor } from './budgets'
import { scrubFor } from './secrets'
import { CONTENT_LINKS_EXPRESSION, contentLinkTails, linkTails } from './grep-links' // IDLINK1
import { readWhenRendered } from './ready-read'
import { STILL_BUSY_NOTE } from '../cdp/settle'
import { presentContinuation, presentFreshSnapshot } from './snapshot-present'
import type { AciraTool, ToolContext } from '../contracts'
import { READ_NO_MATCH_TEXT, baseFacts, delay, err, ok, requirePage, requireTab, toToolErr } from './common'
import {
  clampText,
  formatDiffText,
  GREP_DEFAULT_LIMIT,
  GREP_LINE_MAX_CHARS,
  GREP_MAX_MATCHES,
  MAX_READ_CHARS,
} from './format'

const tabArg = z
  .string()
  .optional()
  .describe('Tab id from the tabs tool. Optional when the task has exactly one tab.')

// ---------------------------------------------------------------------------------------------
// snapshot
// ---------------------------------------------------------------------------------------------

const snapshotSchema = z
  .object({
    tab: tabArg,
    mode: z
      .enum(['compact', 'full'])
      .optional()
      .describe('"compact" (default) collapses long runs of repeated items and drops empty wrappers; "full" prints every node.'),
    maxTokens: z
      .number()
      .int()
      .min(MIN_SNAPSHOT_TOKENS)
      .max(MAX_SNAPSHOT_TOKENS)
      .optional()
      .describe(`Budget for this response in estimated tokens (default ${DEFAULT_SNAPSHOT_TOKENS}).`),
    more: z.boolean().optional().describe('Continue the previous snapshot where it stopped (no new snapshot is taken).'),
    expand: z
      .string()
      .regex(/^c\d+$/)
      .optional()
      .describe('Open a collapsed run from the previous snapshot, e.g. "c3" (see the [expand=c3] lines).'),
  })
  .strict()

export const snapshotTool: AciraTool<z.infer<typeof snapshotSchema>> = {
  name: 'snapshot',
  description:
    'Accessibility snapshot of the tab: an outline where every interactive element has a ref like [ref=e12]. Refs are what the act tool targets. Long pages are compacted (runs of repeated items are collapsed into "[expand=cN]" lines) and cut at a token budget: call again with more:true to continue, or expand:"cN" to open a collapsed run; grep (over "ax") finds any element on the page, collapsed or not, with its ref. Paragraphs, quotes and text-only list items / table cells show only their first ~80 characters (use read, or grep over "content", for the full text). Take a snapshot before acting and after the page changes a lot.',
  inputSchema: snapshotSchema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('snapshot', 'snapshot', 'read', tab)
  },
  async run(ctx, args) {
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      // The model's own maxTokens is honoured up to a share of the run's window; without one, the share of the window is the default.
      const budgets = budgetsFor(ctx)
      const snapshotTokens = Math.min(args.maxTokens ?? budgets.snapshot, budgets.snapshotCeiling)
      if (args.more || args.expand) {
        // Continuation of what was already presented: nothing is re-read, refs are unchanged.
        const shown = presentContinuation(page, { more: args.more, expand: args.expand, maxTokens: snapshotTokens })
        return ok({ text: shown.text, tab: tab.tabId, stats: shown.stats }, 'done')
      }
      // A PDF tab has no outline to wait for: say so (and point at read) instead of retrying an empty snapshot.
      if (/\.pdf([?#]|$)/i.test(tab.url)) {
        const pdfTab = await detectPdfTab(page)
        if (pdfTab) return ok({ text: PDF_TAB_NOTE, tab: tab.tabId, url: pdfTab.url, refs: 0, pdf: true }, 'done')
      }
      let stillBusy = false
      const snap = await readWhenRendered(page, () => page.observer.snapshot(), { signal: ctx.signal, expectContent: true, onBusy: (b) => (stillBusy = b) })
      const shown = presentFreshSnapshot(page, { ...snap, text: scrubFor(ctx.host, snap.text) }, { mode: args.mode, maxTokens: snapshotTokens })
      // Data, not an error: lets the runtime raise request_user_help('captcha'). Detection only, never solving.
      const humanCheck = await detectHumanCheckOnPage(page)
      const consent = await consentHint(page)
      // SHEETS1: an editor known from its ADDRESS (Sheets / Docs / Slides, Figma, Miro) is always named, however many toolbar controls the page has: the real Sheets page has 70+ of them, so the
      // "40 controls or fewer" test below never held there and the model never received canvasEditorGuide (6 of 6 real Sheets runs). The size test stays for the unknown canvas apps.
      const canvasEditor = canvasEditorFromUrl(snap.url) ?? (snap.refs.size <= 40 ? await detectCanvasEditor(page, snap.url) : undefined)
      return ok(
        {
          text: stillBusy ? `${shown.text}
${STILL_BUSY_NOTE}` : shown.text,
          tab: tab.tabId,
          url: snap.url,
          ...(tab.title ? { title: tab.title } : {}),
          refs: snap.refs.size,
          stats: shown.stats,
          ...(humanCheck.detected ? { humanCheck } : {}),
          ...(snap.withheldText ? { withheldText: snap.withheldText } : {}), // LEFT1: scanned by the runtime, stripped before the model
          ...(consent ?? {}),
          ...(canvasEditor ? { canvasEditor, ...(canvasEditorGuide(canvasEditor) ? { canvasEditorGuide: canvasEditorGuide(canvasEditor) } : {}) } : {}),
        },
        'done',
      )
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------------------------

const diffSchema = z
  .object({
    tab: tabArg,
    detail: z.enum(['full', 'summary']).optional().describe('"summary" returns only change counts.'),
  })
  .strict()

export const diffTool: AciraTool<z.infer<typeof diffSchema>> = {
  name: 'diff',
  description:
    'What changed on the page since the last snapshot/diff/act (added and removed lines). Cheaper than a full snapshot after a small interaction.',
  inputSchema: diffSchema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('diff', 'diff', 'read', tab)
  },
  async run(ctx, args) {
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      const rawDiff = await page.retryRead(() => page.observer.diff())
      const diff = { ...rawDiff, text: scrubFor(ctx.host, rawDiff.text) }
      const formatted = formatDiffText(diff, diff.afterUrl ?? tab.url, args.detail ?? 'full', budgetsFor(ctx).diff)
      return ok({ text: formatted.text, tab: tab.tabId, changed: diff.changed })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// read
// ---------------------------------------------------------------------------------------------

const readSchema = z
  .object({
    tab: tabArg,
    format: z
      .enum(['markdown', 'text', 'links', 'transcript'])
      .default('markdown')
      .describe('"transcript": a YouTube video\'s captions with timestamps (the default on a YouTube watch page; falls back to the description).'),
    selector: z.string().max(500).optional().describe('Restrict to a CSS subtree. When several elements match, ALL of them are read (the outermost ones, in page order, the count first): one read for a whole list of items instead of one read per item. Use only a selector you SAW in a read of this page: a guessed one matches nothing, and the read says so.'),
    viewportOnly: z.boolean().optional().describe('Markdown only: just the visible viewport.'),
    includeLinks: z.boolean().optional().describe('Markdown only: render links as markdown links (default true).'),
    includeImages: z.boolean().optional().describe('Markdown only: include image references.'),
    offset: z.number().int().min(0).optional().describe('Continue a truncated read: the character offset the previous result said to continue from.'),
    pages: z
      .string()
      .regex(/^\s*\d{1,5}(\s*-\s*\d{1,5})?\s*$/)
      .optional()
      .describe('PDF tabs only: read just these pages, e.g. "5" or "5-8". A PDF in a tab is read as text with "--- page N ---" markers.'),
    lang: z.string().min(2).max(12).optional().describe('transcript only: caption language code (e.g. "en", "fr"); the page language or English by default.'),
  })
  .strict()

export function expressionFor(format: 'markdown' | 'text' | 'links', args: z.infer<typeof readSchema>): string {
  // (format 'transcript' never reaches here: it is answered from the YouTube player data, see readTool)
  if (format === 'markdown') {
    return buildContentMarkdownExpression({
      selector: args.selector,
      viewportOnly: args.viewportOnly,
      includeLinks: args.includeLinks,
      includeImages: args.includeImages,
    })
  }
  // LONGRUN3: every match of a selector (the outermost ones, in page order), not only the first: `rs`
  const roots = args.selector
    ? `var rs=[];try{rs=Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(args.selector)}))}catch(e){rs=[]} rs=rs.filter(function(e){return !rs.some(function(p){return p!==e&&p.contains(e)})}).slice(0,200);`
    : 'var rs=[document.body];'
  if (format === 'text') return `(function(){${OVERLAY_TEXT_JS} ${roots} return rs.map(function(r){return acText(r)}).join('\\n\\n---\\n\\n')})()`
  return `(function(){${roots} ${LINKS_JS}})()`
}

/**
 * REVIEW H4 (19 Dec 2026): the page's links for "give me the links". Before, only plain `a[href]` of the light DOM were listed, one line for EVERY anchor: a feed (Reddit, Hacker News, a shop) lists each address 3 to 4 times
 * (thumbnail, title, comment count), the page's own jumps (`#`, `javascript:`) were noise, and a link inside an open shadow root (a custom-element row) was missing, so a read of a results page came back short or empty.
 * Now: links inside open shadow roots too, each address once (the first label it came with, or the first one that has a label), no `javascript:` and no jump within the same page, a label with its spaces folded
 * (an image-only link takes its aria-label, title or picture text). Expects `rs` (the roots) to be defined by the code before it.
 */
const LINKS_JS = `var seen={},order=[],here='';try{here=String(location.href).split('#')[0]}catch(e){}
function labelOf(a){var t=String(a.textContent||'').replace(/\\s+/g,' ').trim();if(!t&&a.getAttribute){t=String(a.getAttribute('aria-label')||a.getAttribute('title')||'').replace(/\\s+/g,' ').trim();if(!t&&a.querySelector){var im=a.querySelector('img[alt]');if(im)t=String(im.getAttribute('alt')||'').replace(/\\s+/g,' ').trim()}}return t.length>200?t.slice(0,199)+'…':t}
function hrefOf(a){var h=a.href;if(typeof h!=='string'){try{h=new URL(String(a.getAttribute('href')),document.baseURI).href}catch(e){h=''}}return h}
function add(a){var h=hrefOf(a);if(!h||/^javascript:/i.test(h))return;if(here&&h.indexOf(here+'#')===0)return;var t=labelOf(a),k=seen[h];if(k===undefined){seen[h]=order.length;order.push([t,h])}else if(!order[k][0]&&t)order[k][0]=t}
function walk(root,depth){var l=root.querySelectorAll('a[href]');for(var i=0;i<l.length;i++)add(l[i]);if(depth>8)return;var all=root.querySelectorAll('*');for(var j=0;j<all.length;j++){var sr=all[j].shadowRoot;if(sr)walk(sr,depth+1)}}
rs.forEach(function(r){walk(r,0)});
return order.map(function(o){return '['+o[0]+']('+o[1]+')'}).join('\\n')`

export const readTool: AciraTool<z.infer<typeof readSchema>> = {
  name: 'read',
  description:
    'Extract the tab\'s content as markdown (default), plain text, or a list of links. For reading/scraping, not for acting; use snapshot refs to act. A PDF open in the tab is read as text with "--- page N ---" markers (pages:"5-8" narrows it; offset continues a long one). A YouTube video page returns its transcript with timestamps (format "transcript"; falls back to the description).',
  inputSchema: readSchema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('read', 'read', 'read', tab)
  },
  async run(ctx, args) {
    try {
      const { tab, page } = await requirePage(ctx, args.tab)

      // One call carries a share of the run's window (budgets.ts); the rest is reachable with `offset`, from exactly where this one stopped.
      const paged = (raw: string, extra: Record<string, unknown> = {}, hint = 'or use a selector, viewportOnly, or grep to narrow') => {
        const text = scrubFor(ctx.host, raw)
        const limit = Math.min(MAX_READ_CHARS, budgetsFor(ctx).readChars)
        const start = Math.min(args.offset ?? 0, text.length)
        const end = Math.min(text.length, start + limit)
        const truncated = end < text.length
        const body = text.slice(start, end)
        const note = truncated
          ? `\nContent truncated: characters ${start}-${end} of ${text.length}. Call read again with offset ${end} to continue, ${hint}.`
          : start > 0
            ? `\n(characters ${start}-${end} of ${text.length}: the end.)`
            : ''
        return ok({
          text: (body || '(empty)') + note,
          tab: tab.tabId,
          ...(tab.title ? { title: tab.title } : {}),
          contentLength: text.length,
          ...extra,
          ...(truncated ? { nextOffset: end } : {}),
        })
      }

      // YouTube watch page: the transcript IS the content (explicitly with format "transcript", and by default for a plain read).
      const wantsTranscript = args.format === 'transcript' || (args.format === 'markdown' && !args.selector && isYouTubeWatchUrl(tab.url))
      if (args.format === 'transcript' && !isYouTubeWatchUrl(tab.url)) {
        return err('invalid_args', 'read: format "transcript" works on a YouTube video page (youtube.com/watch?v=...). Use markdown or text for this page.')
      }
      if (wantsTranscript) {
        const raw = await fetchYouTubeTranscript(page, args.lang)
        if (!raw.error) {
          return paged(formatTranscript(raw), { kind: 'youtube', transcript: (raw.segments?.length ?? 0) > 0 }, 'or use grep over "content" for a term')
        }
        if (args.format === 'transcript') return err('internal', `read: the transcript could not be loaded (${raw.error.slice(0, 160)}).`, 'not_sent', true)
        // a default read of a YouTube page whose player data was unavailable: fall through to the page text
      }

      // A Google Sheets / Docs / Slides file draws on a canvas (no DOM text): its own export endpoint, fetched through the page, is the content.
      const canvasKind = canvasEditorFromUrl(tab.url)
      if (canvasKind && canvasKind.startsWith('google-') && !args.selector && (args.format === 'markdown' || args.format === 'text')) {
        const exportUrl = googleExportUrl(tab.url, canvasKind)
        const exported = exportUrl ? await readGoogleExport(page, exportUrl) : undefined
        if (exported?.ok) {
          const label = canvasKind === 'google-sheets' ? 'Google Sheet (this tab, as CSV)' : canvasKind === 'google-docs' ? 'Google Doc (as plain text)' : 'Google Slides deck (as plain text)'
          return paged(`${label}:\n${exported.text}`, { kind: canvasKind }, 'or use grep over "content" for a term')
        }
        // export refused (no access / sign-in page): say so instead of returning an empty canvas page
        if (exported && !exported.ok) {
          return err('internal', `read: this ${canvasKind.replace('google-', 'Google ')} is drawn on a canvas and its text export was not available (${exported.reason.slice(0, 120)}). The person may need to sign in or request access.`, 'not_sent', false)
        }
      }

      // A PDF in the tab (the PDF viewer has no DOM text): fetched through the page, parsed with unpdf, paged by character offset.
      const pdfFirst =/\.pdf([?#]|$)/i.test(tab.url) && !args.selector
      if (pdfFirst) {
        const loaded = await loadTabPdf(page, tab.tabId, ctx.signal)
        if (loaded.ok) {
          const view = renderPdf(loaded.pdf, args.pages)
          return paged(view.text, { kind: 'pdf', pages: loaded.pdf.numPages, ...(view.range ? { pagesShown: `${view.range.from}-${view.range.to}` } : {}) }, 'or pass pages:"N-M" to jump to other pages')
        }
        if (loaded.reason !== 'not_pdf') return err('internal', pdfFailure(loaded.reason, loaded.detail), 'not_sent', loaded.reason === 'fetch_failed')
      }

      const result = await page.api.Runtime.evaluate({
        expression: expressionFor(args.format === 'transcript' ? 'markdown' : args.format, args),
        returnByValue: true,
      })
      if (result.exceptionDetails) {
        return err(
          'invalid_args',
          `read: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
          'not_sent',
        )
      }
      const value = String(result.result?.value ?? '')
      if (!value.trim() && !pdfFirst && !args.selector) {
        // An empty document may be a PDF served without a .pdf address.
        const loaded = await loadTabPdf(page, tab.tabId, ctx.signal)
        if (loaded.ok) {
          const view = renderPdf(loaded.pdf, args.pages)
          return paged(view.text, { kind: 'pdf', pages: loaded.pdf.numPages, ...(view.range ? { pagesShown: `${view.range.from}-${view.range.to}` } : {}) }, 'or pass pages:"N-M" to jump to other pages')
        }
        if (loaded.reason !== 'not_pdf') return err('internal', pdfFailure(loaded.reason, loaded.detail), 'not_sent', loaded.reason === 'fetch_failed')
      }
      // EXTRACT4: a selector that matches nothing (or only elements without any text) is said so, not "(empty)": the page itself may be full
      if (args.selector && args.format !== 'links' && !value.replace(/\[\d+ elements match the selector[^\]]*\]/, '').trim()) {
        return ok({
          text: READ_NO_MATCH_TEXT,
          tab: tab.tabId,
          ...(tab.title ? { title: tab.title } : {}),
          contentLength: 0,
          noMatch: true,
        })
      }
      return paged(value)
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

function pdfFailure(reason: 'too_large' | 'fetch_failed' | 'unreadable' | 'not_pdf', detail?: string): string {
  if (reason === 'too_large') return `read: this PDF is too large to read here (${detail ?? 'over the limit'}). Ask the user to open the part they need or download it.`
  if (reason === 'unreadable') return 'read: this PDF could not be parsed (it may be encrypted, damaged, or a scanned image). Try screenshot to look at the visible page.'
  return `read: the PDF could not be fetched from the page (${detail ?? 'unknown error'}).`
}

// ---------------------------------------------------------------------------------------------
// grep
// ---------------------------------------------------------------------------------------------

const grepSchema = z
  .object({
    tab: tabArg,
    pattern: z.string().min(1).max(300).describe('Case-insensitive regular expression.'),
    over: z.enum(['ax', 'content']).default('ax').describe('"ax" greps snapshot lines (matches keep their [ref=eN]); "content" greps the visible text.'),
    limit: z.number().int().min(1).max(GREP_MAX_MATCHES).optional().describe(`Max matching lines (default ${GREP_DEFAULT_LIMIT}).`),
  })
  .strict()

export const grepTool: AciraTool<z.infer<typeof grepSchema>> = {
  name: 'grep',
  description:
    'Search the page without dumping it. over="ax" searches the snapshot (and returns refs you can act on); over="content" searches the page text. Returns matching lines.',
  inputSchema: grepSchema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('grep', 'grep', 'read', tab)
  },
  async run(ctx, args) {
    let regex: RegExp
    // The regex comes from the model and runs in Electron main: refuse the classic catastrophic-backtracking
    // shape (a quantified group that itself contains a quantifier, e.g. "(a+)+") and bound the work below.
    if (/[(][^)]*[+*][^)]*[)][+*{]/.test(args.pattern)) {
      return err('invalid_args', 'grep: pattern too complex (nested quantifiers). Use a simpler pattern.')
    }
    try {
      regex = new RegExp(args.pattern, 'i')
    } catch (error) {
      return err('invalid_args', `grep: invalid regex - ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      let haystack: string
      if (args.over === 'ax') {
        haystack = scrubFor(ctx.host, (await page.observer.snapshot({ full: true })).text)
      } else {
        const result = await page.api.Runtime.evaluate({
          expression: `(function(){${OVERLAY_TEXT_JS} return document.body?acText(document.body):''})()`,
          returnByValue: true,
        })
        haystack = scrubFor(ctx.host, String(result.result?.value ?? ''))
        if (!haystack.trim()) {
          // An empty document may be a PDF (the viewer has no DOM text): search its text, lines carry their "--- page N ---" marker above them.
          const loaded = await loadTabPdf(page, tab.tabId, ctx.signal)
          if (loaded.ok) haystack = scrubFor(ctx.host, renderPdf(loaded.pdf).text)
        }
      }
      const limit = args.limit ?? GREP_DEFAULT_LIMIT
      const matches: string[] = []
      const matchedAt: number[] = [] // IDLINK1
      const budgetEnd = Date.now() + 1_500
      let scanned = 0
      const haystackLines = haystack.split('\n')
      for (const [at, line] of haystackLines.entries()) {
        if (++scanned % 100 === 0 && Date.now() > budgetEnd) break
        // Test a bounded prefix so one pathological line cannot dominate the time budget.
        if (regex.test(line.length > 2_000 ? line.slice(0, 2_000) : line)) {
          matches.push(clampText(line, GREP_LINE_MAX_CHARS))
          matchedAt.push(at)
          if (matches.length >= limit) break
        }
      }
      // IDLINK1: a match that is a link, is inside one or holds one is followed by the link's address (the snapshot shows names and refs only)
      if (matches.length > 0) {
        let tails = new Map<number, string>()
        if (args.over === 'ax') tails = await linkTails(page, haystackLines, matchedAt, (t) => scrubFor(ctx.host, t))
        else {
          try {
            const listed = await page.api.Runtime.evaluate({ expression: CONTENT_LINKS_EXPRESSION, returnByValue: true })
            const pairs = Array.isArray(listed.result?.value) ? (listed.result!.value as Array<[unknown, unknown]>).filter((p): p is [string, string] => typeof p[0] === 'string' && typeof p[1] === 'string') : []
            tails = contentLinkTails(pairs, haystackLines, matchedAt, (t) => scrubFor(ctx.host, t))
          } catch {
            /* no addresses for this grep: the lines are shown as before */
          }
        }
        for (const [k, at] of matchedAt.entries()) {
          const tail = tails.get(at)
          if (tail) matches[k] += tail
        }
      }
      if (matches.length === 0) {
        return ok({ text: 'no matches', tab: tab.tabId, count: 0 })
      }
      return ok({
        text: matches.join('\n'),
        tab: tab.tabId,
        count: matches.length,
      })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// wait
// ---------------------------------------------------------------------------------------------

const DEFAULT_WAIT_MS = 10_000
const MAX_WAIT_MS = 30_000

const waitSchema = z
  .object({
    tab: tabArg,
    for: z
      .enum(['text', 'textGone', 'element', 'elementGone', 'url', 'networkIdle', 'time'])
      .describe('"text": wait until the text appears. "textGone": until it is gone (a spinner, "Loading"). "element": until a control or heading named/labelled `value` is visible; "elementGone": until none is. "url": until the tab URL contains `value` (or changes, when no value). "networkIdle": no requests in flight for 500 ms. "time": pause for `value` ms.'),
    // one type (Gemini's function calling takes no type lists): a number the model sends is turned into text by the call repair
    value: z.string().max(500).optional().describe('text / textGone / element / elementGone: the text or name. "url": part of the URL. "time": how long in ms, e.g. "1500".'),
    timeout: z.number().int().min(100).max(MAX_WAIT_MS).optional().describe(`Max wait in ms (default ${DEFAULT_WAIT_MS}, max ${MAX_WAIT_MS}).`),
  })
  .strict()

export const waitTool: AciraTool<z.infer<typeof waitSchema>> = {
  name: 'wait',
  description:
    'Wait for a condition before continuing: text to appear, the URL to change, the network to go idle, or a fixed pause. Returns matched:true/false (a timeout is not an error). Prefer acting and reading the diff; use wait only when the page has no reliable signal yet.',
  inputSchema: waitSchema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('wait', 'wait', 'read', tab)
  },
  async run(ctx, args) {
    try {
      const timeout = args.timeout ?? DEFAULT_WAIT_MS
      const value = args.value === undefined ? undefined : String(args.value)
      if (args.for === 'time') {
        const ms = Math.min(Math.max(Number(value ?? 2000) || 2000, 0), MAX_WAIT_MS)
        await delay(ms, ctx.signal)
        return ok({ text: `waited ${ms}ms`, matched: true })
      }
      if ((args.for === 'text' || args.for === 'textGone' || args.for === 'element' || args.for === 'elementGone') && !value) {
        return err('invalid_args', `wait: "value" (the text or name to wait for) is required for for="${args.for}".`)
      }
      const { tab, page } = await requirePage(ctx, args.tab)
      const deadline = Date.now() + timeout

      if (args.for === 'networkIdle') {
        const matched = await waitNetworkIdle(page, deadline, ctx.signal)
        return ok({ text: matched ? 'network idle' : `network not idle after ${timeout}ms`, matched })
      }

      const startUrl = tab.url
      while (Date.now() < deadline) {
        if (ctx.signal.aborted) return err('cancelled', 'Stopped while waiting.')
        if (args.for === 'text' || args.for === 'textGone') {
          const result = await page.api.Runtime.evaluate({
            expression: `(function(){${OVERLAY_TEXT_JS} return (document.body?acText(document.body):'').includes(${JSON.stringify(value)})})()`,
            returnByValue: true,
          })
          const present = result.result?.value === true
          if (present === (args.for === 'text')) return ok({ text: args.for === 'text' ? 'matched (text)' : 'matched (text is gone)', matched: true })
        } else if (args.for === 'element' || args.for === 'elementGone') {
          const result = await page.api.Runtime.evaluate({ expression: ELEMENT_SHOWN_JS(value as string), returnByValue: true })
          const shown = result.result?.value === true
          if (shown === (args.for === 'element')) return ok({ text: args.for === 'element' ? 'matched (element is visible)' : 'matched (element is gone)', matched: true })
        } else {
          const current = (await ctx.host.getTab(tab.tabId))?.url ?? ''
          const hit = value ? current.includes(value) : current !== startUrl
          if (hit) return ok({ text: `matched (url): ${current}`, matched: true, url: current })
        }
        await delay(300, ctx.signal)
      }
      return ok({ text: `timed out after ${timeout}ms waiting for ${args.for}`, matched: false })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

/** EXEC4 C5: whether a visible control / heading / label whose aria-label, text, value or placeholder contains `name` (case-insensitive) is on the page right now. */
export const ELEMENT_SHOWN_JS = (name: string): string =>
  `(function(){var w=${JSON.stringify(name)}.replace(/\\s+/g,' ').trim().toLowerCase();var els=document.querySelectorAll('a,button,input,select,textarea,summary,label,h1,h2,h3,h4,[role],[aria-label]');for(var i=0;i<els.length;i++){var e=els[i];var t=(e.getAttribute('aria-label')||e.innerText||e.value||e.getAttribute('placeholder')||e.getAttribute('title')||'').replace(/\\s+/g,' ').trim().toLowerCase();if(t.indexOf(w)>=0&&(!e.checkVisibility||e.checkVisibility({visibilityProperty:true,checkVisibilityCSS:true})))return true}return false})()`

/** No request started or finished for 500 ms while nothing is in flight, and the document is complete. */
async function waitNetworkIdle(
  page: Awaited<ReturnType<typeof requirePage>>['page'],
  deadline: number,
  signal: AbortSignal,
): Promise<boolean> {
  const IDLE_MS = 500
  let inflight = 0
  let lastActivity = Date.now()
  const offs = [
    page.rawTransport?.on('Network.requestWillBeSent', (_p, sid) => {
      if (sid) return
      inflight++
      lastActivity = Date.now()
    }),
    page.rawTransport?.on('Network.loadingFinished', (_p, sid) => {
      if (sid) return
      inflight = Math.max(0, inflight - 1)
      lastActivity = Date.now()
    }),
    page.rawTransport?.on('Network.loadingFailed', (_p, sid) => {
      if (sid) return
      inflight = Math.max(0, inflight - 1)
      lastActivity = Date.now()
    }),
  ]
  try {
    await page.api.Network.enable().catch(() => {})
    while (Date.now() < deadline && !signal.aborted) {
      const state = await page.api.Runtime.evaluate({
        expression: 'document.readyState',
        returnByValue: true,
      }).then((r: any) => r?.result?.value).catch(() => 'loading')
      if (state === 'complete' && inflight <= 0 && Date.now() - lastActivity >= IDLE_MS) {
        return true
      }
      await delay(100, signal)
    }
    return false
  } finally {
    for (const off of offs) off?.()
    // Network.enable has a per-event cost; turn it back off.
    await page.api.Network.disable().catch(() => {})
  }
}

export type { ToolContext }
