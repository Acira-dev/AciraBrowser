// SPDX-License-Identifier: AGPL-3.0-only
// The answer's "More" (100 §3.2): ONE quiet "…" under the answer opens the browser's panel (260, rows 30): Activity, Copy log, the features' result actions
// ("Send this to…", "Save as skill") as rows, THE divider, and the fact row "Answered by <mark> <model>". A row that needs a form (send, save) closes the menu and opens
// its form in a 320 panel from the same anchor; nothing is drawn inline under the answer and no bordered button is mixed with the quiet items.
import { useEffect, useRef, useState } from 'react'
import { Clock, Copy, Ellipsis, FileText, Play } from '@/ui/icons'
import { getRegistry } from '../app/registry'
import { appStore, openActivity, openReplay, showToast } from '../state/app'
import type { RunView } from '../state/runs'
import { Popover } from '../ui/Popover'
import { markOfProvider, ProviderMark } from '../features/model/ProviderMark'
import { markIdFor, type MarkId } from '../features/model/providerLogos'
import { prettyModel, shortModelName } from '../features/model/modelChoice'
import { modelWithLevel } from './WorkLog'
import { copyAudit } from './audit'
import { ForkFromHere } from '../chats/ForkFromHere'

import { tr } from '../ui/tr'
/** Who answered, as a person reads it: the provider's mark and the model's short name ("Sonnet 5.5"), from the receipt's provider id or its "kind/model" label. */
export function answeredBy(raw: unknown): { mark: MarkId; name: string } | undefined {
  const id = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
  if (!id) return undefined
  const p = appStore.get().providers.find(x => x.id === id)
  if (p) return { mark: markOfProvider(p), name: shortModelName(prettyModel(p.model)) || id }
  const m = /^([a-z0-9_-]+)\/(.+)$/i.exec(id)
  if (m) return { mark: markIdFor({ kind: m[1]!.toLowerCase() }), name: shortModelName(prettyModel(m[2]!)) }
  return { mark: markIdFor({ agent: id }), name: id }
}

export function MoreMenu({ run, replay, older, onOpenChange, onDetails, detailsOpen, forkAt }: { run: RunView; /** "Watch replay" belongs to the menu only for an older turn (the latest has it in the row) */ replay: boolean; older: boolean; onOpenChange?: (open: boolean) => void; /** the receipt line is not drawn (nothing to report): Details opens from here instead */ onDetails?: () => void; detailsOpen?: boolean; /** R101 UI-6 (N3): the message this turn ends with; given, the menu offers "Fork from here" */ forkAt?: string }) {
  const reg = getRegistry()
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<number | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const who = answeredBy(run.receipt?.leaves?.model.provider)
  const Form = form === null ? undefined : reg.resultActions[form]
  useEffect(() => onOpenChange?.(open), [open, onOpenChange])
  return (
    <>
      <button ref={trigger} type="button" className="at-msg-action at-msg-action--icon" aria-label={tr("pn.app.more")} title={tr("pn.app.more")} aria-haspopup="menu" aria-expanded={open || form !== null} onClick={() => { if (open || form !== null) { setOpen(false); setForm(null) } else setOpen(true) }}><Ellipsis size={14} /></button>
      {/* review C2: ONE plate: Send to / Save as skill turns the menu into its form in place (the form's content comes in as a menu's does), never a second plate opening while the first
          one leaves; a second press on the key closes it */}
      <Popover closeOnQuestion open={open || form !== null} onClose={() => { setOpen(false); setForm(null) }} triggerRef={trigger} side="bottom" align="start" gap={6} label={tr("pn.app.more")} className={Form ? 'acira-panel acira-panel-wide ap-pop--form' : 'acira-panel ap-pop--more'}>
        {Form ? <div className="ap-more-form" key="form"><Form runId={run.runId} chatId={run.chatId} view="form" onClose={() => setForm(null)} onDone={message => { setForm(null); showToast(message) }} /></div> : <div className="ap-more" key="menu">
          {replay && older && reg.ReplayView && <button type="button" className="acira-menu-row" onClick={() => { setOpen(false); openReplay(run.runId) }}><Play size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("agent.chats.replay")}</span><span /></button>}
          {onDetails && <button type="button" className="acira-menu-row" onClick={() => { setOpen(false); trigger.current?.focus(); onDetails() }} title={tr("pn.run.MoreMenu.timeStepsAndWhatWas")}><FileText size={16} className="acira-menu-icon" /><span className="acira-menu-title">{detailsOpen ? tr("pn.approvals.ApprovalCard.hideDetails") : tr("qn.details")}</span></button>}
          <button type="button" className="acira-menu-row" onClick={() => { setOpen(false); trigger.current?.focus(); openActivity(run.runId) }} title={tr("pn.run.MoreMenu.everyStepIncludingBlockedAnd")}><Clock size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("pn.run.MoreMenu.whatItDid")}</span><span /></button>
          <button type="button" className="acira-menu-row" onClick={() => { setOpen(false); void copyAudit(run.runId) }} title={tr("pn.run.MoreMenu.redactedJsonNoPasswordsCard")}><Copy size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("pn.run.MoreMenu.copyLog")}</span><span /></button>
          {forkAt && <ForkFromHere chatId={run.chatId} messageId={forkAt} onDone={() => setOpen(false)} />}
          {reg.resultActions.map((Action, i) => <Action key={i} runId={run.runId} chatId={run.chatId} view="row" onOpen={() => { setOpen(false); setForm(i) }} />)}
          {who && (
            <>
              <div className="acira-menu-sep" role="separator" />
              <div className="acira-menu-row acira-menu-row-fact" data-testid="answered-by"><ProviderMark mark={who.mark} /><span className="acira-menu-title">{tr("pn.run.MoreMenu.answeredBy")}</span><span className="acira-menu-value">{modelWithLevel(who.name, run.budget?.effort)}</span></div>
            </>
          )}
        </div>}
      </Popover>
    </>
  )
}
