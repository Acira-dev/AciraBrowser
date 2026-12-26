// SPDX-License-Identifier: AGPL-3.0-only
// Campaign final1 RS-2: books.toscrape.com's HTML indentation reached the model as ~10 KB of spaces, so the first `read` page ended before
// the first book. The page script's last step (TIDY_MARKDOWN_SRC, run as is here) drops that padding and keeps real structure.
import { describe, expect, it } from 'vitest'
import { buildContentMarkdownExpression, TIDY_MARKDOWN_SRC } from '../../src/cdp/content-markdown'

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const tidy = new Function(`return (${TIDY_MARKDOWN_SRC})`)() as (md: string) => string

describe('page markdown tidy', () => {
  it('drops page indentation and space runs (the books.toscrape shape) and keeps the first item early', () => {
    const pad = ' '.repeat(62)
    const raw = `[Books to Scrape](https://x/) We love being scraped!${pad}\n\n${pad}\n         - [Home](https://x/)\n${' '.repeat(46)}1. [A Light in the Attic](https://x/a)${pad}\n\n### [A Light in the ...](https://x/a)\n\n${pad}\n\n£51.77\n\n      \n\nIn stock`
    const out = tidy(raw)
    expect(out).toBe('[Books to Scrape](https://x/) We love being scraped!\n\n         - [Home](https://x/)\n1. [A Light in the Attic](https://x/a)\n\n### [A Light in the ...](https://x/a)\n\n£51.77\n\nIn stock')
    expect(out.length).toBeLessThan(raw.length / 2)
  })

  it('keeps list nesting, single spaces, tables and code blocks exactly', () => {
    const md = '- a\n  - b\n    - c\n\n| x | y |\n| --- | --- |\n| 1 | 2 |\n\n```js\nif (a)  {\n    return   1\n}\n```\n\ntext  with   gaps'
    expect(tidy(md)).toBe('- a\n  - b\n    - c\n\n| x | y |\n| --- | --- |\n| 1 | 2 |\n\n```js\nif (a)  {\n    return   1\n}\n```\n\ntext with gaps')
  })

  it('is part of the injected page script', () => {
    expect(buildContentMarkdownExpression({})).toContain(TIDY_MARKDOWN_SRC)
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    expect(() => new Function('return ' + buildContentMarkdownExpression({ viewportOnly: true }))).not.toThrow() // still valid JS
  })
})
