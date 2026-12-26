// SPDX-License-Identifier: AGPL-3.0-only
// A change to an existing rule is a draft until Save (R101 UI-5, board 16 "Edit rule"): under the row, "Effect on past actions" for the rule as it would be, then Cancel and
// Save. Save is always available (the check never blocks it); a rule that loosens something says "Save anyway". An element rule is not checked (the ledger keeps no element).
import { useEffect, useState } from 'react'
import { tr, useTr } from '../../ui/tr'
import { RuleEffect, type EffectRule, type EffectState } from './RuleEffect'

/** RULES11: how long a Save waits for an effect check that has not come back; after it the effect counts as unknown = may loosen (the label reads Save anyway, a second press saves). Mutable only for tests. */
export const UNKNOWN_EFFECT_WAIT = { ms: 6000 }

export interface DraftFx { known: boolean; loosens: boolean }

export function RuleDraft({ rule, checkable = true, quiet = false, onCancel, onSave, onFx }: { rule: EffectRule; checkable?: boolean; /** the page's bar carries the solid key (two changes or more) */ quiet?: boolean; onCancel: () => void; onSave: () => void; onFx?: (s: DraftFx) => void }) {
  const tr = useTr()
  const [fx, setFx] = useState<EffectState>({ status: 'idle', loosens: false, changed: 0 })
  const [busy, setBusy] = useState(false)
  // RULES9: a Save pressed while the effect of the change is still being checked waits for it: if the change lets Acira do more, nothing is saved yet and the button now reads "Save anyway" (the person presses it again);
  // otherwise it saves as soon as the check is back. A loosening rule is never saved by a press that was made before its warning could be shown.
  const [waiting, setWaiting] = useState(false)
  // RULES10: the page's bar reads the same state (is the effect known, does the change loosen)
  // RULES11: an effect that cannot be known (the check failed, was offline, or never came back) counts as loosening: the label reads Save anyway and a second press saves
  const [timedOut, setTimedOut] = useState(false)
  const pending = checkable && (fx.status === 'checking' || fx.status === 'idle')
  const unknown = pending && !timedOut
  const loosening = checkable && (fx.loosens || fx.status === 'error' || timedOut)
  useEffect(() => {
    if (!pending) { setTimedOut(false); return }
    if (!waiting) return
    const id = window.setTimeout(() => setTimedOut(true), UNKNOWN_EFFECT_WAIT.ms)
    return () => window.clearTimeout(id)
  }, [pending, waiting])
  useEffect(() => { onFx?.({ known: !checkable || !unknown, loosens: loosening }) }, [unknown, loosening, checkable]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!waiting || unknown) return
    setWaiting(false)
    if (!loosening) { setBusy(true); onSave() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, unknown, loosening])
  return (
    <div className="rl-draft" role="group" aria-label={tr("pn.rules.RuleDraft.reviewThisChange")} data-testid="rule-draft">
      <RuleEffect rule={checkable ? rule : null} onState={setFx} variant="inline" checkedAs="rule-edit" />
      <div className="rl-draft__acts">
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy} onClick={onCancel}>{tr('rl.draft.cancel')}</button>
        <button type="button" className={`ap-btn acira-button ap-btn--sm ${quiet ? 'acira-button-secondary' : 'acira-button-primary ap-btn--primary'}`} disabled={busy || waiting} aria-busy={waiting || undefined} onClick={() => { if (unknown) { setWaiting(true); return } setBusy(true); onSave() }}>{tr(loosening ? 'rl.draft.saveAnyway' : 'rl.draft.save')}</button>
      </div>
    </div>
  )
}
