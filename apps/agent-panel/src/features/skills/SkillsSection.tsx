// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Skills (F27): saved tasks. List, edit (name, description, task, start page, posture), delete, run, and
// schedule. A skill's saved rules start the run's permission card pre-filled with "from skill" rows; nothing is sent
// from the skill without the normal gate.
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { goToChat } from '../../state/goToChat'
import { call } from '../agents/model'
import { WhenFields } from '../schedules/ScheduleForm'
import { useUnread } from '../../ui/DateTimeField'
import { emptyForm, specFromForm, type ScheduleForm } from '../schedules/model'
import './skills.css'
import { cardFromSkill } from './gallery-model'
import { normalizeSkills, POSTURE_TEXT, ruleLine, type SkillView } from './model'
import { ImportSkill } from './ImportSkill'
import { SkillRunForm } from './SkillRunForm'
import { saveTextFile } from './share-model'

import { tr, trRich } from '../../ui/tr'
import { ListLoading, useListMotion, useSkeletonGate } from '../../ui/motion/a-list'
interface EditState {
  id: string
  name: string
  description: string
  prompt: string
  startUrl: string
  posture: 'read_only' | 'ask_first'
  /** A skill taught by showing: the text edited is its steps (with the markers for values), not the preview. */
  taught: boolean
}

/** A skill that asks for values each run (a taught one) opens the form instead of starting at once. */
const asksValues = (s: SkillView): boolean => (s.params?.length ?? 0) > 0

export function SkillsSection({ embedded }: { embedded?: boolean } = {}) {
  const [skills, setSkills] = useState<SkillView[]>([])
  const [loaded, setLoaded] = useState(false)
  const [edit, setEdit] = useState<EditState | undefined>()
  const [form, setForm] = useState<{ id: string; mode: 'run' | 'schedule' } | undefined>()
  // 14.12 clarity: deleting a skill asks once, as deleting a schedule or a chat does (it cannot be undone)
  const [askDelete, setAskDelete] = useState<string | undefined>()
  const [scheduling, setScheduling] = useState<{ id: string; form: ScheduleForm } | undefined>()
  const [unread, onBad] = useUnread() // RULED 25 Dec 2026 (F6)
  const [problem, setProblem] = useState<string | undefined>()
  const [message, setMessage] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    try {
      const raw = await ipc().invoke('skills.list', {})
      if (mounted.current) setSkills(normalizeSkills(raw))
    } catch {
      /* keep what is shown */
    }
    if (mounted.current) setLoaded(true)
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setProblem(undefined)
    setMessage(undefined)
    try {
      await fn()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const saveEdit = () =>
    act(async () => {
      if (!edit) return
      const out = await call('skills.save', { id: edit.id, name: edit.name, description: edit.description, ...(edit.taught ? { template: edit.prompt } : { prompt: edit.prompt }), startUrl: edit.startUrl.trim() || undefined, posture: edit.posture })
      if (!out.ok) return setProblem(out.message)
      setEdit(undefined)
      await refresh()
    })

  const run = (s: SkillView) =>
    act(async () => {
      const out = await call<{ chatId: string }>('skills.run', { id: s.id })
      if (!out.ok) return setProblem(out.message)
      setMessage(tr("pn.skills.SkillsSection.startedItOpensInIts", { name: s.name }))
      if (out.chatId) goToChat(out.chatId)
    })

  const exportSkill = (s: SkillView) =>
    act(async () => {
      const out = await call<{ filename: string; json: string }>('skills.list', { export: s.id })
      if (!out.ok) return setProblem(out.message)
      const how = await saveTextFile(out.filename, out.json)
      if (how === 'failed') return setProblem(tr("pn.skills.SkillsSection.couldNotSaveTheFile"))
      setMessage(how === 'saved' ? tr("pn.skills.SkillsSection.savedItHoldsTheTask", { filename: out.filename }) : tr("pn.skills.SkillsSection.copiedTheSkillFileTo"))
    })

  const remove = (s: SkillView) =>
    act(async () => {
      const out = await call('skills.delete', { id: s.id })
      if (!out.ok) setProblem(out.message)
      await refresh()
    })

  const schedule = () =>
    act(async () => {
      if (!scheduling) return
      const spec = specFromForm(scheduling.form)
      if (typeof spec === 'string') return setProblem(spec)
      const s = skills.find((k) => k.id === scheduling.id)
      const out = await call('schedules.upsert', { schedule: { title: s?.name ?? 'Skill', prompt: '', skillId: scheduling.id, spec } })
      if (!out.ok) return setProblem(out.message)
      setScheduling(undefined)
      setMessage(tr("pn.skills.SkillsSection.scheduledYouCanChangeOr"))
    })

  const gate = useSkeletonGate(loaded)
  const listRef = useRef<HTMLUListElement>(null)
  const said = useListMotion(listRef, skills.map(x => x.id), id => skills.find(x => x.id === id)?.name.slice(0, 60) ?? '')
  if (!loaded) return <ListLoading text={tr("pn.skills.SkillsSection.loadingSkills")} gate={gate} />

  return (
    <div className="ap-skills" data-testid="skills-section">
      {!embedded && (
        <HowItWorks>
        <p className="ap-skills__lead">
          {trRich("pn.skills.SkillsSection.aSkillIsATask", { code: <code>/</code> })}</p>
        </HowItWorks>
      )}
      {problem && <p className="ap-skills__problem" role="alert">{problem}</p>}
      {message && <p className="ap-skills__note" role="status">{message}</p>}
      <ImportSkill
        onSaved={(n) => {
          setMessage(tr("pn.skills.SkillsSection.savedItAlwaysAsksBefore", { n: n }))
          void refresh()
        }}
      />
      {skills.length === 0 && <p className="ap-muted">{tr("pn.skills.SkillsSection.noSkillsYetFinishA")}</p>}
      <span className="ap-sr-only" aria-live="polite" data-testid="list-removed">{said}</span>
      <ul ref={(el) => { listRef.current = el; gate.revealRef(el) }} className="ap-skills__list" aria-label={tr("aciraSettings.skills")}>
        {skills.map((s) => (
          <li key={s.id} data-row={s.id} className="ap-skills__item">
            <div className="ap-skills__head">
              <strong>{s.name}</strong>
              <span className="ap-skills__meta">
                {s.taught && <span className="ap-skills__tag">{tr("pn.skills.SkillsSection.taughtByShowing")}</span>}
                {s.instanceOf && <span className="ap-skills__tag">{tr("pn.skills.SkillsSection.copyForASchedule")}</span>}
                {s.imported && <span className="ap-skills__tag">{tr("setup.summary.imported")}</span>}
                <span className="ap-muted">{POSTURE_TEXT[s.posture ?? 'ask_first']}</span>
              </span>
            </div>
            {s.description && <span className="ap-muted ap-skills__small">{s.description}</span>}
            <span className="ap-skills__task">{s.prompt}</span>
            {s.startUrl && <span className="ap-muted ap-skills__small">{trRich("pn.skills.ImportSkill.startsAt", { startUrl: s.startUrl })}</span>}
            {s.taskRules.length > 0 && (
              <ul className="ap-skills__rules" aria-label={tr("pn.skills.SkillsSection.rulesOf", { name: s.name })}>
                {s.taskRules.map((r, i) => (
                  <li key={`${r.id}-${i}`} className="ap-skills__small">{ruleLine(r)}</li>
                ))}
              </ul>
            )}
            <div className="ap-row ap-skills__tools">
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => (asksValues(s) ? setForm({ id: s.id, mode: 'run' }) : void run(s))}>{tr("routinespage.run")}</button>
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => (asksValues(s) ? setForm({ id: s.id, mode: 'schedule' }) : setScheduling({ id: s.id, form: { ...emptyForm(), title: s.name } }))}>{tr("pn.accounts.AccountForms.schedule")}</button>
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => setEdit({ id: s.id, name: s.name, description: s.description, prompt: s.taught && s.template ? s.template : s.prompt, startUrl: s.startUrl ?? '', posture: s.posture === 'read_only' ? 'read_only' : 'ask_first', taught: !!(s.taught && s.template) })}>{tr("main.edit")}</button>
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void exportSkill(s)}>{tr("shortcuts.export")}</button>
              {askDelete === s.id
                ? (
                  <span className="ap-sched__confirm" data-testid="skill-confirm">
                    <span className="ap-muted ap-sched__small">{tr('pn.skills.clarity.deleteAsk', { name: s.name })}</span>
                    <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setAskDelete(undefined)}>{tr("main.cancel")}</button>
                    <button type="button" className="ap-btn acira-button acira-button-danger acira-button-primary ap-btn--sm ap-btn--danger" disabled={busy} onClick={() => { setAskDelete(undefined); void remove(s) }}>{tr("workspaces.deleteShort")}</button>
                  </span>
                )
                : <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => setAskDelete(s.id)}>{tr("workspaces.deleteShort")}</button>}
            </div>
            {form?.id === s.id && (
              <SkillRunForm
                card={cardFromSkill(s)}
                mode={form.mode}
                onClose={() => setForm(undefined)}
                onDone={(m) => {
                  setMessage(m)
                  void refresh()
                }}
              />
            )}
          </li>
        ))}
      </ul>

      {scheduling && (
        <section className="ap-card" aria-label={tr("pn.skills.SkillsSection.scheduleThisSkill")}>
          <div className="ap-card__head"><h3>{trRich("pn.skills.SkillsSection.schedule", { name: skills.find((k) => k.id === scheduling.id)?.name })}</h3></div>
          <WhenFields value={scheduling.form} onBad={onBad} onChange={(patch) => { setProblem(undefined) /* RULED 25 Dec 2026 (review round, small e) */; setScheduling({ ...scheduling, form: { ...scheduling.form, ...patch } }) }} />
          <p className="ap-skills__small ap-muted">{tr("pn.skills.SkillsSection.itRunsWhileAciraIs")}</p>
          <div className="ap-card__foot">
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setScheduling(undefined)}>{tr("dialog.cancel")}</button>
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || unread} onClick={() => void schedule()}>{tr("pn.skills.SkillRunForm.saveSchedule")}</button>
          </div>
        </section>
      )}

      {edit && (
        <section className="ap-card ap-skills__form" aria-label={tr("pn.skills.SkillsSection.editSkill")}>
          <div className="ap-card__head"><h3>{tr("pn.skills.SkillsSection.editSkill")}</h3></div>
          <label className="ap-field"><span>{tr("acirasidebar.name")}</span><input aria-label={tr("acirasidebar.name")} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label className="ap-field"><span>{tr("pn.skills.SkillsSection.description")}</span><input aria-label={tr("pn.skills.SkillsSection.description")} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
          <label className="ap-field"><span>{edit.taught ? tr("pn.skills.SkillsSection.stepsPartsInDoubleBraces") : tr("pn.activity.ActivityFilters.task")}</span><textarea aria-label={tr("pn.activity.ActivityFilters.task")} rows={edit.taught ? 8 : 3} value={edit.prompt} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })} /></label>
          <label className="ap-field"><span>{tr("pn.skills.SkillsSection.startPageOptional")}</span><input aria-label={tr("pn.skills.SkillsSection.startPage")} value={edit.startUrl} onChange={(e) => setEdit({ ...edit, startUrl: e.target.value })} placeholder="https://" /></label>
          <label className="ap-field">
            <span>{tr("pn.skills.SkillsSection.howCareful")}</span>
            <select aria-label={tr("bt.posture")} value={edit.posture} onChange={(e) => setEdit({ ...edit, posture: e.target.value as EditState['posture'] })}>
              <option value="ask_first">{tr("setup.care.askFirst")}</option>
              <option value="read_only">{tr("setup.care.readOnly")}</option>
            </select>
          </label>
          <div className="ap-card__foot">
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setEdit(undefined)}>{tr("dialog.cancel")}</button>
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || !edit.name.trim() || !edit.prompt.trim()} onClick={() => void saveEdit()}>{tr("acirasidebar.save")}</button>
          </div>
        </section>
      )}
    </div>
  )
}
