// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Builder P2, launch readiness in the panel: sign in with the e-mailed code, terms consent, legal links, free trial label, Restore purchase,
// export my data, delete account (typed confirmation), and the first-run sentence that follows what the deployment really offers.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { resetGateForTests } from './gate'
import { goneLineStore } from './payResult'
import { appStore } from '../../state/app'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { AccountConnect } from './AccountConnect'
import { EMPTY_INFO, initialSnapshot, needsConsent, normalizeInfo, normalizeSnapshot, offerText, type AccountInfo, type AccountSnapshot } from './model'
import { restoreMessage } from './useAccount'

const LINKS = { terms: 'https://acira.example/terms', privacy: 'https://acira.example/privacy', refund: 'https://acira.example/refunds', support: 'https://acira.example/help', supportEmail: 'help@acira.example', source: null }
const INFO: AccountInfo = { ...EMPTY_INFO, configured: true, legal: LINKS, offer: { freeCreditsUsd: 0.5, trialDays: 7, trialCreditsUsd: 3, proCreditsUsd: 15 } }

const signedIn = (over: Partial<AccountSnapshot> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return {
    ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com' },
    billing: { subscribedPlan: 'free', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['pro', 'team'], trial: { days: 7, eligible: true, active: false } },
    ...over,
  }
}
const pro = (over: Partial<AccountSnapshot> = {}): AccountSnapshot => signedIn({
  account: { ...signedIn().account, plan: 'pro', status: 'active', periodEnd: Date.UTC(2026, 11, 10) },
  entitlements: { includedAi: true, maxParallelWorkers: 3, schedules: true, phone: true, externalAgents: true },
  billing: { subscribedPlan: 'pro', cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['pro', 'team'], trial: { days: 7, eligible: false, active: false } },
  ...over,
})

let state: AccountSnapshot
let info: AccountInfo
let restored: AccountSnapshot | null
let invoke: ReturnType<typeof vi.fn>
const names = () => invoke.mock.calls.map(c => c[0] as string)

beforeEach(() => {
  try { window.localStorage.clear() } catch { /* ignore */ }
  state = initialSnapshot()
  info = INFO
  restored = null
  invoke = vi.fn(async (name: string) => {
    switch (name) {
      case 'account.state': case 'account.refresh': return state
      case 'account.info': return info
      case 'account.restore': return restored ?? state
      case 'account.acceptTerms': return state
      case 'account.export': return { fileName: 'acira-cloud-export-2026-11-16.json', mediaType: 'application/json', content: '{"format":"acira-cloud-export-1"}' }
      case 'files.saveAs': return { ok: true, path: 'C:\\Users\\x\\export.json' }
      default: return { ok: true }
    }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { setIpcForTests(undefined); resetGateForTests(); appStore.set(s => ({ ...s, toast: undefined })) })

const typeEmail = async (value = 'jordan@example.com') => fireEvent.change(await screen.findByLabelText('Email'), { target: { value } })

// RULED 13 Dec 2026 (INS5): the e-mail-code sign-in button is gone for e-mail accounts; sign-in is e-mail + password, and the mailed code is only the first confirmation / a password reset.
// The consent rows keep their meaning (ticked before anything is sent; remembered; none when the build has no legal links), now on the password form.
const typePassword = (value = 'plum-kettle-lantern-92') => { fireEvent.change(screen.getByLabelText('Password'), { target: { value } }); const again = screen.queryByLabelText('Confirm password'); if (again) fireEvent.change(again, { target: { value } }) } // RULED 13 Dec 2026 (INS14, founder): Create account has a Confirm password field
describe('sign in: consent and the e-mailed code', () => {
  it('asks for "I agree to the Terms and Privacy Policy" before anything is sent, and sends consent with the request', async () => {
    render(<><PlanSection /><PlansPage /></>)
    await typeEmail()
    typePassword()
    const send = await screen.findByRole('button', { name: 'Sign in' })
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /I agree to the/ })).toBeInTheDocument())
    expect(send).toBeDisabled()
    expect(screen.getByText('Tick the box to continue.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to the/ }))
    expect(send).not.toBeDisabled()
    await act(async () => { fireEvent.click(send) })
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'password', email: 'jordan@example.com', password: 'plum-kettle-lantern-92', consent: true })
  })

  it('the Terms and Privacy words open the real pages through the safe link path (on click only)', async () => {
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Terms' }))[0]!)
    expect(invoke).toHaveBeenCalledWith('open-link', { url: 'https://acira.example/terms', background: true })
    fireEvent.click(screen.getByRole('button', { name: 'Privacy Policy' }))
    expect(invoke).toHaveBeenCalledWith('open-link', { url: 'https://acira.example/privacy', background: true })
    expect(invoke.mock.calls.filter(c => c[0] === 'open-link')).toHaveLength(2)
  })

  it('remembers the tick on this computer, so a returning person does not tick every time', async () => {
    const first = render(<><PlanSection /><PlansPage /></>)
    await waitFor(() => screen.getByRole('checkbox', { name: /I agree to the/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to the/ }))
    first.unmount()
    render(<><PlanSection /><PlansPage /></>)
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /I agree to the/ })).toBeChecked())
  })

  it('a build with no legal links shows no checkbox and sends no consent (a development build has nothing to agree to)', async () => {
    info = { ...EMPTY_INFO, configured: true }
    render(<><PlanSection /><PlansPage /></>)
    await typeEmail('a@b.co')
    typePassword()
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Sign in' })) })
    expect(screen.queryByRole('checkbox', { name: /I agree/ })).toBeNull()
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'password', email: 'a@b.co', password: 'plum-kettle-lantern-92' })
  })

  it('after a sign-up, a code box appears: digits only, finish with the code and the consent is recorded', async () => {
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'New to Acira? Create an account' }))
    await typeEmail()
    typePassword()
    await waitFor(() => screen.getByRole('checkbox', { name: /I agree to the/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to the/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create account' })) })
    expect(await screen.findByText('We sent a 6-digit code to jordan@example.com.')).toBeInTheDocument()
    const code = screen.getByLabelText('Code from the email')
    const enter = screen.getByRole('button', { name: 'Sign in' })
    expect(enter).toBeDisabled()
    fireEvent.change(code, { target: { value: '12 34' } })
    expect(enter).toBeDisabled() // not enough digits yet
    await act(async () => { fireEvent.change(code, { target: { value: '123 456' } }) }) // six digits check by themselves
    expect(invoke).toHaveBeenCalledWith('account.verifyCode', { email: 'jordan@example.com', code: '123456', consent: true, type: 'signup' })
  })

  it('a wrong or expired code is a plain message and the box stays so the person can retry', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'account.verifyCode') throw new Error('That code did not work. Check the digits, or ask for a new e-mail (a code works once and expires).')
      return name === 'account.info' ? info : name === 'account.state' || name === 'account.refresh' ? state : { ok: true }
    })
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'New to Acira? Create an account' }))
    await typeEmail()
    typePassword()
    await waitFor(() => screen.getByRole('checkbox', { name: /I agree to the/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to the/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create account' })) })
    await act(async () => { fireEvent.change(await screen.findByLabelText('Code from the email'), { target: { value: '000000' } }) })
    expect(await screen.findByRole('alert')).toHaveTextContent('That code did not work')
    expect(screen.getByLabelText('Code from the email')).toBeInTheDocument()
  })

  it('Back (the one way back; "Use a different e-mail" is retired) goes back to the form', async () => {
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'New to Acira? Create an account' }))
    await typeEmail()
    typePassword()
    await waitFor(() => screen.getByRole('checkbox', { name: /I agree to the/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to the/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create account' })) })
    // RULED 14 Dec 2026 (design lead, SMOOTH-LIST row 39, ACCT-ID6): one Back on the code screen, top left; “Use a different e-mail” is gone.
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Back' })) })
    expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument()
  })
})

describe('legal and support links', () => {
  it('Plan & usage ends with Terms, Privacy, Refunds, Support and the support address (copyable)', async () => {
    state = signedIn()
    render(<><PlanSection /><PlansPage /></>)
    const nav = await screen.findByRole('navigation', { name: 'Legal and support' })
    for (const label of ['Terms', 'Privacy', 'Refunds', 'Support']) expect(nav).toHaveTextContent(label)
    expect(nav).toHaveTextContent('help@acira.example')
    fireEvent.click(await screen.findByRole('button', { name: 'Refunds' }))
    expect(invoke).toHaveBeenCalledWith('open-link', { url: 'https://acira.example/refunds', background: true })
  })

  it('nothing is rendered for a build without links', async () => {
    info = { ...EMPTY_INFO, configured: true }
    state = signedIn()
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByTestId('plan-name') // RULED 2026-12-23: PAY2: the card's own name line
    expect(screen.queryByRole('navigation', { name: 'Legal and support' })).toBeNull()
  })

  it('unsafe or malformed values from main are dropped, never shown or opened', () => {
    const i = normalizeInfo({ configured: true, legal: { terms: 'javascript:alert(1)', privacy: 'http://evil.example/p', refund: 'https://ok.example/r', support: 'ftp://x/y', supportEmail: 'not an email', source: 'https://github.com/x/y' } })
    expect(i.legal).toEqual({ terms: null, privacy: null, refund: 'https://ok.example/r', support: null, supportEmail: null, source: 'https://github.com/x/y' })
    expect(needsConsent(i.legal)).toBe(false)
    expect(needsConsent(normalizeInfo({ legal: { terms: 'https://a.example/t' } }).legal)).toBe(true)
    expect(normalizeInfo(null)).toEqual(EMPTY_INFO)
    expect(normalizeInfo({ authProviders: ['google', 'myspace'], reporting: { crashReports: true, canReport: true } })).toMatchObject({ authProviders: ['google'], reporting: { crashReports: true, canReport: true } })
  })
})

describe('free trial, consent before paying, restore purchase', () => {
  it('a first-time Free person sees "Start 7-day free trial" with the honest card note', async () => {
    state = signedIn({ legal: { version: 'v1', consentRequired: true, upToDate: true } })
    render(<><PlanSection /><PlansPage /></>)
    // RULED 2026-12-23: PAY2 spec 3.2: the card note stands with the price line, where the key opens
    fireEvent.click(await screen.findByRole('button', { name: 'Start 7-day free trial' }))
    expect(screen.getByText(/A card is needed to start/)).toBeInTheDocument()
  })

  it('a returning customer sees plain "Upgrade to Pro"', async () => {
    state = signedIn({ billing: { ...signedIn().billing!, trial: { days: 7, eligible: false, active: false } } })
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByRole('button', { name: 'Upgrade to Pro, $15 a month' })).toBeInTheDocument() // RULED 2026-12-23: PAY2: the key says the price
  })

  it('when the server has not recorded acceptance, Upgrade waits for the tick, records it, then opens checkout', async () => {
    state = signedIn({ legal: { version: 'v1', consentRequired: true, upToDate: false } })
    render(<><PlanSection /><PlansPage /></>)
    // RULED 2026-12-23: PAY2 spec 3.2: the box and "Continue to payment" open in the pressed row
    fireEvent.click(await screen.findByRole('button', { name: 'Start 7-day free trial' }))
    const upgrade = screen.getByRole('button', { name: 'Continue to payment' })
    expect(upgrade).toBeDisabled()
    const boxes = await screen.findAllByRole('checkbox', { name: /I agree to the/ })
    fireEvent.click(boxes[boxes.length - 1]!)
    expect(upgrade).not.toBeDisabled()
    await act(async () => { fireEvent.click(upgrade) })
    const order = names().filter(n => n === 'account.acceptTerms' || n === 'account.upgrade')
    expect(order).toEqual(['account.acceptTerms', 'account.upgrade'])
  })

  it('the recovery banner records acceptance when sign-in time consent never reached the server', async () => {
    // RULED 2026-12-23: PAY2: the banner is about included AI, so it shows only where the server gives one
    state = signedIn({ legal: { version: 'v2', consentRequired: true, upToDate: false }, entitlements: { ...signedIn().entitlements, includedAi: true } })
    render(<><PlanSection /><PlansPage /></>)
    const banner = await screen.findByTestId('terms-banner')
    const accept = banner.querySelector('button.ap-acc-key') as HTMLButtonElement // our Key (Payments look)
    expect(accept).toBeDisabled()
    fireEvent.click(banner.querySelector('input[type="checkbox"]') as HTMLInputElement)
    await act(async () => { fireEvent.click(accept) })
    expect(names()).toContain('account.acceptTerms')
  })

  it('no banner and no extra box when the terms are up to date', async () => {
    state = signedIn({ legal: { version: 'v1', consentRequired: true, upToDate: true, acceptedVersion: 'v1' } })
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByRole('button', { name: 'Start 7-day free trial' })
    expect(screen.queryByTestId('terms-banner')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /I agree to the/ })).toBeNull()
  })

  it('"I already paid" asks Stripe through main and says what it found', async () => {
    state = signedIn()
    restored = pro({ billing: { ...pro().billing!, reconcile: { ran: true, outcome: 'applied', forced: true } } })
    render(<><PlanSection /><PlansPage /></>)
    const restore = await screen.findByRole('button', { name: 'Check again' })
    await act(async () => { fireEvent.click(restore) })
    expect(names()).toContain('account.restore')
    expect(await screen.findByTestId('account-notice')).toHaveTextContent('Found your payment. You are on Pro.') // RULED 2026-12-23: PAY2 spec 3.1, the answers under "Check again"
    expect(await screen.findByTestId('plan-name')).toHaveTextContent('Pro') // the page moved to the restored plan
    expect(screen.getByText('Plan not up to date?')).toBeInTheDocument()
  })

  it('nothing found is explained, with the e-mail hint', async () => {
    state = signedIn()
    restored = signedIn({ billing: { ...signedIn().billing!, reconcile: { ran: true, outcome: 'no_customer', forced: true } } })
    render(<><PlanSection /><PlansPage /></>)
    const restore = await screen.findByRole('button', { name: 'Check again' })
    await act(async () => { fireEvent.click(restore) })
    expect(await screen.findByTestId('account-notice')).toHaveTextContent(/No payment found.*another email/)
  })

  it('restoreMessage covers every outcome the server can report', () => {
    const free = signedIn()
    const paid = pro()
    const withOutcome = (s: AccountSnapshot, outcome: string) => ({ ...s, billing: { ...s.billing!, reconcile: { ran: true, outcome } } })
    expect(restoreMessage(withOutcome(paid, 'applied'))).toMatch(/Found your payment/)
    expect(restoreMessage(withOutcome(free, 'applied'))).toMatch(/ended/)
    expect(restoreMessage(withOutcome(free, 'throttled'))).toMatch(/Try again in 20 seconds/)
    expect(restoreMessage(withOutcome(paid, 'none'))).toMatch(/up to date/)
    expect(restoreMessage(withOutcome(free, 'unknown_price'))).toMatch(/support/)
    expect(restoreMessage(withOutcome(free, 'error'))).toMatch(/Try again/)
    expect(restoreMessage(paid)).toMatch(/up to date/)
  })
})

describe('your data: export and delete account', () => {
  it('Export my data fetches the JSON from main, saves it through the Save dialog, and says so', async () => {
    state = pro()
    render(<><PlanSection /><PlansPage /></>)
    const exportButton = await screen.findByRole('button', { name: 'Export my data' })
    await act(async () => { fireEvent.click(exportButton) })
    expect(names()).toContain('account.export')
    expect(invoke).toHaveBeenCalledWith('files.saveAs', { suggestedName: 'acira-cloud-export-2026-11-16.json', mediaType: 'application/json', content: '{"format":"acira-cloud-export-1"}' })
    // RULED 2026-12-23: PAY2: said in Your data, under the key that was pressed
    expect(await within(screen.getByTestId('your-data')).findByRole('status')).toHaveTextContent('Saved.')
  })

  it('a cancelled Save dialog is not an error and not a success message', async () => {
    invoke.mockImplementation(async (name: string) => (name === 'files.saveAs' ? { canceled: true } : name === 'account.export' ? { fileName: 'x.json', content: '{}' } : name === 'account.info' ? info : state))
    state = pro()
    render(<><PlanSection /><PlansPage /></>)
    const exportButton = await screen.findByRole('button', { name: 'Export my data' })
    await act(async () => { fireEvent.click(exportButton) })
    expect(within(screen.getByTestId('your-data')).queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Delete account asks for the word DELETE, says what happens, and only then deletes', async () => {
    state = pro()
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete account...' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(/paid plan ends right away, and the unused time is not refunded automatically/)
    expect(dialog).toHaveTextContent(/cannot be undone/)
    expect(dialog).toHaveTextContent(/chats and files on this computer are not touched/)
    const confirm = screen.getByRole('button', { name: 'Delete my account' })
    expect(confirm).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'delete' } })
    expect(confirm).toBeDisabled() // exact word
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
    expect(confirm).not.toBeDisabled()
    expect(names()).not.toContain('account.delete')
    await act(async () => { fireEvent.click(confirm) })
    expect(invoke).toHaveBeenCalledWith('account.delete', { confirm: true })
    // RULED 2026-12-23: PAY2: a short message; the card that carried it is gone with the account
    // RULED 2026-12-23: PAY10: a line where the sign-in form is, not a floating message
    await waitFor(() => expect(goneLineStore.get()).toContain('Your account was deleted'))
    expect(appStore.get().toast).toBeUndefined()
  })

  it('"Keep my account" closes the dialog without calling main', async () => {
    state = pro()
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete account...' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep my account' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(names()).not.toContain('account.delete')
  })

  it('a failed deletion (for example Stripe could not cancel) is shown in plain words and the dialog stays', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'account.delete') throw new Error('Your subscription could not be cancelled, so your account was not deleted. Try again in a moment.')
      return name === 'account.info' ? info : state
    })
    state = pro()
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete account...' }))
    fireEvent.change(await screen.findByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete my account' })) })
    expect(await screen.findByRole('alert')).toHaveTextContent('so your account was not deleted')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('the data card is only for signed-in people', async () => {
    state = initialSnapshot()
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByText('Sign in to Acira')
    expect(screen.queryByTestId('your-data')).toBeNull()
  })
})

describe('what the first-run card promises follows what the deployment offers', () => {
  it('free allowance: says so with the amount; never "only with Pro"', () => {
    expect(offerText({ freeCreditsUsd: 0.5, trialDays: 7, trialCreditsUsd: 3, proCreditsUsd: 15 })).toBe('Sign in and try the included AI free: $0.50 of AI every month, more with Pro. Nothing else to set up.')
    expect(offerText({ freeCreditsUsd: 2, trialDays: 0, trialCreditsUsd: 0, proCreditsUsd: 15 })).toContain('$2 of AI every month')
  })

  it('no allowance but a trial: names the trial; neither, or unknown: no word about an AI of ours', () => {
    expect(offerText({ freeCreditsUsd: 0, trialDays: 7, trialCreditsUsd: 3, proCreditsUsd: 15 })).toMatch(/7-day free trial of Pro/)
    expect(offerText({ freeCreditsUsd: 0, trialDays: 0, trialCreditsUsd: 0, proCreditsUsd: 15 })).toBe('Sign in to Acira. You use your own AI.') // RULED 2026-12-23: PAY2: included AI is off, so it is not promised
    expect(offerText(null)).toBe('Sign in to Acira. You use your own AI.')
  })

  it('signed-in Free with an allowance counts as connected for first-run (included AI is on)', async () => {
    const onConnected = vi.fn()
    state = signedIn({ entitlements: { ...signedIn().entitlements, includedAi: true }, credits: { totalMicro: 500_000, usedMicro: 0, reservedMicro: 0, remainingMicro: 500_000, periodStart: 0, periodEnd: 0 } })
    render(<AccountConnect onConnected={onConnected} />)
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1))
  })

  it('Free without an allowance can say "I already paid" from first-run too', async () => {
    state = signedIn()
    render(<AccountConnect onConnected={() => {}} />)
    const already = await screen.findByRole('button', { name: 'I already paid' })
    await act(async () => { fireEvent.click(already) })
    expect(names()).toContain('account.restore')
  })

  it('the snapshot keeps the new server fields (trial, reconcile, legal) and drops junk', () => {
    const s = normalizeSnapshot({ ...signedIn(), billing: { ...signedIn().billing!, trial: { days: 7.9, eligible: true, active: 'x' }, reconcile: { ran: true, outcome: 'applied', forced: true } }, legal: { version: 'v1', consentRequired: true, upToDate: false, acceptedVersion: 'v0' } })
    expect(s.billing?.trial).toEqual({ days: 7, eligible: true, active: false })
    expect(s.billing?.reconcile).toEqual({ ran: true, outcome: 'applied', forced: true })
    expect(s.legal).toMatchObject({ version: 'v1', consentRequired: true, upToDate: false, acceptedVersion: 'v0' })
    expect(normalizeSnapshot({ ...signedIn(), legal: 'nope' }).legal).toBeUndefined()
  })
})

describe('sign in: the optional security check (CAPTCHA)', () => {
  it('says that a short check opens in the browser first, only when the build has one', async () => {
    info = { ...INFO, captcha: true }
    render(<><PlanSection /><PlansPage /></>)
    await typeEmail()
    expect(await screen.findByText(/short security check opens in your browser first/i)).toBeTruthy()
    cleanup()
    info = INFO
    render(<><PlanSection /><PlansPage /></>)
    await typeEmail()
    expect(screen.queryByText(/security check/i)).toBeNull()
  })

  it('the info reply carries captcha as a strict boolean', () => {
    expect(normalizeInfo({ configured: true, captcha: true }).captcha).toBe(true)
    expect(normalizeInfo({ configured: true, captcha: 'yes' }).captcha).toBe(false)
    expect(normalizeInfo({}).captcha).toBe(false)
    expect(EMPTY_INFO.captcha).toBe(false)
  })
})
