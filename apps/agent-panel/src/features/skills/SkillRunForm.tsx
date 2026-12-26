// SPDX-License-Identifier: AGPL-3.0-only
// The form behind "Run" and "Schedule" on a gallery card: the skill's few parameters (pre-filled, editable), then
// Run now (main starts the run with the skill's rules), Put in the composer (edit the words first), or Save schedule.
// Nothing here executes anything: it asks main, and every action still passes the gate.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { patchPrefs } from '../../state/app'
import { goToChat } from '../../state/goToChat'
import { call } from '../agents/model'
import { WhenFields } from '../schedules/ScheduleForm'
import { useUnread } from '../../ui/DateTimeField'
import { emptyForm, specFromForm, twelveHour, type ScheduleForm } from '../schedules/model'
import './skills.css'
import { DAY_WORDS, initialValues, missingLabels, renderPrompt, ruleSummary, safetyBadge, type GalleryCard } from './gallery-model'

import { tr, trRich, listFacts } from '../../ui/tr'
export interface SkillRunFormProps {
  card: GalleryCard
  /** The chat the run belongs to (the new-chat empty state passes its own). Without it a new chat is opened. */
  chatId?: string
  mode: 'run' | 'schedule'
  onClose: () => void
  /** A plain-words confirmation to show where the form was. */
  onDone?: (message: string) => void
}

function formFromSuggestion(card: GalleryCard): ScheduleForm {
  const s = card.schedule
  return { ...emptyForm(), title: card.title, ...(s ? { frequency: s.frequency, time: s.time, day: s.day ?? 1, every: s.every ?? 1 } : {}) }
}

export function SkillRunForm({ card, chatId, mode, onClose, onDone }: SkillRunFormProps) {
  const [values, setValues] = useState<Record<string, string>>(() => initialValues(card.params))
  const [edited, setEdited] = useState<string[]>([]) // SKILL3: the fields the person typed in (a value left at its default is the author's)
  const setField = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }))
    setEdited((e) => (e.includes(key) ? e : [...e, key]))
  }
  const [when, setWhen] = useState<ScheduleForm>(() => formFromSuggestion(card))
  const [unread, onBad] = useUnread() // RULED 25 Dec 2026 (F6)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [chatBusy, setChatBusy] = useState(false) // K37-1: something still works in this chat; the form stays as it is filled in

  const missing = missingLabels(card.params, values)
  const sent = () => Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]))
  const badge = safetyBadge(card)
  const summary = ruleSummary(card.rules)

  const runNow = async () => {
    setBusy(true)
    setError(undefined)
    setChatBusy(false)
    // A skill of mine (taught by showing) runs by id; a ready-made one by its library id. Either way main renders the steps and
    // starts the normal agent run with the skill's rules: the panel never replays anything.
    const out = await call<{ runId: string; chatId: string }>('skills.run', { ...(card.mine ? { id: card.id } : { libraryId: card.id }), params: sent(), ...(edited.length ? { edited } : {}), ...(chatId ? { chatId } : {}) })
    setBusy(false)
    // K37-1: refused because a task (or the person's coding agent) still works in this chat: the chat's own calm sentence, in the person's language, and nothing is cleared
    if (!out.ok && out.code === 'acp_busy') return setChatBusy(true)
    if (!out.ok) return setError(out.code === 'needs_params' ? out.message : out.message)
    goToChat(out.chatId)
    onDone?.(tr("pn.skills.SkillRunForm.started", { name: card.title }))
    onClose()
  }

  const toComposer = () => {
    if (!chatId) return
    patchPrefs(chatId, { draft: renderPrompt(card.prompt, values) })
    onDone?.(tr("pn.skills.SkillRunForm.putInTheMessageBox"))
    onClose()
  }

  const schedule = async () => {
    const spec = specFromForm(when)
    if (typeof spec === 'string') return setError(spec)
    setBusy(true)
    setError(undefined)
    // A schedule runs unattended, so it needs the values now: a mine-skill is copied with them filled in (the template stays as it was).
    const saved = await call<{ skill: { id: string; name: string } }>('skills.save', card.mine ? { instantiateId: card.id, params: sent() } : { libraryId: card.id, params: sent() })
    if (!saved.ok) {
      setBusy(false)
      return setError(saved.message)
    }
    const out = await call('schedules.upsert', { schedule: { title: saved.skill.name, prompt: '', skillId: saved.skill.id, spec } })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    onDone?.(tr("pn.skills.SkillRunForm.scheduledItAsksBeforeAnything"))
    onClose()
  }

  return (
    <section className="ac ap-skillform" aria-label={mode === 'run' ? `Run: ${card.title}` : `Schedule: ${card.title}`} data-testid="skill-form">
      <div className="ap-card__head">
        <h3>{mode === 'run' ? card.title : `Schedule: ${card.title}`}</h3>
        <span className="ap-pill" data-decision={badge.tone === 'reads' ? 'allow' : 'ask'}>{badge.text}</span>
      </div>
      {card.params.map((p) => {
        const id = `sf-${card.id}-${p.key}`
        return (
          <label key={p.key} className="ap-field" htmlFor={id}>
            <span>{p.label}{p.required ? ' *' : ''}</span>
            {p.kind === 'multiline' ? (
              <textarea id={id} rows={3} value={values[p.key] ?? ''} placeholder={p.placeholder} onChange={(e) => setField(p.key, e.target.value)} />
            ) : (
              <input id={id} type={p.kind === 'url' ? 'url' : 'text'} value={values[p.key] ?? ''} placeholder={p.placeholder} onChange={(e) => setField(p.key, e.target.value)} />
            )}
          </label>
        )
      })}
      {mode === 'schedule' && (
        <>
          <WhenFields value={when} onBad={onBad} onChange={(patch) => { setError(undefined) /* RULED 25 Dec 2026 (review round, small e) */; setWhen((w) => ({ ...w, ...patch })) }} />
          {card.schedule && <p className="ap-skillform__small ap-muted">{trRich("pn.skills.SkillRunForm.suggestedItRunsWhileAcira", { label: twelveHour(card.schedule.label), day: card.schedule.day !== undefined ? ` (${DAY_WORDS[card.schedule.day]})` : '' })}</p>}
          {card.usesPreviousResult && <p className="ap-skillform__small ap-muted">{tr("pn.skills.SkillRunForm.eachRunComparesWithWhat")}</p>}
        </>
      )}
      <ul className="ap-skillform__rules" aria-label={tr("pn.skills.SkillRunForm.whatItMayDo")}>
        {summary.map((line) => (
          <li key={line} className="ap-skillform__small ap-muted">{line}</li>
        ))}
      </ul>
      {error && <p className="ap-skillform__error" role="alert">{error}</p>}
      {chatBusy && !error && <p className="ap-skillform__error" role="alert" data-testid="skill-chat-busy">{tr("pn.chat.ChatError.chatBusyTitle")}<br />{tr("pn.chat.ChatError.chatBusyText")}</p>}
      <div className="ap-card__foot">
        <Key onClick={onClose}>{tr("dialog.cancel")}</Key>
        <span className="ap-row">
          {mode === 'run' && chatId && (
            <Key disabled={busy || missing.length > 0} onClick={toComposer}>{tr("pn.skills.SkillRunForm.editInTheMessageBox")}</Key>
          )}
          {mode === 'run' ? (
            <Key disabled={busy || missing.length > 0} title={missing.length ? tr("pn.skills.SkillRunForm.fillIn", { join: listFacts(missing) }) : undefined} onClick={() => void runNow()} kind="main">{tr("pn.chats.ScheduledList.runNow")}</Key>
          ) : (
            <Key disabled={busy || unread || missing.length > 0} title={missing.length ? tr("pn.skills.SkillRunForm.fillIn", { join: listFacts(missing) }) : undefined} onClick={() => void schedule()} kind="main">{tr("pn.skills.SkillRunForm.saveSchedule")}</Key>
          )}
        </span>
      </div>
    </section>
  )
}
