// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { anySiteCovers, displaySite, isValidSite, normalizeSite, originOf, siteCovers, siteKey, siteSubsumed } from '../../src/profiles/sites'

describe('originOf', () => {
  it('returns the origin of http(s) URLs only', () => {
    expect(originOf('https://mail.google.com/mail/u/0/#inbox')).toBe('https://mail.google.com')
    expect(originOf('http://127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080')
    expect(originOf('https://MAIL.Google.com:443/')).toBe('https://mail.google.com')
  })
  it('rejects other schemes, userinfo and garbage', () => {
    for (const bad of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,hi', 'about:blank', 'chrome://settings', 'https://u:p@evil.test/', '', 'not a url']) {
      expect(originOf(bad), bad).toBeNull()
    }
    expect(originOf(undefined)).toBeNull()
  })
})

describe('normalizeSite', () => {
  it('accepts exact origins and bare hosts', () => {
    expect(normalizeSite('mail.google.com')).toBe('https://mail.google.com')
    expect(normalizeSite('https://mail.google.com/inbox')).toBe('https://mail.google.com')
    expect(normalizeSite('http://mail.localhost:4000')).toBe('http://mail.localhost:4000')
  })
  it('accepts https wildcards over a registrable domain', () => {
    expect(normalizeSite('https://*.google.com')).toBe('https://*.google.com')
    expect(normalizeSite('*.Google.com')).toBe('https://*.google.com')
  })
  it('refuses bare star, wildcards over public suffixes and everything odd', () => {
    for (const bad of ['*', 'https://*', 'https://*.com', 'https://*.co.uk', 'https://*.blogspot.com', 'https://*.localhost', 'https://*.*.google.com', 'https://goo*gle.com', 'http://*.google.com', 'mail.google.com mail.google.com', 'ftp://x.test', 'javascript:1', '']) {
      expect(normalizeSite(bad), bad).toBeNull()
    }
  })
  it('isValidSite means already normalised', () => {
    expect(isValidSite('https://mail.google.com')).toBe(true)
    expect(isValidSite('mail.google.com')).toBe(false)
  })
})

describe('siteCovers', () => {
  it('exact origin matches that origin only (scheme, host, port)', () => {
    const s = 'https://mail.google.com'
    expect(siteCovers(s, 'https://mail.google.com/x')).toBe(true)
    expect(siteCovers(s, 'http://mail.google.com')).toBe(false)
    expect(siteCovers(s, 'https://mail.google.com:8443')).toBe(false)
    expect(siteCovers(s, 'https://accounts.google.com')).toBe(false)
    expect(siteCovers(s, 'https://mail.google.com.evil.test')).toBe(false)
    expect(siteCovers(s, null)).toBe(false)
  })
  it('wildcard covers sub-domains over https, not the apex, not look-alikes', () => {
    const s = 'https://*.google.com'
    expect(siteCovers(s, 'https://mail.google.com')).toBe(true)
    expect(siteCovers(s, 'https://a.b.google.com')).toBe(true)
    expect(siteCovers(s, 'https://google.com')).toBe(false)
    expect(siteCovers(s, 'http://mail.google.com')).toBe(false)
    expect(siteCovers(s, 'https://notgoogle.com')).toBe(false)
    expect(siteCovers(s, 'https://google.com.evil.test')).toBe(false)
    expect(siteCovers(s, 'https://evilgoogle.com')).toBe(false)
  })
  it('anySiteCovers and siteSubsumed', () => {
    expect(anySiteCovers(['https://a.test', 'https://*.b.test'], 'https://x.b.test')).toBe(true)
    expect(siteSubsumed(['https://*.b.test'], 'https://x.b.test')).toBe(true)
    expect(siteSubsumed(['https://x.b.test'], 'https://*.b.test')).toBe(false)
    expect(siteSubsumed(['https://*.b.test'], 'https://*.b.test')).toBe(true)
  })
})

describe('display and keys', () => {
  it('displaySite', () => {
    expect(displaySite('https://mail.google.com')).toBe('mail.google.com')
    expect(displaySite('https://*.google.com')).toBe('*.google.com')
  })
  it('siteKey is per profile and eTLD+1', () => {
    expect(siteKey('A', 'https://mail.google.com/x')).toBe('A|google.com')
    expect(siteKey('B', 'https://mail.google.com/x')).toBe('B|google.com')
    expect(siteKey('A', 'https://docs.google.com')).toBe(siteKey('A', 'https://mail.google.com'))
    expect(siteKey('A', 'https://x.example.co.uk')).toBe('A|example.co.uk')
  })
})
