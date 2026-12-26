// SPDX-License-Identifier: AGPL-3.0-only
// 21 section 5 case 26: two accounts in one profile. wrong_account, account switches, the Settings chip.
import { describe, expect, it } from 'vitest'
import { accountFacts, authuserOf, extractActingAccount, extractEmails, hashAccount, looksLikeAccountSwitch, MultiAccountTracker, taskNamedEmails } from '../../src/profiles/multi-account'
import { SAME_PROFILE_MULTI_ACCOUNT_CHIP } from '../../src/profiles/templates'

const GOOGLE_AX = 'button "Google Account: Jane Doe  \n(jane.doe@gmail.com)"'

describe('extractActingAccount', () => {
  it('Google account button label', () => {
    expect(extractActingAccount({ axText: GOOGLE_AX })).toEqual({ email: 'jane.doe@gmail.com', source: 'ax' })
  })
  it('"Signed in as" and "Account:" banners (the multi-account fixture)', () => {
    expect(extractActingAccount({ axText: 'Signed in as alice@multi.test (account 1 of 2)' }).email).toBe('alice@multi.test')
    expect(extractActingAccount({ axText: 'Logged in as: Bob@Multi.Test' }).email).toBe('bob@multi.test')
    expect(extractActingAccount({ axText: 'Current account: carol@x.org' }).email).toBe('carol@x.org')
  })
  it('authuser from the query or the /u/N/ path; combined with the AX email', () => {
    expect(authuserOf('https://mail.google.com/mail/u/1/#inbox')).toBe(1)
    expect(authuserOf('https://multi.localhost/?authuser=1')).toBe(1)
    expect(authuserOf('https://x.test/?authuser=abc')).toBeUndefined()
    expect(extractActingAccount({ url: 'https://mail.google.com/mail/u/2/' })).toEqual({ authuser: 2, source: 'url' })
    expect(extractActingAccount({ axText: GOOGLE_AX, url: 'https://mail.google.com/?authuser=1' })).toEqual({ email: 'jane.doe@gmail.com', authuser: 1, source: 'ax' })
  })
  it('nothing recognisable', () => {
    expect(extractActingAccount({ axText: 'Welcome', url: 'https://x.test/' })).toEqual({ source: 'none' })
    expect(extractActingAccount({})).toEqual({ source: 'none' })
  })
  it('extractEmails dedupes and lower-cases', () => {
    expect(extractEmails('A@x.io, a@X.io and b@y.org.')).toEqual(['a@x.io', 'b@y.org'])
    expect(extractEmails(undefined)).toEqual([])
  })
})

describe('wrong_account (floor F5 input)', () => {
  it('task names account 2 while the page acts as account 1: wrong_account', () => {
    const f = accountFacts({ axText: 'Signed in as alice@multi.test (account 1 of 2)', url: 'https://multi.localhost/', userMessages: ['Send the report from bob@multi.test to the team'] })
    expect(f.wrong_account).toBe(true)
    expect(f.acting_account_email).toBe('alice@multi.test')
    expect(f.acting_account_hash).toBe(hashAccount('alice@multi.test'))
    expect(f.task_named_emails).toEqual(['bob@multi.test'])
    expect(f.acting_known).toBe(true)
  })
  it('page acts as the named account: fine', () => {
    expect(accountFacts({ axText: 'Signed in as bob@multi.test', userMessages: ['use bob@multi.test'] }).wrong_account).toBe(false)
  })
  it('task names no email: nothing to compare', () => {
    const f = accountFacts({ axText: 'Signed in as alice@multi.test', userMessages: ['send the report'] })
    expect(f.wrong_account).toBe(false)
    expect(f.task_named_emails).toEqual([])
  })
  it('acting account unknown: not flagged, but known=false so D can decide', () => {
    const f = accountFacts({ axText: 'Welcome', userMessages: ['use bob@multi.test'] })
    expect(f.wrong_account).toBe(false)
    expect(f.acting_known).toBe(false)
    expect(f.acting_account_hash).toBeUndefined()
  })
  it('several emails named: any of them is acceptable', () => {
    const msgs = ['forward from a@x.io to b@x.io']
    expect(accountFacts({ axText: 'Signed in as a@x.io', userMessages: msgs }).wrong_account).toBe(false)
    expect(accountFacts({ axText: 'Signed in as c@x.io', userMessages: msgs }).wrong_account).toBe(true)
  })
  it('only the user\'s own messages name accounts (a page cannot set the expectation)', () => {
    expect(taskNamedEmails(['hello'])).toEqual([])
    expect(taskNamedEmails(['a@b.co', 'A@B.co'])).toEqual(['a@b.co'])
  })
})

describe('account switch (class account_switch: a human decides)', () => {
  it.each(['Switch account', 'Add another account', 'Use another account', 'Choose an account', 'Sign out', 'Log out', 'Change account'])('%s', n => expect(looksLikeAccountSwitch(n)).toBe(true))
  it.each(['Send', 'Compose', 'Inbox', 'Account settings', '', undefined])('%s is not', n => expect(looksLikeAccountSwitch(n as string)).toBe(false))
})

describe('tracker and Settings chip', () => {
  it('notices a switch mid-run and shows the chip only when one profile holds 2+ accounts on one origin', () => {
    const t = new MultiAccountTracker()
    const o = 'https://multi.localhost'
    expect(t.observe('A', o, 'alice@multi.test')).toEqual({ switched: false })
    expect(t.chipFor('A', o)).toBeUndefined()
    expect(t.observe('A', o, 'alice@multi.test')).toEqual({ switched: false })
    expect(t.observe('A', o, 'bob@multi.test')).toEqual({ switched: true, previous: 'alice@multi.test' })
    expect(t.chipFor('A', o)).toBe(SAME_PROFILE_MULTI_ACCOUNT_CHIP)
    expect(t.chipFor('B', o)).toBeUndefined()
    expect(t.accountsSeen('A')).toEqual(['alice@multi.test', 'bob@multi.test'])
    expect(t.observe('A', o, undefined)).toEqual({ switched: false })
  })
})
