// SPDX-License-Identifier: AGPL-3.0-only
// Rules for ONE account (21 section 2.5): Website rules authored for this profile apply only when Acira works in it, and
// a Block here beats an Allow from any task or from the account the run started in. Lists the saved rules whose
// profileId is this profile, lets the person switch Allow / Ask / Block, remove one, or add one. Everything goes
// through C's `rules.*` IPC (main validates again: locked rows can never be loosened).
import { TextButton } from '../../../../../src/features/agent-ui/Parts'
import type { Decision, Rule } from '@contracts'
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import './accounts.css'
import { ACCOUNT_RULE_CLASSES, classWord, displaySite, type ProfileSummary } from './model'

import { tr, trRich } from '../../ui/tr'
const DECISIONS: Decision[] = ['allow', 'ask', 'block']
const WORD: Record<Decision, string> = { allow: tr("rs.d.allow"), ask: tr("rs.d.ask"), block: tr("rs.d.block") }

type StoredRule = Rule & { lastTriggeredAt?: number }

async function listRules(): Promise<StoredRule[]> {
  const r = await ipc().invoke<{ rules?: StoredRule[] } | StoredRule[] | undefined>('rules.list', {})
  return Array.isArray(r) ? r : r?.rules ?? []
}

const message = (e: unknown): string => {
  const raw = e instanceof Error ? e.message : String(e)
  return raw.replace(/^[A-Z_]{3,}:\s*/, '') || tr("pn.accounts.ProfileRules.thatRuleWasNotAccepted")
}

export function ProfileRules({ profile }: { profile: ProfileSummary }) {
  const [rules, setRules] = useState<StoredRule[] | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [site, setSite] = useState('')
  const [actionClass, setActionClass] = useState('send_message')
  const [decision, setDecision] = useState<Decision>('block')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setRules(await listRules())
    } catch {
      setError(tr("pn.accounts.ProfileRules.rulesCouldNotBeLoaded"))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const mine = (rules ?? []).filter(r => r.profileId === profile.profileId && r.layer === 'user' && (r.scope === 'website' || r.scope === 'element'))

  const upsert = async (input: Record<string, unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await ipc().invoke('rules.upsert', input)
      await load()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    setBusy(true)
    setError(undefined)
    try {
      await ipc().invoke('rules.delete', { id })
      await load()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    const origin = site.trim()
    if (!origin) return
    await upsert({ scope: 'website', origin, actionClass, decision, profileId: profile.profileId })
    setSite('')
  }

  return (
    <div className="ap-prules" data-profile={profile.profileId}>
      <p className="ap-muted">
        {trRich("pn.accounts.ProfileRules.theseRulesApplyOnlyWhen", { name: profile.name })}</p>
      {error ? (
        <p className="ap-consent__error" role="alert">
          {error}
        </p>
      ) : null}
      {rules === undefined ? (
        <p className="ap-muted">{tr("pn.chats.ScheduledList.loading")}</p>
      ) : mine.length === 0 ? (
        <p className="ap-muted" data-testid="prules-empty">
          {tr("pn.accounts.ProfileRules.noRulesOfItsOwn")}
        </p>
      ) : (
        <ul className="ap-prules__list">
          {mine.map(r => (
            <li key={r.id} className="ap-prules__row" data-rule={r.id}>
              <span className="ap-prules__what">
                {classWord(r.actionClass)} on {r.scope === 'element' ? `a button on ${displaySite(r.element?.origin ?? r.origin ?? '')}` : r.origin ? displaySite(r.origin) : tr("pn.accounts.ProfileRules.everySite")}
              </span>
              <span className="ap-seg" role="group" aria-label={tr("pn.accounts.ProfileRules.whatHappens2", { actionClass: classWord(r.actionClass) })}>
                {DECISIONS.map(d => (
                  <button key={d} type="button" data-active={r.decision === d ? '' : undefined} aria-pressed={r.decision === d} disabled={busy || r.locked} onClick={() => r.decision !== d && void upsert({ id: r.id, scope: r.scope, origin: r.origin, element: r.element, actionClass: r.actionClass, decision: d, profileId: profile.profileId })}>
                    {WORD[d]}
                  </button>
                ))}
              </span>
              <TextButton disabled={busy || r.locked} aria-label={tr("pn.accounts.ProfileRules.removeRuleOn", { actionClass: classWord(r.actionClass), origin: displaySite(r.origin ?? '') })} onClick={() => void remove(r.id)}>
                {tr("acirasidebar.remove")}
              </TextButton>
            </li>
          ))}
        </ul>
      )}
      <div className="ap-prules__add">
        <input className="ac-quote" aria-label={tr("pn.accounts.ProfileRules.siteForANewRule", { name: profile.name })} placeholder="mail.google.com" value={site} onChange={e => setSite(e.target.value)} />
        <select className="ac-quote" aria-label={tr("rl.f.kind")} value={actionClass} onChange={e => setActionClass(e.target.value)}>
          {ACCOUNT_RULE_CLASSES.map(c => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <select className="ac-quote" aria-label={tr("pn.accounts.ProfileRules.whatHappens")} value={decision} onChange={e => setDecision(e.target.value as Decision)}>
          {DECISIONS.map(d => (
            <option key={d} value={d}>
              {WORD[d]}
            </option>
          ))}
        </select>
        <TextButton disabled={busy || !site.trim()} onClick={() => void add()}>
          {tr("rl.f.add")}
        </TextButton>
      </div>
    </div>
  )
}
