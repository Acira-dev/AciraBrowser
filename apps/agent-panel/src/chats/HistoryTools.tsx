// SPDX-License-Identifier: AGPL-3.0-only
// HI-3: export every chat, and delete all history after asking (a running task is kept). Lives in Settings > Privacy &
// recording as two settings rows (90-target-design.md §10: not in the Chats popover).
import { Key, TextButton } from '../../../../src/features/agent-ui/Parts'
import { useEffect, useState } from 'react'
import { ipc } from '../ipc/client'
import { saveAllHistory } from '../run/audit'
import { loadChats, useApp } from '../state/app'

import { tr } from '../ui/tr'
export function HistoryTools() {
  const chats = useApp(s => s.chats)
  const [wipe, setWipe] = useState<'idle' | 'asking' | 'busy'>('idle')
  const [wipeNote, setWipeNote] = useState('')
  useEffect(() => { void loadChats() }, [])
  const deleteAll = () => {
    setWipe('busy')
    ipc().invoke<{ deleted?: number; skipped?: number }>('chats.deleteAll').then(
      r => { const n = Number(r?.deleted) || 0, k = Number(r?.skipped) || 0; setWipeNote(tr("pn.chats.HistoryTools.deletedNPluralOneChat", { n: n, kept: k ? tr("pn.chats.HistoryTools.stillRunningKept", { k }) : '' })); void loadChats() },
      () => setWipeNote(tr("pn.chats.HistoryTools.couldnTDeleteYourHistory")),
    ).finally(() => setWipe('idle'))
  }
  return (
    <div className="ap-history" role="group" aria-label={tr("acirasidebar.allHistory")}>
      <div className="ap-set-row">
        <div><span className="ap-set-row__title">{tr("pn.chats.HistoryTools.exportAllChats")}</span><span className="ap-set-row__desc">{tr("pn.chats.HistoryTools.oneFileWithEveryChat")}</span></div>
        <Key disabled={chats.length === 0} onClick={() => void saveAllHistory()}>{tr("pn.chats.HistoryTools.exportAll")}</Key>
      </div>
      {wipe === 'idle' ? (
        <div className="ap-set-row">
          <div><span className="ap-set-row__title">{tr("pn.chats.HistoryTools.deleteAllHistory")}</span><span className="ap-set-row__desc">{tr("pn.chats.HistoryTools.everyChatItsStepsAnd")}</span></div>
          <TextButton disabled={chats.length === 0} onClick={() => { setWipeNote(''); setWipe('asking') }}>{tr("pn.chats.HistoryTools.deleteAllHistory")}</TextButton>
        </div>
      ) : (
        <div role="alertdialog" aria-label={tr("pn.chats.HistoryTools.deleteAllHistory")} className="ap-history__confirm">
          <p>{tr("pn.chats.HistoryTools.deleteEveryChatWhatThe")}</p>
          <div className="ap-row">
            <TextButton disabled={wipe === 'busy'} onClick={() => setWipe('idle')}>{tr("dialog.cancel")}</TextButton>
            <Key disabled={wipe === 'busy'} onClick={deleteAll} kind="main">{tr("pn.chats.HistoryTools.deleteEverything")}</Key>
          </div>
        </div>
      )}
      {wipeNote && <p className="ap-muted" role="status">{wipeNote}</p>}
    </div>
  )
}
