// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Memory (F26): what you told Acira to remember. List, edit, pin, delete, add. Nothing is here unless you
// said Save (or typed it). Text that came from a web page is marked and kept out of the model's notes unless you pin it.
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from '../agents/model'
import { showToast } from '../../state/app'
import './memory.css'
import { MAX_LEN, normalizeMemory, type MemoryAnswer, type MemoryItem } from './model'
import { TidyMemories } from './TidyMemories'

import { tr } from '../../ui/tr'
import { EmptyNote } from '../../ui/EmptyNote'
import { ListLoading, useListMotion, useSkeletonGate } from '../../ui/motion/a-list'
export function MemorySection() {
  const [data, setData] = useState<MemoryAnswer>({ memories: [], proposals: [], disabledChats: [] })
  const [loaded, setLoaded] = useState(false)
  const [adding, setAdding] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const out = await call('memory.list', {})
    if (!mounted.current) return
    if (out.ok) setData(normalizeMemory(out))
    setLoaded(true)
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  const act = async (name: 'memory.update' | 'memory.delete', payload: unknown) => {
    setBusy(true)
    setProblem(undefined)
    const out = await call(name, payload)
    if (mounted.current) setBusy(false)
    if (!out.ok) setProblem(out.message)
    await refresh()
    return out.ok
  }

  const gate = useSkeletonGate(loaded)
  const listRef = useRef<HTMLUListElement>(null)
  const said = useListMotion(listRef, data.memories.map(m => m.id), id => data.memories.find(m => m.id === id)?.text.slice(0, 60) ?? '')
  if (!loaded) return <ListLoading text={tr("pn.memory.MemorySection.loadingMemory")} gate={gate} />

  return (
    <div className="ap-mem" data-testid="memory-section">
      <HowItWorks>
      <p className="ap-mem__lead">
        {tr("pn.memory.MemorySection.aciraOnlyRemembersWhatYou")}
      </p>
      </HowItWorks>
      {problem && <p className="ap-mem__problem" role="alert">{problem}</p>}
      {/* writing a note comes first; the notes (or the note that there are none) stand under it, so the field never moves when the first one is added */}
      <div className="ap-mem__add">
        <input
          aria-label={tr("pn.memory.MemorySection.addANote")}
          className="ap-input"
          maxLength={MAX_LEN}
          placeholder={tr("pn.memory.MemorySection.forExampleIPreferAisle")}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && adding.trim() && !busy) void act('memory.update', { add: adding }).then((ok) => ok && setAdding(''))
          }}
        />
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" disabled={busy || !adding.trim()} onClick={() => void act('memory.update', { add: adding }).then((ok) => ok && setAdding(''))}>{tr("sitelist.add")}</button>
      </div>
      <p className="ap-muted" data-testid="memory-ai-note">{tr("pn.memory.MemorySection.yourAiSeesTheseNotes")}</p>
      {data.memories.length === 0 && <EmptyNote className="ap-mem__none" title={tr("pn.memory.MemorySection.nothingRememberedYet")} />}
      {data.memories.length >= 2 && <TidyMemories suggested={data.tidySuggested} initial={data.tidy} onChanged={() => void refresh()} />}
      <span className="ap-sr-only" aria-live="polite" data-testid="list-removed">{said}</span>
      <ul ref={(el) => { listRef.current = el; gate.revealRef(el) }} className="ap-mem__list" aria-label={tr("pn.memory.MemorySection.rememberedNotes")}>
        {data.memories.map((m: MemoryItem) => (
          <li key={m.id} data-row={m.id} className="ap-mem__item" data-tainted={m.tainted ? '' : undefined}>
            {editing?.id === m.id ? (
              <span className="ap-mem__edit">
                <input
                  aria-label={tr("pn.memory.MemorySection.editNote")}
                  className="ap-input"
                  maxLength={MAX_LEN}
                  value={editing.text}
                  autoFocus
                  onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                />
                <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--sm ap-btn--primary" disabled={busy || !editing.text.trim()} onClick={() => void act('memory.update', { id: m.id, text: editing.text }).then(() => setEditing(undefined))}>{tr("acirasidebar.save")}</button>
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setEditing(undefined)}>{tr("dialog.cancel")}</button>
              </span>
            ) : (
              <>
                <span className="ap-mem__text">{m.text}</span>
                <span className="ap-mem__meta ap-muted">
                  {m.source === 'user' ? tr("pn.memory.MemorySection.youWroteThis") : tr("pn.memory.MemorySection.savedFromAChat")}
                  {m.tainted && !m.pinned && ' · from a web page: not sent to the model'}
                  {m.pinned && ' · pinned: used in every task'}
                </span>
                <span className="ap-row">
                  <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => setEditing({ id: m.id, text: m.text })}>{tr("main.edit")}</button>
                  <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} title={m.pinned ? tr("pn.memory.MemorySection.stopIncludingThisInEvery") : tr("pn.memory.MemorySection.includeThisNoteInEvery")} onClick={() => void act('memory.update', { id: m.id, pinned: !m.pinned })}>{m.pinned ? tr("extensionmanager.unpin") : m.tainted ? tr("pn.memory.MemorySection.useAnyway") : 'Pin'}</button>
                  <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void act('memory.delete', { id: m.id }).then(ok => { if (ok) showToast(tr("pn.memory.MemorySection.noteRemoved"), { label: tr("toast.undo"), run: () => void act('memory.update', { add: m.text, ...(m.pinned ? { pinned: true } : {}) }) }) })}>{tr("workspaces.deleteShort")}</button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
