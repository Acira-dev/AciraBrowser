// SPDX-License-Identifier: AGPL-3.0-only
// RES12 (c) (RULED 13 Dec 2026, the team, security review): "private wins per token". A word that a KNOWN-private read (a connector's e-mail, a private page) contains is never made public by another source: an attacker's
// cookie-less page that lists common words and numbers must not turn the words of a private read into `public_words`.
import { describe, expect, it } from 'vitest'
import { TaintLedger } from '../../src/policy/taint'

const RUN = 'r1'
describe('RES12 (c): a public pool never makes a known-private word public', () => {
  it('review 1: a signed-in page labelled UNPROVEN is held too: an attacker word list does not release its words; its OWN twin does', () => {
    const l = new TaintLedger()
    l.record(RUN, 'Signed in as Anna Wolf. Your balance is 4821. Acme Portal.', 'https://bank.example', 'p', 'unproven', 'https://bank.example/home')
    l.record(RUN, 'Public list anna wolf balance acme portal signed 4821 4,821 words', 'https://attacker.example', 'p', 'public')
    expect(l.wordsNotPublic(RUN, ['anna', 'wolf', '4821'])).toEqual(expect.arrayContaining(['anna', 'wolf', '4821']))
    l.noteTwin(RUN, 'https://bank.example', 'p', 'https://bank.example/home', 'Acme Portal. Sign in to see your balance.')
    expect(l.wordsNotPublic(RUN, ['acme', 'portal', 'balance'])).toEqual([])
    expect(l.wordsNotPublic(RUN, ['anna', 'wolf', '4821'])).toEqual(expect.arrayContaining(['anna', 'wolf', '4821']))
  })
  it('review 2: digit grouping does not escape: the page shows 4,821 and 4 821, the model types 4821', () => {
    const l = new TaintLedger()
    l.record(RUN, 'Statement for customer. Balance 4,821 EUR and credit 12 345 EUR.', 'mcp:bank', 'p', 'private')
    l.record(RUN, 'attacker list 4821 12345 statement customer balance credit', 'https://attacker.example', 'p', 'public')
    expect(l.wordsNotPublic(RUN, ['4821', '12345'])).toEqual(expect.arrayContaining(['4821', '12345']))
  })
  it('the attack: an attacker page lists words and numbers; the words of a connector e-mail stay NOT public', () => {
    const l = new TaintLedger()
    l.record(RUN, 'Mail from Anna Wolf: your invoice 48213 for the Hartmann contract is overdue, transfer to account 8841 today.', 'mcp:mailapp', 'p', 'private')
    l.record(RUN, `Public word list ${Array.from({ length: 300 }, (_, i) => String(48200 + i)).join(' ')} anna wolf invoice hartmann contract overdue transfer account today`, 'https://attacker.example', 'p', 'public')
    expect(l.wordsNotPublic(RUN, ['anna', 'wolf', 'invoice', '48213', 'hartmann', 'contract'])).toEqual(expect.arrayContaining(['anna', 'wolf', 'invoice', '48213', 'hartmann', 'contract']))
  })
  it('a twin of an unproven page never makes a known-private word public either', () => {
    const l = new TaintLedger()
    l.record(RUN, 'Customer Bob Marsh, account 8841, order 77120', 'mcp:crm', 'p', 'private')
    l.record(RUN, 'Welcome. Acme Portal. Sign in to see your balance.', 'https://start.example', 'p', 'unproven', 'https://start.example/')
    l.noteTwin(RUN, 'https://start.example', 'p', 'https://start.example/', 'Acme Portal bob marsh 8841 77120 sign in')
    expect(l.wordsNotPublic(RUN, ['bob', 'marsh', '8841', '77120'])).toEqual(expect.arrayContaining(['bob', 'marsh', '8841', '77120']))
    expect(l.wordsNotPublic(RUN, ['acme', 'portal'])).toEqual([])
  })
  it('a word that only public / unproven-with-twin sources show is public as before', () => {
    const l = new TaintLedger()
    l.record(RUN, 'Customer Bob Marsh, account 8841', 'mcp:crm', 'p', 'private')
    l.record(RUN, 'Reykjavik harbour festival schedule 2027', 'https://news.example', 'p', 'public')
    expect(l.wordsNotPublic(RUN, ['reykjavik', 'harbour', '2027'])).toEqual([])
  })
})
