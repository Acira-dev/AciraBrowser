// SPDX-License-Identifier: AGPL-3.0-only
// The schedules dialog's honest line: without the person's Behaviour setting "Keep Acira running in the background for scheduled tasks" (behaviour.runInBackground, off by default),
// closing the last window quits Acira, so scheduled tasks run only while it is open. The switch here is that same setting, one place to choose it (the main process reads it at each
// close; an organisation can force it off, in which case the close still quits). The line is shown only while it is off; the switch stays.
import { setBehaviour, useBehaviour } from '../behaviour/useBehaviour'
import { tr } from '../../ui/tr'

export function BackgroundNote() {
  const on = useBehaviour('behaviour.runInBackground') as boolean
  return (
    <div className="ap-sched__background" data-testid="schedule-background-note">
      {!on && <p className="ap-sched__small ap-muted" data-testid="schedule-background-line">{tr('pn.schedules.BackgroundNote.onlyWhileOpen')}</p>}
      <label className="ap-check" data-testid="schedule-background-toggle">
        <input type="checkbox" role="switch" checked={on} onChange={(e) => { void setBehaviour('behaviour.runInBackground', e.currentTarget.checked as never) }} />
        <span>{tr('pn.schedules.BackgroundNote.keepRunning')}</span>
      </label>
    </div>
  )
}
