// SPDX-License-Identifier: AGPL-3.0-only
// "Teach Acira": show a task once, get a reusable skill. Three states from main: idle (a button and a plain disclosure),
// recording (a prominent bar with a live step count and Stop), review (the draft, edited here, saved only on request).
// The panel never sees what the user typed: only counts and hints. Replay is a normal Acira run of the saved skill.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Item } from '@browser/features/agent-ui/Parts'
import { AgentLights } from '@/ui/Lights'
import { call } from '../agents/model'
import { TeachReview } from './TeachReview'
import './skills.css'
import { DEFAULT_DISCLOSURE, END_TEXT, normalizeTeach, type TeachStatus } from './teach-model'

import { tr, trRich } from '../../ui/tr'
const POLL_MS = 1000

export interface TeachPanelProps {
  /** Called after a skill was saved (the gallery refreshes "My skills"). */
  onSaved?: (name: string) => void
  /** Compact: just the button (for a chat's toolbar). */
  compact?: boolean
}

export function TeachPanel({ onSaved, compact }: TeachPanelProps) {
  const [status, setStatus] = useState<TeachStatus | undefined>()
  const [disclosure, setDisclosure] = useState(DEFAULT_DISCLOSURE)
  const [unavailable, setUnavailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [message, setMessage] = useState<string | undefined>()
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const out = await call<{ teach: unknown; disclosure?: string }>('skills.list', { teach: true })
    if (!mounted.current) return
    if (!out.ok) {
      setUnavailable(out.code === 'unavailable')
      return
    }
    setStatus(normalizeTeach(out))
    if (typeof out.disclosure === 'string') setDisclosure(out.disclosure)
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  // While a recording is live, keep the step count fresh; the draft needs no polling.
  useEffect(() => {
    if (status?.state !== 'recording') return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [status?.state, refresh])

  const act = async (action: 'start' | 'stop' | 'discard') => {
    setBusy(true)
    setProblem(undefined)
    setMessage(undefined)
    const out = await call<{ teach: unknown }>('skills.save', { teach: { action } })
    if (mounted.current) setBusy(false)
    if (!out.ok) {
      setProblem(out.message)
      await refresh()
      return
    }
    setStatus(normalizeTeach(out))
  }

  if (unavailable) return null
  if (!status) return compact ? null : <p className="ap-muted">{tr("pn.skills.TeachPanel.checking")}</p>

  if (status.state === 'review' && status.draft) {
    return (
      <TeachReview
        draft={status.draft}
        endedBecause={status.endedBecause}
        onDiscard={() => void act('discard')}
        onSaved={(name) => {
          setStatus({ state: 'idle' })
          setMessage(tr("pn.skills.TeachPanel.savedFindItUnderMy", { name: name }))
          onSaved?.(name)
        }}
      />
    )
  }

  if (status.state === 'recording') {
    return (
      <section className="ap-teach ap-teach--live" role="status" aria-label={tr("al.recording")} data-testid="teach-recording">
        <div className="ap-teach__live">
          <span className="ap-teach__dot" aria-hidden="true"><AgentLights state="reading" size={14} /></span>
          <div className="ap-teach__livetext">
            <strong>{trRich("pn.skills.TeachPanel.aciraIsWatchingThisTab", { host: status.host ? ` (${status.host})` : '' })}</strong>
            <span className="ap-muted">
              {trRich("pn.skills.TeachPanel.stepSoFarDoThe", { value: status.steps ?? 0 })}</span>
          </div>
        </div>
        <div className="ap-row">
          <Key disabled={busy} onClick={() => void act('stop')} kind="main">{tr("pn.skills.TeachPanel.stopAndReview")}</Key>
          <Key disabled={busy} onClick={() => void act('discard')}>{tr("dialog.cancel")}</Key>
        </div>
        {problem && <p className="ap-skills__problem" role="alert">{problem}</p>}
      </section>
    )
  }

  if (compact) {
    return (
      <Item disabled={busy} icon="teach" title={tr("pn.skills.TeachPanel.showAciraATaskOnce")} onClick={() => void act('start')}>{tr("pn.chat.Dock.teachByShowing")}</Item>
    )
  }

  return (
    <section className="ap-teach" aria-label={tr("pn.skills.TeachPanel.teachAcira")} data-testid="teach-idle">
      <div className="ap-teach__row">
        <div className="ap-teach__head">
          <strong>{tr("pn.skills.TeachPanel.teachAciraByShowingIt")}</strong>
          <span className="ap-muted">{tr("pn.skills.TeachPanel.doATaskOnceIn")}</span>
        </div>
        <Key disabled={busy} onClick={() => void act('start')} kind="main">{tr("pn.chat.Dock.teachByShowing")}</Key>
      </div>
      <details className="ap-teach__more">
        <summary>{tr("pn.skills.TeachPanel.whatDoesAciraRecord")}</summary>
        <p className="ap-teach__small ap-muted">{disclosure}</p>
      </details>
      {status.endedBecause && END_TEXT[status.endedBecause] && <p className="ap-teach__small">{END_TEXT[status.endedBecause]}</p>}
      {status.note && <p className="ap-teach__small">{status.note}</p>}
      {message && <p className="ap-skills__note" role="status">{message}</p>}
      {problem && <p className="ap-skills__problem" role="alert">{problem}</p>}
    </section>
  )
}
