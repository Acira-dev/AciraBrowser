// SPDX-License-Identifier: AGPL-3.0-only
// FIX3 (PERSONA1 P2-10): with the computer's network gone for ~30 s in the middle of a task, the person saw NOTHING: no line, no change, while the run waited on its model. One plain sentence now says so a few seconds
// after the connection drops and goes away the moment it is back. It is the browser's own connection state (`navigator.onLine` and its online/offline events), read in the panel: no core change, no new authority,
// nothing is sent anywhere. The run itself carries on or ends exactly as before (a failed model call still has its own retry notice and failure card).
import { useEffect, useState } from 'react'
import { Info } from '@/ui/icons'
import { tr } from '../ui/tr'

/** A dropped connection shorter than this is not worth a line: a page load or a model call usually outlasts it. */
export const CONNECTION_LOST_AFTER_MS = 3000

/** True once the connection has been down for `afterMs` while `active`; false again at once when it is back (or when the run is not active). */
export function useConnectionLost(active: boolean, afterMs: number = CONNECTION_LOST_AFTER_MS): boolean {
  const [lost, setLost] = useState(false)
  useEffect(() => {
    if (!active || typeof window === 'undefined') { setLost(false); return undefined }
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = (): void => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!timer) timer = setTimeout(() => { timer = undefined; setLost(true) }, afterMs)
        return
      }
      if (timer) { clearTimeout(timer); timer = undefined }
      setLost(false)
    }
    check()
    window.addEventListener('offline', check)
    window.addEventListener('online', check)
    return () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('offline', check)
      window.removeEventListener('online', check)
    }
  }, [active, afterMs])
  return lost
}

/** The thread's one line for a dropped connection while a task is running (the same line style as the guard hand-over lines in TaskStopLine). */
export function ConnectionLine({ active }: { active: boolean }) {
  const lost = useConnectionLost(active)
  if (!lost) return null
  return (
    <div className="ap-injection" data-testid="connection-line" role="status">
      <p className="ap-acira-line">
        <Info size={16} className="ap-acira-line__icon" />
        <span>{tr('say.notice.connection_lost')}</span>
      </p>
    </div>
  )
}
