// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (R1): Run now is a run with the person present. A test about the UNATTENDED run starts it as the clock does (Scheduler.fire is what every tick calls), whatever the hour is.
import type { ScheduleRun } from '../../src/contracts'
import type { Scheduler } from '../../src/scheduler/scheduler'

export function fireByClock(scheduler: Scheduler, scheduleId: string): Promise<ScheduleRun> {
  return (scheduler as unknown as { fire(s: unknown, dueAt: number): Promise<ScheduleRun> }).fire(scheduler.get(scheduleId)!, Date.now())
}
