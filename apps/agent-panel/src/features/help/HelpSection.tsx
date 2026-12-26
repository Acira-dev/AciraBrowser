// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Help & feedback. What leaves this computer, and only when the person presses Send:
//   - the text they typed, an optional contact e-mail, and (ticked, previewed) the SAME redacted diagnostics file Settings > Acira > Help (Security checks) can save: versions, settings without
//     secrets, run receipts, scrubbed log lines. Never task text, chats, page content, passwords or keys.
// Anonymous crash reports are a separate switch, OFF until the person turns it on. Both go to the founder's own Acira Cloud project, never to a third party.
import { useCallback, useEffect, useId, useState } from 'react'
import { formatSize } from '../../chat/attachments'
import { ipc } from '../../ipc/client'
import { accountApi } from '../account/api'
import { LegalFooter } from '../account/legal'
import { EMPTY_INFO, type AccountInfo } from '../account/model'
import { NEVER_INCLUDED, normalizePreview, type DiagnosticsPreview } from '../safety/diagnostics'
import { tr, trRich, listFacts } from '../../ui/tr'
import '../account/account.css'

const MAX = 8000
const call = <T,>(name: string, payload?: unknown): Promise<T> => ipc().invoke<T>(name as never, payload)
const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message.slice(0, 240) : tr("pn.help.HelpSection.couldNotSendThisTry"))

type Phase = { name: 'idle' } | { name: 'sending' } | { name: 'sent'; withDiagnostics: boolean } | { name: 'error'; message: string }

export function HelpSection() {
  const [info, setInfo] = useState<AccountInfo>(EMPTY_INFO)
  const [message, setMessage] = useState('')
  const [contact, setContact] = useState('')
  const [withDiagnostics, setWithDiagnostics] = useState(false)
  const [preview, setPreview] = useState<DiagnosticsPreview | null>(null)
  const [previewError, setPreviewError] = useState(false)
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const [crashBusy, setCrashBusy] = useState(false)
  const [crashError, setCrashError] = useState<string | null>(null)
  const msgId = useId()
  const contactId = useId()

  useEffect(() => {
    let alive = true
    accountApi.info().then(next => { if (alive) setInfo(next) }).catch(() => undefined)
    return () => { alive = false }
  }, [])

  const toggleDiagnostics = useCallback(async (on: boolean) => {
    setWithDiagnostics(on)
    if (on && !preview) {
      try {
        const p = normalizePreview(await call<unknown>('diagnostics.preview'))
        if (p) setPreview(p)
        else setPreviewError(true)
      } catch { setPreviewError(true) }
    }
  }, [preview])

  const send = async () => {
    setPhase({ name: 'sending' })
    try {
      const out = await call<{ ok?: boolean; diagnostics?: boolean }>('feedback.send', { message: message.trim(), contact: contact.trim() || undefined, includeDiagnostics: withDiagnostics })
      setPhase({ name: 'sent', withDiagnostics: out?.diagnostics === true })
      setMessage('')
    } catch (e) {
      setPhase({ name: 'error', message: messageOf(e) })
    }
  }

  const setCrash = async (on: boolean) => {
    setCrashBusy(true)
    setCrashError(null)
    try {
      const out = await call<{ crashReports?: boolean }>('feedback.settings', { crashReports: on })
      setInfo(i => ({ ...i, reporting: { ...i.reporting, crashReports: out?.crashReports === true } }))
    } catch (e) {
      setCrashError(messageOf(e))
    } finally {
      setCrashBusy(false)
    }
  }

  const canReport = info.reporting.canReport
  const sending = phase.name === 'sending'
  const support = info.legal.supportEmail

  // 99 SETP-13: a form that cannot send is not shown (a disabled Send above "not set up in this build" reads as broken); the support address, when there is one, is the way to reach us
  if (!canReport) {
    return (
      <div className="ap-help" id="settings-help" data-testid="help-section">
        {support && <p className="ap-muted" data-testid="help-unavailable">{trRich("pn.help.HelpSection.toReportAProblemOr", { support: support })}</p>}
        <LegalFooter legal={info.legal} />
      </div>
    )
  }

  return (
    <div className="ap-help" id="settings-help" data-testid="help-section">
      <section className="ap-card" aria-label={tr("pn.help.HelpSection.sendFeedback")}>
        <h3>{tr("pn.help.HelpSection.sendFeedbackOrReportA")}</h3>
        <label className="ap-field" htmlFor={msgId}>
          <span>{tr("pn.help.HelpSection.whatHappenedOrWhatWould")}</span>
          <textarea id={msgId} value={message} maxLength={MAX} disabled={!canReport || sending} onChange={e => setMessage(e.target.value)} placeholder={tr("pn.help.HelpSection.tellUsInYourOwn")} />
        </label>
        <label className="ap-field" htmlFor={contactId}>
          <span>{tr("pn.help.HelpSection.yourEMailIfYou")}</span>
          <input id={contactId} type="email" inputMode="email" autoComplete="email" value={contact} disabled={!canReport || sending} onChange={e => setContact(e.target.value)} placeholder="you@example.com" />
        </label>
        <label className="ap-help__check">
          <input type="checkbox" checked={withDiagnostics} disabled={!canReport || sending} onChange={e => void toggleDiagnostics(e.target.checked)} />
          <span>{trRich("pn.help.HelpSection.includeDiagnosticsToHelpUs", { NEVER_INCLUDED: NEVER_INCLUDED })}</span>
        </label>
        {withDiagnostics && preview && (
          <div className="sf-diag__preview" data-testid="help-diagnostics-preview">
            <p className="ap-muted">{trRich("pn.help.HelpSection.thisIsExactlyWhatWould", { count: preview.files.length, bytes: formatSize(preview.bytes), join: listFacts(preview.excluded) })}</p>
            <ul className="sf-diag__files" aria-label={tr("pn.help.HelpSection.filesThatWouldBeAttached")}>
              {preview.files.map(f => <li key={f.name}><span>{f.name}</span><span className="ap-muted">{formatSize(f.bytes)}</span></li>)}
            </ul>
          </div>
        )}
        {withDiagnostics && previewError && <p className="ap-acc-note" role="status" data-tone="warn">{tr("pn.help.HelpSection.couldNotListTheFiles")}</p>}
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={!canReport || sending || message.trim().length === 0} onClick={() => void send()}>{sending ? 'Sending...' : tr("report.send")}</button>
        </div>
        {phase.name === 'sent' && <p className="ap-acc-note" role="status" data-testid="help-sent">{trRich("pn.help.HelpSection.thankYouItWasSent", { file: phase.withDiagnostics ? ' with the diagnostics file' : '', gave: contact.trim() ? ' We will write back to the e-mail you gave.' : '' })}</p>}
        {phase.name === 'error' && <p className="ap-acc-error" role="alert">{phase.message}</p>}
      </section>

      <section className="ap-card" aria-label={tr("pn.help.HelpSection.crashReports")}>
        <h3>{tr("pn.help.HelpSection.anonymousCrashReports")}</h3>
        <label className="ap-help__check">
          <input type="checkbox" role="switch" checked={info.reporting.crashReports} disabled={!canReport || crashBusy} onChange={e => void setCrash(e.target.checked)} />
          <span>{tr("pn.help.HelpSection.sendAnAnonymousReportWhen")}</span>
        </label>
        <p className="ap-muted">{tr("pn.help.HelpSection.offUnlessYouTurnIt")}</p>
        {crashError && <p className="ap-acc-error" role="alert">{crashError}</p>}
      </section>

      <p className="ap-muted">{tr("pn.help.HelpSection.preferToAttachAFile")}</p>
      <LegalFooter legal={info.legal} />
    </div>
  )
}
