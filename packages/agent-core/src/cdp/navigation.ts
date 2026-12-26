// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/navigation.ts, AGPL-3.0-or-later; modified for Acira.
import { CdpToolError, type WriteGate } from './errors'
import { type InteractiveResult, NetworkWatch, waitForInteractive } from './interactive-wait'
import type { PagePort } from './page-port'
import { delay, type ProtocolApi } from './protocol'

const LOAD_TIMEOUT_MS = 30_000

/** A dialog the page showed, as the tab's dialog gate recorded it (cdp/dialogs.ts DialogRecord): what a navigation needs to know about "Leave this page?". */
export interface AnsweredDialog {
  type: string
  handledAs: 'accepted' | 'dismissed'
  at: number
}

/**
 * Agent review F3 (17 Dec 2026): the page asked "Leave this page?" (beforeunload: it may hold changes that are not saved) and the dialog gate answered "stay", as it always
 * does (cdp/dialogs.ts). The navigation then never happens, and Chromium only says net::ERR_ABORTED (Page.navigate) or nothing at all (from the page, a reload, back).
 * Before this, that read as a broken site, and with the shell's load watch as "<site> did not answer. The page never loaded." after 2 x 12 s, with the tab marked as never
 * loaded for the rest of the run. A plain refusal instead: nothing was sent, the tab is where it was and still usable.
 */
export class StayedOnPageError extends CdpToolError {
  readonly stayed = true
  constructor(what: string) {
    super(
      'navigation_failed',
      `The page asked whether to leave it (it may hold changes that are not saved yet), and Acira stays on such a page: ${what}. Nothing was sent; the page you are on is unchanged. To go elsewhere, finish (save or send) what this page holds first, or open the address in a new tab.`,
      false,
    )
    this.name = 'StayedOnPageError'
  }
}

export function isStayedOnPage(error: unknown): error is StayedOnPageError {
  return error instanceof CdpToolError && (error as { stayed?: unknown }).stayed === true
}

/**
 * Agent review F8 (17 Dec 2026): the address answered with a FILE, not a page (Content-Disposition: attachment, a zip): the browser takes it as a download and the tab keeps its page.
 * Nothing ever commits, so before this it read as "net::ERR_ABORTED" (retryable), or, with the shell's load watch, as a page that never loaded: the address was SENT AGAIN (a second
 * download) and the tab was locked out. The tool reports the file instead (with what the browser's downloads did with it) and never fetches it twice.
 */
export class AnsweredWithFileError extends CdpToolError {
  readonly fileAnswer = true
  constructor(readonly address: string) {
    super('navigation_failed', `${address} is a file, not a page: the browser takes it as a download.`, false)
    this.name = 'AnsweredWithFileError'
  }
}

export function isAnsweredWithFile(error: unknown): error is AnsweredWithFileError {
  return error instanceof CdpToolError && (error as { fileAnswer?: unknown }).fileAnswer === true
}

/** Polls readyState until the document is complete (or times out). */
export async function waitForLoad(
  session: ProtocolApi,
  timeout = LOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeout
  await delay(50)
  while (Date.now() < deadline) {
    if (signal?.aborted) return false
    try {
      const result = await session.Runtime.evaluate({
        expression: 'document.readyState',
        returnByValue: true,
      })
      if (result.result?.value === 'complete') return true
    } catch {
      // Execution context torn down mid-navigation — expected; keep polling.
    }
    await delay(150)
  }
  return false
}

/** The document's own address (empty when no document answers, e.g. in the middle of a navigation). */
async function currentHref(session: ProtocolApi): Promise<string> {
  try {
    const result = await session.Runtime.evaluate({ expression: 'location.href', returnByValue: true })
    return typeof result.result?.value === 'string' ? result.result.value : ''
  } catch {
    return ''
  }
}

/**
 * R101 P3: first characters of the expression a renderer-initiated navigation runs. The browser host recognises it in the page-debugger transport and counts it as the agent's own action
 * (already decided by the policy layer), exactly like its mouse and keyboard input, so the page-navigation gate does not judge it a second time as a page navigating by itself.
 */
export const AGENT_NAVIGATION_MARK = '/*acira:agent-navigation*/'

async function mainLoaderId(session: ProtocolApi): Promise<string | undefined> {
  try {
    const tree = await session.Page.getFrameTree()
    return tree?.frameTree?.frame?.loaderId as string | undefined
  } catch {
    return undefined
  }
}

/**
 * Page.navigate / navigateToHistoryEntry / reload answer before the new document commits, so a readyState poll
 * issued straight away can read the OLD document as "complete" and return early. Wait for the main frame's
 * loaderId to change (to `expected` when known) first, then for the page to become usable: DOMContentLoaded + a quiet
 * DOM + no script/XHR request in flight (interactive-wait.ts, capped at 8 s) instead of the full load event, which one
 * slow image can hold for tens of seconds (parity #6).
 */
async function waitForCommitThenInteractive(
  page: PagePort,
  session: ProtocolApi,
  opts: { before?: string; expected?: string; /** F3 / F8: the page asked "Leave this page?" and stayed, or the address became a download: when nothing committed, the step ends with this error at once. */ stayed?: () => CdpToolError | undefined },
  signal?: AbortSignal,
  watch?: NetworkWatch,
  networkMaxMs?: number,
): Promise<InteractiveResult> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && !signal?.aborted) {
    const now = await mainLoaderId(session)
    if (opts.expected ? now === opts.expected : now !== undefined && now !== opts.before) break
    const stayed = opts.stayed?.()
    if (stayed) throw stayed
    // History/fragment navigations that stay in the same document never change the loaderId.
    if (!opts.expected && Date.now() > deadline - 2_500) break
    await delay(80)
  }
  const stayed = opts.stayed?.()
  if (stayed && !opts.expected && (await mainLoaderId(session)) === opts.before) throw stayed
  return waitForInteractive(page, { signal, watch, ...(networkMaxMs !== undefined ? { networkMaxMs } : {}) })
}

export interface NavigationHistory {
  currentIndex: number
  entries: Array<{ id: number; url: string; title?: string }>
}

/** Navigation for a single page: url / reload / back / forward, each awaiting load. */
export class Navigation {
  constructor(
    private readonly page: PagePort,
    /** F3: the dialogs the tab's gate answered so far (PageSession.dialogs); absent = never known (a navigation then reports what Chromium says). */
    private readonly dialogs: () => readonly AnsweredDialog[] = () => [],
    /** F8: the downloads the tab's page began (PageSession.downloads, Page.downloadWillBegin); absent = never known. */
    private readonly downloads: () => ReadonlyArray<{ at: number }> = () => [],
  ) {}

  /** F3 / F8: the error to end the step with when, since `since`, a "Leave this page?" was answered "stay", or the address turned into a download (`address`). */
  private stayedSince(since: number, what: string, address?: string): () => CdpToolError | undefined {
    return () => {
      if (this.dialogs().some((d) => d.type === 'beforeunload' && d.handledAs === 'dismissed' && d.at >= since)) return new StayedOnPageError(what)
      if (address !== undefined && this.downloads().some((d) => d.at >= since)) return new AnsweredWithFileError(address)
      return undefined
    }
  }

  /**
   * Navigates the main frame. Throws navigation_failed when Chrome reports an error (DNS, refused, blocked).
   * Resolves once the page is usable (settled=false when it is still loading after the 8 s cap).
   */
  async goto(url: string, gate?: WriteGate, signal?: AbortSignal, opts?: { fromRenderer?: boolean; replace?: boolean; networkMaxMs?: number }): Promise<InteractiveResult> {
    const { session } = await this.page.getSession()
    const watch = await NetworkWatch.start(session)
    try {
      if (opts?.fromRenderer) return await this.gotoFromRenderer(session, url, gate, signal, watch, opts.replace === true, opts.networkMaxMs)
      const since = Date.now()
      gate?.()
      const result = await session.Page.navigate({ url })
      if ((result as { isDownload?: unknown } | undefined)?.isDownload === true) throw new AnsweredWithFileError(url) // F8
      if (result?.errorText) {
        const stayed = this.stayedSince(since, `${url} was not opened in this tab`, url)()
        if (stayed) throw stayed
        throw new CdpToolError(
          'navigation_failed',
          `Navigation to ${url} failed: ${result.errorText}${watch?.documentStatus !== undefined && watch.documentStatus >= 400 ? ` (HTTP ${watch.documentStatus})` : ''}`, // the site's answer, for the true reason (tools/tab-load.ts)
          true,
        )
      }
      return await waitForCommitThenInteractive(
        this.page,
        session,
        { expected: result?.loaderId as string | undefined },
        signal,
        watch,
        opts?.networkMaxMs,
      )
    } finally {
      await watch?.stop()
    }
  }

  /**
   * R101 P3 (V19): a navigation the PERSON did not type is opened the way a link on the page would open it: from the page's own document (`location.assign`), so the site
   * sees `Sec-Fetch-Site: cross-site` and no SameSite=Strict cookie, instead of the "address typed in the address bar" of Page.navigate (`none` + Strict cookies).
   * A tab without a web document (a new-tab page, an Acira page, an error page) is first sent to about:blank (nothing is requested), which has no site to impersonate.
   */
  // `replace` (R101 SEC-L2a): the page it leaves is the blank start of a tab the agent just opened (the agent layer's own inert page): the new page takes its history entry, so Back never lands on it.
  private async gotoFromRenderer(session: ProtocolApi, url: string, gate: WriteGate | undefined, signal: AbortSignal | undefined, watch: NetworkWatch | undefined, replace = false, networkMaxMs?: number): Promise<InteractiveResult> {
    let here = await currentHref(session)
    if (!/^https?:/i.test(here) && here !== 'about:blank') {
      const blankBefore = await mainLoaderId(session)
      await session.Page.navigate({ url: 'about:blank' })
      const deadline = Date.now() + 3_000
      while (Date.now() < deadline && !signal?.aborted) {
        if ((await mainLoaderId(session)) !== blankBefore && (await currentHref(session)) === 'about:blank') break
        await delay(60)
      }
      here = await currentHref(session)
    }
    const before = await mainLoaderId(session)
    const since = Date.now()
    gate?.()
    let started
    try {
      started = await session.Runtime.evaluate({ expression: `${AGENT_NAVIGATION_MARK}location.${replace ? 'replace' : 'assign'}(${JSON.stringify(url)})`, returnByValue: true })
    } catch {
      // The execution context goes away when the navigation commits: that is the navigation starting, not a failure.
    }
    if (started?.exceptionDetails) {
      throw new CdpToolError('navigation_failed', `Navigation to ${url} failed: the page refused to leave.`, true)
    }
    const waited = await waitForCommitThenInteractive(this.page, session, { before, stayed: this.stayedSince(since, `${url} was not opened in this tab`, url) }, signal, watch, networkMaxMs)
    if (/^chrome-error:/i.test(await currentHref(session))) {
      throw new CdpToolError('navigation_failed', `Navigation to ${url} failed: the page could not be loaded.${watch?.documentStatus !== undefined && watch.documentStatus >= 400 ? ` (HTTP ${watch.documentStatus})` : ''}`, true)
    }
    return waited
  }

  async reload(gate?: WriteGate, signal?: AbortSignal): Promise<InteractiveResult> {
    const { session } = await this.page.getSession()
    const before = await mainLoaderId(session)
    const watch = await NetworkWatch.start(session)
    try {
      const since = Date.now()
      gate?.()
      await session.Page.reload()
      return await waitForCommitThenInteractive(this.page, session, { before, stayed: this.stayedSince(since, 'the page was not reloaded') }, signal, watch)
    } finally {
      await watch?.stop()
    }
  }

  async history(): Promise<NavigationHistory> {
    const { session } = await this.page.getSession()
    const result = await session.Page.getNavigationHistory()
    return {
      currentIndex: result.currentIndex as number,
      entries: result.entries as NavigationHistory['entries'],
    }
  }

  /** URL a back/forward would land on, or undefined at the end of history. */
  async peek(direction: 'back' | 'forward'): Promise<string | undefined> {
    const history = await this.history()
    const index = history.currentIndex + (direction === 'back' ? -1 : 1)
    return history.entries[index]?.url
  }

  async go(
    direction: 'back' | 'forward',
    gate?: WriteGate,
    signal?: AbortSignal,
  ): Promise<InteractiveResult> {
    const { session } = await this.page.getSession()
    const history = await this.history()
    const target = history.entries[history.currentIndex + (direction === 'back' ? -1 : 1)]
    if (!target) {
      throw new CdpToolError(
        'navigation_failed',
        `No ${direction} entry in this tab's history.`,
      )
    }
    const before = await mainLoaderId(session)
    const watch = await NetworkWatch.start(session)
    try {
      const since = Date.now()
      gate?.()
      await session.Page.navigateToHistoryEntry({ entryId: target.id })
      return await waitForCommitThenInteractive(this.page, session, { before, stayed: this.stayedSince(since, `the tab did not go ${direction}`) }, signal, watch)
    } finally {
      await watch?.stop()
    }
  }
}
