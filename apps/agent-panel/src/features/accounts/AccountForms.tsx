// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Account access forms. Both go over the trusted `grants.answer` channel (command ids), so no new IPC name:
//   AddAccountForm      requestId 'add-account'   creates a profile for an account and opens its sign-in page (the person signs in)
//   StandingAccessForm  requestId 'standing-grant' a saved grant between two profiles that always ends (1 hour or 24 hours)
import { Key } from '../../../../../src/features/agent-ui/Parts'
import type { GrantOp } from '@contracts'
import { forwardRef, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { normalizeSchedules } from '../schedules/model'
import './accounts.css'
import { STANDING_EXPIRY, answerProblem, opsFromChoices, parseSites, type GrantAnswerResult, type ProfileSummary } from './model'

import { tr, trRich } from '../../ui/tr'
import { unitWords } from '../../ui/units'
export const AddAccountForm = forwardRef<HTMLInputElement, { onDone?: () => void }>(function AddAccountForm({ onDone }, ref) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | undefined>()

  const submit = async () => {
    setBusy(true)
    setMsg(undefined)
    try {
      const r = await ipc().invoke<GrantAnswerResult | undefined>('grants.answer', { requestId: 'add-account', allow: true, edits: { addAccount: { email: email.trim(), ...(name.trim() ? { name: name.trim() } : {}) } } })
      const problem = answerProblem(r)
      if (problem) setMsg({ tone: 'error', text: problem })
      else {
        setMsg({ tone: 'ok', text: tr("pn.accounts.AccountForms.profileAddedSignInIn") })
        setEmail('')
        setName('')
        onDone?.()
      }
    } catch (e) {
      setMsg({ tone: 'error', text: e instanceof Error && e.message ? e.message : tr("pn.accounts.AccountForms.thatCouldNotBeDone") })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ap-aform" data-testid="add-account-form">
      <h4>{tr("pn.accounts.AccountForms.addAnAccount")}</h4>
      <p className="ap-muted">{tr("pn.accounts.AccountForms.eachAccountGetsItsOwn")}</p>
      <div className="ap-aform__row">
        <input ref={ref} className="ac-quote" type="email" aria-label={tr("pn.accounts.AccountForms.emailOfTheAccount")} placeholder="name@example.com" value={email} onChange={e => setEmail(e.target.value)} />
        <input className="ac-quote" aria-label={tr("pn.accounts.AccountForms.nameOfTheProfileOptional")} placeholder={tr("pn.accounts.AccountForms.profileNameOptional")} value={name} maxLength={40} onChange={e => setName(e.target.value)} />
        <Key disabled={busy || !email.trim()} onClick={() => void submit()} kind="main">
          {tr("pn.accounts.AccountForms.addAndSignIn")}
        </Key>
      </div>
      {msg ? (
        <p className={msg.tone === 'error' ? 'ap-consent__error' : 'ap-muted'} role={msg.tone === 'error' ? 'alert' : 'status'}>
          {msg.text}
        </p>
      ) : null}
    </div>
  )
})

export function StandingAccessForm({ profiles, onDone }: { profiles: ProfileSummary[]; onDone?: () => void }) {
  // The listing arrives after the first render: the choices are the person's pick, else a default from the profiles that are there.
  const active = profiles.find(p => p.isActive) ?? profiles[0]
  const [homePick, setHome] = useState<string | undefined>()
  const [targetPick, setTarget] = useState<string | undefined>()
  const home = homePick && profiles.some(p => p.profileId === homePick) ? homePick : (active?.profileId ?? '')
  const target = targetPick && profiles.some(p => p.profileId === targetPick) ? targetPick : (profiles.find(p => p.profileId !== home)?.profileId ?? '')
  const [sites, setSites] = useState('')
  const [interact, setInteract] = useState(false)
  const [login, setLogin] = useState(false)
  const [toHome, setToHome] = useState(false)
  const [toTarget, setToTarget] = useState(false)
  const [expiry, setExpiry] = useState<'1h' | '24h' | 'schedule'>('1h')
  // XP-3: a schedule grant belongs to ONE schedule; the choices come from the saved schedules
  const [schedules, setSchedules] = useState<Array<{ id: string; title: string }>>([])
  const [scheduleId, setScheduleId] = useState('')
  const [days, setDays] = useState(30)
  useEffect(() => {
    if (expiry !== 'schedule') return
    let alive = true
    void ipc()
      .invoke<unknown>('schedules.list', {})
      .then(raw => {
        if (!alive) return
        const list = normalizeSchedules(raw).schedules.map(s => ({ id: String(s.id), title: String(s.title ?? s.id) }))
        setSchedules(list)
        setScheduleId(cur => (cur && list.some(s => s.id === cur) ? cur : (list[0]?.id ?? '')))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [expiry])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | undefined>()

  if (profiles.length < 2) {
    return (
      <div className="ap-aform" data-testid="standing-form">
        <h4>{tr("pn.accounts.AccountForms.standingAccess")}</h4>
        <p className="ap-muted">{tr("pn.accounts.AccountForms.addASecondAccountFirst")}</p>
      </div>
    )
  }
  const nameOf = (id: string) => profiles.find(p => p.profileId === id)?.name ?? ''
  const ops: GrantOp[] = opsFromChoices({ interact, login })
  // what the person agrees to, in their language: the same words on the button and in the line after it (Beta 15: both said the time in English everywhere)
  const howLong = expiry === 'schedule' ? unitWords(days, 'day') : unitWords(expiry === '1h' ? 1 : 24, 'hour')

  const submit = async () => {
    setBusy(true)
    setMsg(undefined)
    try {
      const r = await ipc().invoke<GrantAnswerResult | undefined>('grants.answer', {
        requestId: 'standing-grant',
        allow: true,
        edits: { standing: { homeProfileId: home, targetProfileId: target, sites: parseSites(sites), ops, flowTargetToHome: toHome, flowHomeToTarget: toTarget, expiry, ...(expiry === 'schedule' ? { scheduleId, days } : {}) } },
      })
      const problem = answerProblem(r)
      if (problem) setMsg({ tone: 'error', text: problem })
      else {
        setMsg({ tone: 'ok', text: tr(expiry === 'schedule' ? "pn.accounts.AccountForms.allowedForTask" : "pn.accounts.AccountForms.allowedForYouCanRevoke", { days: howLong }) })
        setSites('')
        onDone?.()
      }
    } catch (e) {
      setMsg({ tone: 'error', text: e instanceof Error && e.message ? e.message : tr("pn.accounts.AccountForms.thatCouldNotBeDone") })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ap-aform" data-testid="standing-form">
      <h4>{tr("pn.accounts.AccountForms.standingAccess")}</h4>
      <p className="ap-muted">{tr("pn.accounts.AccountForms.letATaskThatStarts")}</p>
      <div className="ap-aform__row">
        <label className="ap-field">
          <span>{tr("pn.accounts.AccountForms.tasksThatStartIn")}</span>
          <select className="ac-quote" value={home} onChange={e => setHome(e.target.value)}>
            {profiles.map(p => (
              <option key={p.profileId} value={p.profileId}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="ap-field">
          <span>{tr("pn.accounts.AccountForms.mayUse")}</span>
          <select className="ac-quote" value={target} onChange={e => setTarget(e.target.value)}>
            {profiles.map(p => (
              <option key={p.profileId} value={p.profileId}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="ap-field">
        <span>{tr("pn.accounts.AccountForms.onTheseSites")}</span>
        <input className="ac-quote" aria-label={tr("pn.accounts.AccountForms.sitesForStandingAccess")} placeholder={tr("pn.accounts.AccountForms.mailExampleComAccountsExample")} value={sites} onChange={e => setSites(e.target.value)} />
      </label>
      <label className="ap-check">
        <input type="checkbox" checked disabled aria-label={tr("pn.accounts.AccountForms.readPages")} />
        <span>{tr("pn.accounts.AccountForms.readPages")}</span>
      </label>
      <label className="ap-check">
        <input type="checkbox" checked={interact} onChange={e => setInteract(e.target.checked)} />
        <span>{tr("pn.accounts.AccountForms.clickAndTypeSendPay")}</span>
      </label>
      <label className="ap-check">
        <input type="checkbox" checked={login} onChange={e => setLogin(e.target.checked)} />
        <span>{tr("pn.accounts.AccountForms.signInWithSavedPassword")}</span>
      </label>
      <label className="ap-check">
        <input type="checkbox" checked={toHome} onChange={e => setToHome(e.target.checked)} />
        <span>
          {trRich("pn.accounts.AccountForms.allowCopyingDataTo2", { target: nameOf(target), home: nameOf(home) })}</span>
      </label>
      <label className="ap-check">
        <input type="checkbox" checked={toTarget} onChange={e => setToTarget(e.target.checked)} />
        <span>
          {trRich("pn.accounts.AccountForms.allowCopyingDataTo", { home: nameOf(home), target: nameOf(target) })}</span>
      </label>
      <div className="ap-aform__row">
        <label className="ap-field">
          <span>{tr("pn.accounts.AccountForms.for")}</span>
          <select className="ac-quote" value={expiry} onChange={e => setExpiry(e.target.value as '1h' | '24h' | 'schedule')}>
            {STANDING_EXPIRY.map(o => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {expiry === 'schedule' ? (
          <>
            <label className="ap-field">
              <span>{tr("pn.accounts.AccountForms.schedule")}</span>
              <select className="ac-quote" value={scheduleId} onChange={e => setScheduleId(e.target.value)} aria-label={tr("pn.accounts.AccountForms.schedule")}>
                {schedules.length === 0 ? <option value="">{tr("pn.accounts.AccountForms.noSavedSchedules")}</option> : null}
                {schedules.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="ap-field">
              <span>{tr("pn.accounts.AccountForms.days")}</span>
              <input className="ac-quote" type="number" min={1} max={30} value={days} onChange={e => setDays(Math.max(1, Math.min(30, Number(e.target.value) || 30)))} aria-label={tr("pn.accounts.AccountForms.days")} />
            </label>
          </>
        ) : null}
        <Key disabled={busy || !home || !target || home === target || parseSites(sites).length === 0 || (expiry === 'schedule' && !scheduleId)} onClick={() => void submit()} kind="main">
          {trRich("pn.accounts.AccountForms.allow", { days: howLong })}</Key>
      </div>
      {msg ? (
        <p className={msg.tone === 'error' ? 'ap-consent__error' : 'ap-muted'} role={msg.tone === 'error' ? 'alert' : 'status'}>
          {msg.text}
        </p>
      ) : null}
    </div>
  )
}
