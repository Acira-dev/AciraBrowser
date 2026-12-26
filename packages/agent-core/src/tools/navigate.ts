// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-mcp/src/tools/navigate.ts, AGPL-3.0-or-later; modified for Acira.

import { z } from 'zod'
import { closedDialogSentences, type HeldDialog, raceDialog } from '../cdp/dialogs'
import { CdpToolError } from '../cdp/errors'
import { isAnsweredWithFile, isStayedOnPage } from '../cdp/navigation'
import { type PageSession, pageSessionsFor } from '../cdp/page-sessions'
import { detectHumanCheckOnPage } from '../cdp/human-check'
import { type InteractiveResult, QUICK_SETTLE_NETWORK_MS, STILL_LOADING_NOTE } from '../cdp/interactive-wait'
import { canvasEditorFromUrl, canvasEditorGuide, detectCanvasEditor } from '../cdp/canvas-editor'
import { consentHint } from '../cdp/consent'
import { detectPdfTab, PDF_TAB_NOTE } from '../cdp/pdf'
import type { AciraTool, ToolContext, ToolErr } from '../contracts'
import { baseFacts, err, flaggedStop, makeGate, ok, requirePage, requireTab, toToolErr } from './common'
import { scrubFor } from './secrets'
import { budgetsFor } from './budgets'
import { readWhenRendered } from './ready-read'
import { DownloadEvidence } from './download-evidence'
import { presentFreshSnapshot } from './snapshot-present'
import { needsRendererInitiator } from './nav-initiator'
import { lenientAbsoluteUrl, parseWebUrl } from './url'
import { clearNeverLoaded, isWorkingPage, loadWithRetry, refusedRepeatOpen, reportNeverLoaded, tabClosedWhileLoading } from './tab-load'
import { noteLanding } from './landing'
import { letOwnTabLeave } from './own-tabs'
import { looksLikeSkeleton, movedToOtherSiteNote, STILL_FILLING_NOTE, waitForMoveOn, waitForSelfCheck } from './self-check'

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.'),
    action: z.enum(['url', 'back', 'forward', 'reload']).default('url'),
    url: z.string().max(4096).optional().describe('http(s) URL for action "url". Relative URLs resolve against the current page.'),
  })
  .strict()

export const navigateTool: AciraTool<z.infer<typeof schema>> = {
  name: 'navigate',
  description:
    'Navigate the tab to an http(s) URL, or go back / forward / reload. Returns a fresh snapshot of the loaded page. Other schemes (javascript:, file:, data:, chrome:) are refused.',
  inputSchema: schema,
  effect: 'write',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    const facts = baseFacts('navigate', 'navigate', 'write', tab)
    if (args.action === 'url') {
      if (!args.url) throw new CdpToolError('invalid_args', 'navigate: "url" is required for action "url".')
      return { ...facts, destinationUrl: lenientAbsoluteUrl(args.url, tab.url) }
    }
    if (args.action === 'reload') return { ...facts, destinationUrl: tab.url }
    const { page } = await requirePage(ctx, args.tab, { allowUnloaded: true })
    const target = await page.nav.peek(args.action)
    return { ...facts, destinationUrl: target ?? tab.url }
  },
  async run(ctx, args, facts) {
    const { gate, writes } = makeGate(ctx.signal)
    let heldTab: string | undefined
    let downloads: DownloadEvidence | undefined
    let endLeave: (() => void) | undefined
    try {
      const { tab, page } = await requirePage(ctx, args.tab, { allowUnloaded: true })
      heldTab = tab.tabId
      endLeave = letOwnTabLeave(ctx, tab, page) // the agent's own tab, untouched by the person: its "Leave this page?" is answered "leave" during this step
      downloads = await DownloadEvidence.arm(ctx, tab, page) // EXEC5a 5: an address that answers with a file (ERR_ABORTED) is reported as a download
      let destination: string
      if (args.action === 'url') {
        if (!args.url) return err('invalid_args', 'navigate: "url" is required for action "url".')
        destination = parseWebUrl(args.url, tab.url).href
      } else {
        // back/forward/reload land on a URL the tab already visited; still hold them to the web-only floor.
        destination = facts.destinationUrl ?? tab.url
        parseWebUrl(destination)
      }
      if (facts.destinationUrl && facts.destinationUrl !== destination && args.action === 'url') {
        return err('stale_ref', 'The destination changed between approval and execution; ask again.')
      }
      // LIMIT3 (RULED 15 Dec 2026 by the team, follow-up of SEC-R28 item 3): back / forward / reload act on the tab's LIVE history and address. The decision's answer can be seconds old: look again right before acting;
      // when the entry it would land on (or, for a reload, the page the tab shows) is not the one the decision was made on, nothing is sent (the same word as for an address).
      if (facts.destinationUrl && args.action !== 'url') {
        const live = args.action === 'reload' ? tab.url : ((await page.nav.peek(args.action)) ?? tab.url)
        if (live !== facts.destinationUrl) return err('stale_ref', 'The destination changed between approval and execution; ask again.')
      }

      // Resolves when the page is usable (DOMContentLoaded + quiet DOM + no script/XHR in flight, cap 8 s), not on the full load event.
      let waited: InteractiveResult | undefined
      // F7 (agent review, 17 Dec 2026): the load runs against the tab's dialog gate, as act's actions do. A page that asks confirm() / prompt() while it loads is frozen until that is
      // answered: the step returns at once with dialogPending (before, the load's own reads waited 20 s behind the open dialog and the question was dismissed unseen).
      const load = async (): Promise<{ early?: ToolErr; waited?: InteractiveResult }> => {
        // R101 P3 (V19): an address the person did not type is opened like a link on the page, not like an address typed in the address bar.
        if (args.action === 'url' || args.action === 'reload') {
          // TABLOAD: the truth comes from the tab (did a navigation COMMIT within LOAD_COMMIT_MS?). One retry of the very same address (same tab, same lease, nothing new to decide), then a plain failure.
          const repeated = args.action === 'url' ? refusedRepeatOpen(ctx, destination) : undefined
          if (repeated) return { early: err('navigation_failed', repeated, 'not_sent') }
          if (args.action === 'url') ctx.twinAhead?.(destination) // TWIN2: the cookie-less twin of the address starts now, beside the page load
          const fromRenderer = args.action === 'url' && needsRendererInitiator(destination, tab.url, ctx.userMessages?.() ?? [], ctx.siteNamed)
          const downloadsBefore = page.downloads.length
          const loaded = await loadWithRetry(ctx, tab.tabId, destination, (signal) => (args.action === 'url' ? page.nav.goto(destination, gate, signal, { fromRenderer, ...(ctx.quickSettle ? { networkMaxMs: QUICK_SETTLE_NETWORK_MS } : {}) }) : page.nav.reload(gate, signal)), { resend: args.action === 'url', fileAnswered: () => page.downloads.length > downloadsBefore })
          if (!loaded.loaded) {
            const flagged = await flaggedStop(ctx, tab.tabId)
            if (flagged) return { early: flagged }
            if (loaded.gone) return { early: err('element_not_found', tabClosedWhileLoading(tab.tabId, loaded.site), writes() > 0 ? 'unknown' : 'not_sent') } // F10
            // the team's ruling (hunt O2): a failed load that left the tab's earlier, working page in place does not lock the tab; the page's OWN document says what it shows
            const shows = await documentAddress(page)
            return { early: err('navigation_failed', reportNeverLoaded(ctx, tab.tabId, destination, loaded.site, loaded.error, { ...(loaded.status !== undefined ? { status: loaded.status } : {}), ...(isWorkingPage(shows) ? { stillShows: shows } : {}) }), 'not_sent') }
          }
          clearNeverLoaded(ctx.host, tab.tabId)
          return { waited: loaded.value }
        }
        return { waited: await page.nav.go(args.action, gate, ctx.signal) }
      }
      const raced = page.dialogGate ? await raceDialog(page.dialogGate, load) : { done: true as const, value: await load() } // a page with no gate (a stand-in) loads as before
      if (!raced.done) return heldWhileLoading(ctx, tab.tabId, raced.dialog)
      if (raced.value.early) return raced.value.early
      waited = raced.value.waited

      // R101 P3 (H4): the address (or a redirect on the way) is on the browser's danger list: the shell cancelled it; the step ends.
      const flagged = await flaggedStop(ctx, tab.tabId)
      if (flagged) return flagged

      // A PDF has no outline to wait for (the snapshot would be retried until the cap): say what it is and point at read.
      const pdfTab = await detectPdfTab(page)
      if (pdfTab) {
        const nowPdf = (await ctx.host.getTab(tab.tabId)) ?? tab
        return ok({ text: `Navigated (${args.action}) to ${pdfTab.url || nowPdf.url}\n${PDF_TAB_NOTE}`, tab: tab.tabId, url: pdfTab.url || nowPdf.url, pdf: true }, 'done')
      }

      let snap = await readWhenRendered(page, () => page.observer.snapshot(), { signal: ctx.signal, expectContent: waited?.settled !== false }).catch(() => undefined)
      // BU1 (R101; browser-use tools/service.py 514-545): a web page that ends on an EMPTY document (a script that did not run, a dropped connection) is reloaded ONCE, then said to be empty.
      let emptyNote = ''
      if (args.action === 'url' && snap && snap.text.trim() === '' && /^https?:/i.test(snap.url ?? '')) {
        const again = await page.nav.reload(gate, ctx.signal).then(() => readWhenRendered(page, () => page.observer.snapshot(), { signal: ctx.signal, expectContent: true })).catch(() => undefined)
        if (again) snap = again
        if (!snap || snap.text.trim() === '') emptyNote = '\nThe page loaded but has no content, even after one reload. It may need a script that failed, block automated visits, or have a connection problem: try another address or approach.'
        else emptyNote = '\n(The page was empty at first and was reloaded once.)'
      }
      // REVIEW H2: a "Just a moment..." page that checks the browser by itself is waited for (bounded), then the page is read again; a check that needs a person is handed back as before; REVIEW H6: so is a short page that moves on by itself (a link shortener, a meta refresh)
      let movedNote = ''
      if (snap) {
        const checked = await waitForSelfCheck(page, ctx.signal, snap.text)
        const moved = checked ? undefined : await waitForMoveOn(page, ctx.signal, snap.text)
        if (moved && !moved.sameSite) movedNote = movedToOtherSiteNote(moved.to) // another site: not read here (its first look goes through the engine's own checks)
        else if (checked || moved) snap = (await readWhenRendered(page, () => page.observer.snapshot(), { signal: ctx.signal, expectContent: true }).catch(() => undefined)) ?? snap
      }
      if (!movedNote && snap && looksLikeSkeleton(snap.text)) movedNote = STILL_FILLING_NOTE
      const now = (await ctx.host.getTab(tab.tabId)) ?? tab
      noteLanding(ctx, tab.tabId, snap?.url ?? now.url) // SPEED1: where the tab was when this step ended (extract says so when it is elsewhere later)
      const dialogs = page.drainDialogs()
      const header = `Navigated (${args.action}) to ${snap?.url ?? now.url}`
      const dialogLines = closedDialogSentences(dialogs)
      const dialogNote = dialogLines.length ? `\n${dialogLines.join(' ')}` : ''
      const loadingNote = (waited && waited.settled === false ? `\n${STILL_LOADING_NOTE}` : '') + emptyNote + movedNote
      const downloadNote = await downloads.finish()
      const shown = snap
        ? presentFreshSnapshot(page, { ...snap, text: scrubFor(ctx.host, snap.text) }, { maxTokens: budgetsFor(ctx).navigate })
        : undefined
      const body = shown ? `\n${shown.text}` : ''
      const humanCheck = await detectHumanCheckOnPage(page)
      const consent = await consentHint(page)
      // SHEETS1: known from the address = always named (see observe.ts); the size test is for unknown canvas apps only
      const canvasEditor = canvasEditorFromUrl(snap?.url ?? now.url) ?? (snap && snap.refs.size <= 40 ? await detectCanvasEditor(page, snap.url ?? now.url) : undefined)
      return ok(
        {
          text: `${header}${dialogNote}${loadingNote}${downloadNote ? `\n${downloadNote.text}` : ''}${body}`,
          ...(downloadNote?.data ?? {}),
          ...(consent ?? {}),
          ...(canvasEditor ? { canvasEditor, ...(canvasEditorGuide(canvasEditor) ? { canvasEditorGuide: canvasEditorGuide(canvasEditor) } : {}) } : {}),
          ...(waited && waited.settled === false ? { loading: true } : {}),
          ...(waited?.documentStatus !== undefined && waited.documentStatus >= 400 ? { httpStatus: waited.documentStatus } : {}), // SPEED1: a walk goes back to one page at a time when the site answers with an error status
          tab: tab.tabId,
          url: snap?.url ?? now.url,
          ...(shown ? { stats: shown.stats } : {}), // RES28: the outline chunk's own counters (as snapshot / tab open): the runtime's twin proof judges this view as that share of the page
          ...(snap?.withheldText ? { withheldText: snap.withheldText } : {}), // LEFT1: scanned by the runtime, stripped before the model
          ...(humanCheck.blocking ? { humanCheck } : {}),
        },
        'done',
      )
    } catch (error) {
      const flagged = await flaggedStop(ctx, heldTab)
      if (flagged) return flagged
      // F3: the page asked "Leave this page?" and Acira stayed: nothing was sent. The answered question is told here (once), with any other dialog the page closed meanwhile.
      if (isStayedOnPage(error)) {
        const others = closedDialogSentences((heldTab ? pageSessionsFor(ctx.host).peek(heldTab)?.drainDialogs() : undefined)?.filter((d) => d.type !== 'beforeunload') ?? [])
        return err('navigation_failed', [error.message, ...others].join(' '), 'not_sent')
      }
      // F8: the address is a file: what the browser's downloads did with it, in THIS step (the file is fetched once; the tab keeps its page and stays usable)
      if (isAnsweredWithFile(error) && heldTab) {
        const note = await downloads?.finish().catch(() => undefined)
        const shows = (await ctx.host.getTab(heldTab).catch(() => undefined))?.url
        return ok(
          {
            text: `${error.message}${note ? ` ${note.text}` : ''}${shows ? ` The tab still shows ${shows}.` : ''}`,
            ...(note?.data ?? {}),
            tab: heldTab,
            ...(shows ? { url: shows } : {}),
          },
          'done',
        )
      }
      return toToolErr(error, { writes: writes() })
    } finally {
      endLeave?.()
      downloads?.dispose()
    }
  },
}

/** F7 (agent review, 17 Dec 2026): the result when the page asked confirm() / prompt() while it loaded: the same words and data as act's dialogPending (the message is page text: scrubbed, and enveloped by the dispatcher). */
async function heldWhileLoading(ctx: ToolContext, tabId: string, dialog: HeldDialog) {
  const url = (await ctx.host.getTab(tabId).catch(() => undefined))?.url
  return ok(
    {
      text: `The page opened a ${dialog.type} dialog while loading and is frozen until it is answered. Call handle_dialog with action "dismiss", or "accept" (the user is asked to approve accepting). It is dismissed automatically after 30 seconds.`,
      tab: tabId,
      ...(url ? { url } : {}),
      effect: 'dialog',
      dialogPending: {
        type: dialog.type,
        message: scrubFor(ctx.host, dialog.message),
        ...(dialog.defaultPrompt !== undefined ? { defaultPrompt: scrubFor(ctx.host, dialog.defaultPrompt) } : {}),
      },
    },
    'done',
  )
}

/** The address of the document the tab's page shows now (chrome-error://… for an error page), or '' when the page does not answer within 1.5 s. Read-only. */
async function documentAddress(page: Pick<PageSession, 'getSession'>): Promise<string> {
  if (typeof page?.getSession !== 'function') return ''
  const read = page
    .getSession()
    .then(({ session }) => session.Runtime.evaluate({ expression: 'location.href', returnByValue: true }))
    .then((r) => String((r as { result?: { value?: unknown } } | undefined)?.result?.value ?? ''))
    .catch(() => '')
  return Promise.race([read, new Promise<string>((resolve) => setTimeout(() => resolve(''), 1_500))])
}
