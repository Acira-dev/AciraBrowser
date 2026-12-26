// SPDX-License-Identifier: AGPL-3.0-only
// The detail card of one Activity entry (board 15, right): what, where, why (the decision, who answered and how long it waited, the rule, the model), the screenshot
// that was recorded, and the two ways on: Open task and Watch from here. Everything is the core's template-built entry plus the recorded frame; nothing here asks a page.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { boxStyle as sharedBoxStyle } from '../../approvals/Frame' // HL1: one test for "does this box fit this picture" (a box that does not is not drawn)
import { frameUrl } from '../../ipc/frames'
import { Globe, Play, X } from '../../ui/icons'
import { SensitiveTile } from '../../ui/SensitiveTile'
import { usePresence } from '../../ui/usePresence'
import { tr, trRich, sayText, useTr } from '../../ui/tr'
import { modelLabel } from '../../run/WorkLog'
import { openAuditSession } from '../audit/handoff'
import { getActivity } from './api'
import { answeredSentence, decisionSentence, DECISION_TONE, ruleSentence, triggerWords, whenSentence, type ActivityEntry, type ActivityEvidence } from './model'

interface Props {
  entry: ActivityEntry | undefined
  onClose: () => void
  onOpenTask: (e: ActivityEntry) => void
  onWatch: (e: ActivityEntry) => void
  onOpenRule: (e: ActivityEntry) => void
}

const layer = (): HTMLElement => document.getElementById('root') ?? document.body

export function ActivityDrawer({ entry, onClose, onOpenTask, onWatch, onOpenRule }: Props) {
  useTr() // re-renders when the browser language changes
  const { mounted, closing } = usePresence(!!entry, 140)
  // the card keeps showing the last entry while it leaves (a node is never cut)
  const last = useRef<ActivityEntry | undefined>(undefined)
  if (entry) last.current = entry
  const shown = entry ?? last.current
  const [evidence, setEvidence] = useState<ActivityEvidence | undefined>()
  useEffect(() => {
    setEvidence(undefined)
    if (!entry?.evidenceId) return
    let alive = true
    getActivity(entry.id).then(
      (r) => { if (alive) setEvidence(r?.detail?.evidence) },
      () => undefined,
    )
    return () => { alive = false }
  }, [entry?.id, entry?.evidenceId])
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!entry) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [entry, onClose])
  if (!mounted || !shown) return null
  const e = shown
  const rule = ruleSentence(e)
  const answered = answeredSentence(e)
  const quarantine = e.quarantine
  const task = !!e.runId
  return createPortal(
    <aside ref={card} className="ap-activity__drawer" role="complementary" aria-label={tr("pn.activity.ActivityDrawer.activityDetail")} data-testid="activity-drawer" data-closing={closing || undefined}>
      <div className="ap-activity__drawer-head">
        <h2 className="ap-activity__drawer-title">{sayText(e.say, e.sentence)}</h2>
        <p className="ap-activity__drawer-sub">{whenSentence(e)}</p>
        <button type="button" className="ap-activity__drawer-x" aria-label={tr("taskmanager.close")} onClick={onClose}><X size={14} /></button>
      </div>
      <dl className="ap-activity__facts">
        {e.site && <div className="ap-activity__fact"><dt>{tr("al.dr.where")}</dt><dd><Globe size={16} aria-hidden="true" />{e.site}</dd></div>}
        <div className="ap-activity__fact"><dt>{tr("al.f.decision")}</dt><dd data-tone={DECISION_TONE[e.decision] === 'danger' ? 'danger' : undefined}>{decisionSentence(e)}{e.unconfirmed ? '. The outcome was not confirmed.' : ''}</dd></div>
        {answered && <div className="ap-activity__fact"><dt>{tr("al.dr.answered")}</dt><dd>{answered}</dd></div>}
        {rule && <div className="ap-activity__fact"><dt>{tr("al.dr.rule")}</dt><dd>{rule.yours ? <button type="button" className="ap-activity__fact-link" onClick={() => onOpenRule(e)}>{rule.text}</button> : rule.text}</dd></div>}
        {quarantine && (
          <div className="ap-activity__fact"><dt>{tr("al.dr.safety")}</dt><dd><ul className="ap-activity__facts-list">
            <li>{quarantine.outcome === 'block' ? tr("pn.activity.ActivityDrawer.stoppedIt") : quarantine.outcome === 'allow' ? tr("pn.activity.ActivityDrawer.clearedIt") : tr("pn.activity.ActivityDrawer.askedYouToDecide")}{quarantine.latencyMs ? ` (${(quarantine.latencyMs / 1000).toFixed(1)} s)` : ''}</li>
            {triggerWords(quarantine.triggers).map((t) => <li key={t}>{t}</li>)}
          </ul></dd></div>
        )}
        {e.file && <div className="ap-activity__fact"><dt>{tr("platform.file")}</dt><dd>{e.file.name}{e.file.bytes ? `, ${fileSize(e.file.bytes)}` : ''}</dd></div>}
        {e.vault && <div className="ap-activity__fact"><dt>{trRich("pn.activity.ActivityDrawer.saved", { vault: e.vault })}</dt><dd>{tr("al.dr.vault")}</dd></div>}
        {e.account && <div className="ap-activity__fact"><dt>{tr("al.dr.account")}</dt><dd>{e.account}</dd></div>}
        {e.worker && <div className="ap-activity__fact"><dt>{tr("al.dr.helper")}</dt><dd>{e.worker}</dd></div>}
        {e.model && <div className="ap-activity__fact"><dt>{tr("aciraSettings.model")}</dt><dd>{modelLabel(e.model)}</dd></div>}
      </dl>
      {e.evidenceId && (
        <div className="ap-activity__shot" data-testid="activity-evidence">
          {evidence?.protectedLabel ? (
            <div className="ap-activity__shot-frame"><div className="ap-activity__shot-locked"><SensitiveTile kind="line" /></div></div>
          ) : evidence ? (
            <span className="ap-activity__shot-frame">
              <img src={frameUrl(evidence.runId, evidence.seq)} alt={tr("al.shot.alt")} loading="lazy" />
              {evidence.box && evidence.imageW && evidence.imageH && sharedBoxStyle(evidence.box, { w: evidence.imageW, h: evidence.imageH }) && <span className="ap-activity__shot-box" style={boxStyle(evidence)} aria-hidden="true" />}
            </span>
          ) : (
            <div className="ap-activity__shot-frame"><div className="ap-activity__shot-locked"><span>{tr("al.shot.loading")}</span></div></div>
          )}
          <p>{e.decidedBy.user ? tr("pn.activity.ActivityDrawer.thePageWhenAciraAsked") : tr("al.shot.cap")}{evidence?.box ? tr("pn.activity.ActivityDrawer.theBoxShowsWhatAcira") : ''}</p>
        </div>
      )}
      {task && (
        <div className="ap-activity__drawer-acts">
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => onOpenTask(e)}>{tr("pn.activity.ActivityDrawer.openTask")}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => onWatch(e)}><Play size={14} />{tr("pn.activity.ActivityDrawer.watchFromHere")}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary" data-testid="activity-see-audit" onClick={() => void openAuditSession(e.runId)}>{tr("pn.activity.ActivityDrawer.seeInAuditLog")}</button>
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
function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
