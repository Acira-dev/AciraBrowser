// SPDX-License-Identifier: AGPL-3.0-only
// Review of a taught skill before it is saved: the steps in plain words (editable, removable), which typed values become
// parameters, what the saved rules will do, and what the skill will send to the model. Typed values stay masked; "Show" asks
// main for ONE value on an explicit click. Nothing is saved until the user presses Save.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { call } from '../agents/model'
import './skills.css'
import { buildEdits, END_TEXT, HANDOFF_BADGE, type StepEdit, type StopReason, type TeachDraft, type TeachStep } from './teach-model'

import { tr, trRich } from '../../ui/tr'
export interface TeachReviewProps {
  draft: TeachDraft
  endedBecause?: StopReason
  onSaved: (name: string) => void
  onDiscard: () => void
}

export function TeachReview({ draft, endedBecause, onSaved, onDiscard }: TeachReviewProps) {
  const [name, setName] = useState(draft.name)
  const [description, setDescription] = useState(draft.description)
  const [edits, setEdits] = useState<Record<string, StepEdit>>({})
  const [shown, setShown] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  // `undefined` in a patch means "forget my edit of that field" (e.g. a mode change lets Acira re-word the step).
  const patch = (id: string, p: StepEdit) =>
    setEdits((e) => {
      const next: Record<string, unknown> = { ...e[id], ...p }
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k]
      return { ...e, [id]: next as StepEdit }
    })
  const removed = (s: TeachStep) => edits[s.id]?.removed === true
  const mode = (s: TeachStep) => edits[s.id]?.valueMode ?? s.valueMode
  const kept = draft.steps.filter((s) => !removed(s))
  const paramCount = kept.filter((s) => s.paramKey && mode(s) === 'param').length

  const show = async (s: TeachStep) => {
    if (shown[s.id] !== undefined) return setShown(({ [s.id]: _drop, ...rest }) => rest)
    const out = await call<{ value: string }>('skills.save', { teach: { action: 'reveal', stepId: s.id } })
    if (out.ok) setShown((v) => ({ ...v, [s.id]: out.value }))
    else setError(out.message)
  }

  const save = async () => {
    setBusy(true)
    setError(undefined)
    const out = await call<{ skill: { name: string } }>('skills.save', { teach: { action: 'save', edits: buildEdits(name, description, edits) } })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    onSaved(out.skill.name)
  }

  return (
    <section className="ac ap-teach ap-teach--review" aria-label={tr("pn.skills.TeachReview.reviewTheNewSkill")} data-testid="teach-review">
      <div className="ap-teach__head">
        <strong>{tr("pn.skills.TeachReview.reviewWhatAciraLearned")}</strong>
        <span className="ap-muted">{trRich("pn.skills.TeachReview.nothingIsSavedUntilYou", { endedBecause: endedBecause && END_TEXT[endedBecause] ? ` ${END_TEXT[endedBecause]}` : '' })}</span>
      </div>
      <label className="ap-field">
        <span>{tr("acirasidebar.name")}</span>
        <input aria-label={tr("pn.skills.ImportSkill.skillName")} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="ap-field">
        <span>{tr("pn.skills.SkillsSection.description")}</span>
        <input aria-label={tr("pn.skills.SkillsSection.description")} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {draft.startUrl && <p className="ap-teach__small ap-muted">{trRich("pn.skills.TeachReview.itStartsAt", { startUrl: draft.startUrl })}</p>}

      <ol className="ap-teach__steps" aria-label={tr("bt.steps")}>
        {draft.steps.map((s) => {
          const isValue = !!s.paramKey && !s.handoff
          const m = mode(s)
          return (
            <li key={s.id} className="ap-teach__step" data-removed={removed(s) ? '' : undefined} data-kind={s.kind}>
              <div className="ap-teach__steprow">
                <input type="checkbox" aria-label={tr("pn.skills.TeachReview.keepStep", { value: s.text.slice(0, 40) })} checked={!removed(s)} onChange={(e) => patch(s.id, { removed: !e.target.checked })} />
                <input
                  className="ac-quote ap-teach__text"
                  aria-label={tr("pn.skills.TeachReview.stepText", { id: s.id })}
                  value={edits[s.id]?.text ?? s.text}
                  disabled={removed(s)}
                  onChange={(e) => patch(s.id, { text: e.target.value })}
                />
              </div>
              <div className="ap-row ap-teach__badges">
                {s.asks && <span className="ap-pill" data-decision="ask">{tr("pn.skills.TeachReview.aciraAsksYouFirst")}</span>}
                {s.handoff && <span className="ap-pill" data-decision="ask">{HANDOFF_BADGE[s.handoff]}</span>}
              </div>
              {isValue && !removed(s) && (
                <div className="ap-teach__value">
                  <label className="ap-check">
                    <input type="radio" name={`mode-${s.id}`} checked={m === 'param'} onChange={() => patch(s.id, { valueMode: 'param', text: undefined })} />
                    <span>{tr("pn.skills.TeachReview.askMeEachTime")}</span>
                  </label>
                  <label className="ap-check">
                    <input type="radio" name={`mode-${s.id}`} checked={m === 'fixed'} onChange={() => patch(s.id, { valueMode: 'fixed', text: undefined })} />
                    <span>{tr("pn.skills.TeachReview.alwaysTheSame")}</span>
                  </label>
                  <span className="ap-muted ap-teach__small">
                    {trRich("pn.skills.TeachReview.youEntered", { code: shown[s.id] !== undefined ? <code>{shown[s.id]}</code> : <code>{s.valueHint}</code>, button: <button type="button" className="ap-teach__link" onClick={() => void show(s)}>{shown[s.id] !== undefined ? tr("usage.hide") : tr("usage.show")}</button> })}</span>
                  {m === 'param' && (
                    <>
                      <label className="ap-field">
                        <span>{tr("pn.skills.TeachReview.nameOfThisValue")}</span>
                        <input aria-label={tr("pn.skills.TeachReview.valueName", { id: s.id })} value={edits[s.id]?.label ?? draft.params.find((p) => p.stepId === s.id)?.label ?? ''} onChange={(e) => patch(s.id, { label: e.target.value, text: undefined })} />
                      </label>
                      <label className="ap-check">
                        <input type="checkbox" aria-label={tr("pn.skills.TeachReview.keepMyExample", { id: s.id })} checked={edits[s.id]?.keepExample === true} onChange={(e) => patch(s.id, { keepExample: e.target.checked })} />
                        <span>{tr("pn.skills.TeachReview.rememberWhatIEnteredAs")}</span>
                      </label>
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ol>

      <div className="ap-teach__box">
        <strong className="ap-teach__small">{tr("pn.skills.TeachReview.whatThisSkillMayDo")}</strong>
        <ul className="ap-teach__lines" aria-label={tr("pn.skills.SkillRunForm.whatItMayDo")}>
          {draft.rulesSummary.map((l) => (
            <li key={l} className="ap-teach__small ap-muted">{l}</li>
          ))}
        </ul>
      </div>
      <ul className="ap-teach__lines" aria-label={tr("pn.rules.AddRule.notes")}>
        {draft.notes.map((n) => (
          <li key={n} className="ap-teach__small ap-muted">{n}</li>
        ))}
      </ul>
      <p className="ap-teach__small ap-muted">
        {trRich("pn.skills.TeachReview.stepValueYouFillIn", { count: kept.length, paramCount: paramCount })}</p>
      {error && <p className="ap-skills__problem" role="alert">{error}</p>}
      <div className="ap-card__foot">
        <Key disabled={busy} onClick={onDiscard}>{tr("bt.discard")}</Key>
        <Key disabled={busy || !name.trim() || kept.length === 0} onClick={() => void save()} kind="main">{tr("pn.skills.ImportSkill.saveSkill")}</Key>
      </div>
    </section>
  )
}
