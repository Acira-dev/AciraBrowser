// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B, gap 6.2 / 8.3 (council 111 top-10 #9): the failed sign-in limit (runtime/sign-in-limit.ts): two failed sign-ins on a site in a task, then no third try.
import { describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { isSignInAttempt, MAX_SIGNIN_FAILURES, SignInLimit, signInFailedText, signInSiteOf } from '../../src/runtime/sign-in-limit'
import { loginOriginMatch } from '../../src/vault/origin'

const fill = (over: Partial<ActionFacts['vault']> = {}): ActionFacts => ({
  tool: 'fill_saved_login',
  kind: 'vault_fill',
  effect: 'write',
  tabId: 't1',
  url: 'https://bank.example/login',
  origin: 'https://bank.example',
  vault: { itemId: 'v1', revision: 1, kind: 'login', label: 'Bank', ...over },
})
const click = (): ActionFacts => ({ tool: 'act', kind: 'click', effect: 'write', tabId: 't1', url: 'https://bank.example/login', origin: 'https://bank.example' })
const look = (): ActionFacts => ({ tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't1', url: 'https://bank.example/login', origin: 'https://bank.example' })
const wall = (kind: string, detected = true) => ({ detected, kind })
const run = {}

describe('isSignInAttempt', () => {
  it('is a saved login filled with its password; the username-only first page is not an attempt', () => {
    expect(isSignInAttempt(fill())).toBe(true)
    expect(isSignInAttempt(fill({ part: 'identifier' }))).toBe(false)
    expect(isSignInAttempt(fill({ kind: 'card' }))).toBe(false)
    expect(isSignInAttempt(click())).toBe(false)
  })
})

describe('SignInLimit', () => {
  it('counts a failure when the sign-in form shows again after a submit; the second failure blocks a third try', () => {
    const s = new SignInLimit()
    const site = signInSiteOf(fill())
    expect(site).toBe('bank.example')
    expect(s.blocked(run, site)).toBe(false)
    for (let i = 1; i <= MAX_SIGNIN_FAILURES; i++) {
      s.noteAttempt(run, site, 't1')
      expect(s.waitingOn(run, look())).toBeUndefined() // not submitted yet: a look judges nothing
      s.noteSubmit(run, click())
      expect(s.waitingOn(run, look())).toBe(site)
      expect(s.judge(run, site, wall('login'))).toBe('failed')
      expect(s.failures(run, site)).toBe(i)
    }
    expect(s.blocked(run, site)).toBe(true)
  })

  it('a form that is gone (or a code asked for) means it worked: the count starts again', () => {
    const s = new SignInLimit()
    const site = 'bank.example'
    s.noteAttempt(run, site, 't1')
    s.noteSubmit(run, click())
    expect(s.judge(run, site, wall('login'))).toBe('failed')
    s.noteAttempt(run, site, 't1')
    s.noteSubmit(run, click())
    expect(s.judge(run, site, wall('none', false))).toBe('accepted')
    expect(s.failures(run, site)).toBe(0)
    s.noteAttempt(run, site, 't1')
    s.noteSubmit(run, click())
    expect(s.judge(run, site, wall('two_factor'))).toBe('accepted')
  })

  it('a view that could not be read judges nothing; a sign-in on another tab or site is not judged by this tab', () => {
    const s = new SignInLimit()
    s.noteAttempt(run, 'bank.example', 't1')
    s.noteSubmit(run, click())
    expect(s.judge(run, 'bank.example', undefined)).toBeUndefined()
    expect(s.waitingOn(run, { ...look(), tabId: 't2' })).toBeUndefined()
    expect(s.failures(run, 'other.example')).toBe(0)
  })

  it('is per task and per site; the person signing in themselves starts the count again', () => {
    const s = new SignInLimit()
    for (let i = 0; i < 2; i++) {
      s.noteAttempt(run, 'bank.example', 't1')
      s.noteSubmit(run, click())
      s.judge(run, 'bank.example', wall('login'))
    }
    expect(s.blocked(run, 'bank.example')).toBe(true)
    expect(s.blocked(run, 'mail.example')).toBe(false)
    expect(s.blocked({}, 'bank.example')).toBe(false)
    s.reset(run, 'bank.example')
    expect(s.blocked(run, 'bank.example')).toBe(false)
  })
})

describe('signInFailedText: the error state of a failed sign-in', () => {
  it('reads the words a site says when a sign-in did not work, in several languages', () => {
    for (const text of ['Sign in\nWrong email or password.', 'Your password is incorrect. Try again.', 'Invalid credentials', 'Login failed', 'We could not sign you in.', 'Mot de passe incorrect', 'Contraseña incorrecta', 'Falsches Passwort', 'Senha incorreta', 'Password errata', '密码错误']) {
      expect(signInFailedText(text), text).toBe(true)
    }
  })
  it('does not read an ordinary page or an ordinary sign-in form as a failure', () => {
    for (const text of ['Welcome back, Demo', 'Sign in\nEmail\nPassword\nForgot your password?', 'Create a password', 'Sign in to continue', 'Your order was incorrect: please check the address']) {
      expect(signInFailedText(text), text).toBe(false)
    }
  })
  it('judges a submitted sign-in as failed on the error text alone (no form drawn again), and as accepted when the page shows neither', () => {
    const s = new SignInLimit()
    s.noteAttempt(run, 'bank.example', 't1')
    s.noteSubmit(run, click())
    expect(s.judge(run, 'bank.example', undefined, 'Wrong email or password.')).toBe('failed')
    s.noteAttempt(run, 'bank.example', 't1')
    s.noteSubmit(run, click())
    expect(s.judge(run, 'bank.example', wall('none', false), 'Welcome back')).toBe('accepted')
  })
})

describe('a login wall in the middle of a task never lets a look-alike page get a saved login', () => {
  it('the vault matches the exact saved origin only: another host, a look-alike, a sub-domain, a homoglyph all fail', () => {
    const saved = 'https://bank.example'
    expect(loginOriginMatch(saved, 'https://bank.example/login')).toBe('exact')
    for (const page of ['https://bank.example.evil.test/login', 'https://bank-example.com/login', 'https://login.bank.example/', 'https://bаnk.example/login', 'https://xn--bnk-sva.example/', 'http://bank.example.evil.test@bank.example.evil.test/']) {
      expect(loginOriginMatch(saved, page), page).toBeNull()
    }
  })
})
