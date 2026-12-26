// SPDX-License-Identifier: AGPL-3.0-only
// EFF-U6 (D6 b, RULED 14 Dec 2026 by the team): a readable product slug with a few numbers in its name ("lodge-10-25-34-cast-iron-skillet": a size, a model number) is a slug, not an opaque run: the numbers are counted on their
// own, never against the words. By structure only (parts, letters, vowels, digits): no word, vendor or site list. The opaque shapes stay opaque.
import { describe, expect, it } from 'vitest'
import { addressShape, looksLikeWordSlug, urlCarriesData } from '../../src/policy/urls'

describe('EFF-U6 (b) a readable slug with numbers in its name', () => {
  it('accepted: the real product pages', () => {
    for (const seg of ['lodge-10-25-34-cast-iron-skillet', 'lodge-10-25-34-cast-iron-skillet-with-pour-spout-and-assist-handle-pre-seasoned', 'Lodge-10-25-in-Cast-Iron-Skillet-in-Black-with-Pour-Spout-L8SK3', 'apple-macbook-air-13-inch-laptop-with-m2-chip-8gb-256gb-2024']) expect(looksLikeWordSlug(seg), seg).toBe(true)
  })
  it('everything the old test accepted is still accepted (three or more words, numbers at most two thirds of them)', () => {
    for (const seg of ['one-two-three-4-5', 'blue-widget-set-12', 'sony-wh-1000xm5-wireless-noise-cancelling-headphones', 'a-big-red-bus-1-2-3', 'super-fast-charger-2024-edition-20-w']) {
      // the old rule, copied: numbers stay in the denominator
      const parts = seg.split(/[-_]+/).filter(Boolean)
      const words = parts.filter((p) => /^[A-Za-z]{1,16}$/.test(p)).length
      const oldOk = parts.length >= 4 && words >= parts.length * 0.6
      if (oldOk) expect(looksLikeWordSlug(seg), seg).toBe(true)
    }
  })
  it('still opaque: encoded data between hyphens, runs of numbers, hex, base64, a uuid, too few words', () => {
    for (const seg of [
      '1-2-3-4-5-6-7-8-9-10-11-12-13-14-15-16-17-18-19-20-21-22-23-24-25-26-27-28',
      'a-4821-9937-1203-8841-7712-3345-9981-2200-4417-8890-1234-5678-9012-3456',
      'lodge-10-25-34-48-91-77-12-44-81-19-60-cast-iron',
      'cast-iron-1-2-3-4-5-6-7-8-9-10',
      '3f2504e0-4f89-11d3-9a0c-0305e82c3301-3f2504e0-4f89-11d3-9a0c-0305e82c3301',
      'aGVsbG8gd29ybGQgdGhpcyBpcyBiYXNlNjQ-dGhpcyBpcyBhIHNlY3JldA-bW9yZQ',
      'deadbeefcafebabe-0123456789abcdef-fedcba9876543210-aabbccddeeff0011',
      'xkq-zvw-pjt-1-2-3-4-5-6-7-8-9-10',
      'lodge-10-25',
    ]) expect(looksLikeWordSlug(seg), seg).toBe(false)
  })
  it('the address reading: the long slug page is an ordinary page, an opaque run in the path still carries data', () => {
    const ok = 'https://store.test/p/lodge-10-25-34-cast-iron-skillet-with-pour-spout-and-assist-handle-pre-seasoned/-/A-10291925'
    expect(addressShape(ok)).toContain('<slug:')
    expect(urlCarriesData(new URL(ok)), 'a long readable slug is not opaque').not.toBe('opaque_path')
    const bad = 'https://store.test/p/1-2-3-4-5-6-7-8-9-10-11-12-13-14-15-16-17-18-19-20-21-22-23-24-25-26-27-28/x'
    expect(urlCarriesData(new URL(bad))).toBe('opaque_path')
  })
})
