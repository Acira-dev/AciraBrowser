import { describe, expect, it } from 'vitest'
import { pageKind, starterRows } from './ChatView'

// Premium pass (the founder, 10 Dec: "even the chat prompts"): the starters beside a page fit the kind of page, read from its address and title only.
describe('the kind of page beside the panel', () => {
  it('tells mail, shops, forms and articles apart, and everything else is a page', () => {
    expect(pageKind('https://mail.google.com/mail/u/0/#inbox', 'Inbox (3) - me@example.com - Gmail')).toBe('mail')
    expect(pageKind('https://outlook.office.com/mail/', 'Mail - Outlook')).toBe('mail')
    expect(pageKind('https://www.amazon.com/dp/B0C1234567')).toBe('shop')
    expect(pageKind('https://shop-fx.test:5000/products/headphones')).toBe('shop')
    expect(pageKind('https://store.example.com/')).toBe('shop')
    expect(pageKind('https://example.com/checkout/payment')).toBe('form')
    expect(pageKind('https://jobs.example.com/apply/123')).toBe('form')
    expect(pageKind('https://example.com/blog/how-we-build')).toBe('article')
    expect(pageKind('https://en.wikipedia.org/wiki/Lyon')).toBe('article')
    expect(pageKind('https://news.example.com/2026/12/storm')).toBe('article')
    expect(pageKind('https://docs-fx.test/docs/install', 'Install guide')).toBe('page')
    expect(pageKind('acira://new')).toBe('page')
    expect(pageKind(undefined)).toBe('page')
  })
  it('beside a page, the starters are about that kind of page; two of them, never a task about something else', () => {
    const base = { aboutPage: true, site: 'example.com', mail: false, library: [], webTabs: 1 }
    for (const kind of ['mail', 'shop', 'form', 'article', 'page'] as const) expect(starterRows({ ...base, kind })).toHaveLength(2)
    expect(starterRows({ ...base, kind: 'shop' }).map(r => r.text)).toEqual(['Compare prices for this product', 'Sum up the reviews'])
    expect(starterRows({ ...base, kind: 'form' }).map(r => r.text)[0]).toBe('What does this form ask for?')
    expect(starterRows({ ...base, kind: 'article' }).map(r => r.text)[0]).toBe('Summarize this article')
    expect(starterRows({ ...base }).map(r => r.text)).toEqual(['Summarize this page', 'What are the key points on this page?'])
  })
})
