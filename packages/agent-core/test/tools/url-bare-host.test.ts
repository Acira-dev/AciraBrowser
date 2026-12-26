// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW H5 (19 Dec 2026): an address written without its scheme ("reddit.com/r/agentbrowsers", "www.reddit.com/search?q=..."), as a person or a model often writes it, opens as https://, not "Not a valid URL"
// (from a blank tab) and not a made-up path on the page the tab shows (from any other page). Relative paths and file names still resolve against the page; every refused scheme stays refused.
import { describe, expect, it } from 'vitest'
import { lenientAbsoluteUrl, parseWebUrl, withDefaultScheme } from '../../src/tools/url'

describe('a bare address gets https://', () => {
  it.each([
    ['reddit.com/r/agentbrowsers', 'https://reddit.com/r/agentbrowsers'],
    ['www.reddit.com/search/?q=agent browsers&sort=new', 'https://www.reddit.com/search/?q=agent%20browsers&sort=new'],
    ['old.reddit.com/r/x/comments/abc/', 'https://old.reddit.com/r/x/comments/abc/'],
    ['news.ycombinator.com', 'https://news.ycombinator.com/'],
    ['  en.wikipedia.org/wiki/Web_browser  ', 'https://en.wikipedia.org/wiki/Web_browser'],
    ['github.com/electron/electron#readme', 'https://github.com/electron/electron#readme'],
    ['example.com:8443/path', 'https://example.com:8443/path'],
    ['bbc.co.uk', 'https://bbc.co.uk/'],
    ['youtube.com?v=1', 'https://youtube.com/?v=1'],
  ])('%s', (input, want) => {
    expect(parseWebUrl(input).href).toBe(want)
    expect(parseWebUrl(input, 'https://news.ycombinator.com/item?id=1').href).toBe(want)
    expect(lenientAbsoluteUrl(input, 'https://x.example/page')).toBe(want)
  })
})

describe('what is not a bare address keeps its meaning', () => {
  it('full addresses are as they were', () => {
    expect(parseWebUrl('https://reddit.com/r/x').href).toBe('https://reddit.com/r/x')
    expect(parseWebUrl('http://127.0.0.1:8080/a').href).toBe('http://127.0.0.1:8080/a')
  })
  it('relative paths, file names, queries and fragments still resolve against the page', () => {
    const base = 'https://site.example/a/b/page.html'
    expect(parseWebUrl('/next', base).href).toBe('https://site.example/next')
    expect(parseWebUrl('../c', base).href).toBe('https://site.example/a/c')
    expect(parseWebUrl('./d', base).href).toBe('https://site.example/a/b/d')
    expect(parseWebUrl('?page=2', base).href).toBe('https://site.example/a/b/page.html?page=2')
    expect(parseWebUrl('#top', base).href).toBe('https://site.example/a/b/page.html#top')
    expect(parseWebUrl('report.pdf', base).href).toBe('https://site.example/a/b/report.pdf')
    expect(parseWebUrl('index.html', base).href).toBe('https://site.example/a/b/index.html')
    expect(parseWebUrl('img/photo.v2.jpg', base).href).toBe('https://site.example/a/b/img/photo.v2.jpg')
    expect(parseWebUrl('page2.php?id=3', base).href).toBe('https://site.example/a/b/page2.php?id=3')
  })
  it('a bare word or an IP is not turned into a site', () => {
    expect(withDefaultScheme('reddit')).toBe('reddit')
    expect(withDefaultScheme('192.168.1.1/admin')).toBe('192.168.1.1/admin')
  })
  it('every refused scheme stays refused', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,<p>x</p>', 'file:///etc/passwd', 'chrome://settings', 'about:blank', 'view-source:https://a.example/', 'blob:https://a.example/x', 'ftp://a.example/x', 'mailto:a@b.example']) {
      expect(() => parseWebUrl(bad), bad).toThrow()
    }
    expect(withDefaultScheme('javascript:alert(1)')).toBe('javascript:alert(1)')
    expect(() => parseWebUrl('https://user:pw@a.example/')).toThrow(/credentials/)
    expect(() => parseWebUrl('user:pw@a.example/')).toThrow()
  })
})
