// SPDX-License-Identifier: AGPL-3.0-only
// FLOW2: "Too many tasks are running at once" is a card with a way out, never a dead end. It names the tasks that hold the slots (their title and whether each one waits for the
// person or works), offers "Open the waiting task" (that chat comes forward at its card) and "Stop it and start this one" (the existing Stop, then the kept message goes out ONCE,
// only after the slot is released; if it is not released in time the card says so and nothing is sent). With several tasks each row has its own Stop.
// It only reads the runs the panel already knows; it never counts or reserves anything (the decision server does).
import { BoxCard } from '../approvals/boxMove'
import { Key, TextButton } from '../../../../src/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { openChatAtCard } from '../chats/NeedsYouBanner'
import { shownTitle } from '../chats/ChatsPopover'
import { ipc } from '../ipc/client'
import { noteStop } from './useAgentChat'
import { patchPrefs, useApp } from '../state/app'
import { isTerminal, isWaitingOnUser, runsStore, type RunView } from '../state/runs'
import { useStoreShallow } from '../state/store'
import { tr } from '../ui/tr'

const RELEASE_WAIT_MS = 8000

const holdersOf = (runs: Record<string, RunView>, order: string[]): RunView[] => order.map(id => runs[id]!).filter(r => r && !isTerminal(r.state))

export function BusyTasksCard({ onRetry, title }: { onRetry?: () => void; /** ORPHAN1: the card's own title (the server's refusal names no number: the plan decides how many may run); absent = the local cap of three */ title?: string }) {
  const chatId = useApp(s => s.chatId)
  const chats = useApp(s => s.chats)
  const holders = useStoreShallow(runsStore, s => holdersOf(s.runs, s.order))
  const [phase, setPhase] = useState<'idle' | 'stopping' | 'failed'>('idle')
  const sent = useRef(false)
  const going = useRef(false) // a second click in the same tick must not stop twice
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const titleOf = (id: string): string => { const t = chats.find(c => c.id === id)?.title; const name = t ? shownTitle(t) : ''; return name && name !== 'New chat' ? name : tr('pn.busy.anotherTask') } // i18n-ignore: compared with the stored default title
  const waiting = holders.find(r => isWaitingOnUser(r))
  const stopRun = (r: RunView): Promise<unknown> => { noteStop(r.chatId); return ipc().invoke('stop', { runId: r.runId, chatId: r.chatId }).catch(() => undefined) }

  const stopAndStart = async (): Promise<void> => {
    if (sent.current || going.current) return
    going.current = true
    setPhase('stopping')
    await Promise.all(holders.map(stopRun))
    const t0 = Date.now()
    while (Date.now() - t0 < RELEASE_WAIT_MS && alive.current) {
      const s = runsStore.get()
      if (holdersOf(s.runs, s.order).length === 0) break
      await new Promise(r => setTimeout(r, 100))
    }
    if (!alive.current) return
    const s = runsStore.get()
    if (holdersOf(s.runs, s.order).length > 0) { going.current = false; setPhase('failed'); return }
    sent.current = true
    patchPrefs(chatId, { draft: '' }) // the kept words go out now, once: they must not stay in the box as well
    onRetry?.()
  }

  const stateOf = (r: RunView): string => (isWaitingOnUser(r) ? tr('pn.busy.waiting') : tr('pn.busy.working'))
  const main = holders.length > 0
    ? <Key kind="main" disabled={phase === 'stopping'} busy={phase === 'stopping'} onClick={() => void stopAndStart()}>{holders.length > 1 ? tr('pn.busy.stopAllStart') : tr('pn.busy.stopStart')}</Key>
    : onRetry ? <Key kind="main" onClick={() => { if (!sent.current) { sent.current = true; patchPrefs(chatId, { draft: '' }); onRetry() } }}>{tr('pn.busy.tryAgain')}</Key> : null
  return (
    <BoxCard kind="error" stands role="alert" data-kind="busy" data-testid="error-card" title={title || tr('pn.busy.tooManyTitle')} line={phase === 'failed' ? tr('pn.busy.notReleased') : tr('pn.chat.ChatError.stopOneOfThemOr')}
      keys={<>{waiting && <Key onClick={() => openChatAtCard(waiting.chatId)}>{tr('pn.busy.openWaiting')}</Key>}{main}</>}>
      {holders.length > 0 && (
        <ul className="ac-list" data-testid="busy-list">
          {holders.map(r => (
            <li key={r.runId} className="ap-busy__row">
              <span className="ap-busy__name">{titleOf(r.chatId)} <small>{stateOf(r)}</small></span>
              {holders.length > 1 && <TextButton disabled={phase === 'stopping'} onClick={() => void stopRun(r)}>{tr('pn.busy.stop')}</TextButton>}
            </li>
          ))}
        </ul>
      )}
    </BoxCard>
  )
}
