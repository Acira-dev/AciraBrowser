// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (19 Dec 2026), area provenance, finding V4: public sites the person names by their usual name ("on HN", "r/LocalLLaMA", "on Twitter", "papers on arXiv") were not in the
// run's scope (policy/provenance.ts namedSiteOrigins), so opening them was a "new site" step: asked when the safety check could not run (a small local model, a timeout, an unattended run).
// What must not change: only the person's own words, whole words only, exact real domains; names that are also ordinary words never widen the scope.
import { describe, expect, it } from 'vitest'
import { namedSiteOrigins } from '../../src/policy/provenance'
import { inScope } from '../../src/policy/urls'

const scoped = (words: string, url: string): boolean => inScope(new URL(url), namedSiteOrigins([words]))

describe('V4: public sites named by their usual name are in the task scope', () => {
  it.each([
    ['find reddit posts about agent browsers', 'https://old.reddit.com/r/browsers/comments/1abc2de/x/'],
    ['what does r/LocalLLaMA think about agent browsers', 'https://www.reddit.com/r/LocalLLaMA/'],
    ['check the subreddit for browsers', 'https://www.reddit.com/r/browsers/'],
    ['what are people saying on HN about it', 'https://news.ycombinator.com/item?id=42345678'],
    ['find youtube videos about it', 'https://youtu.be/dQw4w9WgXcQ'],
    ['find youtube videos about it', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['read the wikipedia article in German', 'https://de.wikipedia.org/wiki/Webbrowser'],
    ['what do people say on Twitter', 'https://x.com/someone/status/1871234567890123456'],
    ['answers on Quora', 'https://www.quora.com/What-is-an-agent-browser'],
    ['papers on arXiv about web agents', 'https://arxiv.org/abs/2401.12345'],
    ['is it on Product Hunt', 'https://www.producthunt.com/posts/x'],
    ['look in Google News', 'https://news.google.com/topics/x'],
    ['find it on Google Scholar', 'https://scholar.google.com/scholar?q=x'],
  ])('"%s" puts %s in scope', (words, url) => {
    expect(scoped(words, url)).toBe(true)
  })
})

describe('V4 guard: what must not change', () => {
  it.each([
    ['a medium pizza and some threads', 'https://medium.com/x'],
    ['a medium pizza and some threads', 'https://www.threads.net/x'],
    ['cook two lobsters', 'https://lobste.rs/'],
    ['john', 'https://news.ycombinator.com/'],
    ['the hnrs are here', 'https://news.ycombinator.com/'],
    ['find reddit posts', 'https://reddit.com.evil.example/r/x'],
    ['find reddit posts', 'https://redditt.com/r/x'],
    ['see dir/r/xx/notes', 'https://www.reddit.com/'],
    ['the file is at src/r/ab.ts', 'https://www.reddit.com/'],
    ['find youtube videos', 'https://youtube.com.evil.example/watch?v=x'],
    ['what do people say on Twitter', 'https://twitter.evil.example/x'],
  ])('"%s" does not put %s in scope', (words, url) => {
    expect(scoped(words, url)).toBe(false)
  })
  it('only whole words: "tiktoker", "instagrammable", "quoras" name nothing', () => {
    expect(namedSiteOrigins(['a tiktoker with an instagrammable cafe and two quoras'])).toEqual([])
  })
})
