// SPDX-License-Identifier: AGPL-3.0-only
// Stream G panel feature: Settings > Schedules, the schedule proposal card (`schedule.proposed`) and the fired /
// missed lines (`schedule.fired`, `schedule.missed`).
import type { ComponentType } from 'react'
import type { PanelFeature } from '../../app/registry'
import { ScheduleFiredLine, ScheduleMissedLine, ScheduleProposalEvent } from './ScheduleEvents'
import { SchedulesSection } from './SchedulesSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'schedules',
    title: tr("aciraSettings.schedules"),
    description: tr("pn.schedules.tasksThatRepeatWhileAcira"),
    Component: SchedulesSection,
  },
  eventRenderers: {
    'schedule.proposed': ScheduleProposalEvent,
    // contracts.ts declares fired|missed as one event variant, so the registry's per-type props resolve to `never`
    'schedule.fired': ScheduleFiredLine as unknown as ComponentType<any>,
    'schedule.missed': ScheduleMissedLine as unknown as ComponentType<any>,
  },
}

export { SchedulesSection } from './SchedulesSection'
export * from './model'
