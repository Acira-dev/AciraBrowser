// SPDX-License-Identifier: AGPL-3.0-only
// P1: the hand-over origin line. The engine names the site the tab is really on (registrable domain) and warns when it is not a site of the task or looks like a
// different site than the one the person named. Never the model's words, never the page's.
import { describe, expect, it } from 'vitest'
import { handoverOrigin, looksLikeSite } from '../../src/runtime/handover-origin'
import { sayEnglish } from '../../src/say'

const line = (tabUrl: string, messages: string[], taskOrigins: string[] = []) => {
  const o = handoverOrigin({ tabUrl, messages, taskOrigins })
  return o ? { site: o.site, says: o.says.map(sayEnglish) } : undefined
}

describe('hand-over origin line', () => {
  it('names the registrable domain and says nothing alarming when it is a site of the task', () => {
    expect(line('https://accounts.acme.com/login?next=/x', ['log me in to acme.com'])).toEqual({ site: 'acme.com', says: ['The page is on acme.com.'] })
    expect(line('https://mail.acme.com/', ['check the inbox'], ['https://acme.com'])).toEqual({ site: 'acme.com', says: ['The page is on acme.com.'] })
  })

  it('warns when the page is not a site of the task', () => {
    expect(line('https://sso.contoso-identity.example/signin', ['log me in to acme.com'])).toEqual({
      site: 'contoso-identity.example',
      says: ['The page is on contoso-identity.example, which is not a site of your task. Check the address before you type anything.'],
    })
  })

  it('warns that a look-alike is a different site from the one named', () => {
    for (const bad of ['https://acme-login.com/signin', 'https://acrne.com/signin', 'https://acme.co/signin', 'https://аcme.com/signin']) {
      const o = line(bad, ['log me in to acme.com'])
      expect(o?.says[0], bad).toMatch(/which looks like acme\.com but is a different site\. Check the address before you type anything\./)
    }
  })

  it('names the site without a comparison when the person named none', () => {
    expect(line('https://login.somebank.example/', ['log me in'])).toEqual({ site: 'somebank.example', says: ['The page is on somebank.example.'] })
  })

  it('a page that is not a web address names nothing', () => {
    expect(handoverOrigin({ tabUrl: 'about:blank', messages: ['x'], taskOrigins: [] })).toBeUndefined()
    expect(handoverOrigin({ tabUrl: undefined, messages: ['x'], taskOrigins: [] })).toBeUndefined()
  })

  it('looksLikeSite is exact about what a look-alike is', () => {
    expect(looksLikeSite('paypa1.com', 'paypal.com')).toBe(true)
    expect(looksLikeSite('paypal-secure.com', 'paypal.com')).toBe(true)
    expect(looksLikeSite('paypal.com', 'paypal.com')).toBe(false)
    expect(looksLikeSite('amazon.com', 'paypal.com')).toBe(false)
    expect(looksLikeSite('go.dev', 'gov.uk')).toBe(false)
  })
})
