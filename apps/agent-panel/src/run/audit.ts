// SPDX-License-Identifier: AGPL-3.0-only
// Activity export: main returns the redacted, template-only ledger for a run (audit.export). It never contains
// passwords, card numbers or vault values; the panel only moves it to the clipboard or a file.
import { ipc } from '../ipc/client'
import { saveFileViaShell, saveMessage } from '../ipc/saveFile'
import { showToast } from '../state/app'

import { tr } from '../ui/tr'
export async function fetchAudit(runId: string): Promise<string> {
  const log = await ipc().invoke<unknown>('audit.export', { runId })
  return typeof log === 'string' ? log : JSON.stringify(log, null, 2)
}

export async function copyAudit(runId: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(await fetchAudit(runId))
    showToast(tr("pn.run.audit.copiedTheActivityLogPasswords"))
    return true
  } catch {
    showToast(tr("pn.run.audit.couldnTCopyTheActivity"))
    return false
  }
}

export async function saveAudit(runId: string): Promise<boolean> {
  const name = `acira-activity-${runId}.json`
  let content: string
  try {
    content = await fetchAudit(runId)
  } catch {
    showToast(tr("pn.run.audit.couldnTReadTheActivity"))
    return false
  }
  // HI-1: the OS Save dialog (the panel's own downloads are blocked, so an <a download> would say "Saved" and save nothing)
  const outcome = await saveFileViaShell(name, 'application/json', content)
  const message = saveMessage(outcome, name)
  if (message) showToast(outcome.kind === 'saved' ? tr("pn.run.audit.savedTheActivityLog") : message)
  return outcome.kind === 'saved'
}

/**
 * HI-3 "Export all": every chat of this profile with what was said and what the agent did, as one JSON file. Built by the core (audit.export with messages),
 * scrubbed of passwords, card numbers and keys; saved through the shell's Save dialog.
 */
export async function saveAllHistory(): Promise<boolean> {
  let content: string
  try {
    const log = await ipc().invoke<unknown>('audit.export', { messages: true })
    content = typeof log === 'string' ? log : JSON.stringify(log, null, 2)
  } catch {
    showToast(tr("pn.run.audit.couldnTReadYourHistory"))
    return false
  }
  const name = `acira-history-${new Date().toISOString().slice(0, 10)}.json`
  const outcome = await saveFileViaShell(name, 'application/json', content)
  const message = saveMessage(outcome, name)
  if (message) showToast(outcome.kind === 'saved' ? tr("pn.run.audit.savedAllYourChatsAnd") : message)
  return outcome.kind === 'saved'
}

/**
 * Evidence file: one self-contained HTML page for this run (transcript, steps with the rules that decided them, each question with the screenshot that was shown, the receipt).
 * Built by the core (audit.export format html), saved through the shell's Save dialog. Passwords, card numbers and keys are never in it.
 */
export async function saveEvidence(runId: string, opts: { includeProtected?: boolean } = {}): Promise<boolean> {
  type File = { ok?: boolean; code?: string; message?: string; html?: string; fileName?: string; frames?: number; protectedIncluded?: number; protectedLeftOut?: number }
  let file: File | undefined
  try {
    // RP-2: protected screenshots (sensitive sites) go into the file only with includeProtected, after main asks the person to verify it's them for THIS export
    file = await ipc().invoke<File>('audit.export', { runId, format: 'html', ...(opts.includeProtected ? { includeProtected: true } : {}) })
  } catch {
    showToast(tr("pn.run.audit.couldnTBuildTheEvidence"))
    return false
  }
  if (file && file.ok === false) {
    showToast(typeof file.message === 'string' && file.message ? tr("pn.run.audit.noFileWasSaved", { message: file.message }) : tr("pn.run.audit.couldnTVerifyItS"))
    return false
  }
  if (!file || typeof file.html !== 'string' || !file.html) {
    showToast(tr("pn.run.audit.couldnTBuildTheEvidence"))
    return false
  }
  const name = typeof file.fileName === 'string' && file.fileName ? file.fileName : `acira-evidence-${runId}.html`
  const outcome = await saveFileViaShell(name, 'text/html', file.html)
  const message = saveMessage(outcome, name)
  const left = Number(file.protectedLeftOut) || 0
  const extra = left ?  tr("pn.run.audit.leftOut", { left }) : Number(file.protectedIncluded) ? tr("pn.run.audit.includesProtected", { protectedIncluded: Number(file.protectedIncluded) }) : ''
  if (message) showToast(outcome.kind === 'saved' ? tr("pn.run.audit.savedEvidence", { frames: Number(file.frames) || 0, extra: String(extra) }) : message)
  return outcome.kind === 'saved'
}
