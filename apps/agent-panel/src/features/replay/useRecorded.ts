// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 REP-2: "Watch replay" is offered only for a run that has a snapshot to watch. The answer comes from the same `replay.get` the
// player uses (frames only; nothing is fetched or played), is remembered per run, and is "not yet known" until it arrives.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { normalizePlan } from './plan'

const known = new Map<string, boolean>()
/** R101 REPM (Part A): the runs of one chat that have a recording, asked ONCE per chat from the recordings list (light: no plan, no frames), so every older answer of a long chat knows at once whether it has a replay. */
const chatAsked = new Map<string, Promise<Set<string> | undefined>>()
function askChat(chatId: string): Promise<Set<string> | undefined> {
  const hit = chatAsked.get(chatId)
  if (hit) return hit
  const p = ipc().invoke<{ recordings?: Array<{ runId?: string; frames?: number }> }>('recordings.list', { filters: { chatId }, limit: 200 }).then((r) => {
    const rec = new Set((r?.recordings ?? []).filter((x) => typeof x.runId === 'string' && (x.frames ?? 1) > 0).map((x) => x.runId!))
    for (const id of rec) known.set(id, true)
    return rec
  }, () => undefined)
  chatAsked.set(chatId, p)
  // the answer serves the answers drawn together now; a recording made later is asked for again
  setTimeout(() => { if (chatAsked.get(chatId) === p) chatAsked.delete(chatId) }, 1500)
  return p
}

/** The player deleted this run's snapshots (or a new one was saved): ask again next time. */
export function forgetRecorded(runId: string): void { known.delete(runId); chatAsked.clear() }

/** true = at least one snapshot was saved, false = none (nothing to watch), undefined = not known yet. `enabled` false skips the question (false). */
export function useRecorded(runId: string, enabled = true, chatId?: string): boolean | undefined {
  const [value, setValue] = useState<boolean | undefined>(() => (enabled ? known.get(runId) : false))
  useEffect(() => {
    if (!enabled) { setValue(false); return }
    const hit = known.get(runId)
    if (hit !== undefined) { setValue(hit); return }
    let live = true
    // an older answer of a chat: one cheap question for the whole chat instead of a plan per run
    if (chatId) {
      void askChat(chatId).then((rec) => { const v = rec === undefined ? false : rec.has(runId); if (rec !== undefined) known.set(runId, v); if (live) setValue(v) })
      return () => { live = false }
    }
    ipc().invoke('replay.get', { runId }).then(
      (result) => { const ok = (normalizePlan(result)?.frames.length ?? 0) > 0; known.set(runId, ok); if (live) setValue(ok) },
      () => { if (live) setValue(false) },
    )
    return () => { live = false }
  }, [runId, enabled, chatId])
  return value
}
