// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Model > Spending limits. `maxRunCostUsd`: stop a task at this estimated cost (unset = the default for the model, 0 = no
// limit). `dailyCostCapUsd`: stop all tasks for the day at this estimated total (unset or 0 = no limit). Both are estimates of the
// model's cost, not a bill. Saved through settings.set.
import { useEffect, useId, useState } from 'react'
import { saveSetting, useApp } from '../../state/app'

import { tr } from '../../ui/tr'
export const MAX_LIMIT_USD = 10000

/** "2.5" -> 2.5, "$3" -> 3; anything that is not a non-negative amount -> undefined. Cents precision. */
export function parseUsd(raw: string): number | undefined {
  const t = raw.trim().replace(/^\$/, '').replace(/,/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined
  const n = Number(t)
  return Number.isFinite(n) && n <= MAX_LIMIT_USD ? n : undefined
}

const asLimit = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

function AmountInput({ label, value, onCommit }: { label: string; value: number | undefined; onCommit: (v: number) => void }) {
  const [text, setText] = useState(value && value > 0 ? String(value) : '')
  const [error, setError] = useState<string | undefined>()
  const id = useId()
  useEffect(() => { setText(value && value > 0 ? String(value) : '') }, [value])
  const commit = () => {
    const n = parseUsd(text)
    if (n === undefined || n === 0) { setError(tr("pn.model.SpendingLimits.enterAnAmountFrom0", { US: MAX_LIMIT_USD.toLocaleString('en-US') })); return }
    setError(undefined)
    if (n !== value) onCommit(n)
  }
  return (
    <span className="ap-limit__amount">
      <label htmlFor={id} className="ap-muted">{label}</label>
      <span className="ap-limit__usd">$</span>
      <input id={id} className="ap-input" inputMode="decimal" value={text} placeholder="2.50" aria-invalid={error ? true : undefined} onChange={e => { setText(e.target.value); setError(undefined) }} onBlur={() => { if (text.trim()) commit() }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } }} />
      {error && <span className="ap-form__error" role="alert">{error}</span>}
    </span>
  )
}

export function SpendingLimits() {
  const settings = useApp(s => s.settings)
  const perTask = asLimit(settings.maxRunCostUsd)
  const daily = asLimit(settings.dailyCostCapUsd)
  const taskMode: 'default' | 'off' | 'custom' = perTask === undefined ? 'default' : perTask === 0 ? 'off' : 'custom'
  const dailyMode: 'off' | 'custom' = daily && daily > 0 ? 'custom' : 'off'
  // "Custom" chosen but no amount typed yet: keep the amount field open without saving anything.
  const [taskCustom, setTaskCustom] = useState(false)
  const [dailyCustom, setDailyCustom] = useState(false)
  const showTaskAmount = taskMode === 'custom' || taskCustom
  const showDailyAmount = dailyMode === 'custom' || dailyCustom
  const taskGroup = useId()
  const dailyGroup = useId()

  return (
    <div id="settings-section-model-spending" className="ap-limits" data-testid="spending-limits">
      <h4 className="ap-sub ap-sub--minor">{tr("pn.model.SpendingLimits.spendingLimits")}</h4>
      <p className="ap-muted">{tr("pn.model.SpendingLimits.aciraPausesATaskWhen")}</p>
      <fieldset className="ap-limit">
        <legend>{tr("pn.model.SpendingLimits.limitPerTask")}</legend>
        <label className="ap-check"><input type="radio" name={taskGroup} checked={taskMode === 'default' && !taskCustom} onChange={() => { setTaskCustom(false); void saveSetting('maxRunCostUsd', undefined) }} /><span>{tr("pn.model.SpendingLimits.defaultForTheModel")}</span></label>
        <label className="ap-check"><input type="radio" name={taskGroup} checked={showTaskAmount} onChange={() => setTaskCustom(true)} /><span>{tr("pn.model.SpendingLimits.setALimit")}</span></label>
        {showTaskAmount && <AmountInput label={tr("pn.model.SpendingLimits.pauseATaskAtAbout")} value={perTask} onCommit={v => { setTaskCustom(false); void saveSetting('maxRunCostUsd', v) }} />}
        <label className="ap-check"><input type="radio" name={taskGroup} checked={taskMode === 'off' && !taskCustom} onChange={() => { setTaskCustom(false); void saveSetting('maxRunCostUsd', 0) }} /><span>{tr("pn.model.SpendingLimits.noLimit")}</span></label>
      </fieldset>
      <fieldset className="ap-limit">
        <legend>{tr("pn.model.SpendingLimits.dailyLimit")}</legend>
        <label className="ap-check"><input type="radio" name={dailyGroup} checked={dailyMode === 'off' && !dailyCustom} onChange={() => { setDailyCustom(false); void saveSetting('dailyCostCapUsd', 0) }} /><span>{tr("pn.model.SpendingLimits.noDailyLimit")}</span></label>
        <label className="ap-check"><input type="radio" name={dailyGroup} checked={showDailyAmount} onChange={() => setDailyCustom(true)} /><span>{tr("pn.model.SpendingLimits.setALimit")}</span></label>
        {showDailyAmount && <AmountInput label={tr("pn.model.SpendingLimits.pauseAllTasksTodayAt")} value={daily} onCommit={v => { setDailyCustom(false); void saveSetting('dailyCostCapUsd', v) }} />}
      </fieldset>
    </div>
  )
}
