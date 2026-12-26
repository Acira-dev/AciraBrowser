// SPDX-License-Identifier: AGPL-3.0-only
// The included-AI credit meter. Credits are dollars of real model cost, so the numbers are plain money.
import { TextButton } from '../../../../../src/features/agent-ui/Parts'
import { meterView, type AccountSnapshot } from './model'
import { tr, trRich } from '../../ui/tr'
import { springBarStyle } from '../../ui/motion/c-bar'
import './account.css'

export function CreditsMeter({ snapshot, onAddOwnKey, timeZone }: { snapshot: AccountSnapshot; onAddOwnKey?: () => void; timeZone?: string }) {
  const view = meterView(snapshot, timeZone)
  if (!view) return null
  return (
    <section className="ap-acc-meter" data-level={view.level} aria-label={tr("pn.account.CreditsMeter.includedAiCredits")}>
      <div className="ap-acc-meter__head">
        <strong>{tr("pn.account.CreditsMeter.includedAi")}</strong>
        <span className="ap-muted">{tr('pn.pay.aiUsed', { used: view.usedText, total: view.totalText })}</span>
      </div>
      <div className="ap-acc-meter__bar ap-acc-meter__bar--spring" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent} aria-label={tr("pn.account.CreditsMeter.includedAiUsed")}>
        <span style={springBarStyle(view.percent)} />
      </div>
      <div className="ap-acc-meter__foot ap-muted">
        <span>{tr('pn.pay.aiLeft', { left: view.remainingText })}</span>
        {view.resetText && <span>{view.resetText}</span>}
      </div>
      {view.level === 'low' && <p className="ap-acc-note" data-tone="warn">{tr("pn.account.CreditsMeter.youAreRunningLowYou")}</p>}
      {view.level === 'out' && (
        <p className="ap-acc-note" data-tone="bad" role="alert">
          {trRich("pn.account.CreditsMeter.youHaveUsedAllOf", { resetText: view.resetText ? ` ${view.resetText}.` : '', button: onAddOwnKey && <> <TextButton onClick={onAddOwnKey}>{tr("pn.account.CreditsMeter.addYourOwnKey")}</TextButton></> })}</p>
      )}
    </section>
  )
}
