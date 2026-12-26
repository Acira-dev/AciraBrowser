// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 RA-4: free text (the person's words, a model's answer, a title, a quoted site) is laid out by ITS OWN direction. An Arabic answer in a left-to-right app reads right-to-left,
// block by block; code stays left-to-right; mixed Arabic + English + addresses keep their order; the app's own words are not touched.
import { render } from '@testing-library/react'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { applyPanelLanguage, currentLocale, sayText } from '../ui/tr'
import { autoDir, firstStrongDir, hasRtl, isolate } from '../ui/bidi'
import { Markdown } from './markdown'

const AR = 'قناة السويس ممر مائي اصطناعي في مصر يربط البحر المتوسط بالبحر الأحمر.'
const HE = 'תעלת סואץ היא תעלה מלאכותית במצרים.'
const MIXED = 'Wikipedia: قناة السويس (193 km) - https://ar.wikipedia.org/wiki/قناة_السويس'
const wait = async (lang: string) => {
  applyPanelLanguage(lang)
  for (let i = 0; i < 50 && currentLocale() !== lang; i++) await new Promise((r) => setTimeout(r, 20))
}
afterEach(async () => { await wait('en') })

describe('direction helpers', () => {
  it('reads the first strong letter: Arabic and Hebrew are right-to-left, Latin left-to-right, digits and symbols have none', () => {
    expect(firstStrongDir(AR)).toBe('rtl')
    expect(firstStrongDir(HE)).toBe('rtl')
    expect(firstStrongDir('Suez Canal')).toBe('ltr')
    expect(firstStrongDir('  123 — 45%')).toBeUndefined()
    expect(firstStrongDir('1869 كتاب')).toBe('rtl') // a leading number does not decide
    expect(firstStrongDir('https://x.org كان')).toBe('ltr') // an address first: the first strong letter is "h" (what dir="auto" does)
    expect(hasRtl('abc')).toBe(false)
    expect(hasRtl('abc ب')).toBe(true)
  })
  it('a cell of digits keeps the table direction (no dir), text gets auto', () => {
    expect(autoDir('193')).toBeUndefined()
    expect(autoDir('193 km')).toBe('auto')
    expect(autoDir('١٩٣ كم')).toBe('auto')
  })
  it('isolates only text that has a right-to-left letter, so every other sentence is byte for byte what it was', () => {
    expect(isolate('example.com')).toBe('example.com')
    expect(isolate('Read the page')).toBe('Read the page')
    expect(isolate('لخّص المقال')).toBe('⁨لخّص المقال⁩')
    expect(isolate(isolate('لخّص'))).toBe('⁨لخّص⁩') // never twice
  })
})

describe('an answer is laid out block by block', () => {
  const answer = [
    '## ' + AR,
    AR + ' ' + 'See https://example.org/x for more.',
    '- ' + AR,
    '- ' + HE,
    '1. ' + AR,
    '> ' + AR,
    '| الاسم | الطول |',
    '| --- | --- |',
    '| القناة | 193 |',
    '',
    MIXED,
    '',
    AR + ' [المصدر](https://example.org/x).',
    '',
    'Use **bold** and `code` here.',
    '',
    '```js',
    'const a = 1',
    '```',
  ].join('\n')
  const mount = () => {
    const { container } = render(<Markdown text={answer} onOpenLink={() => undefined} />)
    return <T extends Element>(sel: string) => [...container.querySelectorAll<T>(sel)]
  }

  it('every paragraph, heading, list, quote and table carries its own direction', () => {
    const q = mount()
    for (const el of q('.ap-md > p, .ap-md > blockquote, .ap-md > ul, .ap-md > ol, .ap-md__h')) expect(el.getAttribute('dir'), el.outerHTML.slice(0, 60)).toBe('auto')
    expect(q('ul, ol').length).toBeGreaterThanOrEqual(2)
    expect(q('table')[0]!.getAttribute('dir')).toBe('rtl') // the table reads in the direction of its first text (an Arabic header: columns run right to left)
    expect(q('blockquote')).toHaveLength(1)
  })
  it('a text cell is auto and a number cell inherits', () => {
    const q = mount()
    const cells = q('td')
    expect(cells[0]!.getAttribute('dir')).toBe('auto')
    expect(cells[1]!.getAttribute('dir')).toBeNull()
    expect(q('th').every((h) => h.getAttribute('dir') === 'auto')).toBe(true)
  })
  it('code stays left-to-right: the block, an inline span, and the address a link shows', () => {
    const q = mount()
    expect(q('.ap-codeblock')[0]!.getAttribute('dir')).toBe('ltr')
    expect(q('code.ap-code')[0]!.getAttribute('dir')).toBe('ltr')
    const domains = q('.ap-link__domain')
    expect(domains.length).toBeGreaterThan(0)
    expect(domains.every((d) => d.getAttribute('dir') === 'ltr')).toBe(true)
  })
  it('a link keeps its own isolate (its label is the page’s words)', () => {
    const q = mount()
    expect(q('button.ap-link').every((b) => b.getAttribute('dir') === 'auto')).toBe(true)
  })
})

describe('the places that show the person’s or a model’s words say so', () => {
  const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
  const SITES: Array<[string, string]> = [
    ['./Messages.tsx', 'className="ap-bubble__text" dir="auto"'],
    ['./Composer.tsx', 'className="ap-composer__input au-field"\r\n          dir="auto"'],
    ['./QueueTray.tsx', 'className="ap-queue__text" dir="auto"'],
    ['../chats/ChatsPopover.tsx', 'className="ap-chatrow__title" dir="auto"'],
    ['../app/App.tsx', 'className="ap-head__name" dir="auto"'],
    ['../permissions/PermissionCard.tsx', '<span dir="auto" data-testid="card-task">'],
    ['../permissions/PermissionCard.tsx', 'className="au-plan__input" dir="auto"'],
    ['../approvals/ApprovalCard.tsx', 'className="ap-approval__quote" dir="auto"'],
    ['../features/replay/ReplayView.tsx', 'className="rp-title" dir="auto"'],
    ['../features/audit/AuditSection.tsx', 'className="lib-title" dir="auto"'],
  ]
  for (const [file, snippet] of SITES) {
    it(file + ' ' + snippet.slice(0, 40).replace(/\s+/g, ' '), () => {
      const text = read(file)
      expect(text.replace(/\r\n/g, '\n').includes(snippet.replace(/\r\n/g, '\n')), snippet).toBe(true)
    })
  }
  it('the message layout uses logical properties, so a right-to-left answer is not given a left margin', () => {
    const css = read('../ui/thread.css')
    expect(css).not.toMatch(/\.ap-md[^{]*\{[^}]*padding-left/)
    expect(css).toMatch(/\.ap-md blockquote::before \{ inset-inline-start: 0/)
  })
})

describe('a sentence of the core that quotes the person’s words', () => {
  it('isolates an Arabic site or title inside an English sentence, and leaves every other sentence as it was', async () => {
    const quoted = sayText({ id: 'say.answer.page.phone', p: { n: 1, site: 'قناة-السويس.مصر' } }, 'x')
    expect(quoted).toContain('⁨قناة-السويس.مصر⁩')
    const plain = sayText({ id: 'say.answer.page.phone', p: { n: 1, site: 'example.com' } }, 'x')
    expect(plain).toBe('This phone number comes from example.com, not from you. Acira has not checked it.')
  })
})
