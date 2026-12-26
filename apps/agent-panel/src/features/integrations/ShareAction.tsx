// SPDX-License-Identifier: AGPL-3.0-only
// "Send this to ..." next to the finished task's buttons: share the final answer (and, if you want, the evidence page of the run) through an integration you
// connected: Gmail, Outlook, or your own paired Telegram / Slack / Discord chat. Pressing Send does NOT send: it asks you, in this chat, to approve a normal send
// that names the recipient (the same card and the same rules as any action). Nothing is shared by itself.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useState } from 'react'
import { ExternalLink } from '@/ui/icons'
import { MenuSelect } from '../../ui/MenuSelect'
import { openSettings } from '../../state/app'
import type { ResultActionProps } from '../../app/registry'
import { call } from '../agents/model'

import { tr, trRich } from '../../ui/tr'
interface Target {
  id: string
  name: string
  kind: 'email' | 'chat'
  evidence: boolean
  note?: string
}

const splitAddresses = (s: string): string[] => s.split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean)

export function ShareAction({ runId, view, onOpen, onClose, onDone }: ResultActionProps) {
  // 100 §3.2: in the More menu it is a row (view "row") and a form in a panel (view "form"); with no view it is the older standalone trigger with its inline form
  const standalone = view === undefined
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [targets, setTargets] = useState<Target[] | undefined>()
  const [hasAnswer, setHasAnswer] = useState(true)
  const [target, setTarget] = useState('')
  const [to, setTo] = useState('')
  const [subject, setSubject] = useState('')
  const [evidence, setEvidence] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [sent, setSent] = useState<string | undefined>()

  const load = async () => {
    setOpen(true)
    setLoading(true)
    setProblem(undefined)
    const out = await call<{ targets: Target[]; hasAnswer: boolean; defaultSubject: string }>('integrations.share', { action: 'targets', runId })
    setLoading(false)
    if (!out.ok) return setProblem(out.message)
    setTargets(out.targets)
    setHasAnswer(out.hasAnswer)
    setSubject(out.defaultSubject)
    setTarget(out.targets[0]?.id ?? '')
  }

  useEffect(() => { if (view === 'form') void load() }, [view]) // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => (standalone ? setOpen(false) : onClose?.())
  const chosen = targets?.find((t) => t.id === target)

  const send = async () => {
    if (!chosen) return
    setBusy(true)
    setProblem(undefined)
    const out = await call('integrations.share', {
      action: 'send',
      runId,
      target: chosen.id,
      ...(chosen.kind === 'email' ? { to: splitAddresses(to), subject } : {}),
      ...(evidence && chosen.evidence ? { includeEvidence: true } : {}),
    })
    setBusy(false)
    if (!out.ok) return setProblem(out.message)
    const note = tr("pn.integrations.ShareAction.askingYouToApproveThe", { chat: chosen.kind === 'email' ? splitAddresses(to).join(', ') : `your ${chosen.name} chat` })
    if (standalone) { setSent(note); setOpen(false) } else onDone?.(note)
  }

  if (view === 'row') {
    return <button type="button" className="acira-menu-row" onClick={onOpen} title={tr("pn.integrations.ShareAction.sendTheAnswerByE")}><ExternalLink size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("pn.integrations.ShareAction.sendThisTo3")}</span><span /></button>
  }
  if (sent) return <span className="ap-int__small" role="status">{sent}</span>
  if (standalone && !open) {
    return (
      <Key onClick={() => void load()} title={tr("pn.integrations.ShareAction.sendTheAnswerByE")}>
        {tr("pn.integrations.ShareAction.sendThisTo2")}
      </Key>
    )
  }

  return (
    <div className="ap-int__share" role="group" aria-label={tr("pn.integrations.ShareAction.sendThisTo")} data-testid="share-form">
      {loading && <p className="ap-int__small ap-muted">{tr("pn.integrations.ShareAction.lookingForConnectedPlaces")}</p>}
      {problem && <p className="ap-int__problem" role="alert">{problem}</p>}
      {targets && targets.length === 0 && (
        <div className="ap-row">
          <span className="ap-int__small">{tr("pn.integrations.ShareAction.connectGmailOutlookOrA")}</span>
          <TextButton onClick={() => openSettings('integrations')}>{tr("pn.connectors.ConnectorsSection.connectAnApp")}</TextButton>
          <TextButton onClick={close}>{tr("taskmanager.close")}</TextButton>
        </div>
      )}
      {targets && targets.length > 0 && (
        <>
          {!hasAnswer && <p className="ap-int__problem" role="alert">{tr("pn.integrations.ShareAction.thisTaskHasNoAnswer")}</p>}
          <div className="ap-field">
            <span>{tr("pn.integrations.ShareAction.sendTo")}</span>
            <MenuSelect className="ap-conn__pick" label={tr("pn.integrations.ShareAction.sendTo")} value={target} options={targets.map((t) => ({ value: t.id, label: t.name }))} onChange={setTarget} />
          </div>
          {chosen?.kind === 'email' && (
            <>
              <label className="ap-field">
                <span>{tr("pn.integrations.ShareAction.toEMailAddresses")}</span>
                <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" autoComplete="off" aria-label={tr("pn.activity.ExportMenu.to")} />
              </label>
              <label className="ap-field">
                <span>{tr("pn.integrations.ShareAction.subject")}</span>
                <input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label={tr("pn.integrations.ShareAction.subject")} />
              </label>
            </>
          )}
          {chosen?.note && <p className="ap-int__small ap-muted">{chosen.note}</p>}
          {chosen?.evidence && (
            <label className="ap-check">
              <input type="checkbox" checked={evidence} onChange={(e) => setEvidence(e.target.checked)} aria-label={tr("pn.integrations.ShareAction.includeTheEvidenceFile2")} />
              <span>
                {trRich("pn.integrations.ShareAction.includeTheEvidenceFile", { span: <span className="ap-muted"> {tr("pn.integrations.ShareAction.whatAciraDidStepBy")}</span> })}</span>
            </label>
          )}
          <p className="ap-int__small ap-muted">{tr("pn.integrations.ShareAction.pressingSendAsksYouTo")}</p>
          <div className="ap-row">
            <Key disabled={busy || !hasAnswer || !chosen || (chosen.kind === 'email' && splitAddresses(to).length === 0)} onClick={() => void send()} kind="main">
              {tr("pn.integrations.ShareAction.sendForApproval")}
            </Key>
            <TextButton onClick={close}>{tr("dialog.cancel")}</TextButton>
          </div>
        </>
      )}
    </div>
  )
}
