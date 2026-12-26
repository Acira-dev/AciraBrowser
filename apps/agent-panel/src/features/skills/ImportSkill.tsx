// SPDX-License-Identifier: AGPL-3.0-only
// Import a skill from a file somebody made: choose the file, READ the review card, then save. Nothing is stored before Save. The
// card shows the task as it will run, the sites it works with, the values it asks for, every rule labelled "From import" (untick
// any you do not want; none can be added), and what was removed on the way in. Text that tried to instruct an AI model needs an
// explicit "I read it".
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useRef, useState } from 'react'
import { call } from '../agents/model'
import './skills.css'
import { GithubPack, type PackSourceLine } from './GithubPack'
import { importRuleLine, normalizeReview, readFileText, type ImportReview } from './share-model'

import { tr, trRich, listFacts } from '../../ui/tr'
export function ImportSkill({ onSaved }: { onSaved: (name: string) => void }) {
  const [review, setReview] = useState<ImportReview | undefined>()
  /** Set when the skill came out of a GitHub pack: shown on the card. */
  const [source, setSource] = useState<PackSourceLine | undefined>()
  const [name, setName] = useState('')
  const [kept, setKept] = useState<Set<number>>(new Set())
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const input = useRef<HTMLInputElement>(null)

  const adopt = (r: ImportReview, from?: PackSourceLine) => {
    setSource(from)
    setReview(r)
    setName(r.name)
    setKept(new Set(r.rules.map((x) => x.index)))
    setAck(false)
    setError(undefined)
  }

  const choose = async (file: File | undefined) => {
    if (!file) return
    setError(undefined)
    setBusy(true)
    try {
      const text = await readFileText(file)
      const out = await call<{ review: unknown }>('skills.save', { import: { action: 'review', text } })
      if (!out.ok) return setError(out.message)
      const r = normalizeReview(out)
      if (!r) return setError(tr("pn.skills.ImportSkill.thatFileCouldNotBe"))
      adopt(r)
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("pn.skills.ImportSkill.couldNotReadThatFile"))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  const save = async () => {
    if (!review) return
    setBusy(true)
    setError(undefined)
    const unticked = review.rules.some((r) => !kept.has(r.index))
    const out = await call<{ skill: { name: string } }>('skills.save', {
      import: { action: 'save', reviewId: review.reviewId, ...(unticked ? { keepRules: [...kept] } : {}), ...(review.suspicious ? { acknowledge: ack } : {}), ...(name.trim() && name.trim() !== review.name ? { name: name.trim() } : {}) },
    })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    setReview(undefined)
    setSource(undefined)
    onSaved(out.skill?.name ?? name)
  }

  const discard = async () => {
    if (review) await call('skills.save', { import: { action: 'discard', reviewId: review.reviewId } })
    setReview(undefined)
    setSource(undefined)
    setError(undefined)
  }

  // The GitHub pack list stays mounted (hidden) while a skill of it is being reviewed, so Discard goes back to the same list.
  const github = (
    <div hidden={!!review}>
      <GithubPack onReview={adopt} />
    </div>
  )

  const idleBlock = (
    <div className="ap-skills__import">
      <input ref={input} type="file" accept=".json,application/json" aria-label={tr("pn.skills.ImportSkill.skillFile")} hidden onChange={(e) => void choose(e.target.files?.[0])} />
      <TextButton disabled={busy} onClick={() => input.current?.click()}>{tr("pn.skills.ImportSkill.importASkill")}</TextButton>
      {!error && <p className="ap-muted ap-skills__small">{busy ? tr("pn.skills.ImportSkill.readingTheFile") : tr("pn.skills.ImportSkill.pickASkillFileJson")}</p>}
      {error && <p className="ap-skills__problem" role="alert">{error}</p>}
    </div>
  )
  if (!review) {
    return (
      <>
        {idleBlock}
        {github}
      </>
    )
  }

  return (
    <>
    <section className="ap-card ap-skills__review" aria-label={tr("pn.skills.ImportSkill.reviewTheImportedSkill")} data-testid="import-review">
      <div className="ap-card__head"><h3>{tr("pn.skills.ImportSkill.reviewBeforeYouSave")}</h3></div>
      <p className="ap-skills__small ap-muted">{tr("pn.skills.ImportSkill.thisSkillWasMadeBy")}</p>
      {source && (
        <p className="ap-skills__small" data-testid="import-source">
          {trRich("pn.skills.ImportSkill.fromGithubComAtCommit", { owner: source.owner, repo: source.repo, code: <code>{source.sha.slice(0, 12)}</code>, path: source.path ? `, ${source.path}` : '' })}</p>
      )}
      {review.notes.length > 0 && (
        <ul className="ap-teach__lines" aria-label={tr("pn.skills.ImportSkill.whatWasChanged")}>
          {review.notes.map((n) => (
            <li key={n} className="ap-skills__small" data-warn={n.includes(tr("pn.skills.ImportSkill.instructionsToAnAi")) ? '' : undefined}>{n}</li>
          ))}
        </ul>
      )}
      <label className="ap-field">
        <span>{tr("acirasidebar.name")}</span>
        <input aria-label={tr("pn.skills.ImportSkill.skillName")} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {review.description && <p className="ap-skills__small ap-muted">{review.description}</p>}
      <strong className="ap-skills__small">{review.taught ? tr("bt.steps") : tr("pn.activity.ActivityFilters.task")}</strong>
      <pre className="ap-skills__task" aria-label={tr("pn.skills.ImportSkill.taskText")}>{review.prompt}</pre>
      {review.startUrl && <p className="ap-skills__small ap-muted">{trRich("pn.skills.ImportSkill.startsAt", { startUrl: review.startUrl })}</p>}
      {review.hosts.length > 0 && <p className="ap-skills__small ap-muted">{trRich("pn.skills.ImportSkill.worksWith", { join: listFacts(review.hosts) })}</p>}
      {review.params.length > 0 && <p className="ap-skills__small ap-muted">{trRich("pn.skills.ImportSkill.asksYouFor", { join: listFacts(review.params.map((p) => p.label)) })}</p>}
      {review.rules.length > 0 && (
        <ul className="ap-teach__lines" aria-label={tr("pn.skills.ImportSkill.rulesInThisFile")}>
          {review.rules.map((r) => (
            <li key={r.index}>
              <label className="ap-check">
                <input
                  type="checkbox"
                  aria-label={importRuleLine(r)}
                  checked={kept.has(r.index)}
                  onChange={() =>
                    setKept((k) => {
                      const n = new Set(k)
                      if (n.has(r.index)) n.delete(r.index)
                      else n.add(r.index)
                      return n
                    })
                  }
                />
                <span className="ap-skills__small">{importRuleLine(r)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {review.suspicious && (
        <label className="ap-check">
          <input type="checkbox" aria-label={tr("pn.skills.ImportSkill.iReadTheTaskAnd")} checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span className="ap-skills__small">{tr("pn.skills.ImportSkill.iReadTheTaskAnd")}</span>
        </label>
      )}
      {error && <p className="ap-skills__problem" role="alert">{error}</p>}
      <div className="ap-card__foot">
        <Key disabled={busy} onClick={() => void discard()}>{tr("bt.discard")}</Key>
        <Key disabled={busy || !name.trim() || (review.suspicious && !ack)} onClick={() => void save()} kind="main">{tr("pn.skills.ImportSkill.saveSkill")}</Key>
      </div>
    </section>
    {github}
    </>
  )
}
