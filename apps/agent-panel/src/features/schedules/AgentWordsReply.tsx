// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 Insider 2 (founder, 20 Dec 2026: "remove stuff like schedules etc from the chat"). The core answers the person's words about the agent's OWN things at once (notice.agent_words, no model,
// no plan card): what was running is stopped (the line says what); a saved skill's removal asks once, here; anything else about the agent's own settings is ONE plain line and a button to its page.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { noteStop } from '../../chat/useAgentChat'
import { isTerminal, runsStore } from '../../state/runs'
import { useStore } from '../../state/store'
import { call } from '../agents/model'
import { openSettings, useApp } from '../../state/app'
import { tr } from '../../ui/tr'
import type { MessageId } from '../../ui/tr'
import './schedules.css'

type Values = Record<string, string | number | boolean> | undefined
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

/** The Settings page each answer opens, and its name in the person's language ("Settings › Your AI › Rules"). */
const PAGE_NAME: Record<string, MessageId> = {
  rules: 'aciraSettings.rules', memory: 'aciraSettings.memory', model: 'aciraSettings.model', plan: 'aciraSettings.model', connectors: 'aciraSettings.connectors',
  vault: 'aciraSettings.vault', skills: 'aciraSettings.skills', schedules: 'aciraSettings.schedules',
} as Record<string, MessageId>
const pathOf = (page: string): string => [tr('browsermenu.settings'), tr('aciraSettings.agent'), ...(PAGE_NAME[page] ? [tr(PAGE_NAME[page]!)] : [])].join(' › ')

/** The line of the answer (also the work log's and the announcer's words for the notice). */
export function agentWordsLine(v: Values): string {
  const title = str(v?.title)
  const area = str(v?.area)
  const act = str(v?.act)
  if (area === 'task') {
    if (act === 'nothing_running') return tr('rn.schedNothingRunning')
    if (act === 'pick') return tr('rn.taskPick')
    const count = Number(v?.count ?? 1)
    if (count > 1) return tr('rn.tasksStopped', { count })
    return Number(v?.scheduled ?? 0) === 1 ? tr('rn.schedStoppedRunning', { title }) : tr('rn.taskStopped', { title })
  }
  if (area === 'skill') {
    if (act === 'off_ask') return tr('rn.skillOffAsk', { title })
    if (act === 'delete_ask') return tr('rn.skillDeleteAsk', { title })
    if (act === 'pick') return tr('rn.skillPick')
    return tr('rn.skillNone', { path: pathOf('skills') })
  }
  return tr('rn.settingsAt', { path: pathOf(str(v?.page)) })
}

interface SkillRow { id: string; name: string; description?: string }
interface LiveRow { id: string; chatId: string; title: string; chat: string; scheduled?: boolean }

const liveRowsOf = (v: unknown): LiveRow[] => { try { const r = JSON.parse(typeof v === 'string' ? v : '[]'); return Array.isArray(r) ? r.filter((x) => x && typeof x.id === 'string') : [] } catch { return [] } }

/** Q4 (RULED 20 Dec 2026): a stray "stop" in a chat with nothing running stops nothing by itself: what runs elsewhere is listed with its title, its chat and its own Stop. */
function LiveRuns({ rows }: { rows: LiveRow[] }) {
  const [stopped, setStopped] = useState<Set<string>>(new Set())
  // what the panel knows of each run now: a run that has ended since (stopped here, elsewhere, or finished) never offers Stop again, an old answer opened later included
  const states = useStore(runsStore, (st) => rows.map((r) => st.runs[r.id]?.state ?? '').join('|')).split('|')
  // the chat list knows each chat's latest run too (it is loaded even when the run itself is not): a run that is no longer its chat's latest, or whose chat is idle or ended, is over
  const chats = useApp((st) => st.chats)
  const ended = (i: number): boolean => {
    const st = states[i]
    if (st) return isTerminal(st as never)
    const c = chats.find((x) => x.id === rows[i]!.chatId)
    return !!c && (c.runId !== rows[i]!.id || c.state === 'idle' || isTerminal(c.state as never))
  }
  const stop = (r: LiveRow): void => {
    noteStop(r.chatId)
    setStopped((s) => new Set(s).add(r.id))
    void ipc().invoke('stop', { runId: r.id, chatId: r.chatId }).catch(() => setStopped((s) => { const n = new Set(s); n.delete(r.id); return n }))
  }
  return (
    <ul className="ap-sched__list ap-schedwords__list" aria-label={tr('rn.taskPick')} data-testid="agent-words-runs">
      {rows.map((r, i) => (
        <li key={r.id} className="ap-sched__item" data-row={r.id}>
          <div className="ap-sched__head">
            <div className="ap-sched__who">
              <strong>{r.title}</strong>
              {r.chat && r.chat !== r.title && <span className="ap-muted">{r.chat}</span>}
            </div>
            {stopped.has(r.id) || ended(i)
              ? <span className="ap-muted">{tr('agent.chats.stopped')}</span>
              : <TextButton data-testid="agent-words-stop" onClick={() => stop(r)}>{tr('pn.busy.stop')}</TextButton>}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function AgentWordsReply({ values }: { values: Values }) {
  const area = str(values?.area)
  const act = str(values?.act)
  const ids = str(values?.ids).split(',').filter(Boolean)
  const [skills, setSkills] = useState<SkillRow[] | undefined>()
  const [asking, setAsking] = useState<string | undefined>(act === 'off_ask' || act === 'delete_ask' ? ids[0] : undefined)
  const [said, setSaid] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  const refresh = async (): Promise<void> => {
    const list = await ipc().invoke<SkillRow[]>('skills.list', {}).catch(() => [])
    if (live.current) setSkills(Array.isArray(list) ? list : [])
  }
  useEffect(() => {
    live.current = true
    if (area === 'skill' && ids.length > 0) void refresh()
    return () => { live.current = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async (k: SkillRow): Promise<void> => {
    setBusy(true)
    try {
      const out = await call('skills.delete', { id: k.id })
      if (out.ok && live.current) setSaid(tr('rn.skillRemoved', { title: k.name }))
      await refresh()
    } finally {
      if (live.current) { setBusy(false); setAsking(undefined) }
    }
  }
  const page = area === 'settings' ? str(values?.page) : area === 'skill' && act === 'none' ? 'skills' : undefined
  const mine = (skills ?? []).filter((k) => ids.includes(k.id))
  return (
    <div className="ap-schedwords" data-testid="agent-words" data-area={area} data-act={act}>
      <p className="ap-acira-line ap-endline" data-testid="agent-words-line">
        <span>{said ?? agentWordsLine(values)}</span>
        {page !== undefined && <TextButton data-testid="agent-words-open" onClick={() => openSettings(page === 'settings' ? undefined : page)}>{tr('rn.settingsOpen')}</TextButton>}
      </p>
      {area === 'task' && act === 'pick' && <LiveRuns rows={liveRowsOf(values?.runs)} />}
      {area === 'skill' && !said && mine.length > 0 && (act === 'pick' || asking) && (
        <ul className="ap-sched__list ap-schedwords__list" aria-label={tr('aciraSettings.skills')}>
          {mine.map((k) => (
            <li key={k.id} className="ap-sched__item" data-row={k.id}>
              <div className="ap-sched__head">
                <div className="ap-sched__who">
                  <strong>{k.name}</strong>
                  {k.description && <span className="ap-muted">{k.description}</span>}
                </div>
                {asking === k.id
                  ? (
                    <div className="ap-sched__confirm" data-testid="agent-words-confirm">
                      <TextButton disabled={busy} onClick={() => { setAsking(undefined); setSaid(tr('rn.schedKept', { title: k.name })) }}>{tr('rn.schedKeep')}</TextButton>
                      <Key data-testid="agent-words-remove" disabled={busy} onClick={() => void remove(k)} kind="main">{tr('rn.skillRemove')}</Key>
                    </div>
                  )
                  : <TextButton disabled={busy} onClick={() => setAsking(k.id)}>{tr('rn.skillRemove')}</TextButton>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
