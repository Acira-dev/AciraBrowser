// SPDX-License-Identifier: AGPL-3.0-only
// S2 (CH-3 / NG-6): Settings > Rules, above the rule lists.
//  - "Skip rule review when my saved rules already cover the task" (setting `skipRuleReviewWhenCovered`, default OFF). Locked Ask / Block
//    (payments, passwords, deletes, sensitive sites) still apply either way: only the permission card is skipped.
//  - The sites the person said "Don't show this for <site> again" for (setting `reviewedSites`), each removable.
//  - "Questions wait for 5 / 10 / 30 minutes" (setting `approvalExpiryMinutes`, default 10): an unanswered approval then closes, and the
//    task asks again. A permission card or account-access request waits 30 minutes; then the task stops and the chat offers "Ask again".
// Main validates every value (panel-only writes; only the offered values are stored).
import { X } from '@/ui/icons'
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { punyHost } from '../../ui/safeText'

import { tr } from '../../ui/tr'
/** The longer explanations, shown once in the Rules page's "How this works" (90 r1 review G1). */
export const REVIEW_HOW = [
  tr("pn.rules.ReviewSettings.skipThePlanCardOff"),
  'Questions wait for - An approval nobody answers closes after this time and Acira asks again if it still needs to. A rules card or an account request waits 30 minutes; then the task stops so it does not hold your browser, and the chat offers "Ask again".',
]

export const SKIP_REVIEW_KEY = 'skipRuleReviewWhenCovered'
export const REVIEWED_SITES_KEY = 'reviewedSites'
export const APPROVAL_LIFETIME_KEY = 'approvalExpiryMinutes'
export const APPROVAL_LIFETIME_CHOICES = [5, 10, 30] as const

const hostLabel = (origin: string): string => {
  try {
    return punyHost(new URL(origin).hostname)
  } catch {
    return origin
  }
}

export function ReviewSettings() {
  const [skip, setSkip] = useState(false)
  const [sites, setSites] = useState<string[]>([])
  const [minutes, setMinutes] = useState<number>(10)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    Promise.all([
      ipc().invoke<unknown>('settings.get', { key: SKIP_REVIEW_KEY }),
      ipc().invoke<unknown>('settings.get', { key: REVIEWED_SITES_KEY }),
      ipc().invoke<unknown>('settings.get', { key: APPROVAL_LIFETIME_KEY }),
    ]).then(
      ([s, r, m]) => {
        if (!live) return
        setSkip(s === true)
        setSites(Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [])
        if ((APPROVAL_LIFETIME_CHOICES as readonly unknown[]).includes(m)) setMinutes(m as number)
        setLoaded(true)
      },
      () => {
        if (live) setLoaded(true)
      },
    )
    return () => {
      live = false
    }
  }, [])

  const save = (key: string, value: unknown, undo: () => void) => {
    setError('')
    ipc()
      .invoke('settings.set', { key, value })
      .catch(() => {
        undo()
        setError(tr("pn.agentdata.AgentDataAccess.thatSettingCouldNotBe"))
      })
  }

  const changeSkip = (next: boolean) => {
    const before = skip
    setSkip(next)
    save(SKIP_REVIEW_KEY, next, () => setSkip(before))
  }
  const removeSite = (site: string) => {
    const before = sites
    const next = sites.filter((s) => s !== site)
    setSites(next)
    save(REVIEWED_SITES_KEY, next, () => setSites(before))
  }
  const changeMinutes = (next: number) => {
    const before = minutes
    setMinutes(next)
    save(APPROVAL_LIFETIME_KEY, next, () => setMinutes(before))
  }

  return (
    <section className="rl-review" data-testid="review-settings" aria-label={tr("pn.rules.ReviewSettings.whenAciraAsks")}>
      <label className="ap-check">
        <input type="checkbox" checked={skip} disabled={!loaded} onChange={(e) => changeSkip(e.currentTarget.checked)} data-testid="skip-review" />
        <span>{tr("pn.rules.ReviewSettings.skipThePlanCardWhen")}</span>
      </label>
      <p className="ap-muted rl-review__help">
        {tr("pn.rules.ReviewSettings.whenYourSavedWebsiteRules")}
      </p>
      {sites.length > 0 && (
        <div className="rl-review__sites" data-testid="reviewed-sites">
          <p className="ap-muted">{tr("pn.rules.ReviewSettings.youAskedNotToSee")}</p>
          <ul className="rl-review__list">
            {sites.map((s) => (
              <li key={s} className="rl-review__site">
                <span>{hostLabel(s)}</span>
                <button type="button" className="ap-link-btn" aria-label={tr("pn.rules.ReviewSettings.showTheRulesCardAgain", { s: hostLabel(s) })} onClick={() => removeSite(s)}>
                  <X size={12} /> {tr("pn.rules.ReviewSettings.showAgain")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="ap-field rl-review__wait">
        <span>{tr("pn.rules.ReviewSettings.questionsWaitFor")}</span>
        <select className="ap-input" value={minutes} disabled={!loaded} onChange={(e) => changeMinutes(Number(e.currentTarget.value))} data-testid="approval-lifetime">
          {APPROVAL_LIFETIME_CHOICES.map((m) => (
            <option key={m} value={m}>
              {m} minutes
            </option>
          ))}
        </select>
      </label>
      <p className="ap-muted rl-review__help">
        {tr("pn.rules.ReviewSettings.anUnansweredQuestionClosesAfter")}
      </p>
      {error && (
        <p role="alert" className="rl-error">
          {error}
        </p>
      )}
    </section>
  )
}
