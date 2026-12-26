// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 3: the head says a plain site name: never a port, never a full address; a long name is shortened from the left, the registrable domain kept whole; a non-ASCII host is shown in punycode.
import { describe, expect, it } from 'vitest'
import { plainSiteName, shortenMiddle, SITE_NAME_MAX, withPlainSites } from './siteName'

describe('plainSiteName', () => {
  it('drops the scheme, the login, "www.", the port, the path, the query and the fragment', () => {
    expect(plainSiteName('http://s2-fx.test:62105/list')).toBe('s2-fx.test')
    expect(plainSiteName('https://www.shop.example.com/a/b?c=d#e')).toBe('shop.example.com')
    expect(plainSiteName('https://user:pass@docs.test:8443/x')).toBe('docs.test')
    expect(plainSiteName('shop.test:3000')).toBe('shop.test')
    expect(plainSiteName('http://localhost:5173/')).toBe('localhost')
    expect(plainSiteName('http://[::1]:5173/x')).toBe('[::1]')
  })
  it('is empty when there is nothing that looks like a site', () => {
    expect(plainSiteName(undefined)).toBe('')
    expect(plainSiteName('')).toBe('')
    expect(plainSiteName('   ')).toBe('')
  })
  it('shortens a long name from the LEFT: the site it really is (its registrable domain) stays whole, at the end', () => {
    const long = 'a-very-long-subdomain-of-a-shop.example-company.co.uk'
    const s = plainSiteName(`https://${long}/path`)
    expect(Array.from(s).length).toBeLessThanOrEqual(SITE_NAME_MAX)
    expect(s.startsWith('…')).toBe(true)
    expect(s).toMatch(/^…(?:[^.…]+\.)*example-company\.co\.uk$/) // whole labels only
    expect(plainSiteName(`https://${long}/path`, 200)).toBe(long)
    expect(plainSiteName('https://shop.test/x')).toBe('shop.test') // a short name is never touched
    // a look-alike: the start of the name is the part a phisher controls, so it is the part that goes
    const evil = plainSiteName('https://accounts.google.com.verify-session.evil.example/login')
    expect(evil.startsWith('…')).toBe(true)
    expect(evil).toMatch(/^…(?:[^.…]+\.)*evil\.example$/)
    expect(evil).not.toMatch(/google/)
    expect(Array.from(evil).length).toBeLessThanOrEqual(SITE_NAME_MAX)
  })
  it('a registrable domain longer than the limit is still shown whole', () => {
    const reg = 'an-extremely-long-registrable-name.example'
    expect(plainSiteName(`https://login.${reg}/`)).toBe(`…${reg}`)
    expect(plainSiteName(`https://${reg}/`)).toBe(reg)
  })
  it('a non-ASCII host is shown in punycode, so a look-alike cannot pass as the real site', () => {
    expect(plainSiteName('https://pаypal.com/login')).toBe('xn--pypal-4ve.com') // Cyrillic "а"
    expect(plainSiteName('pаypal.com')).toBe('xn--pypal-4ve.com')
    expect(plainSiteName('https://www.ПРИМЕР.рф/')).toBe('xn--e1afmkfd.xn--p1ai')
    expect(plainSiteName('https://paypal。com/')).toBe('paypal.com') // the browser reads the ideographic stop as a dot
    expect(plainSiteName('https://pаy pal.com/')).toBe('') // not a host the browser could open: no name at all
    expect(plainSiteName('mcp:notes')).toBe('notes') // a connector's name is not a host
  })
  it('shortenMiddle keeps whole characters (an emoji is one)', () => {
    expect(shortenMiddle('abc', 5)).toBe('abc')
    expect(Array.from(shortenMiddle('😀'.repeat(20), 9)).length).toBe(9)
  })
})

describe('withPlainSites', () => {
  it('replaces every address in a sentence by its plain site name', () => {
    expect(withPlainSites('Opening http://s2-fx.test:62105/list now.')).toBe('Opening s2-fx.test now.')
    expect(withPlainSites('From https://www.a.test/x to (http://b.test:81/y).')).toBe('From a.test to (b.test).')
    expect(withPlainSites('Nothing to change.')).toBe('Nothing to change.')
  })
})
