// SPDX-License-Identifier: AGPL-3.0-only
// The sessions as day sections of the browser's History rows (one row per run: chat title, how many actions and for how long, the decisions that need attention, a recording mark, the time).
// Used twice: the Audit log opens a session from it, and the Backtest page picks sessions from it (a checkbox before the glyph). Read-only: nothing here runs anything.
import { ArrowUpRight, Check, Film, Play } from '../../ui/icons'
import { useTr } from '../../ui/tr'
import { ChatMark } from '../../chats/ChatMark'
import { countParts, groupByDay, sessionMark, sessionSub, timeOf, type AuditSession } from './model'

export interface SessionRowsProps {
  sessions: readonly AuditSession[]
  /** 'open': a row opens its session. 'pick': a row is a checkbox. */
  mode: 'open' | 'pick'
  picked?: ReadonlySet<string>
  onOpen?: (s: AuditSession) => void
  onToggle?: (s: AuditSession) => void
  onOpenChat?: (s: AuditSession) => void
  onWatch?: (s: AuditSession) => void
}

export function SessionRows({ sessions, mode, picked, onOpen, onToggle, onOpenChat, onWatch }: SessionRowsProps) {
  const tr = useTr()
  const days = groupByDay(sessions, (s) => s.startedAt)
  return (
    <div className="lib-days">
      {days.map((g, i) => (
        <section key={g.key} className="lib-section" aria-label={g.label} data-day data-lead={i === 0 || undefined}>
          <header className="lib-section-head"><h2>{g.label}</h2><span className="lib-section-count">{g.items.length}</span></header>
          <div className="lib-list">
            {g.items.map((s) => {
              const on = !!picked?.has(s.runId)
              const parts = countParts(s.counts)
              return (
                <div className="lib-row ap-audit__session" key={s.runId} data-selected={on || undefined} data-testid="audit-session" data-run={s.runId} data-mode={mode}>
                  {mode === 'pick' && (
                    <button type="button" role="checkbox" aria-checked={on} aria-label={tr('bt.pickAria', { title: s.chatTitle })} className="ap-audit__box" data-lib-stop onClick={() => onToggle?.(s)}>
                      <span className="ap-audit__tick" aria-hidden="true">{on && <Check size={12} />}</span>
                    </button>
                  )}
                  <button type="button" className="lib-open" data-lib-stop title={`${s.chatTitle} · ${sessionSub(s)}`} onClick={() => (mode === 'pick' ? onToggle?.(s) : onOpen?.(s))}>
                    <span className="lib-site ap-audit__mark" aria-hidden="true"><ChatMark kind={sessionMark(s)} /></span>
                    <span className="lib-text"><span className="lib-title">{s.chatTitle}</span><span className="lib-host">{sessionSub(s)}</span></span>
                  </button>
                  <span className="lib-trail">
                    {parts.length > 0 && <span className="ap-audit__counts">{parts.map((p) => <span key={p.text} data-tone={p.tone}>{p.text}</span>)}</span>}
                    {s.hasRecording ? <span className="ap-audit__rec" title={tr('al.recordingTitle')}><Film size={14} aria-hidden="true" /><span className="ap-audit__sr">{tr('al.recording')}</span></span> : <span className="ap-audit__rec" data-empty aria-hidden="true" />}
                    <span className="ap-activity__when ap-audit__when" data-wide={mode === 'open' || undefined}>
                      <time className="lib-time" dateTime={new Date(s.startedAt).toISOString()}>{timeOf(s.startedAt)}</time>
                      {mode === 'open' && (
                        <span className="lib-actions">
                          <button type="button" className="lib-icon" aria-label={tr('al.openChatAria', { title: s.chatTitle })} title={tr('al.openChat')} onClick={() => onOpenChat?.(s)}><ArrowUpRight size={14} /></button>
                          {s.hasRecording && <button type="button" className="ap-audit__watchbtn" aria-label={tr('al.watchFromStart')} onClick={() => onWatch?.(s)}><Play size={14} />{tr('al.watchRecording')}</button>}
                        </span>
                      )}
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
