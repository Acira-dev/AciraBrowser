// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Ask Acira shortcut (NG-3). The global shortcut (Ctrl/Cmd+Shift+Space from any app) opens a small box that starts a chat about the tab in front. It is on by default; this
// switch turns it off for people who use that key for something else. The shell (desktop/agent/quick-ask-control.cjs) registers or releases the key at once and says whether it could:
// another app that already owns the key is reported, not hidden.
import { useEffect, useId, useState } from 'react'
import { ipc } from '../../ipc/client'
import { isMac } from '../../app/shortcuts'
import { useBehaviour } from '../behaviour/useBehaviour'

import { tr, trRich } from '../../ui/tr'
interface QuickAskState { enabled: boolean; available: boolean; registered: boolean; accelerator: string }

const call = <T,>(name: 'quickask.get' | 'quickask.set', payload?: unknown): Promise<T> => ipc().invoke<T>(name, payload)

/** "CommandOrControl+Shift+Space" as the person's keyboard calls it. */
export function acceleratorLabel(accelerator: string, mac: boolean = isMac()): string {
  const text = accelerator || 'CommandOrControl+Shift+Space'
  return text.replace(/CommandOrControl|CmdOrCtrl/gi, mac ? 'Cmd' : 'Ctrl')
}

export function QuickAskSection() {
  const [state, setState] = useState<QuickAskState | null>(null)
  const [error, setError] = useState('')
  const id = useId()

  useEffect(() => {
    let live = true
    call<QuickAskState>('quickask.get').then(s => { if (live && s && typeof s === 'object') setState(s) }, () => { if (live) setError(tr("pn.shortcuts.QuickAskSection.couldnTReadThisSetting")) })
    return () => { live = false }
  }, [])

  const toggle = (enabled: boolean) => {
    setError('')
    const before = state
    setState(s => (s ? { ...s, enabled } : s))
    call<QuickAskState>('quickask.set', { enabled }).then(
      s => { if (s && typeof s === 'object') setState(s) },
      () => { setState(before); setError(tr("pn.shortcuts.QuickAskSection.thatCouldnTBeSaved")) },
    )
  }

  const keys = acceleratorLabel(state?.accelerator ?? '')
  const mod = isMac() ? 'Cmd' : 'Ctrl'
  const esc = useBehaviour('behaviour.escStops')
  // every shortcut Acira has (99 SETP-13), as the browser's own Shortcuts rows: words left, the keys right
  const shortcuts: Array<{ does: string; keys: string }> = [
    { does: tr("pn.shortcuts.QuickAskSection.openOrCloseTheSide"), keys: `${mod}+Shift+Y` },
    { does: tr("agent.presence.stopAll"), keys: `${mod}+Shift+.` },
    { does: tr("pn.shortcuts.askAciraFromAnyApp"), keys },
    { does: tr("pn.shortcuts.QuickAskSection.showTheShortcutsInA"), keys: `${mod}+/` },
    ...(esc === 'off' ? [] : [{ does: tr("pn.shortcuts.QuickAskSection.stopTheTaskInFront"), keys: esc === 'once' ? 'Esc' : tr("pn.shortcuts.escEsc") }]),
  ]
  return (
    <div className="ap-section" aria-labelledby={id}>
      <h3 id={id} className="ap-sr-only">{tr("pn.shortcuts.askAciraShortcut")}</h3>
      <p className="ap-muted">{trRich("pn.shortcuts.QuickAskSection.pressFromAnyAppTo", { keys: keys })}</p>
      <label className="ap-check">
        <input type="checkbox" checked={state?.enabled ?? true} disabled={!state || !state.available} onChange={e => toggle(e.currentTarget.checked)} />
        <span>{trRich("pn.shortcuts.QuickAskSection.useToAskAciraFrom", { keys: keys })}</span>
      </label>
      {state && !state.available && <p className="ap-muted" data-testid="quickask-unavailable">{tr("pn.shortcuts.QuickAskSection.thisWindowCannotUseThe")}</p>}
      {state && state.enabled && state.available && !state.registered && <p className="ap-muted" role="status" data-testid="quickask-taken">{trRich("pn.shortcuts.QuickAskSection.isAlreadyUsedByAnother", { keys: keys })}</p>}
      {error && <p role="alert" style={{ color: 'var(--ap-coral)' }}>{error}</p>}
      <h3>{tr("core.shortcuts")}</h3>
      <div data-testid="acira-shortcuts">
        {shortcuts.map(s => (
          <div key={s.does} className="ap-set-row">
            <span className="ap-set-row__title">{s.does}</span>
            <span className="st-kbd" dir="ltr">{s.keys}</span>
          </div>
        ))}
      </div>
      <p className="ap-muted">{tr("pn.shortcuts.QuickAskSection.toChangeAKeyUse")}</p>
    </div>
  )
}
