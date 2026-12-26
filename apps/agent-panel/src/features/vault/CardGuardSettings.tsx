// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault: the person's own limits for the vault's card (VAULT3, card guard). All OFF until the person sets one. Paying always asks; these only ADD refusals: above a limit the vault
// does not fill the card at all (the agent is told to hand the payment to the person). Settings: cardLimitPurchase / cardLimitDay (whole minor units of cardLimitCurrency, 0 = no limit),
// cardLimitCurrency (ISO code), cardOneMerchant (one shop per task). settings.get / settings.set; an organisation's own stricter limit, if any, still applies on top.
import { useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { tr } from '../../ui/tr'
import { useManagedVault } from '../enterprise/useManagedVault'

export const CARD_LIMIT_KEYS = { purchase: 'cardLimitPurchase', day: 'cardLimitDay', currency: 'cardLimitCurrency', oneShop: 'cardOneMerchant' } as const
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY'] as const
const ZERO_DECIMAL = new Set(['JPY', 'KRW'])

/** "120" or "120.50" (the person's money) -> whole minor units of the currency, or 0 for empty. undefined = not a valid amount. */
export function minorOf(text: string, currency: string): number | undefined {
  const t = text.trim().replace(/,/g, '')
  if (t === '') return 0
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(t)) return undefined
  const n = Math.round(Number(t) * (ZERO_DECIMAL.has(currency) ? 1 : 100))
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000_000 ? n : undefined
}
export function amountText(minor: number, currency: string): string {
  if (!minor) return ''
  return ZERO_DECIMAL.has(currency) ? String(minor) : (minor / 100).toFixed(2).replace(/\.00$/, '')
}

export function CardGuardSettings() {
  const managed = useManagedVault()
  const [loaded, setLoaded] = useState(false)
  const [currency, setCurrency] = useState<string>('USD')
  const [purchase, setPurchase] = useState('')
  const [day, setDay] = useState('')
  const [oneShop, setOneShop] = useState(false)
  const [error, setError] = useState('')
  const saved = useRef({ purchase: '', day: '' }) // what is saved: a refused amount goes back to it

  useEffect(() => {
    let live = true
    const get = (key: string) => ipc().invoke<unknown>('settings.get', { key }).catch(() => null)
    Promise.all([get(CARD_LIMIT_KEYS.currency), get(CARD_LIMIT_KEYS.purchase), get(CARD_LIMIT_KEYS.day), get(CARD_LIMIT_KEYS.oneShop)]).then(([c, p, d, o]) => {
      if (!live) return
      const cur = typeof c === 'string' && /^[A-Z]{3}$/.test(c) ? c : 'USD'
      setCurrency(cur)
      saved.current = { purchase: amountText(typeof p === 'number' ? p : 0, cur), day: amountText(typeof d === 'number' ? d : 0, cur) }
      setPurchase(saved.current.purchase)
      setDay(saved.current.day)
      setOneShop(o === true)
      setLoaded(true)
    })
    return () => { live = false }
  }, [])

  const save = (key: string, value: unknown, undo: () => void) => {
    setError('')
    ipc().invoke('settings.set', { key, value }).catch(() => { undo(); setError(tr("pn.agentdata.AgentDataAccess.thatSettingCouldNotBe")) })
  }
  const commitAmount = (key: string, text: string, which: 'purchase' | 'day', set: (v: string) => void) => {
    const was = saved.current[which]
    const minor = minorOf(text, currency)
    if (minor === undefined) { set(was); setError(tr("pn.vault.CardGuard.badAmount")); return }
    const shown = amountText(minor, currency)
    set(shown)
    saved.current = { ...saved.current, [which]: shown }
    save(key, minor, () => { set(was); saved.current = { ...saved.current, [which]: was } })
  }
  const changeCurrency = (next: string) => {
    const before = currency
    const p = minorOf(purchase, before) ?? 0
    const d = minorOf(day, before) ?? 0
    setCurrency(next)
    setPurchase(amountText(p, next))
    setDay(amountText(d, next))
    // the typed amounts keep their number: the limits are in the new currency from now on
    save(CARD_LIMIT_KEYS.currency, next, () => setCurrency(before))
    if (p) save(CARD_LIMIT_KEYS.purchase, minorOf(amountText(p, next), next) ?? 0, () => undefined)
    if (d) save(CARD_LIMIT_KEYS.day, minorOf(amountText(d, next), next) ?? 0, () => undefined)
  }

  return (
    <div className="ap-field ap-vault__guard" data-testid="card-guard-settings">
      <strong>{tr("pn.vault.CardGuard.title")}</strong>
      <p className="ap-muted">{tr("pn.vault.CardGuard.about")}</p>
      {managed?.cardLimitMinor ? <p className="ap-muted ent-note" data-locked="" data-testid="card-guard-managed">{tr("ent.row.cardLimit", { amount: amountText(managed.cardLimitMinor, currency) })} <small className="ent-locked">{tr("ent.setByOrg")}</small></p> : null}
      <label className="ap-field">
        <span>{tr("pn.vault.CardGuard.perPurchase")}</span>
        <input type="text" inputMode="decimal" value={purchase} placeholder={tr("pn.vault.CardGuard.noLimit")} disabled={!loaded} onChange={(e) => setPurchase(e.currentTarget.value)} onBlur={(e) => commitAmount(CARD_LIMIT_KEYS.purchase, e.currentTarget.value, 'purchase', setPurchase)} />
      </label>
      <label className="ap-field">
        <span>{tr("pn.vault.CardGuard.perDay")}</span>
        <input type="text" inputMode="decimal" value={day} placeholder={tr("pn.vault.CardGuard.noLimit")} disabled={!loaded} onChange={(e) => setDay(e.currentTarget.value)} onBlur={(e) => commitAmount(CARD_LIMIT_KEYS.day, e.currentTarget.value, 'day', setDay)} />
      </label>
      <label className="ap-field">
        <span>{tr("pn.vault.CardGuard.currency")}</span>
        <select value={currency} disabled={!loaded} onChange={(e) => changeCurrency(e.currentTarget.value)}>
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <label className="ap-check">
        <input type="checkbox" checked={oneShop} disabled={!loaded} onChange={(e) => { const next = e.currentTarget.checked; const before = oneShop; setOneShop(next); save(CARD_LIMIT_KEYS.oneShop, next, () => setOneShop(before)) }} />
        <span>{tr("pn.vault.CardGuard.oneShop")}</span>
      </label>
      {error && <p role="alert" style={{ color: 'var(--ap-coral)' }}>{error}</p>}
    </div>
  )
}
