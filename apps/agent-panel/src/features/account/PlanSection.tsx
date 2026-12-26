// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Plan & usage: sign in, the plan card (plan, state, the one sentence about it, billing, check again, invoices, sign out), the credits line, the plans card,
// your data (export, delete account), offline / BYO banner. Every word about the plan comes from billing.ts.
// Free is a full product and says so. Terms / Privacy / Refund / Support links sit at the bottom.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { openSettings, useApp } from '../../state/app'
import { CreditsMeter } from './CreditsMeter'
import { TasksMeter } from './TasksSection'
import { SeePlans } from './PlanSummary'
import { SignInForm } from './SignInForm'
import { ConsentBox, LegalFooter } from './legal'
import { hasInvoices, planCardView, planNameOf, startRefusedText } from './billing'
import { accountMode, needsConsent, shownEmail } from './model'
import { useAccount, type Busy, type UseAccount } from './useAccount'
import { watchCard, type PayResult } from './payResult'
import { markKey } from './checkout'
import { tr, trRich } from '../../ui/tr'
import './account.css'

export function OfflineBanner() {
  return (
    <p className="ap-banner ap-acc-banner" data-kind="offline" role="status">
      {tr("pn.account.PlanSection.aciraIsFreeWhileIn")}
    </p>
  )
}

/** The server asked for (a new version of) the terms and this person has not accepted them: the one-click recovery. */
function TermsBanner({ account }: { account: UseAccount }) {
  const legal = account.info.legal
  const [agree, setAgree] = useState(false)
  const l = account.snapshot.legal
  if (!l || l.upToDate || !needsConsent(legal) || !account.snapshot.entitlements.includedAi) return null // without an AI of ours nothing here needs them before paying, and paying asks for them in place (TasksSection.tsx)
  return (
    <section className="ap-card" aria-label={tr("pn.account.PlanSection.acceptTheTerms")} data-testid="terms-banner">
      <h3>{tr("pn.account.PlanSection.acceptTheTermsToUse")}</h3>
      <p className="ap-muted">{tr("pn.account.PlanSection.includedAiAndPayingNeed")}</p>
      <ConsentBox legal={legal} checked={agree} onChange={setAgree} />
      <div className="ap-row"><Key className="ap-acc-key" disabled={!agree || account.busy !== null} busy={!!(account.busy === 'terms')} onClick={() => void account.acceptTerms()}>{tr("pn.account.PlanSection.accept")}</Key></div>
      {account.errorFor === 'terms' && account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
    </section>
  )
}

type Ask = 'state' | 'invoices' | 'tab'

/** The plan card: who, what plan, and the one thing to say about it, each with its key at the right (PAY2, spec 3.1). */
function PlanCard({ account, result, onCheck }: { account: UseAccount; result?: string; onCheck: () => void }) {
  const s = account.snapshot
  const view = planCardView(s)
  const wait = account.waitView ?? null
  const mail = shownEmail(s.account)
  const canManage = s.billing?.canManageBilling === true
  const why = useId()
  const [asked, setAsked] = useState<Ask>('state') // where the billing page was asked for: its refusal shows there
  // PAY9: no answer at all is said once, on the sentence row, with Try again
  const gone = account.errorCode?.toLowerCase() === 'network'
  const portalFailed = account.errorFor === 'portal' && account.error && !gone ? <p className="ap-acc-error" role="alert">{tr('pn.pay.check.failed')}</p> : null
  const billing = (from: Ask, flow?: 'update_card' | 'keep') => { setAsked(from); void account.manageBilling(flow) }
  // PAY9: a key is off only while the server cannot be reached, and the sentence row says that; one key that waits never switches the others off
  const away = !s.reachable // a key that needs our server is switched off while it cannot be reached; Try again and Sign out stay
  const key = (label: string, busy: Busy, press: () => void, main?: boolean) => (
    <Key className="ap-acc-key" kind={main ? 'main' : 'quiet'} disabled={away && (busy === 'restore' || busy === 'portal')} aria-describedby={away && (busy === 'restore' || busy === 'portal') ? why : undefined} busy={account.busy === busy && busy !== null} onClick={() => { if (busy === null || account.busy !== busy) press() }}>{label}</Key>
  )

  let sentence = view.sentence
  let help: string | undefined // PAY10: one quiet line under the sentence
  let keys: ReactNode = null
  let live = false
  // PAY9: a plan that ends or changes is this row's own sentence: the result of that visit would say it a second time. PAY12: nor beside "cannot be reached"; it is there again with the server
  const said = s.reachable && !wait && view.state !== 'cancel' && view.state !== 'pending' ? result : undefined
  if (!s.reachable) {
    sentence = s.fromCache ? tr('pn.pay.unreachableCached') : tr('pn.pay.unreachable')
    keys = key(tr('error.tryAgain'), 'again', () => void (account.tryAgain ? account.tryAgain() : account.refresh(true)))
    // PAY10: a press is answered at once, and again when nothing has changed
    help = account.busy === 'again' ? tr('pn.account.SignInForm.checking') : account.stillGone ? tr('pn.pay.stillUnreachable') : undefined
    live = true
  } else if (wait) {
    live = true
    sentence = wait === 'waiting' ? tr('pn.pay.waiting') : wait === 'confirming' ? tr('pn.pay.confirming') : wait === 'closed' ? tr('pn.pay.closed') : tr('pn.pay.timedOut')
    if (wait === 'waiting') keys = <>{key(tr('pn.pay.openTab'), 'upgrade', () => { setAsked('tab'); void account.openCheckout?.() })}{key(tr('pn.pay.cancel'), null, () => account.cancelCheckout?.())}</>
  } else if (view.key && canManage) {
    sentence ??= tr('pn.account.useAccount.yourPlanIsUpTo')
    help = view.help ?? (view.key === 'keep' ? tr('pn.pay.renewInBilling') : undefined)
    keys = view.key === 'card' ? key(tr('pn.pay.updateCard'), 'portal', () => billing('state', 'update_card'), view.tone === 'bad')
      : view.key === 'keep' ? key(tr('pn.account.PlanSection.manageBilling'), 'portal', () => billing('state', 'keep')) // PAY7: the billing page's first step: the key says just that
      : key(tr('pn.account.PlanSection.manageBilling'), 'portal', () => billing('state'))
  }
  return (
    <section className="ap-acc-card" aria-label={tr("pn.account.PlanSection.yourPlan")} data-testid="plan-card" data-state={view.state}>
      <div className="ap-acc-row" data-testid="plan-head">
        <div className="ap-acc-row__words">
          {view.name && <strong className="ap-acc-row__title" data-testid="plan-name">{view.name}</strong>}
          {mail && <span className="ap-acc-row__help ap-acc-row__cut" data-testid="plan-email" title={mail}>{mail}</span>}
        </div>
        {view.word && <span className="ap-acc-state" data-tone={view.tone} data-testid="plan-word">{view.word}</span>}
      </div>
      {(sentence || said) && (
        <div className="ap-acc-row" data-testid="plan-sentence">
          <div className="ap-acc-row__words">{sentence && <span id={why} className="ap-acc-row__text" role={live ? 'status' : undefined}>{sentence}</span>}{said && <span className={sentence ? 'ap-acc-row__help' : 'ap-acc-row__text'} role="status" data-testid="plan-result">{said}</span>}{help && <span className="ap-acc-row__help" role={live ? 'status' : undefined} data-testid="plan-help">{help}</span>}{asked === 'state' && portalFailed}{asked === 'tab' && account.errorFor === 'upgrade' && account.error && <p className="ap-acc-error" role="alert">{startRefusedText(account.errorCode)}</p>}</div>
          {keys && <div className="ap-acc-row__keys">{keys}</div>}
        </div>
      )}
      <div className="ap-acc-row" data-testid="plan-check">
        <div className="ap-acc-row__words">
          <span className="ap-acc-row__text">{tr('pn.pay.check.paid')}</span>
          {account.notice && <span className="ap-acc-row__help" role="status" data-testid="account-notice">{account.notice}</span>}
          {account.errorFor === 'restore' && account.error && !gone && <p className="ap-acc-error" role="alert">{tr('pn.pay.check.failed')}</p>}
        </div>
        <div className="ap-acc-row__keys">{key(tr('pn.pay.check.key'), 'restore', onCheck)}</div>
      </div>
      {hasInvoices(s) && (
        <div className="ap-acc-row" data-testid="plan-invoices">
          <div className="ap-acc-row__words"><span className="ap-acc-row__text">{tr('pn.pay.invoices')}</span>{asked === 'invoices' && portalFailed}</div>
          <div className="ap-acc-row__keys">{key(tr('pn.pay.open'), 'portal', () => billing('invoices'))}</div>
        </div>
      )}
      <div className="ap-acc-row">
        <div className="ap-acc-row__words">
          <span className="ap-acc-row__help" data-testid="agent-only-note">{tr("pn.account.agentOnly")}</span>
          {account.errorFor === 'signout' && account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
        </div>
        <div className="ap-acc-row__keys">{key(tr("pn.account.PlanSection.signOut"), 'signout', () => void account.signOut())}</div>
      </div>
    </section>
  )
}

/** Before the first answer: the card's rows at their real height, without words, so nothing jumps when the answer lands. */
function PlanCardLoading() {
  return (
    <section className="ap-acc-card" aria-label={tr("pn.account.PlanSection.yourPlan")} aria-busy="true" data-testid="plan-loading">
      <div className="ap-acc-row" /><div className="ap-acc-row" /><div className="ap-acc-row" />
    </section>
  )
}

/** The first read of the account failed: nothing is known, so nothing is claimed. */
function PlanCardFailed({ account }: { account: UseAccount }) {
  return (
    <section className="ap-acc-card" aria-label={tr("pn.account.PlanSection.yourPlan")} data-testid="plan-failed">
      <div className="ap-acc-row">
        <div className="ap-acc-row__words"><span className="ap-acc-row__text" role="alert">{tr('pn.gate.cannotRead')}</span>{account.busy === 'again' && <span className="ap-acc-row__help" role="status">{tr('pn.account.SignInForm.checking')}</span>}</div>
        <div className="ap-acc-row__keys"><Key className="ap-acc-key" busy={!!(account.busy === 'again')} onClick={() => { if (account.busy !== 'again') void (account.tryAgain ? account.tryAgain() : account.refresh(true)) }}>{tr('error.tryAgain')}</Key></div>
      </div>
    </section>
  )
}

/** Export and delete: the self-serve data rights. Deleting asks for the word DELETE and says exactly what happens. */
function YourData({ account }: { account: UseAccount }) {
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const id = useId()
  const paid = account.snapshot.account.plan !== 'free'
  return (
    <section className="ap-card ap-acc-danger" aria-label={tr("pn.account.PlanSection.yourData")} data-testid="your-data">
      <h3>{tr("pn.account.PlanSection.yourData")}</h3>
      <p className="ap-muted">{tr("pn.account.PlanSection.yourChatsHistoryRecordingsAnd")}</p>
      <div className="ap-row">
        <Key className="ap-acc-key" busy={!!(account.busy === 'export')} onClick={() => { if (account.busy !== 'export') void account.exportData() }}>{tr("pn.account.PlanSection.exportMyData")}</Key>
        {!confirming && <Key className="ap-acc-key" onClick={() => setConfirming(true)}>{tr("pn.account.PlanSection.deleteAccount")}</Key>}
      </div>
      {account.exported && <p className="ap-acc-note" role="status">{account.exported}</p>}
      {(account.errorFor === 'export' || account.errorFor === 'delete') && account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
      {confirming && (
        <div className="ap-acc-confirm" role="alertdialog" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`}>
          <p id={`${id}-t`}><strong>{tr("pn.account.PlanSection.deleteYourAciraAccount")}</strong></p>
          <p id={`${id}-d`}>
            {trRich("pn.account.PlanSection.yourAciraCloudDataAnd", { refunded: paid ? tr("pn.account.PlanSection.yourSubscriptionIsCancelledRight") : '' })}</p>
          <label className="ap-field" htmlFor={id}>
            <span>{tr("pn.account.PlanSection.typeDeleteToConfirm")}</span>
            <input id={id} value={typed} autoComplete="off" onChange={e => setTyped(e.target.value)} />
          </label>
          <div className="ap-row ap-acc-confirm__keys">
            <Key className="ap-acc-key" disabled={account.busy === 'delete'} onClick={() => { setConfirming(false); setTyped('') }}>{tr("pn.account.PlanSection.keepMyAccount")}</Key>
            <Key className="ap-acc-key" kind="delete" disabled={typed.trim() !== 'DELETE'} busy={!!(account.busy === 'delete')} onClick={() => { if (account.busy !== 'delete') void account.deleteAccount().then(ok => { if (ok) { setConfirming(false); setTyped('') } }) }}>
              {tr("pn.account.PlanSection.deleteMyAccount")}
            </Key>
          </div>
        </div>
      )}
    </section>
  )
}

export function PlanBody({ account }: { account: UseAccount }) {
  const s = account.snapshot
  const mode = accountMode(s)
  const known = account.loaded && account.failed !== true
  const member = known && (mode === 'free' || mode === 'paid')
  const inSettings = useApp(a => a.surface === 'settings')
  // PAY7: the result of a payment is said on this page when it is the one showing
  const [result, setResult] = useState<PayResult | null>(null)
  useEffect(() => watchCard(setResult), [])
  const who = s.account.userId
  // PAY15: "Check again" that was answered says how things are now: the line about the payment page closed before it goes
  const check = async () => { const was = result; if (await account.restorePurchase() && was?.closed) setResult(r => (r === was ? null : r)) }
  return (
    <div className="ap-acc" id="settings-plan">
      {/* ACCT2: inside the browser's Settings window this card must not read as the browser's own account */}
      {inSettings && <h2 className="ap-acc-kicker" data-testid="agent-account-heading">{tr("pn.account.agentAccount")}</h2>}
      {known && mode === 'offline' && <OfflineBanner />}
      {!account.loaded && <PlanCardLoading />}
      {account.loaded && account.failed === true && <PlanCardFailed account={account} />}
      {known && mode === 'signed-out' && (
        <section className="ap-card" aria-label={tr("websiteauthdialog.signIn")}>
          {account.errorCode === 'NO_ACCOUNT' && <p className="ap-muted">{tr("pn.account.PlanSection.createYourAccountInTheBrowser")}</p>}
          <SignInForm account={account} />
        </section>
      )}
      {/* PAY7: keyed by the account: nothing typed, ticked or said on these rows follows to another one */}
      {member && <TermsBanner key={`terms-${who}`} account={account} />}
      {member && <PlanCard key={`plan-${who}`} account={account} result={result && result.userId === who && (!result.mark || result.mark === markKey(s)) ? result.text : undefined} onCheck={() => void check()} />}
      {member && <TasksMeter snapshot={s} />}
      {member && <SeePlans key={`plans-${who}`} account={account} />}
      {member && s.entitlements.includedAi && <CreditsMeter snapshot={s} onAddOwnKey={() => openSettings('model')} />}
      {member && <YourData key={`data-${who}`} account={account} />}
      <LegalFooter legal={account.info.legal} />
    </div>
  )
}

export function PlanSection() {
  const account = useAccount()
  return <PlanBody account={account} />
}
