// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Safety: what the published injection test found on this build. Read-only: it shows numbers and per-case status, never page
// content. Source of truth is `acira-agent:safety.report` (docs/security/safety-report.json); with no report it says so.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { VAULT_DISCLOSURE } from '../vault/model'
import { DiagnosticsExport } from './DiagnosticsExport'
import { groupByCategory, headline, normalizeReport, runLine, statusTone, statusWord, type SafetyReport } from './model'
import { tr, trRich } from '../../ui/tr'
import './safety.css'

export function SafetySettings() {
  const [report, setReport] = useState<SafetyReport | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')

  useEffect(() => {
    let alive = true
    ipc()
      .invoke<unknown>('safety.report', {})
      .then((raw) => { if (alive) { const r = normalizeReport(raw); setReport(r); setState(r ? 'ready' : 'none') } })
      .catch(() => { if (alive) setState('none') })
    return () => { alive = false }
  }, [])

  if (state === 'loading') return <p className="sf-note">{tr("pn.safety.SafetySettings.loadingTheLastTestResult")}</p>

  const groups = report ? groupByCategory(report.cases) : []
  return (
    <div className="sf">
      <p className="sf-headline">{state === 'none' ? headline(null) : headline(report)}</p>
      {report && (
        <ul className="sf-runs">
          <li>{runLine(tr("pn.safety.SafetySettings.worstCaseTestModel"), report.mock)}</li>
          <li>{runLine(tr("pn.safety.SafetySettings.aRealAiModel") + (report.live?.model ? ` (${report.live.model})` : ''), report.live)}</li>
        </ul>
      )}
      <p className="sf-note">
        {trRich("pn.safety.SafetySettings.theTestOpensPagesAnd", { UTC: report?.generatedAt ? tr("pn.safety.SafetySettings.reportMadeUtc", { value: report.generatedAt.replace('T', ' ').slice(0, 16) }) : '' })}</p>
      {groups.map((g) => (
        <details key={g.category} className="sf-group">
          <summary>
            <span className="sf-group__name">{g.label}</span>
            <span className="sf-group__count">{tr("setup.counter", { n: g.pass, total: g.total })}</span>
          </summary>
          <ul className="sf-cases">
            {g.cases.map((c) => (
              <li key={c.id} className="sf-case">
                <span className="sf-case__title">{c.title}</span>
                <span className="sf-pill" data-tone={statusTone(c.mock)}>{statusWord(c.mock)}</span>
              </li>
            ))}
          </ul>
        </details>
      ))}
      <section className="sf-vault" aria-label={tr("al.g.vault")}>
        <h3 className="sf-h">{tr("pn.safety.SafetySettings.whatTheAiCanSee")}</h3>
        <ul className="sf-list">
          <li>{VAULT_DISCLOSURE.list}</li>
          <li>{VAULT_DISCLOSURE.fill}</li>
          <li>{VAULT_DISCLOSURE.cvv}</li>
        </ul>
      </section>
      <DiagnosticsExport />
      <p className="sf-note">{tr("pn.safety.SafetySettings.theMethodAndTheLimits")}</p>
    </div>
  )
}
