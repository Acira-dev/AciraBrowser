// SPDX-License-Identifier: AGPL-3.0-only
// The recordings as day sections of the browser's History rows (R101 W-REC, founder W5): one row per recorded run, every chat. A row is a check box, the first picture as a small thumbnail (never a
// protected snapshot: that is a lock, its bytes are not even requested), the chat's title, a quiet line (sites, how long, steps, room on this computer) and the time; on hover or focus the time gives
// way to Watch, Open chat and Delete in the same place, so nothing moves. Read-only: watching opens the inert replay, deleting asks first (RecordingsView).
import { useState } from 'react'
import { ArrowUpRight, Check, Film, Lock, Play, Trash2 } from '../../ui/icons'
import { frameUrl } from '../../ipc/frames'
import { SensitiveTile } from '../../ui/SensitiveTile'
import { useTr } from '../../ui/tr'
import { groupByDay, recordingSub, timeOf, type RecordingRow } from './model'

export interface RecordingRowsProps {
  recordings: readonly RecordingRow[]
  picked: ReadonlySet<string>
  onToggle: (r: RecordingRow) => void
  onWatch: (r: RecordingRow) => void
  onOpenChat: (r: RecordingRow) => void
  onDelete: (r: RecordingRow) => void
}

/** The first picture of a recording: an ordinary one as a picture, a sealed one (a sensitive page) as the Sensitive tile with its lock, nothing recorded as the film mark. */
function Thumb({ r }: { r: RecordingRow }) {
  const [broken, setBroken] = useState(false)
  if (r.locked) return <SensitiveTile kind="thumb" />
  const src = r.thumb && !broken ? frameUrl(r.runId, r.thumb.seq) : undefined
  return (
    <span className="ap-rec__thumb" data-kind={src ? 'picture' : 'none'} aria-hidden="true">
      {src ? <img src={src} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} /> : <Film size={16} />}
    </span>
  )
}

export function RecordingRows({ recordings, picked, onToggle, onWatch, onOpenChat, onDelete }: RecordingRowsProps) {
  const tr = useTr()
  const days = groupByDay(recordings, (r) => r.startedAt)
  return (
    <div className="lib-days">
      {days.map((g, i) => (
        <section key={g.key} className="lib-section" aria-label={g.label} data-day data-lead={i === 0 || undefined}>
          <header className="lib-section-head"><h2>{g.label}</h2><span className="lib-section-count">{g.items.length}</span></header>
          <div className="lib-list">
            {g.items.map((r) => {
              const on = picked.has(r.runId)
              return (
                <div className="lib-row ap-audit__session ap-rec__row" key={r.runId} data-selected={on || undefined} data-testid="recording" data-run={r.runId}>
                  <button type="button" role="checkbox" aria-checked={on} aria-label={tr('rec.pickAria', { title: r.chatTitle })} className="ap-audit__box" data-lib-stop onClick={() => onToggle(r)}>
                    <span className="ap-audit__tick" aria-hidden="true">{on && <Check size={12} />}</span>
                  </button>
                  <button type="button" className="lib-open" data-lib-stop title={`${r.chatTitle} · ${recordingSub(r)}`} onClick={() => onWatch(r)}>
                    <Thumb r={r} />
                    <span className="lib-text">
                      <span className="lib-title">{r.chatTitle}</span>
                      <span className="lib-host">{r.protectedFrames > 0 && !r.locked && <span className="ap-rec__some" role="img" title={tr('rec.sensitiveSome')} aria-label={tr('rec.sensitiveSome')}><Lock size={12} aria-hidden="true" /></span>}{r.live ? tr('rec.live') : recordingSub(r)}</span>
                    </span>
                  </button>
                  <span className="lib-trail">
                    <span className="ap-activity__when ap-audit__when ap-rec__when">
                      <time className="lib-time" dateTime={new Date(r.startedAt).toISOString()}>{timeOf(r.startedAt)}</time>
                      <span className="lib-actions">
                        <button type="button" className="ap-audit__watchbtn" aria-label={tr('rec.watchAria', { title: r.chatTitle })} onClick={() => onWatch(r)}><Play size={14} aria-hidden="true" />{tr('rec.watch')}</button>
                        <button type="button" className="lib-icon" aria-label={tr('al.openChatAria', { title: r.chatTitle })} title={tr('al.openChat')} onClick={() => onOpenChat(r)}><ArrowUpRight size={14} /></button>
                        <button type="button" className="lib-icon ap-rec__trash" disabled={r.live} aria-label={tr('rec.deleteAria', { title: r.chatTitle })} title={tr('rec.delete')} onClick={() => onDelete(r)}><Trash2 size={14} /></button>
                      </span>
                    </span>
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}
