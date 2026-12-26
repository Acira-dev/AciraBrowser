// R101 W-GAPS-A (gaps 3.1 / N2): the core and the shell decide "the same site" with ONE module (desktop/agent/site-identity.cjs, re-exported by
// src/policy/site-identity.ts). Task scope uses "the site the person named": the registrable domain, except on a user-content platform (exact host / named owner path).
import { describe, expect, it } from 'vitest'
import { inScope, registrableDomain, sameSite } from '../../src/policy/urls'
import * as identity from '../../src/policy/site-identity'
import { scopeOriginsOf } from '../../src/runtime/run-manager'
import { etldPlusOne } from '../../src/runtime/util'
import { registrableOf } from '../../src/quarantine/trial-leaks'

const url = (s: string) => new URL(s)

describe('one module for "which site is this"', () => {
  it('the core\'s helpers all give the public-suffix list\'s answer (country suffixes and platform tenants are separate sites)', () => {
    for (const [a, b] of [
      ['bank.co.il', 'evil.co.il'],
      ['shop.com.eg', 'evil.com.eg'],
      ['victim.s3.amazonaws.com', 'evil.s3.amazonaws.com'],
      ['alice.github.io', 'bob.github.io'],
    ] as const) {
      expect(registrableDomain(a)).not.toBe(registrableDomain(b))
      expect(etldPlusOne(`https://${a}/`)).not.toBe(etldPlusOne(`https://${b}/`))
      expect(registrableOf(a)).not.toBe(registrableOf(b))
      expect(identity.registrableDomain(a)).toBe(registrableDomain(a))
      expect(sameSite(`https://${a}/`, `https://${b}/`)).toBe(false)
    }
    expect(sameSite('https://www.bank.co.il/', 'https://login.bank.co.il/')).toBe(true)
  })
})

describe('task scope is the site the person named', () => {
  it('a registrable domain covers its sub-domains, as before', () => {
    expect(inScope(url('https://login.shop.example/a'), ['https://shop.example'])).toBe(true)
    expect(inScope(url('https://evil.example/'), ['https://shop.example'])).toBe(false)
  })
  it('a country suffix is not one site', () => {
    expect(inScope(url('https://evil.co.il/'), ['https://bank.co.il'])).toBe(false)
    expect(inScope(url('https://www.bank.co.il/'), ['https://bank.co.il'])).toBe(true)
    expect(inScope(url('https://evil.com.eg/'), ['https://shop.com.eg'])).toBe(false)
  })
  it('naming docs.google.com does not name mail.google.com, and naming google.com does not name every Google Doc', () => {
    expect(inScope(url('https://mail.google.com/'), ['https://docs.google.com'])).toBe(false)
    expect(inScope(url('https://docs.google.com/document/d/ANY'), ['https://docs.google.com'])).toBe(true)
    expect(inScope(url('https://docs.google.com/document/d/ANY'), ['https://google.com'])).toBe(false)
    expect(inScope(url('https://mail.google.com/'), ['https://google.com'])).toBe(true)
  })
  it('a pasted Google Doc / Site URL puts that one document in scope, not the platform', () => {
    const scope = scopeOriginsOf('Fill in https://docs.google.com/document/d/ABC123/edit?usp=sharing and send it')
    expect(scope).toContain('https://docs.google.com/document/d/ABC123')
    expect(scope).not.toContain('https://docs.google.com')
    expect(inScope(url('https://docs.google.com/document/d/ABC123/edit'), scope)).toBe(true)
    expect(inScope(url('https://docs.google.com/document/d/OTHER/edit'), scope)).toBe(false)
    expect(inScope(url('https://mail.google.com/mail'), scope)).toBe(false)
    const site = scopeOriginsOf('look at https://sites.google.com/view/acme/home')
    expect(inScope(url('https://sites.google.com/view/acme/contact'), site)).toBe(true)
    expect(inScope(url('https://sites.google.com/view/attacker'), site)).toBe(false)
  })
  it('an ordinary URL still names its origin; a tenant host names itself only', () => {
    expect(scopeOriginsOf('open https://shop.example/cart')).toContain('https://shop.example')
    const tenant = scopeOriginsOf('log in to https://acme.atlassian.net/jira')
    expect(inScope(url('https://acme.atlassian.net/wiki'), tenant)).toBe(true)
    expect(inScope(url('https://evil.atlassian.net/wiki'), tenant)).toBe(false)
  })
})
