// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest'
import { classifyScheme, createPrivateNetworkObserver, hostIsPrivate, isPrivateNetworkUrl } from '../../src/policy/egress'
import { globMatch, matchElementRule, matcherFromPick } from '../../src/policy/element-rules'
import { matchOriginPattern } from '../../src/policy/urls'
import { clickOn, facts, SHOP, target } from './helpers'

describe('egress: private network', () => {
  const priv = ['127.0.0.1', '127.1.2.3', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1', '[::1]', '[::]', '[fe80::1]', '[fc00::1]', '[fd12:3456::1]', '[::ffff:127.0.0.1]', '[::ffff:10.0.0.1]', 'localhost', 'LOCALHOST', 'app.localhost', 'printer.local', 'nas.local.', 'api.internal', 'router.lan', 'x.home.arpa', 'intranet']
  it.each(priv)('%s is private', (host) => {
    expect(hostIsPrivate(host)).toBe(true)
    const u = host.includes(':') && !host.startsWith('[') ? host : host
    expect(isPrivateNetworkUrl(`http://${u}/x`)).toBe(true)
  })
  const pub = ['example.com', 'shop.example', '8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '192.169.0.1', '100.63.255.255', '[2606:4700:4700::1111]', 'localhost.example.com', 'notlocal.com']
  it.each(pub)('%s is public', (host) => {
    expect(hostIsPrivate(host)).toBe(false)
  })
  it('normalizes numeric IPv4 forms through the URL parser', () => {
    expect(isPrivateNetworkUrl('http://2130706433/')).toBe(true)
    expect(isPrivateNetworkUrl('http://0x7f.0.0.1/')).toBe(true)
    expect(isPrivateNetworkUrl('http://017700000001/')).toBe(true)
    expect(isPrivateNetworkUrl('http://[0:0:0:0:0:ffff:7f00:1]/')).toBe(true)
  })
  it('schemes', () => {
    const cls = (u: string) => classifyScheme(new URL(u))
    expect(cls('https://a.example')).toBe('web')
    expect(cls('http://a.example')).toBe('web')
    expect(cls('mailto:a@b.example')).toBe('mailto')
    expect(cls('about:blank')).toBe('about_blank')
    for (const u of ['file:///x', 'javascript:alert(1)', 'data:text/plain,hi', 'blob:https://a.example/x', 'view-source:https://a.example', 'devtools://devtools/bundled/inspector.html', 'chrome://settings', 'chrome-extension://abc/x', 'about:srcdoc', 'ws://a.example', 'ftp://a.example']) {
      expect(cls(u), u).toBe('blocked')
    }
  })
  it('observer flags the owning run only for real private-network URLs', () => {
    const markSuspicious = vi.fn()
    const obs = createPrivateNetworkObserver({ runForTab: (t) => (t === 't1' ? 'run1' : undefined), markSuspicious })
    obs({ tabId: 't1', url: 'http://192.168.0.10/admin' })
    obs({ tabId: 't1', url: 'https://example.com/x' })
    obs({ tabId: 'other', url: 'http://127.0.0.1/' })
    expect(markSuspicious).toHaveBeenCalledTimes(1)
    expect(markSuspicious).toHaveBeenCalledWith('run1', { tpl: 'private_network_request', url: 'http://192.168.0.10/admin', tabId: 't1' })
  })
})

describe('origin patterns', () => {
  it('matches exact, wildcard and mcp origins', () => {
    expect(matchOriginPattern('https://shop.example', 'https://shop.example', true)).toBe(true)
    expect(matchOriginPattern('https://shop.example', 'http://shop.example', true)).toBe(false)
    expect(matchOriginPattern('https://shop.example', 'http://shop.example', false)).toBe(true)
    expect(matchOriginPattern('https://*.shop.example', 'https://pay.shop.example', true)).toBe(true)
    expect(matchOriginPattern('https://*.shop.example', 'https://shop.example', true)).toBe(true)
    expect(matchOriginPattern('https://*.shop.example', 'https://evilshop.example', true)).toBe(false)
    expect(matchOriginPattern('https://shop.example', 'https://shop.example.evil.test', true)).toBe(false)
    expect(matchOriginPattern('http://localhost:3000', 'http://localhost:3000', true)).toBe(true)
    expect(matchOriginPattern('http://localhost:3000', 'http://localhost:4000', true)).toBe(false)
    expect(matchOriginPattern('mcp:github', 'mcp:github', true)).toBe(true)
    expect(matchOriginPattern('mcp:github', 'https://github.com', true)).toBe(false)
    // www is the same site
    expect(matchOriginPattern('https://shop.example', 'https://www.shop.example', true)).toBe(true)
    expect(matchOriginPattern('https://www.shop.example', 'https://shop.example', true)).toBe(true)
    expect(matchOriginPattern('https://shop.example', 'https://shop.example.evil.test', true)).toBe(false)
  })
})

describe('element matcher', () => {
  it('globs are linear and case/accent-insensitive', () => {
    expect(globMatch('place order', 'place order')).toBe(true)
    expect(globMatch('place*', 'place order now')).toBe(true)
    expect(globMatch('*order*', 'place order now')).toBe(true)
    expect(globMatch('a?c', 'abc')).toBe(true)
    expect(globMatch('abc', 'abcd')).toBe(false)
    expect(globMatch('*'.repeat(50) + 'x', 'a'.repeat(5000))).toBe(false) // no catastrophic backtracking
  })
  it('matches origin, role, name and url against TargetFacts (never model text)', () => {
    const f = clickOn('Add to Cart', { role: 'button' })
    expect(matchElementRule({ origin: SHOP, role: 'button', namePattern: 'add to cart' }, f)).toBe(true)
    expect(matchElementRule({ origin: SHOP, role: 'link', namePattern: 'add to cart' }, f)).toBe(false)
    expect(matchElementRule({ origin: SHOP, namePattern: 'add*' }, f)).toBe(true)
    expect(matchElementRule({ origin: 'https://other.example', namePattern: 'add to cart' }, f)).toBe(false)
    const link = facts({ kind: 'click', target: target({ role: 'link', name: 'Settings', href: `${SHOP}/account/settings?tab=2` }) })
    expect(matchElementRule({ origin: SHOP, role: 'link', urlPattern: '/account/*' }, link)).toBe(true)
    expect(matchElementRule({ origin: SHOP, urlPattern: '/billing/*' }, link)).toBe(false)
    // a matcher with a field the facts lack never matches
    expect(matchElementRule({ origin: SHOP, urlPattern: '/x' }, f)).toBe(false)
    // OOPIF: the frame origin wins over the tab origin
    const oopif = facts({ kind: 'click', target: target({ role: 'button', name: 'Pay', frameUrl: 'https://pay.stripe.example/frame' }) })
    expect(matchElementRule({ origin: 'https://pay.stripe.example', namePattern: 'pay' }, oopif)).toBe(true)
    expect(matchElementRule({ origin: SHOP, namePattern: 'pay' }, oopif)).toBe(false)
  })
  it('matcherFromPick keeps role and name, escapes wildcards', () => {
    expect(matcherFromPick({ origin: SHOP, role: 'button', name: 'Delete *all*', urlPath: '/x?y' })).toEqual({ origin: SHOP, role: 'button', namePattern: 'Delete ?all?', urlPattern: '/x?y' })
  })
})
