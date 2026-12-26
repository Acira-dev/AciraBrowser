// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Safety > Export diagnostics: one redacted zip to attach to a bug report. Flow: "Review what is included" shows what the
// zip holds (names and sizes) and what it never holds; only then can the person press Export, which opens the OS Save dialog.
// Nothing is uploaded. A cancelled dialog is not an error; an error says so in plain words and can be retried.
import { useId, useState } from 'react'
import { formatSize } from '../../chat/attachments'
import { ipc } from '../../ipc/client'
import { NEVER_INCLUDED, normalizeExport, normalizePreview, type DiagnosticsPreview, type ExportOutcome } from './diagnostics'

import { tr, trRich, listFacts } from '../../ui/tr'
type Phase =
  | { name: 'idle' }
  | { name: 'loading' }
  | { name: 'preview'; preview: DiagnosticsPreview }
  | { name: 'exporting'; preview: DiagnosticsPreview }
  | { name: 'done'; preview: DiagnosticsPreview; outcome: Extract<ExportOutcome, { kind: 'saved' }> }
  | { name: 'canceled'; preview: DiagnosticsPreview }
  | { name: 'error'; message: string; preview?: DiagnosticsPreview }

export function DiagnosticsExport() {
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const headingId = useId()

  const review = async () => {
    setPhase({ name: 'loading' })
    try {
      const preview = normalizePreview(await ipc().invoke<unknown>('diagnostics.preview'))
      setPhase(preview ? { name: 'preview', preview } : { name: 'error', message: tr("pn.safety.DiagnosticsExport.couldnTPrepareTheList") })
    } catch {
      setPhase({ name: 'error', message: tr("pn.safety.DiagnosticsExport.couldnTPrepareTheList") })
    }
  }

  const exportNow = async (preview: DiagnosticsPreview) => {
    setPhase({ name: 'exporting', preview })
    try {
      const outcome = normalizeExport(await ipc().invoke<unknown>('diagnostics.export'))
      setPhase(outcome.kind === 'saved' ? { name: 'done', preview, outcome } : outcome.kind === 'canceled' ? { name: 'canceled', preview } : { name: 'error', message: outcome.message, preview })
    } catch (e) {
      setPhase({ name: 'error', message: e instanceof Error && e.message ? e.message.slice(0, 200) : tr("pn.safety.diagnostics.couldnTExportTheDiagnostics"), preview })
    }
  }

  const preview = 'preview' in phase ? phase.preview : undefined
  const busy = phase.name === 'loading' || phase.name === 'exporting'

  return (
    <section className="sf-diag" aria-labelledby={headingId} data-testid="diagnostics-export">
      <h3 id={headingId} className="sf-h">{tr("pn.safety.DiagnosticsExport.exportDiagnostics")}</h3>
      <p className="sf-note">
        {trRich("pn.safety.DiagnosticsExport.oneZipYouCanAttach", { NEVER_INCLUDED: NEVER_INCLUDED })}</p>

      {phase.name === 'idle' && <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void review()}>{tr("pn.safety.DiagnosticsExport.reviewWhatIsIncluded")}</button></div>}
      {phase.name === 'loading' && <p className="sf-note" role="status">{tr("pn.safety.DiagnosticsExport.preparingTheList")}</p>}

      {preview && (
        <div className="sf-diag__preview" data-testid="diagnostics-preview">
          <p className="sf-note">{trRich("pn.safety.DiagnosticsExport.about", { strong: <strong>{preview.fileName}</strong>, count: preview.files.length, bytes: formatSize(preview.bytes) })}</p>
          <ul className="sf-diag__files" aria-label={tr("pn.safety.DiagnosticsExport.filesInTheZip")}>
            {preview.files.map(f => <li key={f.name}><span>{f.name}</span><span className="ap-muted">{formatSize(f.bytes)}</span></li>)}
          </ul>
          <p className="sf-note">{trRich("pn.safety.DiagnosticsExport.neverIncluded", { strong: <strong>{NEVER_INCLUDED}</strong>, join: listFacts(preview.excluded) })}</p>
        </div>
      )}

      {phase.name === 'preview' && (
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" onClick={() => void exportNow(phase.preview)}>{tr("pn.safety.DiagnosticsExport.export")}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setPhase({ name: 'idle' })}>{tr("dialog.cancel")}</button>
        </div>
      )}
      {phase.name === 'exporting' && <p className="sf-note" role="status">{tr("pn.safety.DiagnosticsExport.chooseWhereToSaveThe")}</p>}
      {phase.name === 'done' && (
        <>
          <p className="sf-note" role="status" data-testid="diagnostics-done">{trRich("pn.safety.DiagnosticsExport.savedNothingWasUploadedAttach", { path: phase.outcome.path ? ` to ${phase.outcome.path}` : '' })}</p>
          <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setPhase({ name: 'idle' })}>{tr("setup.done")}</button></div>
        </>
      )}
      {phase.name === 'canceled' && (
        <>
          <p className="sf-note" role="status">{tr("pn.safety.DiagnosticsExport.notSavedNothingWasExported")}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" onClick={() => void exportNow(phase.preview)}>{tr("pn.safety.DiagnosticsExport.export")}</button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setPhase({ name: 'idle' })}>{tr("taskmanager.close")}</button>
          </div>
        </>
      )}
      {phase.name === 'error' && (
        <>
          <p className="ap-approval__error" role="alert">{phase.message}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy} onClick={() => (phase.preview ? void exportNow(phase.preview) : void review())}>{tr("error.tryAgain")}</button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setPhase({ name: 'idle' })}>{tr("taskmanager.close")}</button>
          </div>
        </>
      )}
    </section>
  )
}
