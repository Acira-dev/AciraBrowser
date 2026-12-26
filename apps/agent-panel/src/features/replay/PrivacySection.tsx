// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Privacy & recording: the flight-recorder toggle, how long snapshots are kept, and "Delete recordings".
// Keys (settings.get / settings.set): recordingEnabled (opt-in: absent = not asked yet = not recording), recordingRetentionDays (default 14, applied by the recorder's sweep),
// recordingExcludedSites (hosts recorded only as PROTECTED snapshots, on top of the built-in banking / health list; RP-2, 17 Nov 2026).
// Core channels (R101 W-REC, agent-core src/audit/recordings.ts): recordings.usage -> {runs, frames, bytes, retentionDays}; recordings.deleteAll -> {runs, frames, bytes, usage}. The list of every
// recording, with Watch and Delete per run, is Settings > Audit log > Recordings (a link below the numbers).
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { tr, trRich, useTr, listFacts } from '../../ui/tr'
import { unitWords } from '../../ui/units'
import { AgentDataAccess } from '../agentdata/AgentDataAccess'
import { openAuditRecordings } from '../audit/handoff'
import { HistoryTools } from '../../chats/HistoryTools'
import './replay.css'

export const RETENTION_CHOICES = [1, 7, 14, 30, 90] as const
export const DEFAULT_RETENTION_DAYS = 14

export interface RecordingStats { frames: number; bytes: number; runs: number }

/** The sites box's hint says that it is one ("For example: mybank.example, clinic.example"): bare addresses read like a list that is already protected. The word is the catalog's own, in every language. */
export const sitesHint = (): string => tr("pn.rules.AddRule.forExample", { join: listFacts(tr("pn.replay.PrivacySection.mybankExampleClinicExample").split('\n')) })

/** One host per line, lower case, no scheme or path: what the recorder compares against (the core cleans it again). */
export function cleanSites(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/[\s,;]+/)) {
    let host = raw.trim().toLowerCase()
    if (!host) continue
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '').replace(/[/?#:].*$/, '').replace(/\.$/, '')
    if (host && /^[a-z0-9.-]+$/.test(host) && host.length <= 100 && !out.includes(host)) out.push(host)
    if (out.length >= 200) break
  }
  return out
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

export function statsLine(stats: RecordingStats | null): string {
  if (!stats) return tr("pn.replay.PrivacySection.checkingWhatIsSaved")
  if (!stats.frames) return tr("pn.replay.PrivacySection.noSnapshotsAreSavedOn")
  return tr("pn.replay.PrivacySection.framesPluralOneSnapshotOther", { frames: stats.frames, runs: stats.runs, bytes: formatBytes(stats.bytes) })
}

/** HI-3: how long the detailed activity of a finished task (steps, decisions, approvals) is kept; the chat itself stays until deleted. 0 = until I delete it. */
export const EVENT_RETENTION_CHOICES: ReadonlyArray<{ days: number; label: string }> = [{ days: 30, label: tr("pn.replay.PrivacySection.30Days") }, { days: 90, label: tr("pn.replay.PrivacySection.90Days") }, { days: 365, label: tr("pn.replay.PrivacySection.1Year") }, { days: 0, label: tr("pn.replay.PrivacySection.untilIDeleteIt") }]
export const DEFAULT_EVENT_RETENTION_DAYS = 90

export function PrivacySection() {
  const tr = useTr()
  const [enabled, setEnabled] = useState(false) // opt-in: off until the person turns it on (or answers the first-run card)
  const [sites, setSites] = useState('')
  const [days, setDays] = useState<number>(DEFAULT_RETENTION_DAYS)
  const [eventDays, setEventDays] = useState<number>(DEFAULT_EVENT_RETENTION_DAYS)
  const [stats, setStats] = useState<RecordingStats | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(() => { ipc().invoke<RecordingStats>('recordings.usage', {}).then(setStats, () => setStats(null)) }, [])
  useEffect(() => {
    let live = true
    ipc().invoke<Record<string, unknown> | null>('settings.get').then((all) => {
      if (!live || !all || typeof all !== 'object') return
      if (typeof all.recordingEnabled === 'boolean') setEnabled(all.recordingEnabled)
      if (Array.isArray(all.recordingExcludedSites)) setSites(all.recordingExcludedSites.filter((x): x is string => typeof x === 'string').join('\n'))
      const stored = Number(all.recordingRetentionDays)
      if ((RETENTION_CHOICES as readonly number[]).includes(stored)) setDays(stored)
      const storedEvents = all.eventRetentionDays
      if (typeof storedEvents === 'number' && EVENT_RETENTION_CHOICES.some(c => c.days === storedEvents)) setEventDays(storedEvents)
    }, () => undefined)
    refresh()
    return () => { live = false }
  }, [refresh])

  const save = (key: string, value: unknown, undo: () => void) => {
    setError('')
    ipc().invoke('settings.set', { key, value }).catch(() => { undo(); setError(tr("pn.agentdata.AgentDataAccess.thatSettingCouldNotBe")) })
  }

  return (
    <div className="ap-section" aria-labelledby="pv-title" data-testid="privacy-section">
      <h3 id="pv-title" className="ap-sr-only">{tr("pn.registry.privacyRecording")}</h3>
      <HowItWorks>
      <p className="ap-muted">
        {tr("pn.replay.PrivacySection.recordRunsSoYouCan")}
      </p>
      <p className="ap-muted" data-testid="pv-protected">
        {tr("pn.replay.PrivacySection.bankingPaymentHealthAndOther")}
      </p>
      </HowItWorks>
      <label className="ap-check">
        <input type="checkbox" checked={enabled} onChange={(e) => { const next = e.currentTarget.checked; setEnabled(next); save('recordingEnabled', next, () => setEnabled(!next)) }} />
        <span>{tr("pn.replay.PrivacySection.recordRunsSoICan")}</span>
      </label>
      <label className="ap-field">
        <span>{tr("pn.replay.PrivacySection.alsoProtectTheseSitesOne")}</span>
        <textarea className="pv-sites" value={sites} placeholder={sitesHint()} spellCheck={false} onChange={(e) => setSites(e.currentTarget.value)} onBlur={() => save('recordingExcludedSites', cleanSites(sites), () => undefined)} />
      </label>
      <p className="pv-note">{tr("pn.replay.PrivacySection.pagesOfAListedSite")}</p>
      <label className="ap-field">
        <span>{tr("pn.replay.PrivacySection.keepSnapshotsFor")}</span>
        <select value={days} onChange={(e) => { const next = Number(e.currentTarget.value), before = days; setDays(next); save('recordingRetentionDays', next, () => setDays(before)) }}>
          {RETENTION_CHOICES.map((d) => <option key={d} value={d}>{unitWords(d, 'day')}</option>)}
        </select>
      </label>
      <label className="ap-field">
        <span>{tr("pn.replay.PrivacySection.keepWhatAciraDidSteps")}
          <small id="pv-events-about" className="ap-rowabout" data-testid="event-retention-note">{trRich("pn.replay.PrivacySection.theConversationItselfStaysUntil", { above: eventDays > 0 && eventDays < days
          ? tr("pn.replay.PrivacySection.keptAtLeastAsLong", { days: days })
          : tr("pn.replay.PrivacySection.neverShorterThanTheSnapshots") })}</small>
        </span>
        <select value={eventDays} aria-label={tr("pn.replay.PrivacySection.keepWhatAciraDidSteps")} aria-describedby="pv-events-about" onChange={(e) => { const next = Number(e.currentTarget.value), before = eventDays; setEventDays(next); save('eventRetentionDays', next, () => setEventDays(before)) }}>
          {EVENT_RETENTION_CHOICES.map((c) => <option key={c.days} value={c.days}>{c.label}</option>)}
        </select>
      </label>
      <p className="pv-stats">{statsLine(stats)}</p>
      {!confirming ? (
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-secondary" data-testid="pv-review" onClick={() => void openAuditRecordings()}>{tr('rec.review')}</button>
          <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger" disabled={busy || !stats?.frames} onClick={() => setConfirming(true)}>{tr("rec.confirmAllBtn")}</button>
        </div>
      ) : (
        <div className="pv-confirm" role="alertdialog" aria-label={tr("rec.confirmAllBtn")}>
          <p>{tr("pn.replay.PrivacySection.deleteEverySavedSnapshotReplays")}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-danger ap-btn--danger" disabled={busy} onClick={() => {
              setBusy(true); setError('')
              ipc().invoke<{ usage?: RecordingStats }>('recordings.deleteAll', {}).then((out) => { const next = out?.usage; setStats(next && typeof next.frames === 'number' ? next : { frames: 0, bytes: 0, runs: 0 }); setConfirming(false) }, () => setError(tr("pn.replay.PrivacySection.theRecordingsCouldNotBe"))).finally(() => { setBusy(false); refresh() })
            }}>{tr("workspaces.deleteShort")}</button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy} onClick={() => setConfirming(false)}>{tr("dialog.cancel")}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="pv-error">{error}</p>}
      <AgentDataAccess />
      <h4 className="ap-sub">{tr("pn.replay.PrivacySection.chatHistory")}</h4>
      <HistoryTools />
    </div>
  )
}
