// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// INS5 (founder ruling 13 Dec 2026): a normal account in the panel: e-mail + password, one confirmation code the first time, then e-mail + password; forgot password by code.
// Copy and states follow SIGNUP1-DESIGN.md. The password goes to main once and the field is empty again at once.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcError, setIpcForTests, type IpcClient } from '../../ipc/client'
import { PlanSection } from './PlanSection'
import { initialSnapshot, type AccountSnapshot } from './model'

let state: AccountSnapshot
let invoke: ReturnType<typeof vi.fn>
const PW = 'plum-kettle-lantern-92'
const fail = (code: string, text: string) => new IpcError(text, code)
const setup = (over: Partial<AccountSnapshot> = {}, onCall: (name: string, p?: unknown) => unknown = () => undefined) => {
  state = { ...initialSnapshot(), ...over }
  invoke = vi.fn(async (name: string, p?: unknown) => {
    const r = onCall(name, p)
    if (r instanceof Error) throw r
    if (r !== undefined) return r
    return name === 'account.state' || name === 'account.refresh' ? state : { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers() })
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } })
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

// RULED 2026-12-23: PAY2: until the first answer the page shows a quiet card, not the sign-in form of somebody who may be signed in; every case waits for that answer (nothing else changed)
const mount = async () => { render(<PlanSection />); await act(async () => { await Promise.resolve() }) }

describe('INS5: sign-in form', () => {
  it('sign in is e-mail + password: real password input, current-password, Show/Hide, no "e-mail me a code"', async () => {
    setup()
    await mount()
    const pw = await screen.findByLabelText('Password')
    expect(pw).toHaveAttribute('type', 'password')
    expect(pw).toHaveAttribute('autocomplete', 'current-password')
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'username')
    expect(screen.queryByRole('button', { name: /e-mail me a sign-in code/i })).toBeNull()
    await click('Show')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')
    await click('Hide')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
  })

  it('sign in: the password goes to main once and the field is empty again', async () => {
    setup()
    await mount()
    type('Email', ' jordan@example.com ')
    type('Password', PW)
    await click('Sign in')
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'password', email: 'jordan@example.com', password: PW })
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
    expect(document.body.innerHTML).not.toContain(PW)
  })

  it('wrong e-mail or password is the design sentence, never saying which', async () => {
    setup({}, name => (name === 'account.signIn' ? fail('WRONG_CREDENTIALS', "That e-mail and password don't match. Try again or reset your password.") : undefined))
    await mount()
    type('Email', 'a@b.co'); type('Password', PW)
    await click('Sign in')
    expect(await screen.findByRole('alert')).toHaveTextContent("That e-mail and password don't match. Try again or reset your password.")
  })

  it('create account: new-password, rule line "At least 10 characters." turns into "Good" (length only), button waits for it', async () => {
    setup()
    await mount()
    await click('New to Acira? Create an account')
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'new-password')
    expect(screen.getByTestId('password-rule')).toHaveTextContent('At least 10 characters.')
    type('Email', 'a@b.co'); type('Password', 'short')
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
    type('Password', 'alllowercaseletters')
    expect(screen.getByTestId('password-rule')).toHaveTextContent('Good')
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled() // waits for the confirm field too
    type('Confirm password', 'alllowercaseletters')
    expect(screen.getByRole('button', { name: 'Create account' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Already have an account? Sign in' })).toBeInTheDocument()
    // RULED 13 Dec 2026 (INS14, founder): Create account has a Confirm password field under Password (the earlier "no confirm field" ruling is replaced)
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('autocomplete', 'new-password')
  })

  it('create account -> "We sent a 6-digit code to {email}." -> six digits (pasted with spaces) check by themselves -> signed in; resend waits 30 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    setup()
    await mount()
    await click('New to Acira? Create an account')
    type('Email', 'a@b.co'); type('Password', PW); type('Confirm password', PW)
    await click('Create account')
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'create', email: 'a@b.co', password: PW })
    expect(await screen.findByText('We sent a 6-digit code to a@b.co.')).toBeInTheDocument()
    expect(screen.getByLabelText('Code from the email')).toHaveAttribute('autocomplete', 'one-time-code')
    expect(screen.getByText(/No code after a minute\? You may already have an account/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Send a new code in 30 s/ })).toBeDisabled()
    await act(async () => { vi.advanceTimersByTime(31_000) })
    expect(screen.getByRole('button', { name: 'Send a new code' })).not.toBeDisabled()
    await click('Send a new code')
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'resend', email: 'a@b.co' })
    await act(async () => { fireEvent.change(screen.getByLabelText('Code from the email'), { target: { value: '123 456' } }) })
    expect(invoke).toHaveBeenCalledWith('account.verifyCode', { email: 'a@b.co', code: '123456', type: 'signup' })
  })

  it('unconfirmed account at sign-in opens the code step (the service already mailed a new code)', async () => {
    setup({}, name => (name === 'account.signIn' ? fail('UNCONFIRMED', 'Confirm your e-mail to finish. We sent a new 6-digit code.') : undefined))
    await mount()
    type('Email', 'a@b.co'); type('Password', PW)
    await click('Sign in')
    expect(await screen.findByText('We sent a 6-digit code to a@b.co.')).toBeInTheDocument()
  })

  it('forgot password: e-mail -> code -> New password (rule line) -> "Save and sign in" sends the new password once with the recovery code', async () => {
    setup()
    await mount()
    await click('Forgot password?')
    expect(screen.queryByLabelText('Password')).toBeNull()
    type('Email', 'a@b.co')
    await click('Send code')
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'forgot', email: 'a@b.co' })
    expect(await screen.findByText('We sent a 6-digit code to a@b.co.')).toBeInTheDocument()
    type('Code from the email', '654321')
    expect(screen.getByRole('button', { name: 'Save and sign in' })).toBeDisabled()
    type('New password', PW)
    type('Confirm password', PW)
    await click('Save and sign in')
    expect(invoke).toHaveBeenCalledWith('account.verifyCode', { email: 'a@b.co', code: '654321', type: 'recovery', password: PW })
    expect(document.body.innerHTML).not.toContain(PW)
  })

  it('service answers become the design sentences: bad code, 429, weak, offline', async () => {
    for (const [code, text] of [['AUTH_FAILED', "That code isn't right. Check the latest e-mail."], ['RATE_LIMITED', 'Too many tries. Wait a minute and try again.'], ['WEAK_PASSWORD', "Pick a password that hasn't appeared in a data leak."], ['SERVICE_UNAVAILABLE', "Acira can't be reached right now. Try again in a moment."]] as const) {
      setup({}, name => (name === 'account.signIn' ? fail(code, text) : undefined))
      const { unmount } = render(<PlanSection />)
      await screen.findByLabelText('Email')
      type('Email', 'a@b.co'); type('Password', PW)
      await click('Sign in')
      expect(await screen.findByRole('alert')).toHaveTextContent(text)
      unmount()
    }
  })

  it('provider buttons only for the build\'s providers, "Sign in with" / "Sign up with"', async () => {
    setup({ authProviders: ['google'] })
    await mount()
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /GitHub|Microsoft/ })).toBeNull()
    expect(screen.getByRole('separator')).toHaveTextContent('or')
    await click('New to Acira? Create an account')
    await click('Continue with Google')
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'oauth', provider: 'google' })
  })

  it('a closed sign-up (NO_ACCOUNT) still tells the person plainly (INS3 sentence)', async () => {
    setup({}, name => (name === 'account.signIn' ? fail('NO_ACCOUNT', "There is no Acira account with this e-mail address. Create your Acira account first in the browser's Settings, under Account, then sign in here with the same e-mail.") : undefined))
    await mount()
    await click('New to Acira? Create an account')
    type('Email', 'a@b.co'); type('Password', PW); type('Confirm password', PW)
    await click('Create account')
    expect(await screen.findByRole('alert')).toHaveTextContent('no Acira account with this e-mail')
  })
})

describe('INS14: Confirm password', () => {
  const fill = async () => { setup(); await mount(); await click('New to Acira? Create an account'); type('Email', 'a@b.co'); type('Password', PW) }
  it('Create account waits for both fields; a mismatch shows one quiet sentence only after leaving the second field, and sends nothing', async () => {
    await fill()
    const again = screen.getByLabelText('Confirm password')
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
    fireEvent.change(again, { target: { value: 'plum-k' } })
    expect(screen.queryByTestId('password-mismatch')).toBeNull() // still typing
    expect(screen.getByRole('button', { name: 'Create account' })).not.toBeDisabled()
    await act(async () => { fireEvent.blur(again) })
    expect(screen.getByTestId('password-mismatch')).toHaveTextContent("The passwords don’t match.")
    await click('Create account')
    expect(invoke.mock.calls.some(c => c[0] === 'account.signIn')).toBe(false)
    type('Confirm password', PW)
    expect(screen.queryByTestId('password-mismatch')).toBeNull()
  })
  it('pressing the button with a mismatch shows the sentence at once and sends nothing', async () => {
    await fill()
    type('Confirm password', 'something-else-entirely')
    await click('Create account')
    expect(screen.getByTestId('password-mismatch')).toBeInTheDocument()
    expect(invoke.mock.calls.some(c => c[0] === 'account.signIn')).toBe(false)
  })
  it('a match: the payload is exactly as before (no confirm value in it), and the field is emptied', async () => {
    await fill()
    type('Confirm password', PW)
    await click('Create account')
    const call = invoke.mock.calls.find(c => c[0] === 'account.signIn')!
    expect(call[1]).toEqual({ kind: 'create', email: 'a@b.co', password: PW })
    expect(JSON.stringify(call)).not.toMatch(/confirm/i)
    expect(document.body.innerHTML).not.toContain(PW)
  })
  it('sign-in has no confirm field', async () => {
    setup(); await mount()
    await screen.findByLabelText('Password')
    expect(screen.queryByLabelText('Confirm password')).toBeNull()
  })
  it('forgot password: the new password has the same confirm field; a mismatch blocks, a match sends the unchanged payload', async () => {
    setup(); await mount()
    await click('Forgot password?')
    type('Email', 'a@b.co'); await click('Send code')
    await screen.findByText('We sent a 6-digit code to a@b.co.')
    type('Code from the email', '654321'); type('New password', PW)
    expect(screen.getByRole('button', { name: 'Save and sign in' })).toBeDisabled()
    type('Confirm password', 'plum-kettle-lantern-00')
    await act(async () => { fireEvent.blur(screen.getByLabelText('Confirm password')) })
    expect(screen.getByTestId('password-mismatch')).toBeInTheDocument()
    await click('Save and sign in')
    expect(invoke.mock.calls.some(c => c[0] === 'account.verifyCode')).toBe(false)
    type('Confirm password', PW)
    await click('Save and sign in')
    const call = invoke.mock.calls.find(c => c[0] === 'account.verifyCode')!
    expect(call[1]).toEqual({ email: 'a@b.co', code: '654321', type: 'recovery', password: PW })
  })
})

describe('ACCT-ID3: a form error does not outlive what it was about', () => {
  const WRONG = "That e-mail and password don't match."
  const wrongSignIn = async () => {
    setup({}, (name) => (name === 'account.signIn' ? fail('BAD_CREDENTIALS', WRONG) : undefined))
    await mount()
    type('Email', 'jordan@example.com'); type('Password', PW)
    await click('Sign in')
    expect(await screen.findByText(WRONG)).toBeInTheDocument()
  }
  it('switching to Create account (and back, and to forgot password) clears the error and keeps the typed e-mail', async () => {
    await wrongSignIn()
    await click(/new to acira/i)
    expect(screen.queryByText(WRONG)).toBeNull()
    expect(screen.getByLabelText('Email')).toHaveValue('jordan@example.com')
  })
  it('editing the e-mail or the password clears it too', async () => {
    await wrongSignIn()
    type('Email', 'jordan@example.org')
    expect(screen.queryByText(WRONG)).toBeNull()
    cleanup()
    await wrongSignIn()
    type('Password', 'x')
    expect(screen.queryByText(WRONG)).toBeNull()
  })
})

describe('ACCT-ID3 item 7: a disabled primary button always says what is missing', () => {
  const why = (button: HTMLElement) => {
    const ids = (button.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
    return ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim()
  }
  it('sign in: e-mail first, then password; the sentence changes as the person types and goes when nothing is missing', async () => {
    setup()
    await mount()
    const button = await screen.findByRole('button', { name: 'Sign in' })
    expect(button).toBeDisabled()
    // RULED 14 Dec 2026 (design lead, SMOOTH-LIST row 38, ACCT-ID6): nothing is said on a fresh form; the sentence starts once the person is in it
    expect(why(button)).toBe('')
    type('Email', 'jordan@example.com')
    expect(why(button)).toBe('Enter your password.')
    type('Password', PW)
    expect(button.getAttribute('aria-describedby') ?? '').toBe('')
    expect(button).toBeEnabled()
  })
  it('create account: a short password, a missing confirmation', async () => {
    setup()
    await mount()
    await click(/new to acira/i)
    const button = screen.getByRole('button', { name: 'Create account' })
    expect(why(button)).toBe('') // row 38: a fresh form says nothing
    type('Email', 'jordan@example.com')
    expect(why(button)).toBe('Enter your password.')
    type('Password', 'short')
    expect(why(button)).toBe('At least 10 characters.')
    type('Password', PW)
    expect(why(button)).toBe('Confirm your password.')
  })
  it('the code step: "Enter the 6-digit code."', async () => {
    setup({}, (name) => (name === 'account.signIn' ? { ok: true } : undefined))
    await mount()
    await click(/new to acira/i)
    type('Email', 'jordan@example.com'); type('Password', PW)
    type(/^Confirm password/, PW)
    await click('Create account')
    const button = await screen.findByRole('button', { name: /sign in|create|confirm|continue|verify/i })
    expect(why(button)).toBe('Enter the 6-digit code.')
  })
})
