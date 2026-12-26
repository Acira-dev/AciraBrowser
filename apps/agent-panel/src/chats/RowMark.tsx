// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026 (the founders): a past chat is its title and nothing else. Only what the person may act on has a mark, small and at the end of the row: an open ring that turns (running), a dot with its word (needs you),
// a ring with "!" (failed, until the chat is opened: failed.ts). It is ONE object with four faces: a state that changes turns one into the other (opacity and scale only), also when the row moves to another group, where
// React builds it anew: it starts from the face it had. The shapes differ, so it is read without colour; the word is there on hover, and always for a screen reader (the row's note).
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { DUR, EZ, moves, pace } from '@browser/features/agent-ui/motion'
import { tr } from '../ui/tr'

export type RowState = 'needs' | 'run' | 'failed' | ''
/** The face each chat had when it was last drawn, while a list is open. */
const lastFace = new Map<string, RowState>()
/** A task that ended well shows its tick for this long, then the row is a past chat. */
const TICK_MS = 1400

/** Puts the row's state on it (data-mark, chats.css); `word`: what it is called now; `well` false: its run ended, not finished (it needs the person, or reached a limit: RULED 25 Dec 2026, R3), so no tick. Returns whether the row needs the mark's elements at all: a past chat has none. */
export function useRowMark(row: RefObject<HTMLElement | null>, id: string, state: RowState, word = '', well = true): boolean {
  const kept = useRef(false)
  if (state || lastFace.get(id)) kept.current = true
  useLayoutEffect(() => {
    const el = row.current; if (!el) return
    const was = lastFace.get(id) ?? '', set = (v: string) => { if (v) el.dataset.mark = v; else delete el.dataset.mark }
    if (state) lastFace.set(id, state); else lastFace.delete(id)
    if (was && was !== state && (el.dataset.mark ?? '') !== was && moves()) { set(was); void el.offsetWidth }
    if (was === 'run' && !state && well && moves()) { set('check'); const t = window.setTimeout(() => set(''), TICK_MS); return () => window.clearTimeout(t) }
    set(state)
  }, [row, id, state])
  // how wide its word is, for the room it needs: measured again when the word changes (another language)
  useLayoutEffect(() => { const n = state ? row.current?.querySelector<HTMLElement>(`.ap-chatrow__word[data-w="${state}"]`) : null; if (n) row.current!.style.setProperty('--word', `${n.offsetWidth}px`) }, [row, state, word])
  return kept.current
}
export function RowMark() {
  const svg = { className: 'ap-mark__s', width: 14, height: 14, viewBox: '0 0 14 14' }
  return <span className="ap-chatrow__state" aria-hidden="true">
    <span className="ap-mark">
      <i className="ap-mark__f" data-f="run"><svg {...svg}><path d="M7 1.75A5.25 5.25 0 1 1 1.75 7" /></svg></i>
      <i className="ap-mark__f" data-f="needs" />
      <i className="ap-mark__f" data-f="failed"><svg {...svg}><circle cx="7" cy="7" r="5.25" /><path d="M7 4.4v3M7 9.6v.01" /></svg></i>
      <i className="ap-mark__f" data-f="check"><svg {...svg}><path d="m3.2 7.4 2.5 2.5 5.1-5.6" /></svg></i>
    </span>
    <span className="ap-chatrow__word" data-w="needs">{tr("nt.continueNeeds")}</span>
    <span className="ap-chatrow__word" data-w="run">{tr("agent.chats.running")}</span>
    <span className="ap-chatrow__word" data-w="failed">{tr("agent.chats.didntFinish")}</span>
  </span>
}

/** Only this many rows from the top are followed: more are never in view at once. */
const NEAR = 80
/** One chat came, went or changed its group: the rows go to their new places on the one curve instead of standing there. A search or a filter, which changes many, is simply the new list. */
export function useRowGlide(root: RefObject<HTMLElement | null>, order: string): void {
  const was = useRef<Map<string, number> | null>(null)
  useLayoutEffect(() => {
    const el = root.current; if (!el) return
    const rows = [...el.querySelectorAll<HTMLElement>('[data-glide]')].slice(0, NEAR), now = new Map(rows.map(n => [n.dataset.glide!, n.offsetTop])), before = was.current
    was.current = now
    if (!before || !moves()) return
    const chats = (m: Map<string, number>) => [...m.keys()].filter(k => !k.startsWith('·')), came = chats(now).filter(k => !before.has(k)), went = chats(before).filter(k => !now.has(k))
    if (came.length + went.length > 2) return
    const time = { duration: DUR * pace(), easing: EZ }
    for (const n of rows) {
      const from = before.get(n.dataset.glide!), by = from === undefined ? 0 : from - n.offsetTop
      if (from === undefined) n.animate([{ opacity: 0, transform: 'translateY(10px)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], time)
      else if (Math.abs(by) > .5) n.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], time)
    }
  }, [root, order])
  useEffect(() => () => lastFace.clear(), [])
}
