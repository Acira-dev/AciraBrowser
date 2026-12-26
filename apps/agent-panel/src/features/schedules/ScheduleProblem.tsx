// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (F3): why a schedule was not saved, switched on or started, said where the person pressed (in the open form, at the schedule's row) and brought into view: it stood at the top of the
// page, out of sight, so Save and the switch seemed to do nothing. The plan's limit with its "See plans", else one plain sentence.
import { useEffect, useRef } from 'react'
import { PlanLimitNotice, type planLimitFailure } from '../../run/planNotice'
import { useStore } from '../../state/store'
import { clearRefused, schedulesStore } from './chatSchedules'

export function ScheduleProblem({ problem, limit, className, around }: { problem?: string; limit?: ReturnType<typeof planLimitFailure>; className: string; /** the class of what holds it, where that place gives it no room of its own */ around?: string }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { if (problem || limit) root.current?.scrollIntoView?.({ block: 'nearest' }) }, [problem, limit])
  if (!problem && !limit) return null
  return <div ref={root} className={around} data-testid="schedule-problem">{limit ? <PlanLimitNotice limit={limit.limit} max={limit.max} message={limit.message} /> : <p className={className} role="alert">{problem}</p>}</div>
}

/** Resume, Pause or Run now that was refused, at this schedule (its row in the chats list, its line in the chat); gone with the next act or when the person leaves. */
export function ScheduleRefused({ id }: { id: string }) {
  const refused = useStore(schedulesStore, (s) => (s.refused?.id === id ? s.refused : undefined))
  useEffect(() => () => clearRefused(), [])
  return <ScheduleProblem problem={refused?.message} limit={refused?.limit} className="ap-schedsheet__problem" around="ap-schedline__refused" />
}
