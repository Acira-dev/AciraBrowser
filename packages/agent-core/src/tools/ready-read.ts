// SPDX-License-Identifier: AGPL-3.0-only
// Read the page's accessibility outline only once the document has something in it. Right after a click-navigation the old
// document is gone and the new one has not rendered: an immediate snapshot prints "(empty page)" and the model concludes the page is
// blank (or acts on refs that no longer exist). So a read that finds nothing waits for the document to become usable
// (DOMContentLoaded + quiet DOM + no script/XHR in flight, cap 3 s) and reads again for a moment longer. Read-only.

import { waitForInteractive } from '../cdp/interactive-wait'
import type { PageSession } from '../cdp/page-sessions'
import { delay } from '../cdp/protocol'
import { waitForLoadingDone } from '../cdp/settle'

/** Longest the extra waiting may take in total (a page that really is empty pays this once, never a hang). */
export const READY_READ_MAX_MS = 3_000

export const isEmptyOutline = (text: string | undefined): boolean => {
  const t = (text ?? '').trim()
  return t === '' || t === '(empty page)'
}

export interface ReadyReadOptions {
  signal?: AbortSignal
  /**
   * The caller knows content is expected (a snapshot; the read right after a navigation). Without it an empty result is returned as
   * is: "no change" on an in-page diff is a normal answer.
   */
  expectContent: boolean
  /** EXEC5a 3: called once with whether a loading indicator / running animation was still there after the bounded wait before the read (a snapshot says so) */
  onBusy?: (busy: boolean) => void
}

/** The longest a snapshot waits for spinners / skeletons / animations to finish before it reads (Skyvern page.py 554-707; EXEC5a 3). */
export const LOADING_READ_MAX_MS = 1_500

/**
 * `read` is a snapshot or a diff read of `page`. The result's text decides: empty while the document is loading or has just been
 * replaced means "not rendered yet", so wait and read again (each later read of a diff compares against the empty one before it,
 * i.e. returns the whole new page).
 */
export async function readWhenRendered<T extends { text: string; url?: string; afterUrl?: string }>(
  page: PageSession,
  read: () => Promise<T>,
  opts: ReadyReadOptions,
): Promise<T> {
  const startedAt = Date.now()
  const remaining = () => READY_READ_MAX_MS - (Date.now() - startedAt)
  // A document that is on its way has no outline worth reading yet.
  if (opts.expectContent && page.anyFrameLoading) {
    await waitForInteractive(page, { signal: opts.signal, maxMs: READY_READ_MAX_MS })
  }
  // a page that shows a spinner or a skeleton has not finished: read after it goes (bounded; a permanent decoration is remembered and costs the wait once)
  if (opts.expectContent && !opts.signal?.aborted) opts.onBusy?.((await waitForLoadingDone(page.api, LOADING_READ_MAX_MS, opts.signal)).busy)
  let out = await page.retryRead(read)
  if (!opts.expectContent) return out
  for (let round = 0; isEmptyOutline(out.text) && remaining() > 0 && !opts.signal?.aborted; round++) {
    if ((out.afterUrl ?? out.url) === 'about:blank') break
    if (round === 0) await waitForInteractive(page, { signal: opts.signal, maxMs: Math.max(200, remaining()) })
    else await delay(Math.min(200, Math.max(0, remaining())))
    out = await page.retryRead(read)
  }
  // Still nothing after waiting for the document: on some heavy SPAs (YouTube, measured live) the renderer's accessibility tree for the NEW
  // document stays at the bare root until accessibility is switched on again; the tree then arrives within a moment. One nudge, a short
  // wait, two more looks. A page that really is empty pays ~0.5 s once (and only when it was empty already).
  if (isEmptyOutline(out.text) && !opts.signal?.aborted && (out.afterUrl ?? out.url) !== 'about:blank') {
    await page.api.Accessibility.enable().catch(() => undefined)
    for (let round = 0; round < 2 && isEmptyOutline(out.text) && !opts.signal?.aborted; round++) {
      await delay(250)
      out = await page.retryRead(read)
    }
  }
  return out
}
