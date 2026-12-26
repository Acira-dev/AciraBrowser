// SPDX-License-Identifier: AGPL-3.0-only
// File pickers the agent's own click opens (AC-12). A click on "Upload" / "Attach" / a label opens a NATIVE file dialog in the person's
// browser window that nobody can answer. For clicks on controls that look like upload controls, the dialog is intercepted for the few
// hundred milliseconds around the click (Page.setInterceptFileChooserDialog): instead of a dialog the page gets a `fileChooserOpened`
// event naming the file input. The click result then says "a file picker was opened (not shown)" and `upload` attaches the person's
// files to that input exactly as a chosen file would arrive (the page gets its normal input / change events).
// The interception is armed only around such a click and is always switched off again, so a person clicking the same button
// themselves (or taking over the tab) still gets their file dialog.
// Agent review F9 (17 Dec 2026): it is now armed around EVERY click of the agent. Only the controls that look like upload controls wait for the
// picker (WAIT_FOR_CHOOSER_MS); any other click just notices one that opened. By the name alone, "Change avatar", "Import", "Add", "Edit logo" and
// the same buttons in French, Spanish, Dutch, Polish, Russian, Japanese or Chinese were not recognised: their native file dialog opened over the
// person's window, unanswered, and the agent was not told.

import type { PageSession } from './page-sessions'
import { UPLOADISH } from './upload-target'

/** The dialog a click opened, until it is answered or goes stale. */
export interface PendingFileChooser {
  backendNodeId: number
  mode: 'selectSingle' | 'selectMultiple' | string
  at: number
  /** F9: the ref whose click opened it (upload with that same ref attaches to it, whatever the control is called). */
  ref?: string
}

export const FILE_CHOOSER_TTL_MS = 30_000
const WAIT_FOR_CHOOSER_MS = 700
/** F9: how long a click on any other control looks for a picker before its result is written. */
const LOOK_FOR_CHOOSER_MS = 60
/**
 * F9: the page's picker request travels on another channel than the input's acknowledgement (a Space key presses a button on key-up): it can arrive just after the step looked.
 * The interception stays on this much longer in the background, so such a picker is still intercepted (never a native dialog) and remembered for upload with the same ref.
 */
const LATE_CHOOSER_MS = 400
/** F9: watches still holding the interception on a page; the last one to let go switches it off (a late "off" never ends the next step's interception). */
const holders = new WeakMap<object, number>()

const CLICKABLE_ROLES = new Set(['button', 'link', 'generic', 'labeltext', 'group', 'none', 'img', 'presentation', 'menuitem', 'listitem', 'textbox', 'div', ''])

/** Does the element behind `ref` look like it opens a file picker (by its role and accessible name from the last snapshot)? */
export function looksLikeUploadControl(page: PageSession, ref: string): boolean {
  const entry = page.observer.lastRefs.get(ref)
  if (!entry) return false
  const role = String(entry.role ?? '').toLowerCase()
  if (!CLICKABLE_ROLES.has(role)) return false
  // an unnamed LabelText / button next to a hidden input is the typical styled upload control (its text is not in the AX name)
  if (!entry.name) return role === 'labeltext'
  return UPLOADISH.test(String(entry.name))
}

export interface ChooserWatch {
  /** Waits briefly for the dialog the click may have opened, switches interception off and remembers the chooser on the page. */
  finish(): Promise<{ opened: boolean; mode?: string }>
  /** Always safe to call again: interception off, listener removed. */
  dispose(): Promise<void>
}

/** Arms interception for one click (F9: every click), or undefined when the browser cannot intercept. Only an upload-looking control waits for the picker. */
export async function armFileChooser(page: PageSession, ref: string): Promise<ChooserWatch | undefined> {
  const waitMs = looksLikeUploadControl(page, ref) ? WAIT_FOR_CHOOSER_MS : LOOK_FOR_CHOOSER_MS
  const transport = page.rawTransport
  if (!transport) return undefined
  let seen: PendingFileChooser | undefined
  let late = false
  const off = transport.on('Page.fileChooserOpened', (params, sid) => {
    if (sid) return
    const p = params as { backendNodeId?: number; mode?: string }
    if (typeof p?.backendNodeId === 'number') {
      seen = { backendNodeId: p.backendNodeId, mode: String(p.mode ?? 'selectSingle'), at: Date.now() }
      if (late) page.pendingFileChooser = { ...seen, ref } // F9: asked for after the step looked: intercepted all the same, and upload with this ref finds it
    }
  })
  try {
    await page.api.Page.setInterceptFileChooserDialog({ enabled: true })
  } catch {
    off()
    return undefined
  }
  holders.set(page, (holders.get(page) ?? 0) + 1)
  let released = false
  const release = async (): Promise<void> => {
    if (released) return
    released = true
    off()
    const left = Math.max(0, (holders.get(page) ?? 1) - 1)
    holders.set(page, left)
    if (left === 0) await page.api.Page.setInterceptFileChooserDialog({ enabled: false }).catch(() => undefined)
  }
  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    late = true
    if (seen) return release()
    const timer = setTimeout(() => void release(), LATE_CHOOSER_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }
  return {
    async finish() {
      const deadline = Date.now() + waitMs
      while (!seen && Date.now() < deadline) await new Promise((r) => setTimeout(r, 40))
      await dispose()
      if (seen) {
        page.pendingFileChooser = { ...seen, ref }
        return { opened: true, mode: seen.mode }
      }
      return { opened: false }
    },
    dispose,
  }
}

/** The chooser the last click opened, if it is still fresh. */
export function freshFileChooser(page: PageSession): PendingFileChooser | undefined {
  const c = page.pendingFileChooser
  return c && Date.now() - c.at < FILE_CHOOSER_TTL_MS ? c : undefined
}
