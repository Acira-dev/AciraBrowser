// SPDX-License-Identifier: AGPL-3.0-only
// Result action (next to Copy / Run again): "Save as skill" on a finished task. Main builds the skill from the run
// itself (its prompt, start page, posture and the rules from its applied card); the panel only sends the name.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { BookmarkPlus } from '@/ui/icons'
import { useState } from 'react'
import type { ResultActionProps } from '../../app/registry'
import { call } from '../agents/model'
import { tr, trRich } from '../../ui/tr'
import './skills.css'

export function SaveAsSkill({ runId, view, onOpen, onClose, onDone }: ResultActionProps) {
  // 100 §3.2: a row in the More menu (view "row") and a form in a panel (view "form"); with no view the older standalone trigger with its inline form
  const standalone = view === undefined
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [saved, setSaved] = useState<string | undefined>()
  const [dropped, setDropped] = useState(0)

  const save = async () => {
    setBusy(true)
    setError(undefined)
    const out = await call<{ skill: { name: string; droppedGrants?: number } }>('skills.save', { fromRunId: runId, name: name.trim() })
    setBusy(false)
    if (!out.ok) {
      setError(out.code === 'no_run' ? tr("pn.skills.SaveAsSkill.thisTaskCannotBeSaved") : out.message)
      return
    }
    const droppedN = out.skill?.droppedGrants ?? 0
    if (!standalone) {
      onDone?.(tr("pn.skills.SaveAsSkill.savedAsSkillTypeIn2", { trim: out.skill?.name ?? name.trim(), runs: droppedN > 0 ? ` ${tr("pn.skills.SaveAsSkill.notKept", { count: droppedN })}` : '' }))
      return
    }
    setSaved(out.skill?.name ?? name.trim())
    setDropped(droppedN)
    setOpen(false)
  }

  if (view === 'row') {
    return <button type="button" className="acira-menu-row" onClick={onOpen}><BookmarkPlus size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("pn.skills.SaveAsSkill.saveAsSkill")}</span><span /></button>
  }

  if (saved) {
    return (
      <span className="ap-skills__saved" role="status">
        {trRich("pn.skills.SaveAsSkill.savedAsSkillTypeIn", { saved: saved, runs: dropped > 0 && ` ${tr("pn.skills.SaveAsSkill.notKept", { count: dropped })}` })}</span>
    )
  }

  if (standalone && !open) {
    return (
      <Key onClick={() => setOpen(true)}><BookmarkPlus size={12} /> {tr("pn.skills.SaveAsSkill.saveAsSkill")}</Key>
    )
  }

  return (
    <span className="ap-skills__saveform">
      <input
        aria-label={tr("pn.skills.ImportSkill.skillName")}
        className="ac-quote"
        placeholder={tr("pn.skills.SaveAsSkill.nameThisSkill")}
        value={name}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && name.trim() && !busy) void save()
        }}
      />
      <Key disabled={busy || !name.trim()} onClick={() => void save()} kind="main">{tr("acirasidebar.save")}</Key>
      <TextButton onClick={() => (standalone ? setOpen(false) : onClose?.())}>{tr("dialog.cancel")}</TextButton>
      {error && <span className="ap-skills__problem" role="alert">{error}</span>}
    </span>
  )
}
