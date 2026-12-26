// SPDX-License-Identifier: AGPL-3.0-only
// "Tidy memories": Acira looks for duplicate and out-of-date notes and PROPOSES changes. Every line is a diff you can untick;
// nothing changes until you press Apply. Notes from a web page stay marked and are never merged with your own.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { call } from '../agents/model'
import './memory.css'
import type { TidyAction, TidyProposal } from './model'

import { tr, trRich } from '../../ui/tr'
export interface TidyMemoriesProps {
  /** The nudge (many notes, or a while since the last tidy). */
  suggested?: boolean
  /** An open proposal from a previous visit. */
  initial?: TidyProposal
  /** Called after a change landed, so the list refreshes. */
  onChanged: () => void
}

export function TidyMemories({ suggested, initial, onChanged }: TidyMemoriesProps) {
  const [proposal, setProposal] = useState<TidyProposal | undefined>(initial)
  const [ticked, setTicked] = useState<Set<string>>(() => new Set((initial?.actions ?? []).map((a) => a.id)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [result, setResult] = useState<string | undefined>()

  const open = (p: TidyProposal) => {
    setProposal(p)
    setTicked(new Set(p.actions.map((a) => a.id)))
  }

  const start = async () => {
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    const out = await call<{ tidy: TidyProposal }>('memory.update', { tidy: { action: 'propose' } })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    open(out.tidy)
  }

  const apply = async () => {
    if (!proposal) return
    setBusy(true)
    setError(undefined)
    const out = await call<{ applied: number; skipped: number }>('memory.update', { tidy: { action: 'apply', proposalId: proposal.id, accept: [...ticked] } })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    setProposal(undefined)
    setResult(tr("pn.memory.TidyMemories.tidiedAppliedPluralOneChange", { applied: out.applied, meanwhile: out.skipped ? tr("pn.memory.TidyMemories.skippedBecauseThoseNotesChanged", { skipped: out.skipped }) : '' }))
    onChanged()
  }

  const discard = async () => {
    await call('memory.update', { tidy: { action: 'discard' } })
    setProposal(undefined)
    setResult(undefined)
  }

  const toggle = (id: string) =>
    setTicked((t) => {
      const n = new Set(t)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  if (!proposal) {
    return (
      <div className="ap-mem__tidy" data-testid="tidy-idle">
        {suggested && <p className="ap-mem__small ap-muted">{tr("pn.memory.TidyMemories.yourNotesArePilingUp")}</p>}
        {result && <p className="ap-mem__ok" role="status">{result}</p>}
        {error && <p className="ap-mem__problem" role="alert">{error}</p>}
        <span className="ap-row">
          <TextButton disabled={busy} onClick={() => void start()}>{busy ? 'Looking...' : tr("pn.memory.TidyMemories.tidyMemories")}</TextButton>
        </span>
      </div>
    )
  }

  return (
    <section className="ap-mem__tidy ap-card" aria-label={tr("pn.memory.TidyMemories.tidyMemories")} data-testid="tidy-review">
      <div className="ap-card__head"><h3>{tr("pn.memory.TidyMemories.tidyMemories")}</h3></div>
      <p className="ap-mem__small ap-muted">
        {trRich("pn.memory.TidyMemories.nothingChangesUntilYouPress", { model: proposal.modelUsed ? tr("pn.memory.TidyMemories.onlyYourOwnNotesWere") : '' })}</p>
      {proposal.note && <p className="ap-mem__small" role="status">{proposal.note}</p>}
      <ul className="ap-mem__list" aria-label={tr("pn.memory.TidyMemories.proposedChanges")}>
        {proposal.actions.map((a: TidyAction) => (
          <li key={a.id} className="ap-mem__item" data-tainted={a.kind === 'merge' && a.tainted ? '' : undefined}>
            <label className="ap-check">
              <input type="checkbox" aria-label={a.kind === 'merge' ? `Merge: ${a.text}` : `Remove: ${a.target.text}`} checked={ticked.has(a.id)} onChange={() => toggle(a.id)} />
              <span>{a.kind === 'merge' ? tr("pn.memory.TidyMemories.mergeNotesIntoOne", { count: a.from.length }) : tr("pn.memory.TidyMemories.removeAnOutOfDate")}</span>
            </label>
            {a.kind === 'merge' ? (
              <>
                {a.from.map((f) => (
                  <del key={f.id} className="ap-mem__old">{f.text}</del>
                ))}
                <span className="ap-mem__new">{a.text}</span>
                {a.tainted && <span className="ap-mem__meta ap-muted">{tr("pn.memory.TidyMemories.fromAWebPageStays")}</span>}
              </>
            ) : (
              <>
                <del className="ap-mem__old">{a.target.text}</del>
                <span className="ap-mem__meta ap-muted">{trRich("pn.memory.TidyMemories.newerNoteKept", { text: a.supersededBy.text })}</span>
              </>
            )}
            {a.reason && <span className="ap-mem__meta ap-muted">{a.reason}</span>}
          </li>
        ))}
      </ul>
      {error && <p className="ap-mem__problem" role="alert">{error}</p>}
      <div className="ap-card__foot">
        <Key disabled={busy} onClick={() => void discard()}>{tr("bt.discard")}</Key>
        <Key disabled={busy || ticked.size === 0} onClick={() => void apply()} kind="main">{trRich("pn.memory.TidyMemories.applyChange", { size: ticked.size })}</Key>
      </div>
    </section>
  )
}
