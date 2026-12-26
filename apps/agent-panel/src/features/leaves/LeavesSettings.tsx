// SPDX-License-Identifier: AGPL-3.0-only
// Settings > "What leaves this computer": finished runs added up, plus where the app itself talks (model provider, Acira Cloud, update feed).
// Read-only. Source: `settings.get {key:'leaves.summary'}` (computed by the agent from the recorded receipts).
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import './leaves.css'
import { plainModelName } from '../model/modelChoice'
import { checkLine, formatBytes, normalizeSummary, summaryHeadline, type LeavesSummaryView } from './model'

import { tr, trRich } from '../../ui/tr'
export function LeavesSettings() {
  const [s, setS] = useState<LeavesSummaryView | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')

  useEffect(() => {
    let alive = true
    ipc()
      .invoke<unknown>('settings.get', { key: 'leaves.summary' })
      .then((raw) => {
        if (!alive) return
        const n = normalizeSummary(raw)
        setS(n)
        setState(n ? 'ready' : 'none')
      })
      .catch(() => alive && setState('none'))
    return () => {
      alive = false
    }
  }, [])

  if (state === 'loading') return <p className="lv-note">{tr("pn.leaves.LeavesSettings.addingUpYourRuns")}</p>
  if (state === 'none' || !s) return <p className="lv-note">{tr("pn.leaves.LeavesSettings.thisIsNotAvailableRight")}</p>

  return (
    <div className="lv" data-testid="leaves-settings">
      <p className="lv-headline">{summaryHeadline(s)}</p>

      <section aria-label={tr("pn.leaves.LeavesSettings.whereThisAppTalks")} className="lv-sec">
        <h4 className="lv-h">{tr("pn.leaves.LeavesSettings.whereAciraItselfConnects")}</h4>
        <ul className="lv-list" data-testid="leaves-endpoints">
          {s.endpoints.map((e, i) => (
            <li key={`${e.id}-${i}`}>
              <strong>{e.label}:</strong> {e.host}. <span className="ap-muted">{e.when}</span>
            </li>
          ))}
        </ul>
        <p className="lv-note">{tr("pn.leaves.LeavesSettings.sitesYouAskAciraTo")}</p>
      </section>

      <section aria-label={tr("pn.leaves.LeavesSettings.sitesThatReceivedData")} className="lv-sec">
        <h4 className="lv-h">{tr("pn.leaves.LeavesSettings.sitesThatReceivedDataFrom")}</h4>
        {s.sites.length === 0 ? (
          <p className="lv-note">{tr("pn.leaves.LeavesSettings.noneInTheMeasuredRuns")}</p>
        ) : (
          <table className="lv-table">
            <thead><tr><th>{tr("report.field.site")}</th><th>{tr("routinespage.runs")}</th><th>{tr("bt.s.actions")}</th><th>{tr("al.dr.typed")}</th><th>{tr("acirasidebar.address")}</th></tr></thead>
            <tbody>
              {s.sites.slice(0, 30).map((x) => (
                <tr key={x.host}><td>{x.host}</td><td>{x.runs}</td><td>{x.actions}</td><td>{formatBytes(x.typedBytes)}</td><td>{formatBytes(x.urlBytes)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="lv-note">{tr("pn.leaves.LeavesSettings.requestsThatPagesMakeBy")}</p>
      </section>

      <section aria-label={tr("pn.leaves.LeavesSettings.sentToTheAi")} className="lv-sec">
        <h4 className="lv-h">{tr("pn.leaves.LeavesSettings.sentToTheAiProvider")}</h4>
        {s.models.length === 0 ? (
          <p className="lv-note">{tr("pn.leaves.LeavesSettings.nothingWasSentToA")}</p>
        ) : (
          <ul className="lv-list">
            {s.models.map((m) => (
              <li key={m.provider}>
                {trRich("pn.leaves.LeavesSettings.ofTextScreenshotOverRun", { strong: <strong>{plainModelName(m.provider)}</strong>, textChars: formatBytes(m.textChars), images: m.images, imageBytes: formatBytes(m.imageBytes), runs: m.runs, unknown: m.local === true ? ' It runs on this computer.' : m.local === null ? ' Whether it runs on this computer is unknown.' : '' })}</li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={tr("pn.leaves.LeavesSettings.secrets")} className="lv-sec">
        <h4 className="lv-h">{tr("pn.leaves.LeavesSettings.secrets")}</h4>
        <ul className="lv-list">
          <li>{trRich("pn.leaves.LeavesSettings.secretsThatReachedTheAi", { strong: <strong>{s.secrets.toModel}</strong>, masked: s.secrets.masked })}</li>
          <li>{trRich("pn.leaves.LeavesSettings.savedLoginsAndCardsTyped", { filledIntoSites: s.secrets.filledIntoSites })}</li>
          <li>{trRich("pn.leaves.LeavesSettings.anotherAccountSDataThat", { strong: <strong>{s.secrets.crossProfileLeft}</strong> })}</li>
        </ul>
      </section>

      {s.quarantine.length > 0 && (
        <section aria-label={tr("al.g.safety")} className="lv-sec">
          <h4 className="lv-h">{tr("pn.leaves.LeavesSettings.whatAciraSSafetyChecks")}</h4>
          <ul className="lv-list">
            {s.quarantine.slice(0, 20).map((q) => (
              <li key={`${q.ruleId}-${q.outcome}`}>{checkLine(q)}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
