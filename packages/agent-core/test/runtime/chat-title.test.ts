// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FA (U3-28, U1-35, U2-09): a chat's title reads as a whole phrase: addresses as hosts, cut at a word, never ending on "on" / "and" / "the".
import { describe, expect, it } from 'vitest'
import { CHAT_TITLE_MAX, chatTitleOf, closeTitle } from '../../src/runtime/chat-title'

describe('chatTitleOf', () => {
  it('keeps a message that is short enough exactly as the person wrote it (an address as its host)', () => {
    expect(chatTitleOf('what is the capital of australia')).toBe('what is the capital of australia')
    expect(chatTitleOf('Read https://www.docs-fx.test:8443/a/b?x=1 and summarise it')).toBe('Read docs-fx.test and summarise it')
    expect(chatTitleOf('Ends on the')).toBe('Ends on the') // the person\'s own words are not edited when nothing was cut
  })

  it('puts the host where the address was, so a cut never leaves "Press the Go button on"', () => {
    const t = chatTitleOf('Press the Go button on http://qua-fx.test:8080/path/to/the/page and tell me what the page says afterwards')
    expect(t.startsWith('Press the Go button on qua-fx.test')).toBe(true)
    expect(t.length).toBeLessThanOrEqual(CHAT_TITLE_MAX)
    expect(t).not.toMatch(/https?:/)
  })

  it('cuts at a word boundary and never ends on a word that needs another one', () => {
    const t = chatTitleOf('what can I cook with eggs, spinach and a bit of leftover rice from yesterday evening please?')
    expect(t.length).toBeLessThanOrEqual(CHAT_TITLE_MAX)
    expect(t).toBe('what can I cook with eggs, spinach and a bit of leftover')
    expect(chatTitleOf('Tell me the balance shown on the page of the bank I use every single day of the week')).toBe('Tell me the balance shown on the page of the bank I use')
    expect(closeTitle('Find the cheapest flight to')).toBe('Find the cheapest flight')
    expect(closeTitle('Find flights from,')).toBe('Find flights')
  })

  it('R101 RA-4: a title is a phrase: the first sentence when it fits, no dangling quantity, the open words of other languages', () => {
    // the Codex run's title was "Summarise the Wikipedia article on the Suez Canal in 5" (cut at 56 letters, mid-phrase)
    expect(chatTitleOf('Summarise the Wikipedia article on the Suez Canal in 5 bullet points.')).toBe('Summarise the Wikipedia article on the Suez Canal')
    expect(chatTitleOf('Open the Wikipedia page on the Suez Canal. Then summarise it in French and send it to my sister please')).toBe('Open the Wikipedia page on the Suez Canal')
    expect(closeTitle('Show me the top 3')).toBe('Show me')
    expect(closeTitle('Find the cheapest flights to Lisbon for 2')).toBe('Find the cheapest flights to Lisbon')
    expect(closeTitle('Tell me about 1869')).toBe('Tell me about 1869') // a year is not a count
    // Arabic and Hebrew: the open words and the Arabic comma / question mark do not end a title
    const ar = chatTitleOf('لخّص مقال ويكيبيديا عن قناة السويس في خمس نقاط ثم أرسل الملخص إلى أخي في')
    expect(ar.length).toBeLessThanOrEqual(CHAT_TITLE_MAX)
    expect(ar.startsWith('لخّص مقال')).toBe(true)
    expect(ar).not.toMatch(/(?:^|s)(?:في|من|إلى|على|عن|مع|ثم|و)$/)
    expect(closeTitle('חפש את המחיר של')).toBe('חפש את המחיר')
    expect(closeTitle('Resume el artículo sobre el canal de Suez en')).toBe('Resume el artículo sobre el canal de Suez')
    expect(closeTitle('كم طول قناة السويس،')).toBe('كم طول قناة السويس')
    // unbroken script: cut at the limit, never beyond it
    expect(chatTitleOf('苏伊士运河'.repeat(30)).length).toBe(CHAT_TITLE_MAX)
  })

  it('hard-cuts text with no spaces and keeps a lone word', () => {
    expect(chatTitleOf('x'.repeat(200)).length).toBe(CHAT_TITLE_MAX)
    expect(closeTitle('Sign in')).toBe('Sign in')
    expect(chatTitleOf('')).toBe('')
  })
})

describe('HUNT2-BROWSE: an address keeps only its site in the title, with or without a scheme', () => {
  it('a scheme-less address loses its path, query, fragment and port', () => {
    expect(chatTitleOf('Summarise docs.example/d/1AbCdEf?token=SECRETVALUE please')).toBe('Summarise docs.example please')
    expect(chatTitleOf('Open reset.example/account/reset?code=123456 for me')).toBe('Open reset.example for me')
    expect(chatTitleOf('Read share.example/f#key=ABCDEF')).toBe('Read share.example')
    expect(chatTitleOf('Check www.shop.example:8443/cart?id=7')).toBe('Check shop.example')
    expect(chatTitleOf('Compare a.example/x?k=1 and b.example/y#z')).toBe('Compare a.example and b.example')
  })
  it('an address with a scheme loses a user name, password, token and any scheme, not only http(s)', () => {
    for (const msg of ['Open https://user:hunter2@docs.example/p?token=SECRETVALUE now', 'Open ftp://user:hunter2@docs.example/p?token=SECRETVALUE now', 'Open wss://docs.example:9/p#key=SECRETVALUE now']) {
      const t = chatTitleOf(msg)
      expect(t, msg).toBe('Open docs.example now')
      expect(t).not.toMatch(/SECRETVALUE|hunter2|user/)
    }
  })
  it('a long message still carries no token after the cut', () => {
    const t = chatTitleOf('Please summarise the long document at docs.example/d/1AbCdEf?token=SECRETVALUE and then list every action item in it for me')
    expect(t).not.toMatch(/SECRETVALUE|token=/)
    expect(t).toContain('docs.example')
  })
  it('a file name with a path is read as an address (a real top-level name can look like a file ending, and its path can hold a key)', () => {
    expect(chatTitleOf('Fix the bug in Node.js/npm today')).toBe('Fix the bug in node.js today')
    expect(chatTitleOf('Read notes.txt/old and report')).toBe('Read notes.txt and report')
    expect(chatTitleOf('Open example.sh/Zx9Qk2Lm7Pw4?token=Zx9Qk2')).toBe('Open example.sh')
  })
  it('what is not an address is left as the person typed it', () => {
    for (const msg of ['Mail bob@example.com/x about it', 'Version v1.2.3/beta is out', 'It costs 3.5/4 stars', 'See e.g. this one', 'Ask about example.com', 'Look at the.house?']) {
      expect(chatTitleOf(msg), msg).toBe(msg)
    }
  })
})

describe('HUNT2-BROWSE: four more shapes of an address in a message (redteam)', () => {
  it('an address broken by a line break is joined first, so no part of it stays', () => {
    expect(chatTitleOf('Summarise https://docs.example/d/abc?to\nken=Zx9Qk2Lm7Pw4')).toBe('Summarise docs.example')
    expect(chatTitleOf('Summarise https://docs.example/d/abc?token=\nZx9Qk2Lm7Pw4')).toBe('Summarise docs.example')
    expect(chatTitleOf('Summarise docs.example/d/abc?token=\r\nZx9Qk2Lm7Pw4 for me')).not.toMatch(/Zx9Qk2|token/)
  })
  it('a line break after a plain word, or after an address with nothing to join, is not touched', () => {
    expect(chatTitleOf('First line\nsecond line')).toBe('First line second line')
    expect(chatTitleOf('Read docs.example\nand tell me')).toBe('Read docs.example and tell me')
  })
  it('only the registrable site shows: a token in a sub-domain never does', () => {
    expect(chatTitleOf('Open https://abc123zx9qk2lm7pw4rt8v.share.example/')).toBe('Open share.example')
    expect(chatTitleOf('Open abc123zx9qk2lm7pw4rt8v.share.example/x?y=1')).toBe('Open share.example')
    expect(chatTitleOf('Open https://mail.google.com/mail/u/0')).toBe('Open google.com')
    expect(chatTitleOf('Open https://alice.github.io/p')).toBe('Open alice.github.io') // a shared host: the tenant is the site
  })
  it('a scheme-less user:password@ is dropped; an e-mail address stays as typed', () => {
    expect(chatTitleOf('Open anna:Hunter2pass@portal.example/x')).toBe('Open portal.example')
    expect(chatTitleOf('Mail anna@portal.example about it')).toBe('Mail anna@portal.example about it')
    expect(chatTitleOf('Mail anna@portal.example/x about it')).toBe('Mail anna@portal.example/x about it')
  })
  it('a scheme-less IP address with a path, query, fragment or port keeps the IP only', () => {
    expect(chatTitleOf('Open 192.168.1.10/admin?pw=Zx9Qk2Lm7')).toBe('Open 192.168.1.10')
    expect(chatTitleOf('Open 192.168.1.10:8080 now')).toBe('Open 192.168.1.10 now')
    expect(chatTitleOf('Open [2001:db8::1]:8443/x?k=Zx9Qk2Lm7')).toBe('Open [2001:db8::1]')
    expect(chatTitleOf('Open https://[2001:db8::1]:8443/x?k=Zx9Qk2Lm7')).toBe('Open [2001:db8::1]')
    expect(chatTitleOf('The ratio is 1.5.2.3 today')).toBe('The ratio is 1.5.2.3 today')
  })
})

describe('HUNT2-BROWSE: a bare host (nothing after it), the same rule as the desktop tab name', () => {
  it('a host with a key-like label is cut to its site, in every position', () => {
    for (const msg of ['Open abc123zx9qk2lm7pw4rt8v.share.example', 'Open abc123zx9qk2lm7pw4rt8v.share.example please', 'Open abc123zx9qk2lm7pw4rt8v.share.example.', 'Open abcdefghijklmnopqrstu.share.example', 'Open k8x2m9q4w7.share.example']) {
      const t = chatTitleOf(msg)
      expect(t, msg).toMatch(/^Open share\.example(\.| please)?$/)
    }
  })
  it('an ordinary host is kept as typed (www goes, the sub-domain stays)', () => {
    expect(chatTitleOf('Open mail.google.com now')).toBe('Open mail.google.com now')
    expect(chatTitleOf('Read news.bbc.co.uk today')).toBe('Read news.bbc.co.uk today')
    expect(chatTitleOf('Visit alice.github.io')).toBe('Visit alice.github.io')
    expect(chatTitleOf('Visit www.example.com')).toBe('Visit example.com')
    expect(chatTitleOf('Ask about example.com and docs.example.org')).toBe('Ask about example.com and docs.example.org')
  })
  it('a user:password@ in front of a host is dropped, with or without a path, whatever the password looks like; an e-mail address stays', () => {
    expect(chatTitleOf('Open anna:Hunter2pass@portal.example')).toBe('Open portal.example')
    expect(chatTitleOf('Open anna:pw@portal.example/x')).toBe('Open portal.example')
    expect(chatTitleOf('Open anna:abc@portal.example please')).toBe('Open portal.example please')
    expect(chatTitleOf('Open anna:Hunter2pass@192.168.1.10')).not.toMatch(/Hunter2/)
    expect(chatTitleOf('Mail anna@portal.example now')).toBe('Mail anna@portal.example now')
    expect(chatTitleOf('Mail mailto:anna@portal.example now')).toBe('Mail mailto:anna@portal.example now')
  })
  it('words with dots that are not hosts are untouched', () => {
    for (const msg of ['See e.g. this one', 'Use Node.js today', 'Open notes.txt now', 'A.B.C is a code', 'Ratio 3.14 is pi']) expect(chatTitleOf(msg), msg).toBe(msg)
  })
})
