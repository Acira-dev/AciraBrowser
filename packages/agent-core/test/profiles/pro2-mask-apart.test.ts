// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review of PRO-2: the "signed in as X, you asked for Y" question must show two addresses the person can TELL APART. A page can show an address that masks to
// the same text as the named account (randomdude vs randomdude2: both "ran...@gmail.com") or one with a look-alike letter; the question must never read as one account twice.
import { describe, expect, it } from 'vitest'
import { maskEmail, maskEmailsApart } from '../../src/profiles/accounts'

describe('maskEmailsApart', () => {
  it('the default mask would have read the same twice (the hole)', () => {
    expect(maskEmail('randomdude@gmail.com')).toBe(maskEmail('randomdude2@gmail.com'))
    expect(maskEmail('randomdude@gmail.com')).toBe(maskEmail('random.dude@gmail.com'))
  })

  it('addresses that start alike are shown up to two characters past where they differ', () => {
    expect(maskEmailsApart('randomdude2@gmail.com', 'randomdude@gmail.com')).toEqual(['randomdude2@gmail.com', 'randomdude@gmail.com'])
    const [a, b] = maskEmailsApart('randomdude.work@gmail.com', 'randomdude.home@gmail.com')
    expect(a).not.toBe(b)
    expect(a.startsWith('randomdude.w')).toBe(true)
    expect(a.endsWith('@gmail.com')).toBe(true)
  })

  it('addresses that differ early keep the short mask (nothing more is shown than needed)', () => {
    expect(maskEmailsApart('alice@gmail.com', 'zed.long.name@gmail.com')).toEqual(['ali...@gmail.com', 'zed...@gmail.com'])
    expect(maskEmailsApart('bob@x.io', 'amy@x.io')).toEqual([maskEmail('bob@x.io'), maskEmail('amy@x.io')])
  })

  it('a look-alike letter (Cyrillic а) is shown escaped, never as a letter that looks like another', () => {
    const [signed, asked] = maskEmailsApart('r\u0430ndomdude@gmail.com', 'randomdude@gmail.com')
    expect(signed).toBe('r[U+0430]ndomdude@gmail.com')
    expect(asked).toBe('randomdude@gmail.com')
    expect(signed).not.toBe(asked)
  })

  it('always two different strings for two different addresses', () => {
    const pairs: Array<[string, string]> = [['a@x.io', 'b@x.io'], ['abc@x.io', 'abcd@x.io'], ['abcdef@x.io', 'abcdeg@x.io'], ['abcdef@x.io', 'abcdef@y.io'], ['one@x.io', 'one@x.com']]
    for (const [a, b] of pairs) {
      const [ma, mb] = maskEmailsApart(a, b)
      expect(ma, a + ' ' + b).not.toBe(mb)
    }
  })
})
