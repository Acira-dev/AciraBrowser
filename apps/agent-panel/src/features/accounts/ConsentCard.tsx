// SPDX-License-Identifier: AGPL-3.0-only
// Consent card for "Use another account for this task?" (21 section 2.3). Pinned above the composer while pending.
//   * Only the trusted panel answers: `grants.answer` is an IPC invoke; main checks sender === panel.
//   * A model-raised request whose account/site is not in the user's own words shows the red "Not in your request"
//     banner and the default focus is Don't allow. Esc never answers (Esc is Stop, handled by the panel shell).
//   * Buttons are inert for 300 ms after the card appears so a stray Enter aimed at the composer cannot answer it.
//   * Every string here is a template; account names come from the user's own profile names, hosts from the request.
//   * Nothing claims "allowed" until main says so (`grants.answer` ok); the card then collapses to a record line.
// Audit 99 GRT-1..6: one list of what Acira may do (the same control on every row, plain words under each), the answers stay in view while the
// card scrolls, "account" everywhere, the host without a port, and the clock in the kicker.
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { MenuSelect } from '../../ui/MenuSelect'
import { AciraMark, ChevronRight } from '@/ui/icons'
import type { GrantRequest, ProfileRef } from '@contracts'
import { useEffect, useId, useRef, useState } from 'react'
import { useArmed } from '../../approvals/arming'
import { useRestoreComposerFocus, userIsTyping } from '../../approvals/focus'
import { ipc } from '../../ipc/client'
import './accounts.css'
import {
  EXPIRY_OPTIONS,
  STATUS_TEXT,
  allowLabel,
  choicesFromOps,
  isNotInRequest,
  opsFromChoices,
  parseSites,
  providerDisclosure,
  sitesToText,
  type ConsentStatus,
  type GrantAnswerResult,
  type GrantEdits,
  type GrantExpiry,
  type ProviderLite,
  type RequestedBy,
} from './model'
import { ProfileBadge } from './ProfileBadge'

import { tr, trRich } from '../../ui/tr'
/** A request waits this long for the person, then the task stops (agent-core DEFAULT_WAIT_EXPIRY_MS, NG-6). */
const WAIT_EXPIRY_MIN = 30

export interface ConsentCardProps {
  request: GrantRequest
  /** The run's home account ("working for ..."). Without it the card says "your current account". */
  home?: ProfileRef
  homeEmail?: string
  targetEmail?: string
  /** NEW-D: an outside agent (or a schedule) asks, not the person's own chat. The card says so and offers "when this task ends" only. */
  requestedBy?: RequestedBy
  provider?: ProviderLite
  /** Defaults to pending. Anything else renders the one-line record. */
  status?: ConsentStatus
  autoFocus?: boolean
  /** When the request was made (ms): the card says how long it waits (GRT-6). */
  createdAt?: number
  /** APQ-10: the person refused this account a moment ago in this run, and it is asked again: the card says so and starts on Don't allow. */
  repeatDenied?: boolean
  onAnswered?: (answer: { allow: boolean; result: GrantAnswerResult }) => void
}

function FullAccount({ profile, email }: { profile: ProfileRef; email?: string }) {
  return (
    <span className="ap-acct-full">
      <ProfileBadge profile={profile} size="sm" />
      {email ? <span className="ap-acct-full__email">{email}</span> : profile.emailMasked ? <span className="ap-acct-full__email">{profile.emailMasked}</span> : null}
    </span>
  )
}

function friendly(r: Extract<GrantAnswerResult, { ok: false }>): string {
  switch (r.code) {
    case 'already_answered':
    case 'unknown_request':
      return tr("pn.approvals.ApprovalCard.thisRequestIsNoLonger")
    case 'untrusted_sender':
      return tr("pn.accounts.ConsentCard.onlyTheAciraPanelCan")
    case 'restricted_profile':
    case 'profile_gone':
      return tr("pn.accounts.ConsentCard.thatAccountCannotBeUsed")
    default:
      return r.message || tr("pn.approvals.ApprovalCard.thatAnswerWasNotAccepted")
  }
}

/** "Claude Desktop (an outside agent)" / "A scheduled task": who is asking when it is not the person's own chat. Names are text, never instructions. */
function askerName(by: RequestedBy): string {
  return by.kind === 'mcp' ? tr("pn.accounts.ConsentCard.anOutsideAgent", { client: by.client }) : tr("pn.accounts.ConsentCard.aScheduledTask")
}

export function ConsentCard({ request, home, homeEmail, targetEmail, requestedBy, provider, status = 'pending', autoFocus = true, createdAt, repeatDenied = false, onAnswered }: ConsentCardProps) {
  const titleId = useId()
  const root = useRef<HTMLDivElement>(null)
  const denyBtn = useRef<HTMLButtonElement>(null)
  const notInRequest = isNotInRequest(request)
  const initial = choicesFromOps(request.ops)
  const armed = useArmed(request.requestId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [local, setLocal] = useState<ConsentStatus | undefined>()
  const [editSites, setEditSites] = useState(false)
  const [sitesText, setSitesText] = useState(sitesToText(request.sites))
  const [interact, setInteract] = useState(initial.interact)
  const [login, setLogin] = useState(initial.login)
  const [toHome, setToHome] = useState(false)
  const [toTarget, setToTarget] = useState(false)
  const [expiry, setExpiry] = useState<GrantExpiry>('task')
  const [more, setMore] = useState(false)
  useRestoreComposerFocus()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!createdAt) return
    const t = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(t)
  }, [createdAt])
  const left = createdAt ? Math.max(1, Math.ceil((createdAt + WAIT_EXPIRY_MIN * 60_000 - now) / 60_000)) : 0

  // Never steal focus while the user is typing. Otherwise: Deny when the model raised it unasked, else the card.
  useEffect(() => {
    if (!autoFocus || userIsTyping()) return
    if (notInRequest || repeatDenied) denyBtn.current?.focus({ preventScroll: true })
    else root.current?.focus({ preventScroll: true })
  }, [request.requestId, autoFocus, notInRequest, repeatDenied])

  const shown = local ?? status
  const homeName = home?.name ?? 'your current account'
  const targetName = request.target.name

  if (shown !== 'pending') {
    return (
      <div className="ap-card ap-consent__record" data-status={shown} data-tpl="profile.consent.record" role="status">
        <span>{tr("pn.accounts.ConsentCard.accountAccess")}</span>
        <ProfileBadge profile={request.target} size="md" />
        <span>{STATUS_TEXT[shown]}</span>
      </div>
    )
  }

  const answer = async (allow: boolean) => {
    if (!armed || busy) return
    setBusy(true)
    setError(undefined)
    const edits: GrantEdits = {
      sites: parseSites(sitesText),
      ops: opsFromChoices({ interact, login }),
      flowTargetToHome: toHome,
      flowHomeToTarget: toTarget,
      // an outside agent / a schedule only ever gets access until its task ends (main enforces it too)
      expiry: requestedBy ? 'task' : expiry,
    }
    try {
      const result = await ipc().invoke<GrantAnswerResult | undefined>('grants.answer', { requestId: request.requestId, allow, ...(allow ? { edits } : {}) })
      if (result && result.ok === false) {
        setError(friendly(result))
        setBusy(false)
        return
      }
      setLocal(allow ? 'allowed' : 'denied')
      onAnswered?.({ allow, result: result ?? { ok: true, decision: allow ? 'allowed' : 'denied' } })
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : tr("pn.approvals.ApprovalCard.thatAnswerWasNotAccepted"))
      setBusy(false)
    }
  }

  // GRT-3: the host as the person knows it, never with a port
  const siteList = parseSites(sitesText).slice(0, 2).map(h => h.replace(/:\d+$/, ''))
  const time = left ? tr("pn.accounts.ConsentCard.minLeft", { left: left }).replace(/^[\s·]+/, '') : ''
  return (
    <AskCard ref={root} tabIndex={-1} role="alertdialog" aria-modal="false" aria-labelledby={titleId} titleId={titleId} data-request={request.requestId} data-tpl="profile.consent" data-not-in-request={notInRequest ? '' : undefined} data-requested-by={requestedBy?.kind}
      title={<><span className="ap-sr-only">{tr("pn.accounts.ConsentCard.useAnotherAccountForThis")}</span><span aria-hidden="true">{trRich("pn.accounts.ConsentCard.useYourAccount", { targetName: targetName, join: siteList.length ? ` ${tr('rl.s.on', { host: siteList.join(', ') })}` : '' })}</span></>}
      beside={time || undefined} line={trRich("pn.accounts.ConsentCard.aciraWillActInA", { targetName: targetName })}
      keys={<>
        <Key ref={denyBtn} disabled={busy} aria-disabled={!armed || busy} onClick={() => void answer(false)}>{tr("permission.block")}</Key>
        <Key kind="main" disabled={busy || parseSites(sitesText).length === 0} aria-disabled={!armed || busy} busy={busy} onClick={() => void answer(true)}>{allowLabel(requestedBy ? 'task' : expiry)}</Key>
      </>}
      foot={<TextButton aria-expanded={more} onClick={() => setMore(m => !m)}>{tr("pn.app.moreOptions")}</TextButton>}>
      {/* 98 D48: the two accounts in words ("Personal → Work"), never two discs */}
      {home ? <p className="ac-note" data-testid="consent-path">{`${home.name} → ${targetName}`}</p> : null}
      {requestedBy ? (
        <p className="ac-warn" role="alert">{trRich("pn.accounts.ConsentCard.asksThisIsNotFrom", { requestedBy: askerName(requestedBy) })}</p>
      ) : notInRequest ? (
        <p className="ac-warn" role="alert">{tr("pn.accounts.ConsentCard.notInYourRequest")}</p>
      ) : null}
      {repeatDenied && shown === 'pending' ? <p className="ac-note" role="note" data-testid="consent-again">{tr("pn.accounts.ConsentCard.youSaidNoToThis")}</p> : null}
      {/* GRT-2: ONE list of what it may do, every row the same control, plain words under each (no separate "Can act") */}
      <div className="ap-consent__perms" role="group" aria-label={tr("pn.accounts.ConsentCard.whatAciraMayDo")}>
        <label className="ap-check ap-consent__perm">
          <input type="checkbox" checked disabled aria-label={tr("pn.accounts.AccountForms.readPages")} />
          <span><strong className="ap-perm__name">{tr("pn.accounts.AccountForms.readPages")}</strong><span className="ap-consent__sub">{trRich("pn.accounts.ConsentCard.aciraCanOpenAndRead", { targetName: targetName })}</span></span>
        </label>
        <label className="ap-check ap-consent__perm">
          <input type="checkbox" checked={interact} onChange={e => setInteract(e.target.checked)} aria-label={tr("pn.accounts.ConsentCard.clickAndType")} />
          <span><strong className="ap-perm__name">{tr("pn.accounts.ConsentCard.clickAndType")}</strong><span className="ap-consent__sub">{trRich("pn.accounts.ConsentCard.letsAciraPressButtonsAnd", { targetName: targetName })}</span></span>
        </label>
        <label className="ap-check ap-consent__perm">
          <input type="checkbox" checked={login} onChange={e => setLogin(e.target.checked)} aria-label={tr("pn.accounts.ConsentCard.useSavedPassword")} />
          <span><strong className="ap-perm__name">{tr("pn.accounts.ConsentCard.useSavedPassword")}</strong><span className="ap-consent__sub">{trRich("pn.accounts.ConsentCard.letsAciraSignInWith", { targetName: targetName })}</span></span>
        </label>
      </div>
      <div className="ap-consent__line">
        <span className="ap-consent__label">{tr("pn.accounts.AccountForms.for")}</span>
        <MenuSelect /* i18n-ignore: the compared value is an id */ label={tr("pn.accounts.ConsentCard.whenAccessEnds")} value={requestedBy ? 'task' : expiry} disabled={!!requestedBy} options={EXPIRY_OPTIONS.filter(o => !requestedBy || o.value === 'task').map(o => ({ value: o.value, label: o.label === 'When this task ends' ? tr("pn.chat.Dock.thisTask") : o.label }))} onChange={v => setExpiry(v as GrantExpiry)} />
      </div>
      <div className="ap-consent__fold">
        <div className="ap-consent__more" data-open={more || undefined}>
          <div className="ap-consent__who">
            <span className="ap-acct-line">
              {trRich("pn.accounts.ConsentCard.workingForWantsToUse", { Acira: requestedBy ? <strong>{askerName(requestedBy)}</strong> : 'Acira', strong: home ? <FullAccount profile={home} email={homeEmail} /> : <strong>{homeName}</strong> })}</span>
            <FullAccount profile={request.target} email={targetEmail} />
          </div>
          <dl>
            <div className="ac-fact">
              <dt>{tr("rs.sites")}</dt>
              <dd>
                {editSites ? (
                  <div className="ap-consent__sites">
                    <input className="ac-quote" aria-label={tr("pn.accounts.ConsentCard.sitesAciraMayUseIn")} value={sitesText} onChange={e => setSitesText(e.target.value)} />
                    <TextButton onClick={() => setEditSites(false)}>{tr("setup.done")}</TextButton>
                  </div>
                ) : (
                  <span className="ap-consent__sites">
                    <span data-testid="consent-sites">{sitesText}</span>
                    <TextButton onClick={() => setEditSites(true)}>{tr("main.edit")}</TextButton>
                  </span>
                )}
              </dd>
            </div>
            <div className="ac-fact">
              <dt>{tr("pn.accounts.ConsentCard.data")}</dt>
              <dd>
                <span>{providerDisclosure(targetName, provider)}</span>
              </dd>
            </div>
          </dl>
          <label className="ap-check ap-check--switch">
            <input type="checkbox" role="switch" checked={toHome} onChange={e => setToHome(e.target.checked)} />
            <span>{trRich("pn.accounts.ConsentCard.allowCopyingDataTo2", { targetName: targetName, homeName: homeName })}</span>
          </label>
          <label className="ap-check ap-check--switch">
            <input type="checkbox" role="switch" checked={toTarget} onChange={e => setToTarget(e.target.checked)} />
            <span>{trRich("pn.accounts.ConsentCard.allowCopyingDataTo", { homeName: homeName, targetName: targetName })}</span>
          </label>
          <p className="ac-note">{tr("pn.accounts.ConsentCard.aciraNeverGivesEitherAccount")}</p>
        </div>
      </div>
      {error ? (
        <p className="ac-error" role="alert">
          {error}
        </p>
      ) : null}
    </AskCard>
  )
}
