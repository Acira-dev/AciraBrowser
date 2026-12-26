// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (review round, finding 5): a scheduled task the person starts is never queued. When it cannot start now the core answers `could_not_start` with a closed word for why
// (agent-core scheduler.ts NotNow) and nothing starts later: here that word becomes one plain sentence in the person's language, said where they pressed (features/agents/model.ts `call`).
import { tr } from '../../ui/tr'

/** The safety server's own refusals of a start that have a title of their own in the chat (chat/ChatError.tsx startRefusalView): the same words here. */
const BECAUSE = {
  device_revoked: () => tr('pn.guard.start.revokedTitle'),
  device_limit: () => tr('pn.guard.start.deviceLimitTitle'),
  bad_permit: () => tr('pn.guard.start.badPermitTitle'),
  no_server: () => tr('pn.guard.start.noServerTitle'),
  network_busy: () => tr('pn.guard.start.busyTitle'),
} as const

export function notNowWords(why: unknown, reason: unknown): string {
  switch (why) {
    case 'busy': return tr('pn.schedules.notNow.busy')
    case 'away': return tr('pn.schedules.notNow.away')
    case 'paused': return tr('pn.schedules.notNow.paused')
    case 'no_window': return tr('pn.schedules.notNow.window')
    case 'refused':
      if (reason === 'none_left') return tr('pn.schedules.notNow.credits')
      if (reason === 'signin_required' || reason === 'second_step_required') return tr('pn.schedules.notNow.signIn')
      if (typeof reason === 'string' && Object.hasOwn(BECAUSE, reason)) return tr('pn.schedules.notNow.because', { why: BECAUSE[reason as keyof typeof BECAUSE]() })
  }
  return tr('pn.schedules.notNow.other')
}
