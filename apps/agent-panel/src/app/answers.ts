// SPDX-License-Identifier: AGPL-3.0-only
// G's lease / memory / schedule cards answer through their own IPC calls and have no "resolved" event. The shell learns
// the answer from the invoke itself and unpins the matching card (the oldest one of that kind when no id matches).
import { observeInvokes } from '../ipc/client'
import { answerCard, type PendingKind } from '../state/runs'
import { appStore } from '../state/app'

const ANSWER_CHANNELS: Record<string, PendingKind> = { 'memory.answer': 'memory', 'schedules.answer': 'schedule', 'mcp.leaseAnswer': 'lease' }

export function installAnswerTracking(): () => void {
  return observeInvokes((name, payload, result) => {
    const kind = ANSWER_CHANNELS[name]
    if (!kind) return
    // 14.10 (architecture review): an answer the core refused ({ok: false}) settles nothing: the card stays for the person to answer again
    if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) return
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const ids = ['id', 'scheduleId', 'pairingId', 'proposalId'].map(k => p[k]).filter((v): v is string => typeof v === 'string')
    // with no id that matches, only a card of the chat on screen (where the person answered) is settled, never another chat's
    answerCard(kind, ids, appStore.get().chatId)
  })
}
