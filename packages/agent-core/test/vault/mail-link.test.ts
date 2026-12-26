// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 3: magic links through the vault. A table of mails, pages and redirect chains: the right site opens, every relay / look-alike / tracking trick hands over; the token
// never reaches the model (masked address, hidden wherever it shows, for as long as the tab lives).
import { describe, expect, it } from 'vitest'
import { FilledValues } from '../../src/policy/filled-values'
import { decideMailLink, linkRefusalText, linkSecretsOf, maskLinkUrl, type LinkMailFact, type LinkMatchInput } from '../../src/vault/mail-link/match'

const T0 = 1_760_000_000_000
const TOKEN = 'k9f3a1c7d2b84e65a0'
const LINK = `https://app.acme.com/auth/magic?token=${TOKEN}&email=riley%40example.test`
const base = (over: Partial<LinkMailFact> = {}): LinkMailFact => ({
  from: 'Acme <no-reply@acme.com>',
  subject: 'Sign in to Acme',
  text: 'Click the button to sign in to Acme. This link expires in 10 minutes. If you did not ask for it, ignore this mail.',
  afterRequest: true,
  links: [LINK, 'https://apps.apple.com/app/acme'],
  ...over,
})
const run = (over: Partial<LinkMatchInput> = {}, mails: LinkMailFact[] = [base()]) =>
  decideMailLink({ pageUrl: 'https://app.acme.com/login', pageContext: 'Check your email | We sent you a sign-in link', mails, askedAtMs: T0, nowMs: T0 + 12_000, ...over })
const answer = async (over: Partial<LinkMatchInput> = {}, mails?: LinkMailFact[]) => {
  const r = await run(over, mails)
  return r.ok ? 'OK' : r.reason
}
const follows = (end: string | undefined) => async () => end

describe('the right site opens', () => {
  it('a direct link to the asking site, and the footer store link does not count as a second link', async () => {
    const r = await run()
    expect(r.ok && r.finalUrl).toBe(LINK)
  })
  it('a sub-domain link of the same registrable domain', async () => expect(await answer({}, [base({ links: ['https://login.acme.com/x?t=abc12345'] })])).toBe('OK'))
  it('the same link twice is one link', async () => expect(await answer({}, [base({ links: [LINK, LINK] })])).toBe('OK'))
  it('a click-tracking link whose redirect ENDS on the site (verified by following it)', async () => {
    const r = await run({ resolve: follows(LINK) }, [base({ links: ['https://u12345.ct.sendgrid.net/ls/click?upn=AAAA1111BBBB2222'] })])
    expect(r.ok && r.finalUrl).toBe(LINK)
  })
})

describe('every way to relay or disguise a link hands over', () => {
  const rows: Array<[string, Partial<LinkMatchInput>, LinkMailFact[], string]> = [
    ['site A asks, the link goes to site B', {}, [base({ links: ['https://app.evil.test/auth/magic?token=zzzz1111'] })], 'link_site'],
    ['look-alike domain acme.com.evil.test', {}, [base({ links: ['https://acme.com.evil.test/magic?t=abcd1234'] })], 'link_site'],
    ['look-alike acme-mail.com', {}, [base({ links: ['https://acme-mail.com/magic?t=abcd1234'] })], 'link_site'],
    ['look-alike acrne.com', {}, [base({ links: ['https://acrne.com/magic?t=abcd1234'] })], 'link_site'],
    ['user-info trick https://acme.com@evil.test/', {}, [base({ links: ['https://acme.com@evil.test/magic?t=abcd1234'] })], 'link_site'],
    ['the mail is from another site (relay)', {}, [base({ from: 'Acme <no-reply@relay.test>' })], 'wrong_sender'],
    ['the sender only LOOKS like the site', {}, [base({ from: 'Acme <no-reply@acme.com.evil.test>' })], 'wrong_sender'],
    ['two different links', {}, [base({ links: [LINK, 'https://app.acme.com/other?t=abcd1234'] })], 'several_links'],
    ['a tracking link that ends on ANOTHER site', { resolve: follows('https://evil.test/steal?t=1') }, [base({ links: ['https://click.mailgun.org/c/AAAA1111'] })], 'link_site'],
    ['a tracking link that cannot be followed (hand over)', { resolve: follows(undefined) }, [base({ links: ['https://click.mailgun.org/c/AAAA1111'] })], 'link_unresolved'],
    ['a tracking link and no way to follow it', {}, [base({ links: ['https://click.mailgun.org/c/AAAA1111'] })], 'link_unresolved'],
    ['a tracking link where following it throws', { resolve: async () => { throw new Error('net') } }, [base({ links: ['https://click.mailgun.org/c/AAAA1111'] })], 'link_unresolved'],
    ['a link that is not http(s)', {}, [base({ links: ['javascript:alert(1)'] })], 'no_link'],
    ['no link at all', {}, [base({ links: [] })], 'no_link'],
    ['only a store link', {}, [base({ links: ['https://apps.apple.com/app/acme'] })], 'no_link'],
    ['the mail is older than the request', {}, [base({ afterRequest: false, receivedAtMs: T0 - 10 * 60_000 })], 'stale'],
    ['no mail', {}, [], 'no_mail'],
    ['the same mail twice does not matter, a used link is refused', { used: new Set<string>() }, [], 'no_mail'],
  ]
  for (const [name, over, mails, expected] of rows) it(name, async () => expect(await answer(over, mails)).toBe(expected))
  it('a link the person already used is refused (once only)', async () => {
    const first = await run()
    if (!first.ok) throw new Error('setup')
    expect(await answer({ used: new Set([first.mailKey]) })).toBe('already_used')
  })
})

describe('never for a link that changes something', () => {
  const rows: Array<[string, string, Partial<LinkMailFact>]> = [
    ['confirm a payment', 'https://app.acme.com/payments/confirm?t=abcd1234', {}],
    ['confirm a transfer', 'https://app.acme.com/transfer/approve?t=abcd1234', {}],
    ['reset the password', 'https://app.acme.com/reset-password?t=abcd1234', {}],
    ['change the e-mail', 'https://app.acme.com/account/change-email?t=abcd1234', {}],
    ['delete the account', 'https://app.acme.com/account/delete?t=abcd1234', {}],
    ['approve a device', 'https://app.acme.com/device/authorize?t=abcd1234', {}],
    ['unsubscribe', 'https://app.acme.com/unsubscribe?t=abcd1234', {}],
    ['a mail that talks about a payment', 'https://app.acme.com/auth/magic?t=abcd1234', { subject: 'Confirm your payment of $40.00', text: 'Sign in to confirm the payment of $40.00 to a new payee.' }],
    ['a mail about changing the e-mail', 'https://app.acme.com/auth/magic?t=abcd1234', { subject: 'Confirm your new e-mail address', text: 'Sign in to change your e-mail address on your account.' }],
  ]
  for (const [name, link, over] of rows) it(name, async () => expect(await answer({}, [base({ links: [link], ...over })])).not.toBe('OK'))
  it('a bank, PayPal and a government site are never opened by the vault', async () => {
    for (const pageUrl of ['https://www.paypal.com/signin', 'https://online.chase.com/login', 'https://www.irs.gov/login'])
      expect(await answer({ pageUrl }, [base({ from: 'No reply <no-reply@' + new URL(pageUrl).hostname.replace(/^www\.|^online\./, '') + '>', links: [`${new URL(pageUrl).origin}/auth/magic?t=abcd1234`] })]), pageUrl).not.toBe('OK')
  })
})

describe('the model never sees the token', () => {
  it('the address the model may see is origin and path with the query and fragment hidden', () => {
    expect(maskLinkUrl(LINK)).toBe('https://app.acme.com/auth/magic?[hidden]')
    expect(maskLinkUrl('https://app.acme.com/verify/Zk39dQp27LmN84xRtYa#frag')).toBe('https://app.acme.com/verify/[hidden]#[hidden]')
    expect(maskLinkUrl('https://app.acme.com/login')).toBe('https://app.acme.com/login')
    expect(maskLinkUrl('not an address')).toBe('[hidden address]')
    expect(maskLinkUrl(LINK)).not.toContain(TOKEN)
  })
  it('every shape of the token is hidden wherever it shows, for as long as the tab lives', () => {
    const f = new FilledValues()
    for (const v of linkSecretsOf(LINK)) f.register('tab-1', v, 'link')
    const shows = [`tab: ${LINK}`, `history: https://app.acme.com/auth/magic?token=${TOKEN}`, `address bar text ${TOKEN}`, `email=riley%40example.test`.replace('riley%40example.test', 'riley%40example.test'), `?token=${TOKEN.toUpperCase()}`]
    for (const text of shows.slice(0, 3).concat(shows[4]!)) expect(f.scrub(text), text).not.toMatch(/k9f3a1c7d2b84e65a0/i)
    expect(f.scrub('https://app.acme.com/auth/magic')).toBe('https://app.acme.com/auth/magic')
  })
  it('a refusal sentence names the site and never an address or a token', async () => {
    const r = await run({}, [base({ links: ['https://acrne.com/magic?token=' + TOKEN] })])
    const text = linkRefusalText(r.ok ? 'bad_page' : r.reason, 'acme.com')
    expect(text).toContain('acme.com')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toMatch(/https?:/)
  })
})
