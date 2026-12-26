// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB3 11 (RULED 14 Dec 2026, the team, from the browser line's real-app pass): after pressing Sign in, "Enter your password." flashed for a moment before the chat appeared. The field is cleared at the press
// (the password goes to main once); when the answer arrives the busy state ends a moment BEFORE the chat replaces the form (the gate store follows the account store), and in that gap the form read the empty field.
// No validation sentence while a sign-in is in flight, nor once the account is signed in.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { SignInForm } from './SignInForm'
import { initialSnapshot } from './model'
import type { UseAccount } from './useAccount'

let answer: () => void = () => undefined
function Host() {
  const [busy, setBusy] = useState<null | 'signin'>(null)
  const [signed, setSigned] = useState(false)
  const base = initialSnapshot()
  const account = {
    busy, error: null, errorCode: null, snapshot: { ...base, account: { ...base.account, signedIn: signed } }, info: { configured: true, authProviders: [], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} },
    signIn: async () => { setBusy('signin'); await new Promise<void>(r => { answer = r }); setSigned(true); await Promise.resolve(); setBusy(null); return true },
    dismissError: () => undefined, cancelSignIn: async () => undefined, refreshInfo: async () => undefined, focusSignInTab: async () => undefined, verifyCode: async () => true,
  } as unknown as UseAccount
  return <SignInForm account={account} />
}
afterEach(() => cleanup())

describe('DSNB3 11: no validation sentence while a sign-in is in flight or done', () => {
  it('from the press, through the busy frames, to the frame where the answer is in and the chat has not replaced the form yet: never "Enter your password."', async () => {
    render(<Host />)
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'jordan@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'plum-kettle-lantern-92' } })
    const seen: string[] = []
    const watch = new MutationObserver(() => seen.push(document.body.textContent ?? ''))
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Sign in' })) }) // ONE synchronous commit: the first frame after the press
    expect(document.body.textContent).not.toContain('Enter your password.')
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(document.body.textContent).not.toContain('Enter your password.')
    await act(async () => { answer(); await new Promise(r => setTimeout(r, 20)) }) // answered: signed in, busy over, the form still on screen for a frame
    watch.disconnect()
    expect(document.body.textContent).not.toContain('Enter your password.')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(t => !t.includes('Enter your password.'))).toBe(true)
  })
  it('an empty password still says what is missing once the person is in the form (the sentence is held back, not removed)', async () => {
    render(<Host />)
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'jordan@example.com' } })
    expect(document.getElementById(screen.getByRole('button', { name: 'Sign in' }).getAttribute('aria-describedby') ?? '')?.textContent).toBe('Enter your password.')
  })
})
