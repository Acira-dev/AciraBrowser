// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW: a short page that moves the tab on is read in the same step only when the move stays on the SAME site, by the product's own site identity (public suffixes count):
// a page on another tenant of a shared host is another site, so it is not read there (the engine's scope checks look at it first).
import { describe, expect, it } from 'vitest'
import { siteKey } from '../../src/tools/self-check'

describe('siteKey', () => {
  it.each([
    ['https://alice.github.io/', 'https://evil.github.io/x'],
    ['https://x.vercel.app/', 'https://evil.vercel.app/'],
    ['https://a.blogspot.com/', 'https://evil.blogspot.com/'],
    ['https://a.s3.amazonaws.com/', 'https://b.s3.amazonaws.com/'],
    ['https://a.co.uk/', 'https://b.co.uk/'],
  ])('%s and %s are different sites, in both directions', (a, b) => {
    expect(siteKey(a)).not.toBe(siteKey(b))
    expect(siteKey(b)).not.toBe(siteKey(a))
  })
  it.each([
    ['https://www.example.com/', 'https://example.com/page'],
    ['https://old.reddit.com/r/x', 'https://www.reddit.com/r/x/comments/a/'],
    ['https://alice.github.io/a', 'https://alice.github.io/b'],
    ['https://news.bbc.co.uk/', 'https://www.bbc.co.uk/x'],
  ])('%s and %s are the same site', (a, b) => {
    expect(siteKey(a)).toBe(siteKey(b))
  })
})
