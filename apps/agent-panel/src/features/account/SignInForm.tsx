// SPDX-License-Identifier: AGPL-3.0-only
// INS5 (founder ruling 13 Dec 2026): a NORMAL account. E-mail + password; the first time one confirmation code from the e-mail; then e-mail + password; "Forgot password" by a mailed code.
// The password goes to the shell once (it derives the browser's own sign-in key and drops it) and this form clears its copy at the same moment: it is never kept in state after a submit.
// A provider button (Google, GitHub...) appears when the build enables one.
// When the build links to the Terms and Privacy Policy, the person must tick "I agree" before anything is sent; the server records the version and the time.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { signedOutNumbers } from './signedOutAllowance'
import { useEffect, useId, useRef, useState } from 'react'
import { useStore } from '../../state/store'
import { goneLineStore } from './payResult'
import type { UseAccount } from './useAccount'
import type { SignInRequest } from './api'
import { ConsentBox } from './legal'
import { INSIDER_TASKS, PLAN_CREDIT_FACTOR, PLAN_TABLE, formatCount, needsConsent } from './model'
import { ArrowLeft, Check } from '@/ui/icons'
import { PROVIDER_NAME, PROVIDER_ORDER, ProviderMark, type Provider } from './providerMarks'
import { tr } from '../../ui/tr'
import { OtpField } from '../../ui/motion/c-OtpField'
import './account.css'

const LAST_KEY = 'acira.panel.lastProvider'
const LAST_FRESH_MS = 15 * 60_000
/** The provider used last, only while it is recent (a convenience on this computer, nothing sent anywhere). */
function readLast(): Provider | null {
  try { const v = JSON.parse(window.localStorage.getItem(LAST_KEY) ?? 'null') as { p?: string; at?: number } | null; return v && (v.p === 'google' || v.p === 'microsoft' || v.p === 'github') && typeof v.at === 'number' && Date.now() - v.at < LAST_FRESH_MS ? v.p : null } catch { return null }
}
function writeLast(p: Provider): void { try { window.localStorage.setItem(LAST_KEY, JSON.stringify({ p, at: Date.now() })) } catch { /* private window */ } }
const CONSENT_KEY = 'acira.panel.termsTicked'

/** A convenience only (the box stays ticked on this computer): the server's record is what counts. */
function readTicked(): boolean {
  try { return window.localStorage.getItem(CONSENT_KEY) === '1' } catch { return false }
}
function writeTicked(v: boolean): void {
  try { if (v) window.localStorage.setItem(CONSENT_KEY, '1'); else window.localStorage.removeItem(CONSENT_KEY) } catch { /* private window: ticked again next time */ }
}

const RULE_MIN = 10 // the browser's own rule (desktop/account/account-crypto.cjs passwordProblem): length only, never forced symbols or digits
const RESEND_WAIT_S = 30
const ARRIVE_LOOKS = 9 // PAY15: looks, one a second, for an account that is still on its way: a little longer than the core's own limit for one read of it

type Mode = 'signin' | 'create' | 'forgot'
type Step = { kind: 'signup' | 'recovery'; email: string }

function PasswordField({ id, label, value, onChange, autoComplete, disabled, rule, onBlur, mismatch }: { id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: 'current-password' | 'new-password'; disabled: boolean; rule?: boolean; /** the confirm field: leaving it asks for the comparison */ onBlur?: () => void; /** the confirm field: one quiet sentence under it (never sent anywhere) */ mismatch?: boolean }) {
  const [shown, setShown] = useState(false)
  const good = [...value.normalize('NFKC')].length >= RULE_MIN
  return (
    <div className="ap-field">
      <label htmlFor={id}><span>{label}</span></label>
      <div className="ap-row">
        <input id={id} type={shown ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={e => onChange(e.target.value)} onBlur={onBlur} disabled={disabled} aria-invalid={mismatch || undefined} aria-describedby={mismatch ? `${id}-mismatch` : undefined} />
        <TextButton className="ap-acc-link" aria-pressed={shown} onClick={() => setShown(s => !s)}>{shown ? tr("pn.account.SignInForm.hide") : tr("pn.account.SignInForm.show")}</TextButton>
      </div>
      {mismatch && <p className="ap-muted" id={`${id}-mismatch`} role="status" data-testid="password-mismatch">{tr("pn.account.SignInForm.passwordsDontMatch")}</p>}
      {rule && <p className="ap-muted" data-testid="password-rule" data-good={good || undefined}>{good ? tr("pn.account.SignInForm.good") : tr("pn.account.SignInForm.atLeast10Characters")}</p>}
    </div>
  )
}

export function SignInForm({ account }: { account: UseAccount }) {
  const gone = useStore(goneLineStore, g => g) // PAY10: "Signed out. Your Pro plan stays active."
  const [mode, setMode] = useState<Mode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [sending, setSending] = useState(false) // DSNB3 11: true from the press until the answer: the field is cleared at the press, and "Enter your password." must not flash in the frames before the busy state arrives
  const [step, setStep] = useState<Step | null>(null)
  const [waitingProvider, setWaitingProvider] = useState<Provider | null>(null)
  const [ended, setEnded] = useState<'cancelled' | 'failed' | null>(null)
  const sawPending = useRef(0)
  const lastTried = useRef<Provider | null>(null)
  const polls = useRef(0)
  const [code, setCode] = useState('')
  // MOTION-C: raised once for each wrong answer to a code (the cells shake once; the error text still says it)
  const [shake, setShake] = useState(0)
  // ACCT-ID6 row 38: "Enter your e-mail." waits until the person has been in the form (left the e-mail field or typed a password); never on a fresh form
  const [touched, setTouched] = useState(false)
  const tried = useRef(false)
  const [newPassword, setNewPassword] = useState('')
  // the confirm fields (Create account, and the new password after a forgotten one): compared HERE and dropped; the value never goes to the shell, the core or the server
  const [confirm, setConfirm] = useState('')
  const [confirmNew, setConfirmNew] = useState('')
  const [confirmSeen, setConfirmSeen] = useState(false)
  const [confirmNewSeen, setConfirmNewSeen] = useState(false)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000))
  const setWait = (s: number) => { const t = Date.now(); setNow(t); setResendAt(t + s * 1000) }
  const [agreed, setAgreed] = useState(readTicked)
  const id = useId()
  const pwId = useId()
  const codeId = useId()
  const consentWhyId = useId() // the existing "Tick the box to continue." line says why when only the consent is missing
  const whyId = useId() // ACCT-ID3 item 7: the one sentence that says why the primary button is off
  const legal = account.info.legal
  const shown = signedOutNumbers(account.info.plans) // LINK1: the server's public plan numbers when read, else the built-in ones
  const consentNeeded = needsConsent(legal)
  const canStart = !consentNeeded || agreed
  const providers = (account.snapshot.authProviders ?? []) as Provider[]
  const busy = account.busy === 'signin'
  const consent = consentNeeded && agreed ? { consent: true as const } : {}

  useEffect(() => { writeTicked(agreed) }, [agreed])
  // each ANSWER to a code that comes back as an error shakes once, also when the error text is the same as the last one (the end of the check is the trigger, not a new sentence)
  useEffect(() => { if (!tried.current || account.busy === 'signin') return; tried.current = false; if (account.error) setShake(n => n + 1) }, [account.busy, account.error])
  // Signed in: back to the plain form for the next time, and nothing typed stays (PAY15: nor how an earlier attempt ended).
  useEffect(() => { if (account.snapshot.account.signedIn) { setEnded(null); setStep(null); setCode(''); setPassword(''); setNewPassword(''); setConfirm(''); setConfirmNew('') } }, [account.snapshot.account.signedIn])
  // The service's own wait before another code (30 s).
  useEffect(() => {
    if (resendAt <= Date.now()) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [resendAt])
  // The service said the account waits for its code (it already mailed a new one): the code step opens.
  useEffect(() => { if (account.errorCode === 'UNCONFIRMED' && !step && email.trim()) { setStep({ kind: 'signup', email: email.trim() }); setWait(RESEND_WAIT_S) } }, [account.errorCode, step, email])

  const startProvider = async (p: Provider, via?: 'system') => {
    setEnded(null)
    lastTried.current = p
    sawPending.current = 0
    polls.current = 0
    arriving.current = 0
    if (await account.signIn({ kind: 'oauth', provider: p, ...(via ? { via } : {}), ...consent })) { setWaitingProvider(p); writeLast(p) }
  }
  // While the provider's page is open: read the sign-in facts every second; when the attempt is over without an account (the tab was closed, Cancel, the time limit, the provider said no) say so, never red for a cancel.
  // PAY15: "cancelled" is said only when that is how it ended. Over with no end reported = it worked and the account is on its way: it is read, and the waiting state stays until it is here.
  const { refreshInfo, refresh } = account
  const arriving = useRef(0)
  const infoNow = useRef(account.info)
  infoNow.current = account.info
  const signedInNow = account.snapshot.account.signedIn
  useEffect(() => {
    if (!waitingProvider) return
    if (signedInNow) { setWaitingProvider(null); return }
    let over = false // a look that was under way when the account arrived, or when the person pressed Cancel, says nothing any more
    const t = setInterval(() => {
      void refreshInfo().then(() => {
        if (over) return
        polls.current += 1
        const facts = infoNow.current
        if (facts.signInPending) { sawPending.current += 1; return }
        if (sawPending.current === 0 && polls.current < 3) return
        if (!facts.signInEnd && ++arriving.current < ARRIVE_LOOKS) { void refresh(false); return }
        setWaitingProvider(null)
        setEnded(facts.signInEnd === 'cancelled' ? 'cancelled' : 'failed')
      })
    }, 1000)
    return () => { over = true; clearInterval(t) }
  }, [waitingProvider, signedInNow, refreshInfo, refresh])
  const cancelProvider = () => { void account.cancelSignIn(); setWaitingProvider(null); setEnded('cancelled') }
  // REVIEW 18s (25 Dec 2026): Settings draws this form in the panel's view only while its tab is in front (App.tsx: another surface otherwise), so the provider's tab in front unmounts it and the
  // person comes back to a form built anew: the waiting state was lost (the plain form, no Cancel, and no "did not finish" later). A form that has started or cancelled nothing itself and finds a
  // sign-in still on its way (the core's own facts) waits for it again, under the provider tried last on this computer; the looks above then end it as they would have.
  const resumed = useRef(false)
  const pendingNow = account.info.signInPending
  useEffect(() => {
    if (resumed.current || waitingProvider || lastTried.current || ended || !pendingNow || signedInNow) return
    const p = readLast()
    if (!p) return
    resumed.current = true
    lastTried.current = p
    sawPending.current = 1
    polls.current = 0
    arriving.current = 0
    setWaitingProvider(p)
  }, [pendingNow, signedInNow, waitingProvider, ended])

  const submit = async () => {
    const mail = email.trim()
    if (!mail) return
    if (mode === 'create' && confirm !== password) { setConfirmSeen(true); return } // a mismatch sends nothing anywhere
    setSending(true)
    try { await send(mail) } finally { setSending(false) }
  }
  const send = async (mail: string) => {
    if (mode === 'signin') {
      const pw = password
      setPassword('')
      await account.signIn({ kind: 'password', email: mail, password: pw, ...consent })
    } else if (mode === 'create') {
      const pw = password
      setPassword('')
      setConfirm('')
      setConfirmSeen(false)
      if (await account.signIn({ kind: 'create', email: mail, password: pw, ...consent })) { setStep({ kind: 'signup', email: mail }); setWait(RESEND_WAIT_S) }
    } else if (await account.signIn({ kind: 'forgot', email: mail })) { setStep({ kind: 'recovery', email: mail }); setWait(RESEND_WAIT_S) }
  }
  const finishCode = async (digits: string) => {
    if (!step) return
    if (step.kind === 'recovery') {
      if (confirmNew !== newPassword) { setConfirmNewSeen(true); return }
      const pw = newPassword
      setNewPassword('')
      setConfirmNew('')
      setConfirmNewSeen(false)
      tried.current = true
      await account.verifyCode(step.email, digits, consentNeeded && agreed, { type: 'recovery', password: pw })
    } else { tried.current = true; await account.verifyCode(step.email, digits, consentNeeded && agreed, { type: 'signup' }) }
    setCode('')
  }
  const resend = async () => {
    if (!step || wait > 0) return
    const ok = await account.signIn({ kind: step.kind === 'recovery' ? 'forgot' : 'resend', email: step.email })
    if (ok) setWait(RESEND_WAIT_S)
  }
  // ACCT-ID3: an error belongs to what was just tried: a switch of mode or an edit of a field clears it (the typed e-mail stays)
  const clearError = () => { if (account.error) account.dismissError() }
  const back = () => { if (account.error) account.dismissError(); void account.cancelSignIn(); setStep(null); setCode(''); setNewPassword(''); setConfirmNew(''); setConfirmNewSeen(false) }

  if (waitingProvider) {
    const name = PROVIDER_NAME[waitingProvider]
    const inTab = account.info.signInTab
    return (
      <div className="ap-acc-code ac-form" role="group" aria-label={name}>
        <p role="status">{inTab ? tr("pn.account.SignInForm.finishSigningInInThe") : tr("pn.account.SignInForm.finishSigningInInYour")}</p>
        {account.info.signInHint === 'press_continue' && (
          <>
            <p role="status">{tr("pn.account.SignInForm.pressContinueToFinish", { p: name })}</p>
            <Key kind="main" type="button" onClick={() => void startProvider(waitingProvider)}>{tr("pn.account.SignInForm.continueWith", { p: name })}</Key>
          </>
        )}
        {inTab && <TextButton className="ap-acc-link" onClick={() => void account.focusSignInTab()}>{tr("pn.account.SignInForm.backToThatTab")}</TextButton>}
        <div className="ap-row">
          <Key type="button" onClick={cancelProvider}>{tr("pn.account.SignInForm.cancel")}</Key>
        </div>
        {inTab && <TextButton className="ap-acc-link" onClick={() => void startProvider(waitingProvider, 'system')}>{tr("pn.account.SignInForm.useMyOtherBrowserInstead")}</TextButton>}
        {account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
      </div>
    )
  }

  if (step) {
    const digits = code.replace(/[\s-]/g, '')
    const recovery = step.kind === 'recovery'
    const missingStep = busy ? null : !/^\d{6}$/.test(digits) ? tr('pn.account.SignInForm.needCode') : recovery && [...newPassword.normalize('NFKC')].length < RULE_MIN ? (newPassword ? tr('pn.account.SignInForm.atLeast10Characters') : tr('pn.account.SignInForm.needNewPassword')) : recovery && confirmNew.length === 0 ? tr('pn.account.SignInForm.needConfirm') : null
    const ready = /^\d{6}$/.test(digits) && (!recovery || ([...newPassword.normalize('NFKC')].length >= RULE_MIN && confirmNew.length > 0))
    return (
      <div className="ap-acc-code ac-form" role="group" aria-label={tr("pn.account.SignInForm.enterYourSignInCode")}>
        <TextButton className="ap-acc-link ap-acc-back" onClick={back}><ArrowLeft size={12} />{tr("pn.account.SignInForm.back")}</TextButton>
        <p role="status">{tr("pn.account.SignInForm.weSentA6DigitCode", { email: step.email })}</p>
        <form onSubmit={e => { e.preventDefault(); if (ready) void finishCode(digits) }}>
          <label className="ap-field" htmlFor={codeId}>
            <span>{tr("pn.account.SignInForm.codeFromTheEMail")}</span>
            <OtpField id={codeId} value={code} disabled={busy} shake={shake}
              onChange={v => { clearError(); setCode(v); const d = v.replace(/[\s-]/g, ''); if (/^\d{6}$/.test(d) && !recovery) void finishCode(d) }} />
          </label>
          {recovery && <PasswordField id={`${pwId}-new`} label={tr("pn.account.SignInForm.newPassword")} value={newPassword} onChange={v => { clearError(); setNewPassword(v) }} autoComplete="new-password" disabled={busy} rule />}
          {recovery && <PasswordField id={`${pwId}-new-confirm`} label={tr("pn.account.SignInForm.confirmPassword")} value={confirmNew} onChange={v => { clearError(); setConfirmNew(v) }} autoComplete="new-password" disabled={busy} onBlur={() => { if (confirmNew) setConfirmNewSeen(true) }} mismatch={confirmNewSeen && confirmNew !== newPassword} />}
          <div className="ap-row">
            <Key kind="main" type="submit" disabled={busy || !ready} aria-describedby={missingStep ? whyId : undefined}>{busy ? tr("pn.account.SignInForm.checking") : recovery ? tr("pn.account.SignInForm.saveAndSignIn") : tr("websiteauthdialog.signIn")}</Key>
          </div>
        </form>
        <TextButton className="ap-acc-link" disabled={busy || wait > 0} onClick={() => void resend()}>{wait > 0 ? tr("pn.account.SignInForm.sendANewCodeIn", { n: wait }) : tr("pn.account.SignInForm.sendANewCode")}</TextButton>
        {!recovery && <p className="ap-muted">{tr("pn.account.SignInForm.noCodeAfterAMinute")}</p>}
        {missingStep && <p id={whyId} className="ap-muted" role="status" data-testid="why-disabled">{missingStep}</p>}
        {account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
      </div>
    )
  }

  const create = mode === 'create'
  const forgot = mode === 'forgot'
  const needPassword = !forgot
  const pwOk = !needPassword || (create ? [...password.normalize('NFKC')].length >= RULE_MIN && confirm.length > 0 : password.length > 0)
  const last = readLast()
  const ordered = (PROVIDER_ORDER as readonly Provider[]).filter(p => providers.includes(p)).sort((a, b) => (a === last ? -1 : b === last ? 1 : 0))
  const failedName = PROVIDER_NAME[(lastTried.current ?? 'google')]
  // DSNB3 11: nothing is said while sending, nor once the account is signed in (the answer is in and the chat is about to replace the form: the gate store flips a moment after this one)
  const missing = busy || sending || signedInNow || !touched ? null : !email.trim() ? tr('pn.account.SignInForm.needEmail') : needPassword && !password ? tr('pn.account.SignInForm.needPassword') : needPassword && create && [...password.normalize('NFKC')].length < RULE_MIN ? tr('pn.account.SignInForm.atLeast10Characters') : needPassword && create && confirm.length === 0 ? tr('pn.account.SignInForm.needConfirm') : null
  const go = (m: Mode) => { clearError(); setMode(m); setPassword(''); setConfirm(''); setConfirmSeen(false); setEnded(null) }
  return (
    <div className="ap-acc-signin ac-form">
      {gone && <p className="ap-acc-note" role="status" data-testid="account-gone">{gone}</p>}
      <h3 className="ap-acc-title">{create ? tr("pn.account.SignInForm.createYourAciraAccount") : tr("pn.account.PlanSection.signInToAcira")}</h3>
      <div className="ap-acc-intro">
        <p className="ap-muted" data-testid="agent-only-note">{tr("pn.account.agentOnly")}</p>
        {account.errorCode !== 'NO_ACCOUNT' && <p className="ap-muted">{account.info.insiderCertificate ? tr("pn.credits.freeIncludesInsiders", { credits: formatCount(shown.freeCredits), tasks: shown.freeAboutTasks, insider: formatCount(shown.insiderCredits) }) : tr("pn.credits.freeIncludes", { credits: formatCount(shown.freeCredits), tasks: shown.freeAboutTasks })}</p>}
      </div>
      {!forgot && ordered.map(p => (
        <Key key={p} className={`ap-prov ap-prov--${p}`} data-provider={p} disabled={busy || !canStart}
          {...(p === 'microsoft' ? { title: tr("pn.account.SignInForm.worksWithPersonalWorkOr"), 'aria-description': tr("pn.account.SignInForm.worksWithPersonalWorkOr") } : {})}
          onClick={() => void startProvider(p)}>
          <ProviderMark provider={p} />
          <span>{tr("pn.account.SignInForm.continueWith", { p: PROVIDER_NAME[p] })}</span>
          {last === p && <span className="ap-prov__last">{tr("pn.account.SignInForm.lastUsed")}</span>}
        </Key>
      ))}
      {ordered.length > 0 && !forgot && <p className="ap-acc-or" role="separator">{tr("pn.account.SignInForm.or")}</p>}
      {ended === 'cancelled' && <p className="ap-acc-note" role="status">{tr("pn.account.SignInForm.signInWasCancelled")}</p>}
      {ended === 'failed' && <p className="ap-acc-error" role="alert">{tr("pn.account.SignInForm.providerDidnTFinishSigning", { p: failedName })}</p>}
      <form onSubmit={e => { e.preventDefault(); if (email.trim() && pwOk && (forgot || canStart)) void submit() }}>
        {forgot && <p className="ap-muted">{tr("pn.account.SignInForm.enterYourEMailAnd")}</p>}
        <div className="ap-field">
          <label htmlFor={id}><span>{tr("pn.account.SignInForm.eMail")}</span></label>
          <input id={id} type="email" inputMode="email" autoComplete="username" placeholder="you@example.com" value={email} onChange={e => { clearError(); setTouched(true); setEmail(e.target.value) }} onBlur={() => setTouched(true)} disabled={busy} />
        </div>
        {needPassword && <PasswordField id={pwId} label={tr("pn.account.SignInForm.password")} value={password} onChange={v => { clearError(); setTouched(true); setPassword(v) }} autoComplete={create ? 'new-password' : 'current-password'} disabled={busy} rule={create} />}
        {create && <PasswordField id={`${pwId}-confirm`} label={tr("pn.account.SignInForm.confirmPassword")} value={confirm} onChange={v => { clearError(); setConfirm(v) }} autoComplete="new-password" disabled={busy} onBlur={() => { if (confirm) setConfirmSeen(true) }} mismatch={confirmSeen && confirm !== password} />}
        {!forgot && <ConsentBox legal={legal} checked={agreed} onChange={setAgreed} disabled={busy} />}
        <div className="ap-row">
          <Key kind="main" type="submit" disabled={busy || !email.trim() || !pwOk || (!forgot && !canStart)} aria-describedby={missing ? whyId : (!forgot && !canStart) ? consentWhyId : undefined}>
            {busy ? (account.info.captcha ? tr("pn.account.SignInForm.waitingForTheSecurityCheck") : tr("pn.account.SignInForm.checking")) : create ? tr("pn.account.SignInForm.createAccount") : forgot ? tr("pn.account.SignInForm.sendCode") : tr("websiteauthdialog.signIn")}
          </Key>
          {mode === 'signin' && <TextButton className="ap-acc-link" onClick={() => go('forgot')}>{tr("pn.account.SignInForm.forgotPassword")}</TextButton>}
        </div>
        {missing && <p id={whyId} className="ap-muted" role="status" data-testid="why-disabled">{missing}</p>}
        {account.info.captcha && <p className="ap-muted" role="note">{tr("pn.account.SignInForm.forEveryoneSSafetyA")}</p>}
      </form>
      <TextButton className="ap-acc-link" onClick={() => go(mode === 'signin' ? 'create' : 'signin')}>{mode === 'signin' ? tr("pn.account.SignInForm.newToAciraCreateAn") : tr("pn.account.SignInForm.alreadyHaveAnAccount")}</TextButton>
      {consentNeeded && !agreed && !forgot && <p id={consentWhyId} className="ap-muted">{tr("pn.account.SignInForm.tickTheBoxToContinue")}</p>}
      {account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
    </div>
  )
}
