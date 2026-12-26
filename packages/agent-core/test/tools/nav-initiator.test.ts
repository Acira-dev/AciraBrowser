// R101 P3 (V19): which agent navigations are opened as the person's own typed address (browser-initiated) and which like a link on a page (renderer-initiated).
import { describe, expect, test } from 'vitest'
import { needsRendererInitiator, personTypedAddress, sameSite } from '../../src/tools/nav-initiator'

describe('sameSite', () => {
  test('registrable domain, host for names without a public suffix, never a non-web page', () => {
    expect(sameSite('https://www.shop.com/a', 'https://pay.shop.com/b')).toBe(true)
    expect(sameSite('https://shop.com/a', 'https://shop.org/a')).toBe(false)
    expect(sameSite('http://a.localhost:3000/x', 'http://a.localhost:3000/y')).toBe(true)
    expect(sameSite('http://a.localhost/x', 'http://b.localhost/x')).toBe(false)
    expect(sameSite('https://shop.com/', 'about:blank')).toBe(false)
    expect(sameSite('https://shop.com/', undefined)).toBe(false)
  })
})

describe('personTypedAddress', () => {
  const msgs = ['Open https://bank.example.com/accounts?tab=cards and read it', 'then go to news.site.test/world']
  test('an address the person wrote counts, however it was written', () => {
    expect(personTypedAddress('https://bank.example.com/accounts?tab=cards', msgs)).toBe(true)
    expect(personTypedAddress('http://bank.example.com/accounts?tab=cards', msgs)).toBe(true)
    expect(personTypedAddress('https://news.site.test/world', msgs)).toBe(true)
    expect(personTypedAddress('https://www.news.site.test/world/', msgs)).toBe(true)
  })
  test('a different path, query or look-alike host does not', () => {
    expect(personTypedAddress('https://bank.example.com/transfer?to=x&amt=900', msgs)).toBe(false)
    expect(personTypedAddress('https://bank.example.com.evil.test/accounts?tab=cards', msgs)).toBe(false)
    expect(personTypedAddress('https://evil.test/bank.example.com/accounts?tab=cards', msgs)).toBe(false)
    expect(personTypedAddress('https://news.site.test/world/delete?confirm=1', msgs)).toBe(false) // a longer address than the one they wrote is a deep link somebody composed
    expect(personTypedAddress('https://other.test/', msgs)).toBe(false)
  })
  test('a site named by the person counts only for its front page', () => {
    const named = (o: string) => o === 'https://www.amazon.com'
    expect(personTypedAddress('https://www.amazon.com/', ['order it on Amazon'], named)).toBe(true)
    expect(personTypedAddress('https://www.amazon.com/gp/cart/add.html?id=5&qty=100', ['order it on Amazon'], named)).toBe(false)
  })
  test('no messages: nothing was typed', () => {
    expect(personTypedAddress('https://shop.com/', [])).toBe(false)
  })
})

describe('needsRendererInitiator', () => {
  test('cross-site, not written by the person: from the page; same site or written: as today', () => {
    expect(needsRendererInitiator('https://shop.com/cart/add?id=1', 'https://news.org/a', ['read the news'])).toBe(true)
    expect(needsRendererInitiator('https://shop.com/cart/add?id=1', 'about:blank', ['read the news'])).toBe(true)
    expect(needsRendererInitiator('https://shop.com/cart/add?id=1', undefined, [])).toBe(true)
    expect(needsRendererInitiator('https://shop.com/cart/add?id=1', 'https://www.shop.com/', ['read the news'])).toBe(false)
    expect(needsRendererInitiator('https://shop.com/', 'https://news.org/a', ['go to shop.com'])).toBe(false)
  })
})
