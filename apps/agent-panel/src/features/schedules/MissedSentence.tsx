// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (review, X2): a due run that did not start says WHY it did not, as the core stored it (overlap, busy, asleep, no window, paused, not confirmed), never "missed while Acira was closed" for all of
// them. Closed (no reason stored) keeps its own two sentences in SchedulesSection / ScheduleEvents.
import type { ReactNode } from 'react'
import { trRich } from '../../ui/tr'
import type { MissedWhy } from './model'

/** The sentence for one reason other than "closed". `title` is the task's name (bold in the list, plain in the chat line). */
export function MissedSentence({ why, title }: { why: Exclude<MissedWhy, 'closed'>; title: ReactNode }): ReactNode {
  switch (why) {
    case 'overlap': return trRich("pn.schedules.MissedSentence.overlap", { title })
    case 'busy': return trRich("pn.schedules.MissedSentence.busy", { title })
    case 'asleep': return trRich("pn.schedules.MissedSentence.asleep", { title })
    case 'no_window': return trRich("pn.schedules.MissedSentence.noWindow", { title })
    case 'paused': return trRich("pn.schedules.MissedSentence.paused", { title })
    case 'unconfirmed': return trRich("pn.schedules.MissedSentence.unconfirmed", { title })
  }
}
