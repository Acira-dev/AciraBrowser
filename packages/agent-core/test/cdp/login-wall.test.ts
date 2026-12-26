import { describe, expect, test } from 'vitest'
import { classifyLoginWall, type LoginWallSignals } from '../../src/cdp/login-wall'

const input = (over: Record<string, unknown> = {}) => ({
  tag: 'input',
  type: 'text',
  autocomplete: '',
  id: '',
  name: '',
  placeholder: '',
  ariaLabel: '',
  labelsText: '',
  roleAttr: '',
  isEditable: false,
  ...over,
})

const sig = (over: Partial<LoginWallSignals> = {}): LoginWallSignals => ({
  pathname: '/',
  title: 'Home',
  inputs: [],
  labels: '',
  textHead: '',
  ...over,
})

describe('classifyLoginWall', () => {
  test('ordinary page: nothing', () => {
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'search', name: 'q' })], labels: 'search | products' })).detected).toBe(false)
  })

  test('username + password + "Sign in" => login, with the credential destination origin', () => {
    const r = classifyLoginWall(
      sig({
        pathname: '/session/new',
        title: 'Sign in to Shop',
        inputs: [input({ name: 'email', type: 'email' }), input({ type: 'password', name: 'password', autocomplete: 'current-password' })],
        labels: 'sign in | forgot password?',
        formActionOrigin: 'https://auth.shop.test',
      }),
    )
    expect(r).toMatchObject({ detected: true, kind: 'login', passwordFields: 1, otpField: false, formActionOrigin: 'https://auth.shop.test' })
    expect(r.hint).toMatch(/never types passwords/)
  })

  test('password field with a login URL but no lexicon still counts', () => {
    expect(classifyLoginWall(sig({ pathname: '/login', inputs: [input({ type: 'password' })] })).kind).toBe('login')
  })

  test('lone password field on an unrelated page (no username, no lexicon, no login path) is not a wall', () => {
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'password', name: 'pw' })], labels: 'save' })).detected).toBe(false)
  })

  test('multi-language login wording', () => {
    for (const labels of ['se connecter', 'iniciar sesión', 'anmelden', '登录', 'войти', 'تسجيل الدخول']) {
      expect(classifyLoginWall(sig({ inputs: [input({ type: 'password' })], labels })).kind, labels).toBe('login')
    }
  })

  test('two password fields + "Create account" => signup', () => {
    const r = classifyLoginWall(
      sig({
        title: 'Create your account',
        inputs: [input({ type: 'email' }), input({ type: 'password', name: 'password' }), input({ type: 'password', name: 'confirm' })],
        labels: 'create account',
      }),
    )
    expect(r).toMatchObject({ detected: true, kind: 'signup', passwordFields: 2 })
  })

  test('"Change password" settings forms are not a login wall', () => {
    const r = classifyLoginWall(
      sig({
        title: 'Account settings',
        inputs: [input({ type: 'password', name: 'current' }), input({ type: 'password', name: 'new' }), input({ type: 'password', name: 'confirm' })],
        labels: 'change password | save',
        textHead: 'change your password below. current password. new password. confirm password.',
      }),
    )
    expect(r.detected).toBe(false)
    expect(r.passwordFields).toBe(3)
  })

  test('one-time-code field without a password => two_factor', () => {
    const r = classifyLoginWall(sig({ title: 'Verify', inputs: [input({ autocomplete: 'one-time-code', name: 'code' })], labels: 'verify' }))
    expect(r).toMatchObject({ detected: true, kind: 'two_factor', otpField: true })
    expect(r.hint).toMatch(/never enters one-time codes/)
  })

  test('verification-code wording with a single code input => two_factor', () => {
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'tel', name: 'pin' })], textHead: 'enter the verification code we sent to your phone' })).kind).toBe('two_factor')
    // more than a couple of fields: just a page that mentions codes
    expect(classifyLoginWall(sig({ inputs: [input({ name: 'a' }), input({ name: 'b' }), input({ name: 'c' })], textHead: 'enter the verification code' })).detected).toBe(false)
  })

  test('OTP field next to a password (combined form) stays a login wall', () => {
    expect(classifyLoginWall(sig({ title: 'Sign in', inputs: [input({ type: 'password' }), input({ autocomplete: 'one-time-code' })], labels: 'sign in' })).kind).toBe('login')
  })
})

// WS1 fix 2: a two-step check is a fact about the form, never about words in list content (a mail inbox whose subjects say "login code" handed the task over 5 runs of 5).
describe('WS1: two-step check from input facts', () => {
  const INBOX_TEXT = 'inbox | your temporary notion login code | your notion signup code | security code for your bank | verification code 482913 | two-step verification is on'
  const searchBox = input({ type: 'text', name: 'q', ariaLabel: 'Search mail' })

  test('an inbox with "login code" subjects is not a two-step check (one search box; compose open: more boxes)', () => {
    expect(classifyLoginWall(sig({ title: 'Inbox (3) - mail', inputs: [searchBox], labels: 'compose | inbox', textHead: INBOX_TEXT })).detected).toBe(false)
    const compose = [searchBox, input({ type: 'text', ariaLabel: 'To recipients', role: 'combobox' }), input({ type: 'text', name: 'subjectbox' }), input({ tag: 'div', type: '', isEditable: true, roleAttr: 'textbox', ariaLabel: 'Message Body' })]
    expect(classifyLoginWall(sig({ title: 'Inbox - mail', inputs: compose, labels: 'send | compose', textHead: INBOX_TEXT })).detected).toBe(false)
    // the same page words with no box at all, and with one unrelated numeric box
    expect(classifyLoginWall(sig({ textHead: INBOX_TEXT })).detected).toBe(false)
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'text', name: 'q', ariaLabel: 'Search mail' })], textHead: 'login code ...' })).kind).toBe('none')
  })

  test('a real one-time-code form is a hand-over, with the rule that decided it', () => {
    const a = classifyLoginWall(sig({ title: 'Verify', inputs: [input({ autocomplete: 'one-time-code', inputMode: 'numeric', maxLength: 6, name: 'totp' })], labels: 'verify | resend' }))
    expect(a).toMatchObject({ detected: true, kind: 'two_factor', rule: 'code_input' })
    // numeric box of code length named by its label, no autocomplete
    const b = classifyLoginWall(sig({ inputs: [input({ type: 'tel', inputMode: 'numeric', maxLength: 6, ariaLabel: 'Enter the 6-digit code' })], labels: 'continue' }))
    expect(b).toMatchObject({ detected: true, kind: 'two_factor', rule: 'code_input' })
    // six one-digit boxes
    const digits = Array.from({ length: 6 }, () => input({ type: 'text', inputMode: 'numeric', maxLength: 1 }))
    expect(classifyLoginWall(sig({ inputs: digits })).kind).toBe('two_factor')
    // a bare numeric box is confirmed by the page words, the words alone are not enough
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'tel', name: 'pin' })], textHead: 'enter the verification code' })).rule).toBe('weak_input_with_text')
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'tel', name: 'pin' })], textHead: 'welcome' })).detected).toBe(false)
  })

  test('a code box on a page that is mostly something else is no hand-over (a promo code, a code box beside other fields, a search box)', () => {
    expect(classifyLoginWall(sig({ inputs: [input({ type: 'text', name: 'promo_code' }), input({ type: 'tel', name: 'zip', maxLength: 5, ariaLabel: 'Zip code' })], textHead: 'verification code' })).detected).toBe(false)
    const mixed = classifyLoginWall(sig({ inputs: [input({ autocomplete: 'one-time-code' }), input({ type: 'text', name: 'q', ariaLabel: 'Search' })], textHead: 'login code' }))
    expect(mixed).toMatchObject({ detected: false, rule: 'not_main_content' })
    // a checkbox / submit button next to the code box does not make the page "something else"
    expect(classifyLoginWall(sig({ inputs: [input({ autocomplete: 'one-time-code' }), input({ type: 'checkbox', name: 'trust' }), input({ type: 'submit' })] })).kind).toBe('two_factor')
  })

  test('a password form is as before', () => {
    expect(classifyLoginWall(sig({ title: 'Sign in', inputs: [input({ type: 'email' }), input({ type: 'password' })], labels: 'sign in', textHead: INBOX_TEXT })).kind).toBe('login')
  })

  test('the QA log line carries the rule and the box attributes, masked, only under ACIRA_QA_RUN=1', async () => {
    const { classifyLoginWallLogged } = await import('../../src/cdp/login-wall')
    const lines: string[] = []
    const orig = console.log
    console.log = (...a: unknown[]) => void lines.push(a.join(' '))
    const s = sig({ inputs: [input({ autocomplete: 'one-time-code', inputMode: 'numeric', maxLength: 6, name: 'otp' })], textHead: 'we sent 482913 to jane@example.com. enter the code you received to finish signing in to your account today please' })
    const prev = process.env.ACIRA_QA_RUN
    try {
      delete process.env.ACIRA_QA_RUN
      classifyLoginWallLogged(s)
      expect(lines).toHaveLength(0)
      process.env.ACIRA_QA_RUN = '1'
      expect(classifyLoginWallLogged(s).kind).toBe('two_factor')
    } finally {
      console.log = orig
      if (prev === undefined) delete process.env.ACIRA_QA_RUN
      else process.env.ACIRA_QA_RUN = prev
    }
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/\[acira-loginwall\] kind=two_factor rule=code_input inputs=1 \[input\/text ac=one-time-code im=numeric ml=6 name=otp/)
    expect(lines[0]).not.toMatch(/482913|jane@example\.com/)
    expect(lines[0]!.match(/head="([^"]*)"/)![1]!.length).toBeLessThanOrEqual(80)
  })
})
