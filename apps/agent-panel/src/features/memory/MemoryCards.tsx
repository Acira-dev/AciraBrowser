// SPDX-License-Identifier: AGPL-3.0-only
// `memory.proposed` card ("Remember this?" Save / No; page-derived text is flagged and defaults to No) and the
// per-chat "Memory on/off" chip for the composer row.
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useState } from 'react'
import { Item, Switch } from '@browser/features/agent-ui/Parts'
import type { EventRendererProps } from '../../app/registry'
import { call } from '../agents/model'
import './memory.css'
import { rememberOutcome } from './answered'
import { MAX_LEN, normalizeMemory } from './model'


import { tr } from '../../ui/tr'
type Phase = 'open' | 'saved' | 'declined' | 'closed' | 'removed'

export function MemoryProposedEvent({ event, pinned }: EventRendererProps<'memory.proposed'>) {
  const [phase, setPhase] = useState<Phase>('open')
  const [text, setText] = useState(event.text)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  // the saved note, so the card can take it back out (Undo)
  const [savedId, setSavedId] = useState<string | undefined>()

  // A card from an earlier session may no longer be open.
  useEffect(() => {
    let alive = true
    void call('memory.list', {}).then((out) => {
      if (!alive || !out.ok) return
      if (!normalizeMemory(out).proposals.some((p) => p.id === event.id)) setPhase((p) => (p === 'open' ? 'closed' : p))
    })
    return () => {
      alive = false
    }
  }, [event.id])

  const answer = async (save: boolean) => {
    setBusy(true)
    setError(undefined)
    const out = await call('memory.answer', { id: event.id, save, ...(save && text !== event.text ? { text } : {}) })
    setBusy(false)
    if (!out.ok) return setError(out.code === 'not_found' ? tr("pn.memory.MemoryCards.thisSuggestionIsNoLonger") : out.message)
    setSavedId(save && out.memory && typeof out.memory === 'object' && typeof (out.memory as { id?: unknown }).id === 'string' ? (out.memory as { id: string }).id : undefined)
    // the card is let go of by the dock the moment it is answered: the thread's own line tells what came of it (answered.tsx)
    rememberOutcome(event.id, { state: save ? 'saved' : 'declined', text, ...(save && typeof (out.memory as { id?: unknown } | undefined)?.id === 'string' ? { memoryId: (out.memory as { id: string }).id } : {}) })
    setPhase(save ? 'saved' : 'declined')
  }

  const undo = async () => {
    if (!savedId) return
    setBusy(true)
    const out = await call('memory.delete', { id: savedId })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    setPhase('removed')
  }

  if (phase !== 'open') {
    return (
      <div className="ap-mem__record" data-status={phase} data-testid="memory-record">
        {phase === 'saved' ? tr("cleanup.saved") : phase === 'removed' ? tr("pn.memory.MemorySection.noteRemoved") : phase === 'declined' ? tr("pn.memory.MemoryCards.youChoseNotToRemember") : tr("pn.memory.MemoryCards.thisMemorySuggestionIsClosed")}
        {phase === 'saved' && savedId && <TextButton disabled={busy} onClick={() => void undo()}>{tr("toast.undo")}</TextButton>}
        {error && <span className="ap-mem__problem" role="alert">{error}</span>}
      </div>
    )
  }

  const tainted = event.tainted
  return (
    <AskCard role="alertdialog" aria-label={tr("pn.memory.MemoryCards.rememberThis")} data-testid="memory-card" data-tainted={tainted ? '' : undefined} title={tr("pn.memory.MemoryCards.rememberThis")} line={tr("pn.memory.MemoryCards.aciraOnlyRemembersItIf")}
      keys={<>
        <Key kind={tainted ? 'main' : 'quiet'} disabled={busy} autoFocus={!!pinned && tainted} onClick={() => void answer(false)}>{tr("pn.memory.MemoryCards.no")}</Key>
        <Key kind={tainted ? 'quiet' : 'main'} disabled={busy || !text.trim()} autoFocus={!!pinned && !tainted} onClick={() => void answer(true)}>{tr("acirasidebar.save")}</Key>
      </>}
      foot={<TextButton disabled={busy} aria-pressed={editing} onClick={() => setEditing((e) => !e)}>{editing ? tr("setup.done") : tr("main.edit")}</TextButton>}>
      {editing ? (
        <textarea aria-label={tr("pwp.note")} className="ac-quote" rows={2} maxLength={MAX_LEN} value={text} onChange={(e) => setText(e.target.value)} />
      ) : (
        <blockquote className="ac-quote ap-mem__quote">{text}</blockquote>
      )}
      {tainted && <p className="ac-warn" role="note">{tr("pn.memory.MemoryCards.thisCameFromAWeb")}</p>}
      {error && <p className="ac-error" role="alert">{error}</p>}
    </AskCard>
  )
}

/** Composer chip: memory on or off for ONE chat. */
export function MemoryChip({ chatId }: { chatId: string }) {
  const [off, setOff] = useState<boolean | undefined>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void call('memory.list', {}).then((out) => {
      if (alive && out.ok) setOff(normalizeMemory(out).disabledChats.includes(chatId))
    })
    return () => {
      alive = false
    }
  }, [chatId])

  if (off === undefined) return null
  const toggle = async () => {
    setBusy(true)
    const next = !off
    const out = await call('memory.update', { chatId, disabled: next })
    setBusy(false)
    if (out.ok) setOff(next)
  }
  return (
    <Item aria-pressed={!off} aria-label={off ? tr("pn.memory.MemoryCards.memoryOffForThisChat") : tr("pn.memory.MemoryCards.memoryOn")} aria-disabled={busy || undefined} icon="brain" trail={<Switch on={!off} />} title={off ? tr("pn.memory.MemoryCards.aciraIsNotUsingYour") : tr("pn.memory.MemoryCards.aciraUsesYourSavedNotes")} onClick={() => { if (!busy) void toggle() }}>{tr("pn.keys.useMemory")}</Item>
  )
}
