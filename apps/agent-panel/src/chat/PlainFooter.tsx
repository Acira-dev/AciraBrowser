// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-6 (N3): the actions under an answer that has no run of its own, which is what every turn of a forked chat's copied conversation is (the run, its steps and its replay
// stayed with the parent). The same quiet row as a run's answer (Copy, then the "…" More in the browser's panel menu) with the one row that still makes sense there:
// "Fork from here". Shown on hover or focus of the turn like the run footer's actions (thread.css).
import { useRef, useState } from 'react'
import { Ellipsis } from '@/ui/icons'
import { ForkFromHere } from '../chats/ForkFromHere'
import { Popover } from '../ui/Popover'
import { copyAnswerChecked, MessageCopy } from './copyMessage'

import { tr } from '../ui/tr'
export function PlainFooter({ chatId, answer, forkAt }: { chatId: string; answer: string; forkAt: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const copy = () => copyAnswerChecked(answer, undefined)
  return (
    <div className="ap-result" data-testid="plain-footer" data-quiet="">
      <div className="ap-row ap-result__actions">
        {answer && <MessageCopy label={tr("pn.app.copyAnswer")} onCopy={copy} />}
        <button ref={trigger} type="button" className="at-msg-action at-msg-action--icon" aria-label={tr("pn.app.more")} title={tr("pn.app.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}><Ellipsis size={14} /></button>
        <Popover open={open} onClose={() => setOpen(false)} triggerRef={trigger} side="bottom" align="start" gap={6} label={tr("pn.app.more")} className="acira-panel ap-pop--more">
          <div className="ap-more"><ForkFromHere chatId={chatId} messageId={forkAt} onDone={() => setOpen(false)} /></div>
        </Popover>
      </div>
    </div>
  )
}
