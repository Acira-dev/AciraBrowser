// SPDX-License-Identifier: AGPL-3.0-only
// "Is the page usable yet?" (parity audit #6). Waiting for the load event is the wrong question: one slow image, a chat
// widget or an analytics beacon keeps `readyState` at "interactive" for many seconds while the content the agent needs has
// been on screen for a long time. A page counts as usable when
//   1. its document is past DOMContentLoaded (readyState is not "loading"),
//   2. the DOM stopped mutating for ~300 ms (a framework finished its first render; capped at 1.5 s so an animated page
//      cannot hold the wait), and
//   3. no script/stylesheet/XHR/fetch/document request younger than 4 s is still in flight (images, fonts, media, sockets
//      and anything older than that - long polls, hung beacons - are ignored on purpose).
// The whole wait is capped (8 s by default); a page that is not usable by then is reported as `settled: false` so the tool
// can say "still loading" instead of blocking for 30 s. Read-only: a MutationObserver (settle.ts) and CDP Network events.

import type { PagePort } from './page-port'
import { delay, type ProtocolApi } from './protocol'
import { waitForQuiet, waitForTextStable } from './settle'

export const INTERACTIVE_MAX_MS = 8_000
export const INTERACTIVE_QUIET_MS = 300
/** EFF-U10: the bounded network hold of a page the engine walks to itself (extract over several addresses): DOM ready and quiet, then at most this long for requests in flight. */
export const QUICK_SETTLE_NETWORK_MS = 1_500
/** Longest a single DOM-quiet wait may take (an animated page never goes quiet). */
const QUIET_CAP_MS = 1_500
/** SPEED1: a read-only walk page (quick settle) is usable when its TEXT has been unchanged this long (the DOM of a busy shop page never goes quiet) ... */
export const QUICK_TEXT_STABLE_MS = 300
/** ... bounded by this, counted from the moment the document is past DOMContentLoaded (instead of the DOM-quiet cap plus the network hold, 3 s together). */
export const QUICK_TEXT_MAX_MS = 2_000
/** A request in flight longer than this no longer holds the wait (long polls, hung beacons). */
export const NETWORK_BLOCK_MS = 4_000
const TRACKED_TYPES = new Set(['Document', 'Stylesheet', 'Script', 'XHR', 'Fetch'])

/** Tracks the requests that decide whether a page is "network quiet". Start it BEFORE the action that loads the page. */
/** EXEC4 B: the request types that are evidence of what an action did (nanobrowser evidence.ts: Document / XHR / Fetch), and the age after which an in-flight one no longer holds the wait (browser-use ax.py settle: 1.5 s). */
const EVIDENCE_TYPES = new Set(['Document', 'XHR', 'Fetch'])
export const REQUEST_FRESH_MS = 1_500

export interface WatchedRequest {
  method: string
  url: string
  done: boolean
}

export class NetworkWatch {
  private readonly inflight = new Map<string, { since: number }>()
  /** EXEC4 B: the Document / XHR / Fetch requests the page started since the watch began (their method, address and whether they finished) */
  private readonly log = new Map<string, WatchedRequest & { since: number }>()
  private offs: Array<() => void> = []
  private stopped = false
  /** SPEED1: the HTTP status of the first document response since the watch began (the page's own document; 429 / 403 / 5xx tell a walk that the site is pushing back). */
  documentStatus: number | undefined

  private constructor(private readonly session: ProtocolApi) {}

  /** Undefined when the Network domain cannot be enabled (the wait then ignores the network). */
  static async start(session: ProtocolApi): Promise<NetworkWatch | undefined> {
    const watch = new NetworkWatch(session)
    try {
      watch.offs = [
        session.Network.on('requestWillBeSent', (p: { requestId?: string; type?: string; request?: { url?: string; method?: string } }) => {
          if (p?.requestId && EVIDENCE_TYPES.has(String(p.type ?? '')) && !/^chrome-extension:/i.test(String(p.request?.url ?? ''))) watch.log.set(p.requestId, { method: String(p.request?.method ?? 'GET'), url: String(p.request?.url ?? ''), done: false, since: Date.now() })
          if (!p?.requestId || !TRACKED_TYPES.has(String(p.type ?? ''))) return
          // The PDF viewer is an extension page (chrome-extension://...) loaded into the tab that never "finishes" like a site does:
          // counting it made every navigate to a PDF wait the full NETWORK_BLOCK_MS (4 s).
          if (/^chrome-extension:/i.test(String(p.request?.url ?? ''))) return
          watch.inflight.set(p.requestId, { since: Date.now() })
        }),
        // A PDF navigation is streamed to the viewer plugin: its response arriving is the end of the request.
        session.Network.on('responseReceived', (p: { requestId?: string; type?: string; response?: { mimeType?: string; status?: number } }) => {
          if (watch.documentStatus === undefined && p?.type === 'Document' && typeof p.response?.status === 'number') watch.documentStatus = p.response.status
          if (p?.requestId && p.type === 'Document' && /^application\/pdf\b/i.test(String(p.response?.mimeType ?? ''))) watch.inflight.delete(p.requestId)
        }),
        session.Network.on('loadingFinished', (p: { requestId?: string }) => {
          if (p?.requestId) {
            watch.inflight.delete(p.requestId)
            const r = watch.log.get(p.requestId)
            if (r) r.done = true
          }
        }),
        session.Network.on('loadingFailed', (p: { requestId?: string }) => {
          if (p?.requestId) {
            watch.inflight.delete(p.requestId)
            const r = watch.log.get(p.requestId)
            if (r) r.done = true
          }
        }),
      ]
      await session.Network.enable({})
      return watch
    } catch {
      for (const off of watch.offs.splice(0)) off()
      return undefined
    }
  }

  /** True while a tracked request younger than NETWORK_BLOCK_MS is still in flight. */
  get busy(): boolean {
    const now = Date.now()
    for (const r of this.inflight.values()) if (now - r.since < NETWORK_BLOCK_MS) return true
    return false
  }

  /** EXEC4 B: the page's own requests (XHR / fetch / document) started since the watch began, oldest first. */
  get requests(): WatchedRequest[] {
    return [...this.log.values()].map(({ method, url, done }) => ({ method, url, done }))
  }

  /** EXEC4 B: how many of those started and have not finished, counting only those younger than REQUEST_FRESH_MS (older ones are long polls / hung beacons). */
  pendingInPage(): number {
    const now = Date.now()
    let n = 0
    for (const r of this.log.values()) if (!r.done && now - r.since < REQUEST_FRESH_MS) n++
    return n
  }

  get pendingCount(): number {
    return this.inflight.size
  }

  /**
   * Stops watching. The Network.disable is NOT awaited: when the action opened a confirm()/prompt() the page is frozen and the
   * command would only be answered after the dialog is (it was measured to hold the whole act call for the 20 s command deadline).
   * CDP keeps commands in order, so a later Network.enable still comes after it.
   */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    for (const off of this.offs.splice(0)) off()
    this.inflight.clear()
    void this.session.Network.disable({}).catch(() => undefined)
  }
}

export interface InteractiveOptions {
  signal?: AbortSignal
  /** Overall cap (default 8 s). */
  maxMs?: number
  /** DOM-quiet window (default 300 ms). */
  quietMs?: number
  /** Network tracker started before the action; without it only the document and DOM are checked. */
  watch?: NetworkWatch
  /**
   * EFF-U10: the longest the wait holds for requests in flight once the document is past DOMContentLoaded and the DOM is quiet. Absent = until they finish or age out, up to the overall cap (as before). A shop page that
   * keeps starting beacons and XHRs is never "network quiet": the wait ran to the 8 s cap on every page of an extract walk.
   */
  networkMaxMs?: number
}

export interface InteractiveResult {
  /** True when the page reached "usable" before the cap. */
  settled: boolean
  waitedMs: number
  reason: 'ready' | 'timeout' | 'aborted'
  /** SPEED1: the HTTP status of the page's own document, when the network watch saw it. */
  documentStatus?: number
}

async function readyState(session: ProtocolApi): Promise<string> {
  try {
    const result = await session.Runtime.evaluate({ expression: 'document.readyState', returnByValue: true })
    return String(result?.result?.value ?? '')
  } catch {
    // Execution context torn down mid-navigation: the answer is "not yet".
    return ''
  }
}

/** Waits until the current document is usable (see the file header). Never throws for a page that is slow or gone. */
export async function waitForInteractive(page: PagePort, opts: InteractiveOptions = {}): Promise<InteractiveResult> {
  const started = Date.now()
  const deadline = started + (opts.maxMs ?? INTERACTIVE_MAX_MS)
  const done = (settled: boolean, reason: InteractiveResult['reason']): InteractiveResult => ({
    settled,
    reason,
    waitedMs: Date.now() - started,
    ...(opts.watch?.documentStatus !== undefined ? { documentStatus: opts.watch.documentStatus } : {}),
  })
  let session: ProtocolApi
  try {
    session = (await page.getSession()).session
  } catch {
    return done(false, 'timeout')
  }
  await delay(30)
  let round = 0
  let quietFailures = 0
  let netEnd: number | undefined
  while (true) {
    if (opts.signal?.aborted) return done(false, 'aborted')
    if (Date.now() >= deadline) return done(false, 'timeout')

    const state = await readyState(session)
    if (state === '' || state === 'loading') {
      await delay(40)
      continue
    }

    const remaining = deadline - Date.now()
    // SPEED1: the page of a read-only walk (networkMaxMs given: extract over several addresses) is usable when its text stopped changing, with a hard cap. No DOM-quiet wait, no network hold: neither ever
    // came on a busy shop page and each ran to its cap (1.5 s + 1.5 s per page). The read that follows runs the same checks on the same content it reads; a page that cannot be measured this way (no
    // page function, context gone) takes the waits below as before.
    if (opts.networkMaxMs !== undefined && !opts.signal?.aborted) {
      const waited = await waitForTextStable(session, { stableMs: QUICK_TEXT_STABLE_MS, maxMs: Math.max(50, Math.min(QUICK_TEXT_MAX_MS, remaining)) }, opts.signal)
      if (opts.signal?.aborted) return done(false, 'aborted') // STOP2
      if (waited !== undefined) return done(true, 'ready')
    }
    const quiet = await waitForQuiet(
      session,
      { quietMs: round === 0 ? (opts.quietMs ?? INTERACTIVE_QUIET_MS) : 100, maxMs: Math.max(50, Math.min(QUIET_CAP_MS, remaining)) },
      opts.signal,
    )
    round++
    if (opts.signal?.aborted) return done(false, 'aborted') // STOP2: Stop ends the wait now, not at the network hold or the next round
    // The context vanished: another navigation started under us. Start over on the new document. (Three failures in a row mean
    // the page cannot be observed this way at all: go on with what the document state and the network say.)
    if (!quiet && ++quietFailures < 3) {
      await delay(40)
      continue
    }

    if (opts.watch?.busy) {
      // Wait for the requests to finish (or age out), then give the page one short quiet window to render the answer.
      // EFF-U10: with networkMaxMs the hold is bounded from the FIRST time the network was seen busy on a quiet DOM: past it the page is usable as it stands (a read that finds it empty waits for it, readWhenRendered).
      if (opts.networkMaxMs !== undefined) netEnd ??= Date.now() + opts.networkMaxMs
      const until = netEnd !== undefined ? Math.min(deadline, netEnd) : deadline
      while (opts.watch.busy && Date.now() < until && !opts.signal?.aborted) await delay(40)
      if (netEnd !== undefined && opts.watch.busy && Date.now() >= netEnd && !opts.signal?.aborted) return done(true, 'ready')
      continue
    }
    return done(true, 'ready')
  }
}

/**
 * After an action started a navigation (frameStartedLoading) the NEW document may not have committed yet, and the old one
 * still reports readyState "complete": waiting for "usable" right away would return on the page that is going away. Waits
 * (<= maxMs, default 5 s) until the main frame's document changed, or its load ended without changing it (a same-document
 * navigation, a download, an aborted load). documentId is the observer's "<frameId>:<loaderId>".
 */
export async function waitForCommit(
  page: PagePort,
  opts: { beforeDocumentId?: string; isLoading: () => boolean; signal?: AbortSignal; maxMs?: number },
): Promise<boolean> {
  const deadline = Date.now() + (opts.maxMs ?? 5_000)
  let session: ProtocolApi
  try {
    session = (await page.getSession()).session
  } catch {
    return false
  }
  while (Date.now() < deadline && !opts.signal?.aborted) {
    const tree = await session.Page.getFrameTree().catch(() => undefined)
    const frame = tree?.frameTree?.frame
    const docId = frame?.loaderId ? `${frame.id}:${frame.loaderId}` : undefined
    if (opts.beforeDocumentId && docId && docId !== opts.beforeDocumentId) return true
    if (!opts.isLoading()) return false
    await delay(60)
  }
  return false
}

/** Plain note for a tool result when the page was not usable within the cap (never contains page text). */
export const STILL_LOADING_NOTE =
  'The page is still loading (it did not become usable within 8 seconds); its content may be incomplete. Use the wait tool or take a snapshot again in a moment.'
