// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D2 row 12: the newest streamed words fade in (opacity only). The text, the copied text and the markdown result are the same with the fade on and off; nothing is wrapped once the
// stream ended; no extra render per token; links, code and tables are never split; a 5,000-word answer streams without a render-time regression; the log's aria-live stays off.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Profiler } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Markdown } from './markdown'
import { FADE_WORDS, fadeNodes, tailStart } from '../ui/motion/d-stream'

afterEach(cleanup)
const noop = () => undefined
const html = (text: string, streaming: boolean, fade?: boolean) => {
  const { container, unmount } = render(<Markdown text={text} onOpenLink={noop} streaming={streaming} fade={fade} />)
  const out = { text: container.textContent ?? '', inner: container.innerHTML, spans: container.querySelectorAll('.ap-md__fade').length, root: container }
  return Object.assign(out, { unmount })
}
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')
const DOCS = [
  `Here is a plain answer that keeps going and going ${words(40)}`,
  `Intro\n\n- first item\n- second item ${words(30)}`,
  `1. one\n2. two\n   - nested ${words(25)}\n`,
  `Some text with **bold words at the end ${words(5)}**`,
  `Read [the page](https://example.com/a) and then ${words(30)} and [another link](https://example.com/b)`,
  'Code:\n\n```sh\nls -la\n```\n\nafter the code ' + words(22),
  '| a | b |\n|---|---|\n| 1 | 2 |\n\nafter table ' + words(22),
  `# Heading\n\ntext ${words(25)} with \`inline code\``,
  'half a wor',
  '',
]

describe('MOTION-D2 row 12: the streaming tail fades, the text never changes', () => {
  it('the text is byte-equal with the fade on and off, for every shape, at every prefix of one answer', () => {
    for (const d of DOCS) {
      const a = html(d, true, true), b = html(d, true, false)
      expect(a.text).toBe(b.text)
      a.unmount(); b.unmount()
    }
    const doc = DOCS[0]!
    for (let n = 1; n < doc.length; n += 17) {
      const a = html(doc.slice(0, n), true, true), b = html(doc.slice(0, n), true, false)
      expect(a.text).toBe(b.text)
      a.unmount(); b.unmount()
    }
  })
  it('the helper joins back to exactly the same string', () => {
    const joined = (nodes: unknown[]) => nodes.map(n => (typeof n === 'string' ? n : (n as { props: { children: string } }).props.children)).join('')
    for (const s of ['', 'a', ' lead', 'two words', words(60), `${words(30)}\n\n${words(30)}  `, 'tab\tsep  x']) expect(joined(fadeNodes(s, 'k'))).toBe(s)
  })
  it('only the newest words are wrapped (at most the window) and a short answer wraps all of its words', () => {
    const a = html(words(100), true, true)
    expect(a.spans).toBe(FADE_WORDS)
    a.unmount()
    const b = html('three small words', true, true)
    expect(b.spans).toBe(3)
    b.unmount()
    expect(tailStart(words(100))).toBeGreaterThan(0)
    expect(tailStart('few words')).toBe(0)
  })
  it('nothing is wrapped when the stream has ended, whatever `fade` says by default', () => {
    const a = html(words(60), false)
    expect(a.spans).toBe(0)
    expect(a.inner).not.toContain('ap-md__fade')
    a.unmount()
    const b = html(words(60), true) // streaming, but jsdom does not animate: no wrapping by default
    expect(b.spans).toBe(0)
    b.unmount()
  })
  it('links, code, tables and bold are never split or wrapped', () => {
    for (const d of DOCS) {
      const a = html(d, true, true)
      expect(a.root.querySelectorAll('a .ap-md__fade, code .ap-md__fade, pre .ap-md__fade, table .ap-md__fade, strong .ap-md__fade, button .ap-md__fade')).toHaveLength(0)
      a.unmount()
    }
    // a line that ENDS in a link or code has no plain tail: nothing in it fades
    const l = html('see [the page](https://example.com/a)', true, true)
    expect(l.spans).toBe(0)
    l.unmount()
  })
  it('a word keeps its span while the sentence grows (it fades once), and the half-written word is the same span as the whole word', () => {
    const { container, rerender } = render(<Markdown text="alpha beta gam" onOpenLink={noop} streaming fade />)
    const first = Array.from(container.querySelectorAll('.ap-md__fade'))
    expect(first.map(e => e.textContent)).toEqual(['alpha', 'beta', 'gam'])
    rerender(<Markdown text="alpha beta gamma delta" onOpenLink={noop} streaming fade />)
    const next = Array.from(container.querySelectorAll('.ap-md__fade'))
    expect(next.map(e => e.textContent)).toEqual(['alpha', 'beta', 'gamma', 'delta'])
    expect(next[0]).toBe(first[0])
    expect(next[1]).toBe(first[1])
    expect(next[2]).toBe(first[2])
  })
  it('no extra render per token: the same number of renders with the fade on and off', () => {
    const count = (fade: boolean) => {
      let n = 0
      const el = (t: string) => <Profiler id="m" onRender={() => { n++ }}><Markdown text={t} onOpenLink={noop} streaming fade={fade} /></Profiler>
      const { rerender, unmount } = render(el('a'))
      for (let i = 2; i < 60; i++) rerender(el(words(i)))
      unmount()
      return n
    }
    expect(count(true)).toBe(count(false))
  })
  it('a 5,000-word answer streams without a render-time regression (token by token, tail only)', () => {
    // RULED 13 Dec 2026 (the team, MOTION-D4): the wall-clock timing failed under machine load; the same intent is counted instead: DOM nodes added per streamed token.
    const doc = Array.from({ length: 50 }, (_, p) => `Paragraph ${p}: ${words(100)}.`).join('\n\n') // 5,000 words, 50 paragraphs
    const added = (fade: boolean, size: number) => {
      const { container, rerender, unmount } = render(<Markdown text={doc.slice(0, size)} onOpenLink={noop} streaming fade={fade} />)
      const mo = new MutationObserver(() => undefined)
      mo.observe(container, { childList: true, subtree: true })
      let total = 0
      const TOKENS = 20
      const step = 6
      for (let i = 1; i <= TOKENS; i++) {
        rerender(<Markdown text={doc.slice(0, size + i * step)} onOpenLink={noop} streaming fade={fade} />)
        total += mo.takeRecords().reduce((n, r) => n + r.addedNodes.length, 0)
      }
      mo.disconnect(); unmount()
      return total / TOKENS
    }
    const early = added(true, 400) - added(false, 400)
    const late = added(true, doc.length - 200) - added(false, doc.length - 200)
    // the fade's extra work per token is bounded by the tail window and does not grow with the answer
    expect(late).toBeLessThanOrEqual(2 * FADE_WORDS + 4)
    expect(late).toBeLessThanOrEqual(early + 2 * FADE_WORDS)
  })
  it('the log keeps aria-live="off", the fade spans carry no aria attributes, and the stylesheet is opacity only and off for reduced motion', () => {
    const messages = readFileSync(join(__dirname, 'Messages.tsx'), 'utf8')
    expect(messages).toMatch(/role="log"[\s\S]{0,200}aria-live="off"/)
    const a = html(words(30), true, true)
    for (const s of Array.from(a.root.querySelectorAll('.ap-md__fade'))) expect(s.getAttributeNames()).toEqual(['class'])
    a.unmount()
    const css = readFileSync(join(__dirname, '../ui/motion/d-stream.css'), 'utf8')
    expect(css).toMatch(/@keyframes d-word-in \{ from \{ opacity: 0; \} \}/)
    expect(css).not.toMatch(/transform|translate|scale\(/)
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none/)
    expect(css).toMatch(/data-reduced-motion="true"[\s\S]*animation: none/)
  })
})
