// SPDX-License-Identifier: AGPL-3.0-only
// Mounted once in the chat view (App.tsx ReplaySheet): when Activity's "Watch from here" asked for a replay of one of THIS chat's runs, open it at that step. Looks when the view
// appears, when it is shown or focused again, and a few times just after it loads (the click on another surface arrives a moment before this view is selected). The replay is inert.
import { useEffect } from 'react'
import { openReplay, useApp } from '../../state/app'
import { takeWatchFrom } from './seeIn'
import { rememberReplayStep } from './watchFrom'

export function useWatchFromRequests(): void {
  const chatId = useApp((s) => s.chatId)
  useEffect(() => {
    if (!chatId) return
    let alive = true
    const take = () => void takeWatchFrom(chatId).then((hit) => { if (alive && hit) { rememberReplayStep(hit.runId, hit.step); openReplay(hit.runId) } })
    take()
    const timers = [400, 1500, 4000].map((ms) => window.setTimeout(take, ms))
    window.addEventListener('focus', take)
    document.addEventListener('visibilitychange', take)
    return () => { alive = false; timers.forEach((t) => window.clearTimeout(t)); window.removeEventListener('focus', take); document.removeEventListener('visibilitychange', take) }
  }, [chatId])
}
