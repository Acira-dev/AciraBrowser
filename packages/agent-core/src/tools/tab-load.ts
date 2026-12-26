// SPDX-License-Identifier: AGPL-3.0-only
// TABLOAD (29 Nov): what the agent does when a page it opens never loads.
//
// Real runs on a long-lived profile opened https://www.amazon.com/ and the open "succeeded" after the tool's 15 s cap although NO navigation ever committed: every later snapshot / read /
// navigate timed out at 15 s each, and the model kept trying. The truth now comes from the TAB (the shell's own events, BrowserHost.armLoad): a navigation committed, or it did not.
//   - nothing committed within LOAD_COMMIT_MS: stop the load and load the very same address ONCE (same tab, same lease, no new decision: it is the step that was already allowed);
//   - still nothing: the step ends as a plain failure ("<site> did not answer. The page never loaded.", with the load error when there is one), delivery not_sent, the model is told NOT to loop;
//   - a tab that did not load answers every page tool at once with that same reason (no 15 s timeout each), and a third identical open in the same run is refused with the same sentence.

import { CdpToolError } from '../cdp/errors'
import { AnsweredWithFileError, isAnsweredWithFile, isStayedOnPage } from '../cdp/navigation'
import type { BrowserHost, LoadWatch, TabId, ToolContext } from '../contracts'

/**
 * How long a navigation may take to COMMIT (a document answered) before it is stopped and tried once more. 12 s on purpose: it is shorter than the 15 s the shell waits for a tab to open
 * (OPEN_TAB_WAIT_MS) and than the 15 s a CDP call into a frozen page takes to time out, so the verdict comes before either of them; and long enough that a slow but working site (a first load on a
 * cold profile commits in 3-10 s) is not mistaken for a dead one. Two tries = at most about 24 s before the plain failure.
 */
export const LOAD_COMMIT_MS = 12_000

const SAME_ADDRESS_FAILURES = 2 // the third identical open in the same run is refused
/** The load error name the shell reports when ITS OWN safety layer cancelled the navigation (not the network): never retried. */
export const BLOCKED_BY_ACIRA = 'BLOCKED_BY_ACIRA'

interface Failed { site: string; error?: string; status?: number }
interface LoadState { tabs: Map<TabId, Failed>; opens: Map<string, number>; lastByRun: Map<string, string> }
const stateOf = new WeakMap<object, LoadState>()
function state(host: object): LoadState {
  let s = stateOf.get(host)
  if (!s) stateOf.set(host, (s = { tabs: new Map(), opens: new Map(), lastByRun: new Map() }))
  return s
}

/** The site named in the sentence: the host name without a leading "www.". */
export function siteOfAddress(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || url
  } catch {
    return url
  }
}

/**
 * The one sentence the model gets (the chat line gets the same reason as a value, see reportNeverLoaded). The team's ruling on the hunt's open item (17 Dec 2026): it says the
 * TRUE reason. "did not answer" only when the site did not answer (nothing came back in time, or a time-out); a site that answered badly is said to have done that.
 */
export function neverLoadedSentence(site: string, error?: string, status?: number): string {
  const e = (error ?? '').replace(/^net::/, '')
  const tail = e ? ` (${e})` : ''
  if (!e || /^ERR_(CONNECTION_)?TIMED_OUT$/.test(e)) return `${site} did not answer. The page never loaded.${tail}`
  if (e === 'ERR_TOO_MANY_REDIRECTS') return `${site} kept redirecting, so the page never loaded.${tail}`
  if (e === 'ERR_HTTP_RESPONSE_CODE_FAILURE' || e === 'ERR_INVALID_RESPONSE') return `${site} answered with an error${status !== undefined ? ` (${status})` : ''} instead of the page, so the page never loaded.${tail}`
  if (e === 'ERR_EMPTY_RESPONSE') return `${site} sent an empty page (nothing at all), so the page never loaded.${tail}`
  if (e === 'ERR_CONNECTION_REFUSED') return `${site} refused the connection, so the page never loaded.${tail}`
  if (e === 'ERR_CONNECTION_RESET' || e === 'ERR_CONNECTION_CLOSED' || e === 'ERR_CONNECTION_ABORTED') return `${site} broke off the connection, so the page never loaded.${tail}`
  if (e === 'ERR_NAME_NOT_RESOLVED' || e === 'ERR_NAME_RESOLUTION_FAILED') return `${site} could not be found: no site answers at that address, so the page never loaded.${tail}`
  if (e === 'ERR_INTERNET_DISCONNECTED' || e === 'ERR_NETWORK_CHANGED') return `The internet connection was not available, so ${site} never loaded.${tail}`
  if (/^ERR_CERT_|^ERR_SSL_/.test(e)) return `${site} could not be reached safely (its secure connection or certificate is not valid), so the page was not loaded.${tail}`
  if (e === 'ERR_UNSAFE_PORT') return `${site} uses a port the browser never opens, so the page was not loaded.${tail}`
  if (e === 'ERR_BLOCKED_BY_CLIENT' || e === 'ERR_BLOCKED_BY_RESPONSE' || e === BLOCKED_BY_ACIRA) return `The browser blocked ${site}, so the page was not loaded.${tail}`
  if (e === 'RENDER_PROCESS_GONE') return `The page of ${site} crashed while it loaded, so it never loaded.${tail}`
  return `${site} could not be loaded.${tail}`
}

/** The HTTP status a navigation error carried ("… (HTTP 503)"), if any. */
export function loadStatusOf(text: string | undefined): number | undefined {
  const m = /\(HTTP (\d{3})\)/.exec(text ?? '')
  return m ? Number(m[1]) : undefined
}

/** What the model is told after the sentence: no loop. */
const NO_LOOP = ' Do not try this address again in a loop: tell the person that the page did not load, or try it once more later.'

export function neverLoadedFor(host: BrowserHost, tabId: TabId): string | undefined {
  const f = stateOf.get(host)?.tabs.get(tabId)
  return f ? neverLoadedSentence(f.site, f.error, f.status) + NO_LOOP : undefined
}
/** The sentence of the last page of this run that never loaded (the agent closed its tab): what a page tool says when the run has no tab left to act on. */
export function lastNeverLoaded(ctx: ToolContext): string | undefined {
  return stateOf.get(ctx.host)?.lastByRun.get(ctx.runId)
}
export function clearNeverLoaded(host: BrowserHost, tabId: TabId): void {
  stateOf.get(host)?.tabs.delete(tabId)
}

function addressKey(runId: string, url: string): string {
  try {
    const u = new URL(url)
    return `${runId}|${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`
  } catch {
    return `${runId}|${url}`
  }
}

/** A third identical open in the same run is refused with the same sentence, without trying again. */
export function refusedRepeatOpen(ctx: ToolContext, url: string): string | undefined {
  const n = state(ctx.host).opens.get(addressKey(ctx.runId, url)) ?? 0
  if (n < SAME_ADDRESS_FAILURES) return undefined
  return neverLoadedSentence(siteOfAddress(url)) + NO_LOOP
}

/** The load error name out of a protocol error text ("net::ERR_NAME_NOT_RESOLVED"). */
export function loadErrorName(text: string | undefined): string | undefined {
  const m = /\b(ERR_[A-Z0-9_]+)\b/.exec(text ?? '')
  return m?.[1]
}

export type LoadOutcome<T> =
  | { loaded: true; value: T | undefined; retried: boolean }
  | { loaded: false; site: string; error?: string; blocked?: boolean; /** F10: the tab was closed while the page loaded (the site was never judged): see tabClosedWhileLoading */ gone?: boolean; /** the HTTP status the site answered with, when one is known (an error page) */ status?: number }

/**
 * Agent review F10 (17 Dec 2026): the tab went away while its page was loading (the person closed it). Before, this was reported as "<site> did not answer. The page never loaded.",
 * with the chat notice and the address counted as failing (a third open was refused): the site was never at fault. Nothing is remembered about the address or the tab.
 */
export function tabClosedWhileLoading(tabId: TabId, site: string): string {
  return `Tab ${tabId} was closed while ${site} was loading, so the step ended there and nothing more was done in it. If the page is still needed, open it again (tabs open).`
}

/**
 * Runs `begin` (the navigation: Page.navigate, location.replace from the page, a reload) and waits for the SHELL to say a navigation committed. `begin` may be undefined when the tab was just
 * opened on the address itself (the navigation is already under way: `fresh`). A host without armLoad cannot tell: `begin` runs once and its own result stands (the old behaviour).
 */
export async function loadWithRetry<T>(
  ctx: ToolContext,
  tabId: TabId,
  url: string,
  begin: ((signal: AbortSignal) => Promise<T>) | undefined,
  opts: { fresh?: boolean; stop?: () => Promise<void>; resend?: boolean; /** F8: true once the address turned into a download (nothing will ever commit): the wait ends and the address is never sent again. */ fileAnswered?: () => boolean } = {},
): Promise<LoadOutcome<T>> {
  const site = siteOfAddress(url)
  const fileAnswered = (): boolean => {
    try {
      return opts.fileAnswered?.() === true
    } catch {
      return false // a probe that cannot say never ends a load
    }
  }
  const probe = ctx.host.armLoad ? await ctx.host.armLoad(tabId, { fresh: opts.fresh === true }) : undefined
  if (!probe) {
    const value = begin && !opts.fresh ? await begin(ctx.signal) : undefined // a host that cannot tell: the old behaviour, a tab opened on the address itself is not navigated again
    return { loaded: true, value, retried: false }
  }
  let watch: LoadWatch = probe
  let lastError: string | undefined
  let lastStatus: number | undefined
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 1) watch = (await ctx.host.armLoad!(tabId, { fresh: false })) ?? watch
      const ac = new AbortController() // the navigation's own signal
      const waitAc = new AbortController() // ends the wait early when the navigation call itself failed
      const relay = () => { ac.abort(); waitAc.abort() }
      ctx.signal.addEventListener('abort', relay, { once: true })
      let beginError: unknown
      // R101 amzfix T1: `begin` is sent a second time ONLY for a plain address load (`resend`). A reload, back or forward can re-send a form (a POST): it gets its one send; the second window only waits longer.
      const started: Promise<T | undefined> =
        (attempt === 0 && opts.fresh) || (attempt === 1 && !opts.resend)
          ? Promise.resolve(undefined)
          : begin
            ? begin(ac.signal).catch((e: unknown) => { beginError = e; if (loadErrorName(e instanceof Error ? e.message : undefined) || isStayedOnPage(e) || isAnsweredWithFile(e)) waitAc.abort(); return undefined }) // only a definitive load error (or F3: the page asked to stay and did; F8: the address is a file) ends the wait early: any other failure of the call leaves the tab's own events to decide
            : Promise.resolve(undefined)
      // F8: a download the page began is announced on its own (a slow server: after the navigation call already returned): the wait ends then too
      const filePoll = opts.fileAnswered ? setInterval(() => { if (fileAnswered()) waitAc.abort() }, 100) : undefined
      try {
        const verdict = await watch.wait(LOAD_COMMIT_MS, waitAc.signal).finally(() => { if (filePoll) clearInterval(filePoll) })
        if (verdict.state === 'aborted' && !ctx.signal.aborted) ctx.host.noteLoad?.(tabId, 'gave_up', `wait ended early: ${beginError instanceof Error ? beginError.message.slice(0, 80) : 'no error'} (attempt ${attempt + 1})`)
        if (ctx.signal.aborted) throw new CdpToolError('cancelled', 'Stopped before the page loaded.')
        if (verdict.state === 'committed') {
          const value = await started
          if (beginError instanceof CdpToolError && beginError.code !== 'navigation_failed') throw beginError
          if (attempt === 1) ctx.host.noteLoad?.(tabId, 'retried_ok')
          return { loaded: true, value, retried: attempt === 1 }
        }
        // the address answered with a file, not a page (ERR_ABORTED): that is the download path of the tool, not a page that never loaded
        if (beginError instanceof CdpToolError && /ERR_ABORTED/.test(beginError.message)) throw beginError
        // F3: the page asked "Leave this page?" and stayed: nothing was sent and the tab is fine; not a page that never loaded, and not tried again
        if (isStayedOnPage(beginError)) throw beginError
        // F8: the address is a file: the browser has it as a download; sending it again would download it twice
        if (isAnsweredWithFile(beginError)) throw beginError
        if (fileAnswered()) throw new AnsweredWithFileError(url)
        if (verdict.state === 'gone') { ctx.host.noteLoad?.(tabId, 'gave_up', 'tab closed'); return { loaded: false, site, gone: true, ...(lastError ? { error: lastError } : {}) } }
        // the true reason may need the navigation's own error (it carries the HTTP status of an error page): a failed load waits a moment for it
        if (verdict.state === 'failed' && beginError === undefined) await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 500))])
        lastError = verdict.error?.name ?? loadErrorName(beginError instanceof Error ? beginError.message : undefined) ?? lastError
        lastStatus = loadStatusOf(beginError instanceof Error ? beginError.message : undefined) ?? lastStatus
        if (verdict.error?.name === BLOCKED_BY_ACIRA) { ctx.host.noteLoad?.(tabId, 'gave_up', `blocked by Acira (attempt ${attempt + 1})`); return { loaded: false, site, error: lastError, blocked: true } }
        ac.abort()
        if (attempt === 0 && !opts.resend && verdict.state === 'timeout') continue // not resendable: the load is left running for a second window
        if (opts.stop) await opts.stop().catch(() => undefined)
        else await ctx.host.stopLoading?.(tabId).catch(() => undefined)
        if (attempt === 0) ctx.host.noteLoad?.(tabId, 'retry', lastError)
      } finally {
        ctx.signal.removeEventListener('abort', relay)
        ac.abort()
      }
    }
  } finally {
    watch.dispose()
    probe.dispose()
  }
  ctx.host.noteLoad?.(tabId, 'gave_up', lastError)
  return { loaded: false, site, ...(lastError ? { error: lastError } : {}), ...(lastStatus !== undefined ? { status: lastStatus } : {}) }
}

/**
 * The end of a page that never loaded: remembers the tab (every page tool on it answers at once with the reason), counts the address (a third identical open is refused), tells the person ONE plain line
 * in the chat, and returns the sentence the model gets.
 */
export function reportNeverLoaded(
  ctx: ToolContext,
  tabId: TabId,
  url: string,
  site: string,
  error?: string,
  more: {
    status?: number
    /**
     * The team's ruling (17 Dec 2026, review open item O2): the tab still shows its earlier, working page (the failed load was stopped and the old document stayed): the tools keep
     * working on it, so the tab is NOT marked as never loaded; the sentence says where it is. Absent = the tab shows no page of its own (a new tab, a blank or error page): marked.
     */
    stillShows?: string
  } = {},
): string {
  const s = state(ctx.host)
  const sentence = neverLoadedSentence(site, error, more.status)
  if (more.stillShows === undefined) s.tabs.set(tabId, { site, ...(error ? { error } : {}), ...(more.status !== undefined ? { status: more.status } : {}) })
  else s.tabs.delete(tabId)
  s.lastByRun.set(ctx.runId, sentence + NO_LOOP)
  const key = addressKey(ctx.runId, url)
  s.opens.set(key, (s.opens.get(key) ?? 0) + 1)
  // the chat line: the same site and error as before, plus the reason as a short key the panel can word (true reason, the team's ruling)
  ctx.notice?.('notice.page_never_loaded', { site, ...(error ? { error } : {}), reason: loadReasonKey(error), ...(more.status !== undefined ? { status: more.status } : {}) })
  return sentence + (more.stillShows !== undefined ? ` The tab still shows its earlier page (${more.stillShows}) and can be used as it is.` : '') + NO_LOOP
}

/** The reason of a load failure as a short, fixed key (for the chat line; never page text). */
export function loadReasonKey(error?: string): string {
  const e = (error ?? '').replace(/^net::/, '')
  if (!e || /^ERR_(CONNECTION_)?TIMED_OUT$/.test(e)) return 'no_answer'
  if (e === 'ERR_TOO_MANY_REDIRECTS') return 'redirect_loop'
  if (e === 'ERR_HTTP_RESPONSE_CODE_FAILURE' || e === 'ERR_INVALID_RESPONSE') return 'error_page'
  if (e === 'ERR_EMPTY_RESPONSE') return 'empty'
  if (e === 'ERR_CONNECTION_REFUSED') return 'refused'
  if (e === 'ERR_CONNECTION_RESET' || e === 'ERR_CONNECTION_CLOSED' || e === 'ERR_CONNECTION_ABORTED') return 'broken_off'
  if (e === 'ERR_NAME_NOT_RESOLVED' || e === 'ERR_NAME_RESOLUTION_FAILED') return 'not_found'
  if (e === 'ERR_INTERNET_DISCONNECTED' || e === 'ERR_NETWORK_CHANGED') return 'offline'
  if (/^ERR_CERT_|^ERR_SSL_/.test(e)) return 'insecure'
  if (e === 'ERR_UNSAFE_PORT' || e === 'ERR_BLOCKED_BY_CLIENT' || e === 'ERR_BLOCKED_BY_RESPONSE' || e === BLOCKED_BY_ACIRA) return 'blocked'
  if (e === 'RENDER_PROCESS_GONE') return 'crashed'
  return 'failed'
}

/** An address the tab can be used on as it is: a web page (not blank, not an error page, not the agent layer's holding page). */
export function isWorkingPage(url: string | undefined): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url) && !/\/acira-agent-inert/.test(url)
}
