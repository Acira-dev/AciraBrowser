// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 3a, in the chat: while the kill switch holds the agent paused, the composer says so in one plain line and offers Resume. Read when the chat opens and whenever the shell or
// Settings says the state changed (ENT_CHANGED); there is no timer. A policy that turns the agent off has no Resume (only the organisation can undo it).
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { useTr } from '../../ui/tr'
import type { EnterpriseStatusView } from './EnterpriseSettings'

/** Fired on window when the pause state may have changed (the shell's `enterprise` message, or a Pause / Resume pressed in Settings). */
export const ENT_CHANGED = 'acira-enterprise-changed'

export function PausedBar() {
  const tr = useTr()
  const [s, setS] = useState<{ paused: boolean; managed: boolean }>({ paused: false, managed: false })
  const load = useCallback(() => {
    ipc().invoke<EnterpriseStatusView>('enterprise.status', {}).then((v) => setS({ paused: v?.kill?.paused === true, managed: v?.kill?.source === 'managed' }), () => undefined)
  }, [])
  useEffect(() => {
    load()
    window.addEventListener(ENT_CHANGED, load)
    window.addEventListener('focus', load) // a pause from the phone page reaches a window that was in the background when it happened
    return () => { window.removeEventListener(ENT_CHANGED, load); window.removeEventListener('focus', load) }
  }, [load])
  if (!s.paused) return null
  return (
    <div className="ap-acira-line ent-paused" role="status" data-testid="composer-paused">
      <span aria-hidden="true" />
      <span>
        {s.managed ? tr('ent.paused.managed') : tr('ent.paused.bar')}
        {!s.managed && (
          <>
            {' '}
            <button type="button" className="ap-btn acira-button acira-button-secondary" data-testid="composer-paused-resume" onClick={() => { ipc().invoke('enterprise.resume', { source: 'panel' }).then(() => window.dispatchEvent(new Event(ENT_CHANGED)), () => undefined) }}>{tr('ent.paused.resume')}</button>
          </>
        )}
      </span>
    </div>
  )
}
