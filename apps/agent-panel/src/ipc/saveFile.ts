// SPDX-License-Identifier: AGPL-3.0-only
// HI-1: the only way the panel puts a file on disk. The panel's own session cancels every browser download (agent-main.cjs configurePanelSession), so an
// <a download> click "works" and saves nothing; the shell's files.saveAs (an OS Save dialog after a click) is the real path. This reports what REALLY happened:
// saved (with the path), cancelled by the person, or failed (with a plain reason) - never a success that did not happen.
import { ipc } from './client'

import { tr } from '../ui/tr'
export type SaveOutcome = { kind: 'saved'; path?: string } | { kind: 'cancelled' } | { kind: 'failed'; reason: string }

export async function saveFileViaShell(suggestedName: string, mediaType: string, content: string): Promise<SaveOutcome> {
  try {
    const res = await ipc().invoke<{ ok?: boolean; canceled?: boolean; path?: string } | undefined>('files.saveAs', { suggestedName, mediaType, content })
    if (res?.canceled) return { kind: 'cancelled' }
    if (res && res.ok === false) return { kind: 'failed', reason: tr("pn.ipc.saveFile.theFileWasNotWritten") }
    return { kind: 'saved', ...(res?.path ? { path: res.path } : {}) }
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    const reason = /no_user_activation|with a click/i.test(raw) ? tr("pn.ipc.saveFile.clickSaveToChooseWhere") : /not allowed|Channel/i.test(raw) ? tr("pn.ipc.saveFile.thisVersionOfAciraCannot") : raw.replace(/^.*?:\s*/, '').slice(0, 160) || tr("connection.error.generic")
    return { kind: 'failed', reason }
  }
}

/** The short, honest sentence for an outcome. A cancelled save says nothing. */
export function saveMessage(outcome: SaveOutcome, name: string): string | undefined {
  if (outcome.kind === 'saved') return outcome.path ? `Saved ${name}.` : `Saved ${name}.`
  if (outcome.kind === 'failed') return `Couldn’t save ${name}. ${outcome.reason}`
  return undefined
}
