// SPDX-License-Identifier: AGPL-3.0-only
// 14.11: asking main to draw a screenshot's large view in the middle of the browser window (desktop/agent/lightbox.cjs). The panel is only as wide as the side panel; the large view is not.
// Main answers {ok:false} when it cannot (no window to cover, a picture that is not a recording frame): the caller then draws the large view itself, as before.
import type { Rect } from '@contracts'
import { ipc } from '../ipc/client'
import { foldAllowed } from '../ui/motion/b-fold'

/** The colours the large view takes from the panel's own look (main draws it in a page of its own): the panel reads them and hands them over. */
const LOOK_VARS = ['--raised', '--text-1', '--text-2', '--ip-line-2', '--ed-blue', '--shadow-dialog', '--shadow-popover-light']

/** True when main took the picture. Never rejects. */
export async function openLargePicture(opts: { url: string; alt: string; box?: Rect | null; from: Element; label: string; closeLabel: string }): Promise<boolean> {
  if (!ipc().available) return false
  try {
    const r = opts.from.getBoundingClientRect(), css = getComputedStyle(opts.from), vars: Record<string, string> = {}
    for (const name of LOOK_VARS) { const v = css.getPropertyValue(name).trim(); if (v) vars[name] = v }
    const res = await ipc().invoke<{ ok?: boolean }>('shell.expand', {
      lightbox: {
        url: opts.url, alt: opts.alt, ...(opts.box ? { box: opts.box } : {}), from: { x: r.left, y: r.top, width: r.width, height: r.height },
        label: opts.label, closeLabel: opts.closeLabel,
        dark: document.querySelector('.app')?.getAttribute('data-theme') === 'dark', reduced: !foldAllowed(), vars,
      },
    })
    return res?.ok === true
  } catch { return false }
}

/** Closes main's large view (a new question, the end of the run, the panel leaving). */
export function closeLargePicture(instant: boolean): void {
  if (ipc().available) void ipc().invoke('shell.expand', { lightbox: null, instant }).catch(() => undefined)
}

/** Main drew the large view and it has just closed (Escape, its button, a click beside the picture, the surface going away). */
export const LARGE_CLOSED_EVENT = 'acira-lightbox-closed'
