// SPDX-License-Identifier: AGPL-3.0-only
// Quarantine Details sheet, "Why you are asked" row and "Make this a rule" with a backtest preview. Everything shown
// is a React text node built from enums, ids and numbers or from template text rendered by agent-core on the main side
// (21 section 1.9): nothing is injected as HTML, and no page or model text exists in this data.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { openSettings } from '../../state/app'
import type { ApprovalRequest } from '@contracts'
import { useEffect, useState, type ReactNode } from 'react'
import { ipc } from '../../ipc/client'
import { CardDetails } from './CardDetails'
import { HeldEffects } from './HeldEffects'
import { tr, useTr, type MessageId, listFacts } from '../../ui/tr'
import { type BacktestView, lintText, type MakeRuleView, qn, qtText, type QuarantineDetailsView, safeRuleId, triggerWords, whyAskedText } from './model'
import { casePhrase, RuleEffect, type EffectResult } from '../rules/RuleEffect'
import './quarantine.css'

/** The safety check's replay of a learned rule over the stored cases, in the shape of the Rules page's "Effect on past actions". It is only ever an Allow, so it always loosens. */
function effectOfCases(b: BacktestView): EffectResult {
  return {
    sample: b.considered,
    changed: b.wouldClear,
    to: { allow: b.wouldClear, ask: 0, block: 0 },
    loosens: b.wouldClear > 0,
    items: (b.cleared ?? []).map((c) => ({ id: c.id, at: c.at, site: c.site, sentence: casePhrase(c.actionClass), was: c.was, would: 'allow' as const })),
  }
}

export function useCaseDetails(caseId: string, enabled = true): { view: QuarantineDetailsView | null | undefined; failed: boolean } {
  const [view, setView] = useState<QuarantineDetailsView | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    ipc()
      .invoke<QuarantineDetailsView | null | undefined>('quarantine.details', { caseId })
      .then(v => { if (alive) setView(v ?? null) })
      .catch(() => { if (alive) { setView(null); setFailed(true) } })
    return () => { alive = false }
  }, [caseId, enabled])
  return { view, failed }
}

const dash = (s: string): string => (s && s !== '-' ? s : qn('d.notUsed'))

export function QuarantineDetails({ view }: { view: QuarantineDetailsView }) {
  useTr()
  // a fact nobody measured, used or reported has no row (QUA-6)
  const facts = view.rows.filter(r => [r.d, r.merged, r.a1, r.a2].some(v => v && v !== '-'))
  return (
    <section className="ap-q__sheet" aria-label={qn('d.aria')} data-testid="q-details">
      <div>
        <h4>{qn('d.checked')}</h4>
        <p>{view.triggers.length ? triggerWords(view) : qn('d.unclear')}</p>
      </div>
      <div>
        <h4>{qn('d.rules')}</h4>
        <ul>
          {view.rules.map(r => <li key={r.id}><strong>{safeRuleId(r.id)}</strong>: {qtText(r.tpl, r.text)}</li>)}
        </ul>
        {view.whyAsked && <p className="ap-q__sheet-why">{whyAskedText(view)}</p>}
      </div>
      <div className="ap-q__scroll">
        <h4>{qn('d.facts')}</h4>
        {facts.length === 0 ? <p className="ap-muted">{qn('d.none')}</p> : (
          <table className="ap-q__table">
            <thead>
              <tr><th scope="col">{qn('d.fact')}</th><th scope="col">{qn('d.measured')}</th><th scope="col">{qn('d.used')}</th></tr>
            </thead>
            <tbody>
              {facts.map(r => (
                <tr key={r.field} data-conflict={r.conflict || undefined}>
                  <th scope="row">{r.field.replace(/_/g, ' ')}{r.conflict && <span className="ap-q__mark" title={qn('d.differsTip')}> {qn('d.differs')}</span>}</th>
                  <td>{dash(r.d)}</td><td>{dash(r.merged)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {view.probe && <p><strong>{qn('d.dest')}</strong> {view.probe}</p>}
      <p className="ap-muted">
        {view.models.length ? qn('d.by', { models: listFacts(view.models) }) : qn('d.nomodel')} · {qn('d.secs', { n: (view.latencyMs / 1000).toFixed(1) })}
      </p>
    </section>
  )
}

/** Replaces the approval card's built-in "Why you're asked" line when the approval came from a quarantine case. `trailing` is the card's own "Change rule" (it edits in place). */
export function WhyAskedRow({ caseId, trailing }: { caseId: string; runId?: string; trailing?: ReactNode }) {
  useTr()
  const { view } = useCaseDetails(caseId)
  return (
    <div data-testid="q-why-asked">
      {/* 90 §5: one line; Details and Make this a rule are in the card's More. KBD-2: no hidden Details button in the tab order. */}
      <p className="ap-approval__why">
        <span className="ap-sr-only">{qn('why.sr')} </span>{view === undefined ? '…' : (whyAskedText(view) ?? qn('why.fallback'))}{' '}
        {trailing ?? <TextButton onClick={() => openSettings('rules')}>{qn('changeRule')}</TextButton>}
      </p>
    </div>
  )
}

type RuleState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'preview'; data: MakeRuleView }
  | { kind: 'saved'; data: MakeRuleView }
  | { kind: 'error'; text: string }

function failText(d: MakeRuleView | undefined): string {
  if (!d) return qn('m.err.default')
  if (d.reason === 'not_suggestable') return qn('m.err.suggest')
  if (d.reason === 'unknown_case') return qn('once.gone')
  if (d.reason === 'needs_server') return tr('pn.guard.away' as MessageId) // CUT6: the preview is the server's; while it is away it is not available (the away notice's own sentence)
  if (d.reason === 'lint_failed') {
    const first = d.lint?.errors[0]
    return first ? (lintText(first.code) ?? qn('lint.fallback')) : qn('lint.fallback')
  }
  return qn('m.err.save')
}

export function MakeRuleButton({ caseId }: { caseId: string }) {
  useTr()
  const [state, setState] = useState<RuleState>({ kind: 'idle' })
  const [confirm, setConfirm] = useState(false)

  const preview = async (): Promise<void> => {
    setState({ kind: 'loading' })
    try {
      const data = await ipc().invoke<MakeRuleView | undefined>('quarantine.makeRule', { caseId, save: false })
      if (!data) return setState({ kind: 'error', text: failText(undefined) })
      setState(data.ok || data.lint?.errors.some(e => e.code === 'weakens_floor_unconfirmed') ? { kind: 'preview', data } : { kind: 'error', text: failText(data) })
    } catch {
      setState({ kind: 'error', text: failText(undefined) })
    }
  }

  const save = async (): Promise<void> => {
    setState({ kind: 'loading' })
    try {
      const data = await ipc().invoke<MakeRuleView | undefined>('quarantine.makeRule', { caseId, save: true, confirmWeakenFloor: confirm })
      if (data?.saved) setState({ kind: 'saved', data })
      else setState({ kind: 'error', text: failText(data) })
    } catch {
      setState({ kind: 'error', text: failText(undefined) })
    }
  }

  if (state.kind === 'idle') {
    return <TextButton onClick={() => { void preview() }}>{qn('m.make')}</TextButton>
  }
  if (state.kind === 'loading') return <span className="ap-muted" role="status">{qn('m.loading')}</span>
  if (state.kind === 'saved') return <span role="status" data-testid="q-rule-saved">{qn('m.saved')}</span>
  if (state.kind === 'error') {
    return (
      <span className="ap-q__row">
        <span className="ap-q__error" role="alert">{state.text}</span>
        <TextButton onClick={() => setState({ kind: 'idle' })}>{qn('close')}</TextButton>
      </span>
    )
  }
  const d = state.data
  const weakens = d.lint?.warnings.some(w => w.code === 'weakens_floor') || d.lint?.errors.some(e => e.code === 'weakens_floor_unconfirmed')
  return (
    <div className="ap-q__rule" data-testid="q-rule-preview">
      <strong>{qn('m.new')}</strong>
      {/* R101 UI-5: the same "Effect on past actions" block as the Rules page, fed by the safety check's own replay of this rule against your stored cases (a learned rule only ever allows) */}
      {d.backtest && <RuleEffect variant="inline" checkedAs="quarantine" rule={{ scope: 'website', actionClass: d.backtest.cleared?.[0]?.actionClass ?? '*', decision: 'allow' }} fixed={effectOfCases(d.backtest)} />}
      {d.backtest && d.backtest.blockedWouldClear > 0 && <span className="ap-q__error">{qn('m.blockedCase')}</span>}
      {weakens && (
        <label className="ap-check">
          <input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />
          <span><span className="ap-q__chip">{qn('m.lowers')}</span> {qn('m.understand')}</span>
        </label>
      )}
      <span className="ap-q__row">
        <Key disabled={!!weakens && !confirm || (d.backtest?.blockedWouldClear ?? 0) > 0} onClick={() => { void save() }} kind="main">{tr('rl.draft.save')}</Key>
        <Key onClick={() => { setConfirm(false); setState({ kind: 'idle' }) }}>{tr('dialog.cancel')}</Key>
      </span>
    </div>
  )
}

/** Extra block inside the approval card: "Make this a rule" for approvals raised by a quarantine case. `detailsOpen` (QUA-3) opens Details in words on the card. */
export function QuarantineApprovalExtra({ approval, detailsOpen, pageHost }: { approval: ApprovalRequest; detailsOpen?: boolean; pageHost?: string }) {
  // WP-D: an approval raised by a quarantine trial also lists the requests being held (typed text from agent-core); nothing renders without them
  return (
    <>
      <HeldEffects approval={approval} pageHost={pageHost} />
      {detailsOpen && approval.caseId ? <CardDetails approval={approval} /> : null}
      {approval.caseId ? <div data-testid="q-approval-extra" className="ap-q__row"><MakeRuleButton caseId={approval.caseId} /></div> : null}
    </>
  )
}
