// SPDX-License-Identifier: AGPL-3.0-only
// Events that belong to no chat (a schedule missed while Acira was closed) are shown on top of the panel, using the
// feature's own renderer, until dismissed.
import { IconButton } from '../../../../src/features/agent-ui/Parts'
import { getRegistry } from '../app/registry'
import { globalEventsStore } from '../state/runs'
import { useStore } from '../state/store'
import { useApp } from '../state/app'
import { ErrorBoundary } from '../ui/ErrorBoundary'

import { tr } from '../ui/tr'
const key = (e: { type: string; seq: number; at: number }) => `${e.type}:${e.seq}:${e.at}`

export function GlobalBanner() {
  const { events, dismissed } = useStore(globalEventsStore, s => s)
  const reg = getRegistry()
  const chatId = useApp(s => s.chatId)
  // 14.12 clarity: a missed run of the schedule whose chat is open is said in that chat's schedule line; the banner is for the others
  const shown = events.filter(e => !dismissed.includes(key(e)) && reg.eventRenderers[e.type] && !(e.type === 'schedule.missed' && e.chatId && e.chatId === chatId))
  if (shown.length === 0) return null
  return (
    <div className="au ac ap-global" role="status">
      {shown.map(e => {
        const Render = reg.eventRenderers[e.type]!
        return (
          <div key={key(e)} className="ap-global__row">
            <ErrorBoundary label={tr("pn.chats.GlobalBanner.thisNotice")}><Render event={e} chatId="" runId="" /></ErrorBoundary>
            <IconButton icon="x" aria-label={tr("toast.dismiss")} onClick={() => globalEventsStore.set(g => ({ ...g, dismissed: [...g.dismissed, key(e)] }))} />
          </div>
        )
      })}
    </div>
  )
}
