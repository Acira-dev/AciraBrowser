// SPDX-License-Identifier: AGPL-3.0-or-later
// EXEC5a item 5: a step that starts a download says so: file name, size, state (started / finished / failed / cancelled / blocked). Armed BEFORE the step, so a plain click that
// starts a download is reported too (the model used to hear nothing, or "started" only from the download tool).
//
// Ported for Acira from:
//   - Skyvern (https://github.com/Skyvern-AI/skyvern, AGPL-3.0) skyvern/webeye/actions/handler.py lines 1768-1800 (`_register_false_click_download_probe`: a 'download' event on the clicked
//     page or on a popup it spawns during the click window marks the click as a download) and skyvern/forge/sdk/api/files.py lines 1322-1410 (a file that is still being written is
//     "downloading": wait for it, bounded, then report it);
//   - openclaw (https://github.com/openclaw/openclaw, MIT) extensions/browser/src/browser/pw-download-capture.ts lines 31-185: arm the listener first, passive on every act, release it in a
//     finally, and the download is reported with its saved name.
// REBUILT (reasons): the saving is the browser's own download manager (the executable / trial gates, the scans and the save location are the shell's and are NOT touched here); this
// module only asks the host what happened to the items the step started (ToolHost.armDownloads). A host without it falls back to the page's own `downloadWillBegin` events, which can
// say "started" only. File names are page-influenced text: clipped, scrubbed, never an instruction.

import type { DownloadReport, DownloadWatch, TabInfo, ToolContext } from '../contracts'
import type { PageSession } from '../cdp/page-sessions'
import { scrubFor, hasTextScrubber } from './secrets'

/** How long a step waits for an item that was still running (a plain act is quick; the download tool waits longer). */
export const ACT_DOWNLOAD_WAIT_MS = 1_200

const clip = (s: string, n = 80): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
export const CARD_LOOKING = /\d(?:[ -]?\d){12,18}/

const sizeWords = (n: number | undefined): string => {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export interface DownloadNote {
  text: string
  data: { downloads: Array<{ filename: string; size?: number; state: DownloadReport['state'] }> }
  /** at least one item was blocked, failed or cancelled: the model must not say "downloaded" */
  problem: boolean
  /** DL3: the question about this file ended without a saved file: 'declined' (the person said no), 'timed_out', 'stopped' (Stop), 'changed' (the file was not the one shown after the answer) */
  end?: 'declined' | 'timed_out' | 'stopped' | 'changed'
}

const END_WAIT_MS = 15_000
const raceStop = <T extends string>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T | 'stopped'> => {
  if (!signal) return p
  if (signal.aborted) return Promise.resolve('stopped')
  return new Promise((resolve) => {
    const on = (): void => resolve('stopped')
    signal.addEventListener('abort', on, { once: true })
    void p.then(
      (v) => (signal.removeEventListener('abort', on), resolve(v)),
      () => (signal.removeEventListener('abort', on), resolve('stopped')),
    )
  })
}

export class DownloadEvidence {
  private constructor(
    private readonly watch: DownloadWatch | undefined,
    private readonly page: PageSession,
    private readonly beforePage: number,
    private readonly ctx: ToolContext,
    private readonly tabId: string,
  ) {}

  /** Never throws: no host support and no page support simply report nothing. */
  static async arm(ctx: ToolContext, tab: Pick<TabInfo, 'tabId'>, page: PageSession, opts?: { expectUrl?: string; strict?: boolean }): Promise<DownloadEvidence> {
    let watch: DownloadWatch | undefined
    try {
      watch = await ctx.host.armDownloads?.(tab.tabId, opts)
    } catch {
      watch = undefined
    }
    return new DownloadEvidence(watch, page, page.downloads.length, ctx, tab.tabId)
  }

  /**
   * DL3: like finish(), but a download the browser HELD for a question about that very file (the person is being asked at the download event) is a flow: wait for the answer (the runtime's own approval wait: its
   * time-out and Stop), then on Allow start the SAME address once more by the item's own final address as the gate judged it (never press the page's control a second time: a second press can have a second effect).
   * That start only works under the one-time pass the answer left (same tab, final address, real name, kind, size class). An address that cannot be fetched again as a plain GET (blob:, data:, a one-time
   * link, a file the page made by a POST) is not retried blindly: the result says it is allowed but the site hands the file out once, and the next press of the same control uses the pass.
   * Deny / time-out / Stop: nothing saved, nothing pressed again.
   */
  async finishResolved(waitMs: number = ACT_DOWNLOAD_WAIT_MS): Promise<DownloadNote | undefined> {
    let held: DownloadReport | undefined
    try {
      held = ((await this.watch?.report(0)) ?? []).find((d) => d.ask && d.url)
    } catch {
      held = undefined
    }
    if (!held?.ask) return this.finish(waitMs)
    const name = (held.filename || 'the file').replace(/[\r\n]+/g, ' ').slice(0, 80)
    const stop = (end: NonNullable<DownloadNote['end']>, text: string): DownloadNote => ({ text, data: { downloads: [{ filename: name, state: 'blocked' }] }, problem: true, end })
    const outcome = await raceStop(held.ask, this.ctx.signal)
    if (outcome === 'denied') return stop('declined', `The person said no to "${name}", so nothing was saved. Tell them plainly. Do not press it again, and do not fetch that file another way (the download tool included): it was declined.`)
    if (outcome === 'timeout') return stop('timed_out', `The question about "${name}" was not answered in time, so nothing was saved. Tell the person plainly; ask again only if they want the file. Do not fetch it another way meanwhile.`)
    if (outcome !== 'allowed') return stop('stopped', `The run was stopped before the person answered, so "${name}" was not saved.`)
    const again = (): DownloadNote => ({
      text: `The person allowed "${name}", but this site hands that file out only once, so it was not saved yet. Tell them plainly: press the same control once more and it will be saved (their OK stays valid for a couple of minutes).`,
      data: { downloads: [{ filename: name, state: 'blocked' }] },
      problem: true,
    })
    const host = this.ctx.host
    if (!/^https?:\/\//i.test(held.url ?? '') || !host.downloadUrl) return again()
    this.dispose()
    const fresh = await DownloadEvidence.arm(this.ctx, { tabId: this.tabId }, this.page) // the held, cancelled item is not this file's result
    try {
      const r = await host.downloadUrl(this.tabId, held.url!, { noAsk: true }) // DL4 (F5): a file that changed after the answer is refused, never a second card nobody waits for
      if (!r.ok) return r.why === 'not_started' || r.why === 'no_page' ? again() : stop('changed', `"${name}" was not the file the person allowed (it changed after they answered), so nothing was saved. Tell them plainly.`)
      const ended = await fresh.finish(END_WAIT_MS)
      return ended ?? { text: `Download started: ${r.filename || name}. The browser saves it in the person's Downloads folder.`, data: { downloads: [{ filename: r.filename || name, state: 'started' }] }, problem: false }
    } finally {
      fresh.dispose()
    }
  }

  /** What the step started, or undefined when nothing began. `waitMs` bounds the wait for an item still running. */
  async finish(waitMs: number = ACT_DOWNLOAD_WAIT_MS): Promise<DownloadNote | undefined> {
    let items: DownloadReport[] = []
    try {
      items = (await this.watch?.report(waitMs)) ?? []
    } catch {
      items = []
    }
    if (!items.length) {
      // the host cannot say: the page's own announcement is all there is (state "started" only)
      items = this.page.downloads.slice(this.beforePage).map((d) => ({ filename: d.filename ?? '', state: 'started' as const }))
    }
    if (!items.length) return undefined
    // a name the secret scrubber would change, or that carries a card-looking number, is not shown (a file name is page-influenced text and can echo what was typed)
    const scrubber = hasTextScrubber(this.ctx.host) ? (t: string): string => scrubFor(this.ctx.host, t) : (t: string): string => t
    const scrub = (t: string): string => {
      const s = scrubber(t)
      return s !== t || CARD_LOOKING.test(t) ? '(name hidden)' : s
    }
    const shown = items.slice(0, 5).map((d) => {
      const raw = (d.filename || '(unnamed file)').replace(/[\r\n]+/g, ' ')
      const name = clip(scrub(raw))
      const size = sizeWords(d.size)
      const state =
        d.state === 'finished' ? 'finished' : d.state === 'started' ? 'started, not finished yet' : d.state === 'blocked' ? 'blocked by the browser (the person has to allow it)' : d.state === 'cancelled' ? 'cancelled' : 'failed'
      return `"${name}"${size ? ` (${size})` : ''} ${state}`
    })
    // N4/DL7: a file a PRESS started is never declared by the press. The way to save a file is the download tool, but the hint NEVER carries the item's address (the page chose it) and is not given when a question was
    // raised about the item (the person's answer rules): only when nothing was asked
    const hint = items.some((d) => d.state === 'blocked' && !(d as { ask?: unknown }).ask) ? " If the person asked you to save a file, call the download tool with the address of the link they meant (as shown on the page), not by pressing it. Do not download anything the person did not ask for. If a program was blocked that the page started by itself, tell the person plainly that Acira did not save it and that they can press the page's direct download link for the program." : ''
    const more = items.length > 5 ? ` and ${items.length - 5} more` : ''
    const problem = items.some((d) => d.state === 'blocked' || d.state === 'failed' || d.state === 'cancelled')
    return {
      text: `Download: ${shown.join('; ')}${more}.${problem ? ' Do not tell the person the file was saved.' : ''}${hint}`,
      data: { downloads: items.slice(0, 5).map((d) => ({ filename: clip(scrub((d.filename || '').replace(/[\r\n]+/g, ' '))), ...(d.size !== undefined ? { size: d.size } : {}), state: d.state })) },
      problem,
    }
  }

  dispose(): void {
    try {
      this.watch?.dispose()
    } catch {
      /* nothing to release */
    }
  }
}
