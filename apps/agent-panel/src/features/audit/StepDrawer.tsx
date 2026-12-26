// SPDX-License-Identifier: AGPL-3.0-only
// The detail card of one Audit log row (the Activity card's anatomy: head, THE divider, fact rows, the recorded screenshot, the buttons). On demand only: a row shows one line, the card
// shows what happened, where, to what, who decided and why, and where it can be watched. Everything is the core's template-built row; nothing here asks a page.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { boxStyle as sharedBoxStyle } from '../../approvals/Frame' // HL1: one test for "does this box fit this picture" (a box that does not is not drawn)
import { frameUrl } from '../../ipc/frames'
import { Globe, Play, X } from '../../ui/icons'
import { SensitiveTile } from '../../ui/SensitiveTile'
import { sayText, tr, useTr, type MessageId } from '../../ui/tr'
import { usePresence } from '../../ui/usePresence'
import { modelLabel, modelWithLevel } from '../../run/WorkLog'
import { getActivity } from '../activity/api'
import type { ActivityEvidence } from '../activity/model'
import { durationWord, latencyWord, offsetOf, rowText, sizeWord, whenWord, type AuditRow, type AuditSession } from './model'

interface Props {
  row: AuditRow | undefined
  session: AuditSession
  onClose: () => void
  onWatch: (r: AuditRow) => void
  onOpenRule: (r: AuditRow) => void
}

const layer = (): HTMLElement => document.getElementById('root') ?? document.body

/** "Allowed by a rule", "Asked you, you allowed it on your phone", "Blocked by a rule. It did not run." */
export function decisionText(r: AuditRow): string | undefined {
  const rules = !!r.ruleNames?.length
  const user = r.decidedBy?.user
  const phone = user?.surface === 'phone'
  switch (r.decision) {
    case 'asked_allowed': return tr(phone ? 'al.dt.askedAllowedPhone' : 'al.dt.askedAllowed')
    case 'asked_denied': return tr(user?.surface === 'timeout' ? 'al.dt.deniedTimeout' : user?.surface === 'stop' ? 'al.dt.deniedStop' : phone ? 'al.dt.deniedPhone' : 'al.dt.denied')
    case 'blocked': return tr(rules ? 'al.dt.blockedRule' : 'al.dt.blocked')
    case 'quarantined': return tr('al.dt.quarantined')
    case 'password_filled': return tr(r.vault === 'card' ? 'al.dt.pwCard' : 'al.dt.pwLogin')
    case 'card_filled': return tr('al.dt.pwCard')
    case 'allowed': return r.quarantine?.outcome === 'allow' ? tr('al.dt.allowedSafety') : rules ? tr('al.dt.allowedRule') : tr('al.dt.allowed')
    default: return undefined
  }
}

/** Who answered a question, where, and after how long ("You, on your phone, after 0:12"). */
export function answeredText(r: AuditRow): string | undefined {
  const u = r.decidedBy?.user
  if (r.answer) {
    const where = r.answer.via === 'phone' ? 'al.ans.phone' : r.answer.via === 'timeout' ? 'al.ans.timeout' : r.answer.via === 'stop' ? 'al.ans.stop' : 'al.ans.panel'
    return r.answer.waitedMs !== undefined && r.answer.via !== 'timeout' ? tr('al.ans.after', { answer: tr(where), time: offsetOf(r.answer.waitedMs) }) : tr(where)
  }
  if (!u || r.decision === 'rule_changed' || r.decision === 'access_changed') return undefined
  if (u.surface === 'timeout') return tr('al.ans.timeout')
  if (u.surface === 'stop') return tr('al.ans.stop')
  const who = tr(u.surface === 'phone' ? 'al.ans.youPhone' : 'al.ans.youPanel')
  return u.waitedMs !== undefined ? tr('al.ans.after', { answer: who, time: offsetOf(u.waitedMs) }) : who
}

const triggerText = (t: string): string => {
  const id = `al.tg.${t}` as MessageId
  const words = tr(id)
  return words === id ? t.replace(/_/g, ' ') : words
}

export function StepDrawer({ row, session, onClose, onWatch, onOpenRule }: Props) {
  const tr = useTr()
  const { mounted, closing } = usePresence(!!row, 140)
  const last = useRef<AuditRow | undefined>(undefined)
  if (row) last.current = row
  const shown = row ?? last.current
  const [evidence, setEvidence] = useState<ActivityEvidence | undefined>()
  useEffect(() => {
    setEvidence(undefined)
    if (!row?.evidenceId) return
    let alive = true
    getActivity(row.id).then(
      (r) => { if (alive) setEvidence(r?.detail?.evidence) },
      () => undefined,
    )
    return () => { alive = false }
  }, [row?.id, row?.evidenceId])
  useEffect(() => {
    if (!row) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [row, onClose])
  if (!mounted || !shown) return null
  const r = shown
  const decision = decisionText(r)
  const answered = answeredText(r)
  const q = r.quarantine
  const placeLabel = r.to ? `${r.to}` : (r.where ?? r.site)
  const watch = `${tr('al.watchAt', { time: offsetOf(r.offsetMs) })}`
  return createPortal(
    <aside className="ap-activity__drawer ap-audit__drawer" role="complementary" aria-label={tr('al.dr.label')} data-testid="audit-drawer" data-closing={closing || undefined}>
      <div className="ap-activity__drawer-head">
        <h2 className="ap-activity__drawer-title">{rowText(r, session.by)}</h2>
        <p className="ap-activity__drawer-sub">{tr('al.dr.when', { when: whenWord(r.at), offset: offsetOf(r.offsetMs) })}</p>
        <button type="button" className="ap-activity__drawer-x" aria-label={tr('app.close')} onClick={onClose}><X size={14} /></button>
      </div>
      <dl className="ap-activity__facts">
        {placeLabel && <div className="ap-activity__fact"><dt>{tr(r.to ? 'al.dr.wentTo' : 'al.dr.where')}</dt><dd><Globe size={16} aria-hidden="true" />{placeLabel}</dd></div>}
        {r.target && <div className="ap-activity__fact"><dt>{tr('al.dr.target')}</dt><dd>{r.target.role ? `${r.target.role} ` : ''}{r.target.name ? `“${r.target.name}”` : ''}</dd></div>}
        {r.masked && <div className="ap-activity__fact"><dt>{tr('al.dr.typed')}</dt><dd>{tr('al.dr.typedValue')}</dd></div>}
        {r.account && <div className="ap-activity__fact"><dt>{tr('al.dr.account')}</dt><dd>{r.account}</dd></div>}
        {decision && <div className="ap-activity__fact"><dt>{tr('al.dr.decision')}</dt><dd data-tone={r.decision === 'blocked' || r.decision === 'quarantined' ? 'danger' : undefined}>{r.unconfirmed ? `${decision} ${tr('al.dr.unconfirmed')}` : decision}</dd></div>}
        {answered && <div className="ap-activity__fact"><dt>{tr('al.dr.answered')}</dt><dd>{answered}</dd></div>}
        {r.ruleNames && r.ruleNames.length > 0 && (
          <div className="ap-activity__fact"><dt>{tr(r.ruleNames.length > 1 ? 'al.dr.rules' : 'al.dr.rule')}</dt><dd><ul className="ap-activity__facts-list">
            {r.ruleNames.map((n, i) => <li key={`${n}-${i}`}>{r.decidedBy?.rules?.[i]?.layer === 'user' ? <button type="button" className="ap-activity__fact-link" onClick={() => onOpenRule(r)}>{sayText(r.ruleSays?.[i], n)}</button> : sayText(r.ruleSays?.[i], n)}</li>)}
          </ul></dd></div>
        )}
        {q && (
          <div className="ap-activity__fact"><dt>{tr('al.dr.safety')}</dt><dd><ul className="ap-activity__facts-list">
            <li>{tr(q.outcome === 'block' ? 'al.sc.stopped' : q.outcome === 'allow' ? 'al.sc.cleared' : 'al.sc.asked')}{q.latencyMs ? ` (${latencyWord(q.latencyMs)})` : ''}</li>
            {q.triggers.map((t) => triggerText(t)).map((t) => <li key={t}>{t}</li>)}
          </ul></dd></div>
        )}
        {r.worker && <div className="ap-activity__fact"><dt>{tr('al.dr.helper')}</dt><dd>{r.worker}</dd></div>}
        {r.file && <div className="ap-activity__fact"><dt>{tr('al.dr.file')}</dt><dd>{r.file.name}{r.file.bytes ? `, ${sizeWord(r.file.bytes)}` : ''}</dd></div>}
        {r.vault && <div className="ap-activity__fact"><dt>{tr(r.vault === 'card' ? 'al.dr.savedCard' : 'al.dr.savedLogin')}</dt><dd>{tr('al.dr.vault')}</dd></div>}
        {r.model && <div className="ap-activity__fact"><dt>{tr('al.dr.model')}</dt><dd>{modelWithLevel(modelLabel(r.model), r.effort)}</dd></div>}
        {r.durationMs !== undefined && r.durationMs >= 1000 && <div className="ap-activity__fact"><dt>{tr('al.dr.took')}</dt><dd>{durationWord(r.durationMs)}</dd></div>}
      </dl>
      {r.evidenceId && (
        <div className="ap-activity__shot" data-testid="audit-evidence">
          {evidence?.protectedLabel ? (
            <div className="ap-activity__shot-frame"><div className="ap-activity__shot-locked"><SensitiveTile kind="line" /></div></div>
          ) : evidence ? (
            <span className="ap-activity__shot-frame">
              <img src={frameUrl(evidence.runId, evidence.seq)} alt={tr('al.shot.alt')} loading="lazy" />
              {evidence.box && evidence.imageW && evidence.imageH && sharedBoxStyle(evidence.box, { w: evidence.imageW, h: evidence.imageH }) && <span className="ap-activity__shot-box" style={boxStyle(evidence)} aria-hidden="true" />}
            </span>
          ) : (
            <div className="ap-activity__shot-frame"><div className="ap-activity__shot-locked"><span>{tr('al.shot.loading')}</span></div></div>
          )}
          <p>{tr('al.shot.cap')}{evidence?.box ? ` ${tr('al.shot.box')}` : ''}</p>
        </div>
      )}
      {session.hasRecording && r.seq > 0 && (
        <div className="ap-activity__drawer-acts">
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => onWatch(r)}><Play size={14} />{watch}</button>
        </div>
      )}
    </aside>,
    layer(),
  )
}

const pct = (n: number, d: number): string => `${Math.max(0, Math.min(100, (n / d) * 100)).toFixed(2)}%`
function boxStyle(ev: ActivityEvidence) {
  const b = ev.box!
  return { left: pct(b.x, ev.imageW!), top: pct(b.y, ev.imageH!), width: pct(b.width, ev.imageW!), height: pct(b.height, ev.imageH!) }
}
