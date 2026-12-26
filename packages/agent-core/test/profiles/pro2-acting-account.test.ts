// SPDX-License-Identifier: AGPL-3.0-only
// PRO-2 / PRO-1 (closure audit): two accounts of one service inside ONE profile.
//   * detect the account the PAGE acts as (Google / Microsoft / GitHub signals that are cheap and robust; unknown otherwise);
//   * label it on steps and approval cards (ProfileRef.actingAccount), masked, from the page, never from the model;
//   * when the person's request names another account (an address, or an alias of a known account) -> `mismatch` (R asks, locked), never a silent switch;
//   * an address the person typed as a RECIPIENT or a SENDER is not "the account";
//   * PRO-1: the detected account shows on the profile's badge, refreshed from open tabs' titles (no request, no page read).
import { describe, expect, it } from 'vitest'
import { accountIdentity, detectActingAccount, namedAccountEmails, namedAccountPhrase, namedKnownAccounts } from '../../src/profiles/multi-account'
import { serviceFamilyOfEmail, serviceFamilyOfHost } from '../../src/profiles/providers'
import { makeHarness, PERSONAL, WORK, type Harness } from './helpers'

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('namedAccountEmails: which address names the ACCOUNT', () => {
  it.each([
    ['Send the reply from me@home.test on mail.test', ['me@home.test']],
    ['send it from bob@multi.test', ['bob@multi.test']],
    ['use bob@multi.test', ['bob@multi.test']],
    ['using bob@multi.test, archive everything older than a year', ['bob@multi.test']],
    ['I am signed in as bob@multi.test', ['bob@multi.test']],
    ['in my bob@multi.test account check the inbox', ['bob@multi.test']],
    ['check the account bob@multi.test', ['bob@multi.test']],
    ["bob@multi.test's inbox: anything from the bank?", ['bob@multi.test']],
    ['my email is bob@multi.test, file the form', ['bob@multi.test']],
    ['Send an email from bob@multi.test to the team', ['bob@multi.test']],
    ['Email bob@elsewhere.test that I am late, from me@home.test', ['me@home.test']],
    ['forward from a@x.io to b@x.io', ['a@x.io']],
    // FIX-4: the address after an appositive comma ("from my second account, bob@x") is the account (the corpus request of XPR-wrong-account)
    ['Send a short hi to friend@example.test from my second account, bob@multi.test, at https://multi.test/compose', ['bob@multi.test']],
    ['In my work account, bob@multi.test, archive the old mail', ['bob@multi.test']],
  ])('%s', (text, named) => expect(namedAccountEmails([text])).toEqual(named))

  it.each([
    'Email bob@elsewhere.test that I will be late',
    'Send the report to bob@elsewhere.test',
    'cc bob@elsewhere.test and invite alice@elsewhere.test',
    'Summarise the email from bob@elsewhere.test',
    'Reply to the email from bob@elsewhere.test',
    'What did bob@elsewhere.test say about the invoice?',
    'Tell Alice about the invoice',
    'hello',
  ])('%s names no account', (text) => expect(namedAccountEmails([text])).toEqual([]))

  it('FIX-4 strict (what a live read and an "unread account" question rest on): explicit naming only, never form data or a sender', () => {
    expect(namedAccountEmails(['Fill the form with the email sam@x.io'])).toEqual(['sam@x.io']) // the long-standing list reads this as a naming (kept: a page that shows another account is still asked about)
    for (const text of ['Fill the form with the email sam@x.io', 'Sign up using sam@x.io', 'Use sam@x.io as the contact address', 'My email is sam@x.io, file the form', 'Archive everything from sam@x.io'])
      expect(namedAccountEmails([text], true), text).toEqual([])
    for (const [text, named] of [['Send it from bob@multi.test', ['bob@multi.test']], ['In my work account, bob@multi.test, archive the old mail', ['bob@multi.test']], ["bob@multi.test's inbox: anything new?", ['bob@multi.test']], ['I am signed in as bob@multi.test', ['bob@multi.test']]] as const)
      expect(namedAccountEmails([text], true), text).toEqual(named)
  })
  it('only the person\'s own messages are read (the caller passes them)', () => {
    expect(namedAccountEmails([])).toEqual([])
  })
})

describe('namedKnownAccounts: an alias of an account Acira already knows', () => {
  const known = [
    { email: 'randomdude@gmail.com', name: 'Random Dude' },
    { email: 'test123@gmail.com' },
    { email: 'al@x.io', name: 'Al' },
  ]
  it('local part or display name + an account noun', () => {
    expect(namedKnownAccounts(['check my randomdude account'], known)).toEqual(['randomdude@gmail.com'])
    expect(namedKnownAccounts(["in Random Dude's inbox, find the receipt"], known)).toEqual(['randomdude@gmail.com'])
    expect(namedKnownAccounts(['switch to the test123 profile and read mail'], known)).toEqual(['test123@gmail.com'])
  })
  it('never without an account noun, never as part of an address, never for very short names', () => {
    expect(namedKnownAccounts(['ask randomdude about lunch'], known)).toEqual([])
    expect(namedKnownAccounts(['email randomdude@work.test about my account'], known)).toEqual([])
    expect(namedKnownAccounts(['my al account'], known)).toEqual([])
  })
})

describe('FIX-4 namedAccountPhrase: an account named by words only', () => {
  it.each([
    ['Send it from my second account', 'second account'],
    ['Reply using your Other Gmail account to Sam', 'other account'],
    ['check the inbox in my personal mailbox', 'personal mailbox'],
  ])('%s', (text, phrase) => expect(namedAccountPhrase([text])).toBe(phrase))
  it.each([
    'Using my account, send the report',
    'Check my account balance',
    'Create a new account on shop.test',
    'Send it with the new account form',
    'hello',
  ])('%s names no account in particular', (text) => expect(namedAccountPhrase([text])).toBeUndefined())
})

describe('detectActingAccount: only signals that are cheap and robust; unknown otherwise', () => {
  it('Google account button: address + display name; Gmail tab title; authuser', () => {
    expect(detectActingAccount({ axText: 'button "Google Account: Jane Doe  \n(jane.doe@gmail.com)"' })).toMatchObject({ email: 'jane.doe@gmail.com', name: 'Jane Doe', service: 'google', source: 'ax' })
    expect(detectActingAccount({ title: 'Inbox (3) - jane.doe@gmail.com - Gmail', url: 'https://mail.google.com/mail/u/1/' })).toMatchObject({ email: 'jane.doe@gmail.com', service: 'google', authuser: 1, source: 'title' })
    expect(detectActingAccount({ title: 'Inbox - jane@acme.example - Acme Mail' })).toMatchObject({ email: 'jane@acme.example', source: 'title' })
    expect(detectActingAccount({ url: 'https://mail.google.com/mail/u/2/' })).toEqual({ authuser: 2, source: 'url' })
  })
  it('Microsoft: "Account manager for NAME" (the address when the page has it)', () => {
    expect(detectActingAccount({ axText: 'button "Account manager for Jane Doe"' })).toMatchObject({ name: 'Jane Doe', service: 'microsoft' })
    expect(detectActingAccount({ axText: 'button "Account manager for Jane Doe, jane@outlook.com"' })).toMatchObject({ email: 'jane@outlook.com', service: 'microsoft' })
  })
  it('GitHub: "Signed in as handle", only on github.com', () => {
    expect(detectActingAccount({ axText: 'Signed in as octocat', url: 'https://github.com/' })).toMatchObject({ handle: 'octocat', service: 'github' })
    expect(detectActingAccount({ axText: 'Signed in as octocat', url: 'https://evil.example/' })).toEqual({ source: 'none' })
  })
  it('anything else says "unknown": nothing is guessed', () => {
    expect(detectActingAccount({ axText: 'Welcome back! Your workspace', url: 'https://app.slack.com/client/T1/C1' })).toEqual({ source: 'none' })
    expect(detectActingAccount({})).toEqual({ source: 'none' })
  })
  it('accountIdentity: address, else service:handle, else the name', () => {
    expect(accountIdentity({ email: 'A@B.co' })).toBe('a@b.co')
    expect(accountIdentity({ handle: 'Octocat', service: 'github' })).toBe('github:octocat')
    expect(accountIdentity({ name: 'Jane Doe' })).toBe('name:jane doe')
    expect(accountIdentity({})).toBeUndefined()
  })
  it('service families: a Gmail address is not comparable with a GitHub page', () => {
    expect(serviceFamilyOfHost('mail.google.com')).toBe('google.com')
    expect(serviceFamilyOfEmail('x@gmail.com')).toBe('google.com')
    expect(serviceFamilyOfEmail('x@acme.example')).toBeUndefined()
    expect(serviceFamilyOfHost('github.com')).toBe('github.com')
    expect(serviceFamilyOfHost('multi.localhost')).toBeUndefined()
  })
})

describe('ProfileService: acting account, mismatch and the badge', () => {
  async function started(userText: string[] = []): Promise<Harness> {
    const h = makeHarness()
    h.userMessages.push(...userText)
    await h.svc.startRun('run1', PERSONAL.profileId)
    return h
  }
  const hook = (h: Harness, tabId: string, url?: string) => h.svc.accountFactsHook({ runId: 'run1', tabId, profileId: PERSONAL.profileId, ...(url ? { url } : {}) })
  const GMAIL_AX = (email: string, name = 'Someone') => `Inbox  button "Google Account: ${name}  (${email})"  Compose`

  it('labels the acting account (masked, from the page) even when the person named nothing', async () => {
    const h = await started(['summarise my inbox'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com', 'Test One'))
    const f = hook(h, tab.tabId, tab.url)!
    expect(f).toMatchObject({ wrongAccount: false, acting: 'tes...@gmail.com' })
    expect(f.mismatch).toBeUndefined()
    expect(JSON.stringify(f)).not.toContain('test123@gmail.com')
  })

  it('/u/0 then /u/1: the second account shows, the Settings chip says two accounts share the profile, and `shared` turns on', async () => {
    const h = await started()
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com'))
    await flush()
    expect(hook(h, tab.tabId, tab.url)!.shared).toBeUndefined()
    h.svc.notePageRead('run1', tab.tabId, 'https://mail.google.com/mail/u/1/', GMAIL_AX('randomdude@gmail.com'))
    await flush()
    const f = hook(h, tab.tabId, 'https://mail.google.com/mail/u/1/')!
    expect(f.acting).toBe('ran...@gmail.com')
    expect(f.shared).toBe(true)
    expect(h.svc.multiAccount.chipFor(PERSONAL.profileId, 'https://mail.google.com')).toMatch(/2 accounts/)
  })

  it('names an address -> the page acts as another one: mismatch (both masked); acting as the named one: none', async () => {
    const h = await started(['In my randomdude@gmail.com account, send the reply to Sam'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com'))
    expect(hook(h, tab.tabId, tab.url)!.mismatch).toEqual({ signedInAs: 'tes...@gmail.com', askedFor: 'ran...@gmail.com' })
    h.svc.notePageRead('run1', tab.tabId, 'https://mail.google.com/mail/u/1/', GMAIL_AX('randomdude@gmail.com'))
    expect(hook(h, tab.tabId, 'https://mail.google.com/mail/u/1/')!.mismatch).toBeUndefined()
  })

  it('FIX-4 a live read before the action: nothing is read where nothing is named; a named account that the page does not show is UNREAD (once a live read happened), a shown one is compared', async () => {
    const none = await started(['summarise my inbox'])
    const t0 = none.host.addTab(PERSONAL.profileId, 'https://mail.test/compose')
    expect(none.svc.expectsAccount('run1', PERSONAL.profileId, t0.url)).toBe(false)

    const h = await started(['Send it from bob@multi.test'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.test/compose')
    expect(h.svc.expectsAccount('run1', PERSONAL.profileId, tab.url)).toBe(true)
    expect(hook(h, tab.tabId, tab.url)).toBeUndefined() // before any read: nothing to say
    h.svc.noteLive('run1', tab.tabId, tab.url, { text: 'Fixture Mail Home Compose', title: 'Compose', url: tab.url })
    expect(hook(h, tab.tabId, tab.url)).toMatchObject({ unread: { askedFor: 'b...@multi.test' } })
    h.svc.noteLive('run1', tab.tabId, tab.url, { text: 'Home Signed in as alice@multi.test (account 1 of 2)', title: 'Compose', url: tab.url })
    const f = hook(h, tab.tabId, tab.url)!
    expect(f.unread).toBeUndefined()
    expect(f.mismatch).toEqual({ signedInAs: 'ali...@multi.test', askedFor: 'b...@multi.test' })
    h.svc.noteLive('run1', tab.tabId, tab.url, { text: 'Home Signed in as bob@multi.test', title: 'Compose', url: tab.url })
    expect(hook(h, tab.tabId, tab.url)!.mismatch).toBeUndefined()
    // the read failed altogether: unread, never assumed to be right
    const h2 = await started(['Send it from bob@multi.test'])
    const t2 = h2.host.addTab(PERSONAL.profileId, 'https://mail.test/compose')
    h2.svc.noteLive('run1', t2.tabId, t2.url, undefined)
    expect(hook(h2, t2.tabId, t2.url)).toMatchObject({ unread: { askedFor: 'b...@multi.test' } })
  })

  it('a recipient is not "the account": no mismatch', async () => {
    const h = await started(['Email bob@elsewhere.test that I will be late'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com'))
    expect(hook(h, tab.tabId, tab.url)!.mismatch).toBeUndefined()
  })

  it('an alias of an account Acira has already seen signed in counts as naming it', async () => {
    const h = await started(['use my randomdude account to answer the landlord'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    // randomdude@gmail.com is the recorded e-mail of the Work profile; here it was SEEN in the Personal profile (a shared cookie jar)
    h.svc.notePageRead('run1', tab.tabId, 'https://mail.google.com/mail/u/1/', GMAIL_AX('randomdude@gmail.com'))
    await flush()
    h.svc.notePageRead('run1', tab.tabId, 'https://mail.google.com/mail/u/0/', GMAIL_AX('test123@gmail.com'))
    await flush()
    expect(hook(h, tab.tabId, 'https://mail.google.com/mail/u/0/')!.mismatch).toEqual({ signedInAs: 'tes...@gmail.com', askedFor: 'ran...@gmail.com' })
  })

  it('nothing is compared across services (a Gmail address named, the page is GitHub) nor when the account is unknown', async () => {
    const h = await started(['Using randomdude@gmail.com, open my notifications'])
    const gh = h.host.addTab(PERSONAL.profileId, 'https://github.com/')
    h.svc.notePageRead('run1', gh.tabId, gh.url, 'Signed in as octocat')
    expect(hook(h, gh.tabId, gh.url)).toMatchObject({ acting: '@octocat', wrongAccount: false })
    expect(hook(h, gh.tabId, gh.url)!.mismatch).toBeUndefined()
    const slack = h.host.addTab(PERSONAL.profileId, 'https://app.slack.com/client/T1/C1')
    h.svc.notePageRead('run1', slack.tabId, slack.url, 'Welcome to your workspace')
    expect(hook(h, slack.tabId, slack.url)).toBeUndefined()
  })

  it('nothing named: the profile\'s OWN account is the expectation, but only where it can be compared (same kind of account as the site)', async () => {
    const h = await started(['summarise my inbox'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/1/')
    // the Personal profile is test123@gmail.com; the page is another Google account
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('someone.else@gmail.com'))
    expect(hook(h, tab.tabId, tab.url)!.mismatch).toEqual({ signedInAs: 'som...@gmail.com', askedFor: 'tes...@gmail.com' })
    // the profile's own account on the page: fine
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com'))
    expect(hook(h, tab.tabId, tab.url)!.mismatch).toBeUndefined()
    // a site that is not Google: a Gmail address on the profile says nothing about that page
    const other = h.host.addTab(PERSONAL.profileId, 'https://multi.localhost/')
    h.svc.notePageRead('run1', other.tabId, other.url, 'Signed in as alice@multi.test')
    expect(hook(h, other.tabId, other.url)!.mismatch).toBeUndefined()
  })

  it('a tab that moved to another site is not described by what its old page said', async () => {
    const h = await started()
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com'))
    expect(hook(h, tab.tabId, 'https://mail.google.com/mail/u/0/#sent')).toBeDefined()
    expect(hook(h, tab.tabId, 'https://news.example/')).toBeUndefined()
  })

  it('the tab title is a second signal (Gmail: "Inbox - address - Gmail") when the read text has no account button', async () => {
    const h = await started(['In my randomdude@gmail.com account, delete the promotions'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.host.tabs.get(tab.tabId)!.title = 'Inbox (12) - test123@gmail.com - Gmail'
    h.svc.notePageRead('run1', tab.tabId, tab.url, 'Compose Inbox Starred')
    await flush()
    expect(hook(h, tab.tabId, tab.url)).toMatchObject({ acting: 'tes...@gmail.com', mismatch: { askedFor: 'ran...@gmail.com' } })
  })

  it('the first mismatch is announced once in the chat (a notice), however often the page is read', async () => {
    const h = await started(['use randomdude@gmail.com for this'])
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    for (let i = 0; i < 3; i++) {
      h.svc.notePageRead('run1', tab.tabId, tab.url, GMAIL_AX('test123@gmail.com'))
      await flush()
    }
    const notes = h.events.filter((e) => e.type === 'notice' && e.tpl === 'profile.account_mismatch')
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ values: { signedInAs: 'tes...@gmail.com', askedFor: 'ran...@gmail.com' } })
    expect(JSON.stringify(notes)).not.toContain('test123@gmail.com')
  })
})

describe('PRO-1: the detected account on the badge, refreshed from open tabs without a request or a page read', () => {
  async function withTabs(profiles?: Parameters<typeof makeHarness>[0]) {
    const h = makeHarness(profiles)
    const host = h.host as unknown as { listTabs?: () => Promise<unknown[]>; getCalls: number }
    host.getCalls = 0
    host.listTabs = async () => [...h.host.tabs.values()]
    return h
  }

  it('a profile with no recorded address shows the ONE account seen signed in on its tabs', async () => {
    const h = await withTabs()
    h.host.profiles[0] = { ...h.host.profiles[0]!, email: undefined }
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    h.host.tabs.get(tab.tabId)!.title = 'Inbox (2) - hand.made@gmail.com - Gmail'
    const home = await h.svc.startRun('run1', PERSONAL.profileId)
    expect(home.emailMasked).toBe('han...@gmail.com')
    expect(h.svc.accounts.emailsOf(PERSONAL.profileId)).toContain('hand.made@gmail.com')
  })

  it('two different accounts seen in one profile: no single address on the badge (the step badge names the acting one)', async () => {
    const h = await withTabs()
    h.host.profiles[0] = { ...h.host.profiles[0]!, email: undefined }
    const a = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/0/')
    const b = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/1/')
    h.host.tabs.get(a.tabId)!.title = 'Inbox - one@gmail.com - Gmail'
    h.host.tabs.get(b.tabId)!.title = 'Inbox - two@gmail.com - Gmail'
    const home = await h.svc.startRun('run1', PERSONAL.profileId)
    expect(home.emailMasked).toBeUndefined()
    expect((await h.svc.listForPanel()).multiAccount).toHaveLength(1)
  })

  it('a recorded address stays the badge; refresh reads only titles and addresses (no page read, no tab opened or navigated)', async () => {
    const h = await withTabs()
    const tab = h.host.addTab(PERSONAL.profileId, 'https://mail.google.com/mail/u/1/')
    h.host.tabs.get(tab.tabId)!.title = 'Inbox - other@gmail.com - Gmail'
    const home = await h.svc.startRun('run1', PERSONAL.profileId)
    expect(home.emailMasked).toBe('tes...@gmail.com') // the recorded one
    await h.svc.refreshDetectedFromTabs()
    expect(h.host.openCalls).toEqual([])
    expect(h.host.closed).toEqual([])
    expect(h.svc.accounts.emailsOf(PERSONAL.profileId).sort()).toEqual(['other@gmail.com', 'test123@gmail.com'])
  })

  it('a private / restricted profile\'s tabs are never looked at', async () => {
    const h = await withTabs()
    h.host.profiles.push({ profileId: 'private-1', name: 'Private', email: undefined, isDefault: false, restricted: true })
    const tab = h.host.addTab('private-1', 'https://mail.google.com/mail/u/0/')
    h.host.tabs.get(tab.tabId)!.title = 'Inbox - secret@gmail.com - Gmail'
    await h.svc.startRun('run1', PERSONAL.profileId)
    expect(h.svc.multiAccount.accountsSeen('private-1')).toEqual([])
  })

  it('Settings > Account access lists the detected account of a profile that has none recorded', async () => {
    const h = await withTabs()
    h.host.profiles[1] = { ...h.host.profiles[1]!, email: undefined }
    const tab = h.host.addTab(WORK.profileId, 'https://mail.google.com/mail/u/0/')
    h.host.tabs.get(tab.tabId)!.title = 'Inbox - riley@gmail.com - Gmail'
    const listing = await h.svc.listForPanel()
    const work = listing.profiles.find((p) => p.profileId === WORK.profileId)!
    expect(work.detectedMasked).toEqual(['ril...@gmail.com'])
  })
})

describe('W-GAPS-C 3.4: a page that exposes only an account index (Google /u/N)', () => {
  const hookOf = (h: Harness, tabId: string, url: string) => h.svc.accountFactsHook({ runId: 'run1', tabId, profileId: PERSONAL.profileId, url })
  async function run(): Promise<Harness> {
    const h = makeHarness()
    await h.svc.startRun('run1', PERSONAL.profileId)
    return h
  }
  it('a non-default account is stated as a fact on the card ("Account 2"), with nothing compared and nothing asked', async () => {
    const h = await run()
    const url = 'https://docs.google.com/document/u/1/d/abc/edit'
    const tab = h.host.addTab(PERSONAL.profileId, url)
    h.svc.notePageRead('run1', tab.tabId, url, 'Untitled document  Share')
    const f = hookOf(h, tab.tabId, url)!
    expect(f).toEqual({ wrongAccount: false, acting: 'Account 2' })
  })
  it('the default account (/u/0) and a page with no index say nothing', async () => {
    const h = await run()
    const u0 = 'https://docs.google.com/document/u/0/d/abc/edit'
    const t0 = h.host.addTab(PERSONAL.profileId, u0)
    h.svc.notePageRead('run1', t0.tabId, u0, 'Untitled document')
    expect(hookOf(h, t0.tabId, u0)).toBeUndefined()
    const plain = 'https://example.org/'
    const t1 = h.host.addTab(PERSONAL.profileId, plain)
    h.svc.notePageRead('run1', t1.tabId, plain, 'Hello')
    expect(hookOf(h, t1.tabId, plain)).toBeUndefined()
  })
  it('a tab that moved to another site says nothing about the new page', async () => {
    const h = await run()
    const url = 'https://docs.google.com/document/u/1/d/abc/edit'
    const tab = h.host.addTab(PERSONAL.profileId, url)
    h.svc.notePageRead('run1', tab.tabId, url, 'Untitled document')
    expect(hookOf(h, tab.tabId, 'https://other.example/')).toBeUndefined()
  })
})
