// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, PHASE 3 C3 (B3): under an answer whose prompt carried the person's saved notes (the core's memory.used), one quiet line in the answer's own row, the way other AI chats
// say that memory was used: "Used 1 saved note · Don't use here". "1 saved note" opens Settings › Memory (see, change or delete them); "Don't use here" is the + menu's own "Use memory"
// switch for this chat, turned off (no new option). Once off, the line says so: "Saved notes off in this chat · Use them".
import { useState } from 'react'
import { openSettings } from '../../state/app'
import { tr, trRich } from '../../ui/tr'
import { call } from '../agents/model'
import './used.css'

export function MemoryUsedLine({ chatId, count }: { chatId: string; count: number }) {
  const [off, setOff] = useState(false)
  const [busy, setBusy] = useState(false)
  const turn = async (disabled: boolean) => {
    setBusy(true)
    const out = await call('memory.update', { chatId, disabled })
    setBusy(false)
    if (out.ok) setOff(disabled)
  }
  if (off) {
    return (
      <span className="ap-memused" data-testid="memory-used" data-off="">
        {tr('pn.memory.used.off')}<span aria-hidden="true"> · </span>
        <button type="button" className="at-msg-action" disabled={busy} onClick={() => void turn(false)}>{tr('pn.memory.used.useThem')}</button>
      </span>
    )
  }
  return (
    <span className="ap-memused" data-testid="memory-used">
      {trRich('pn.memory.used.line', { notes: <button type="button" className="at-msg-action" title={tr('pn.memory.used.see')} onClick={() => openSettings('memory')}>{tr('pn.memory.used.notes', { count })}</button> })}
      <span aria-hidden="true"> · </span>
      <button type="button" className="at-msg-action" disabled={busy} title={tr('pn.memory.used.dontUseTitle')} onClick={() => void turn(true)}>{tr('pn.memory.used.dontUseHere')}</button>
    </span>
  )
}
