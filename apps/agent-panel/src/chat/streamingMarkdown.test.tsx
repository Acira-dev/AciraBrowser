// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt (fault 3): while an answer is still being written, an unfinished link / bold / code / list mark reads as its own words, and an unfinished address is not clickable.
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Markdown, unfinished } from './markdown'

const shown = (text: string, streaming: boolean) => {
  const { container } = render(<Markdown text={text} onOpenLink={() => undefined} streaming={streaming} />)
  return { text: container.textContent ?? '', buttons: container.querySelectorAll('button').length, strong: container.querySelectorAll('strong').length, code: container.querySelectorAll('code').length, container }
}

describe('an answer that is still being written', () => {
  it('an unfinished link is its label, plain, with no raw brackets or parentheses and nothing to click', () => {
    for (const partial of ['I opened [CT-4830](desk-fx.test/tickets/CT-', 'I opened [CT-4830](', 'I opened [CT-4830]', 'I opened [CT-4830', 'I opened [CT-4830](https://desk-fx.test/tickets/CT-48']) {
      const r = shown(partial, true)
      expect(r.text, partial).toBe('I opened CT-4830')
      expect(r.buttons, partial).toBe(0)
    }
    expect(shown('See ![chart](https://x.example/c.png', true).text).toBe('See chart')
  })

  it('shows the raw marks while NOT streaming exactly as before (the finished answer keeps its own rules)', () => {
    expect(shown('I opened [CT-4830](desk-fx.test/tickets/CT-', false).text).toBe('I opened [CT-4830](desk-fx.test/tickets/CT-')
    // a finished link is a link whether or not the text is streaming; a no-scheme address is the label only, as it always was
    const done = shown('I opened [CT-4830](https://desk-fx.test/tickets/CT-4830) today', true)
    expect(done.buttons).toBe(1)
    expect(shown('I opened [CT-4830](desk-fx.test/tickets/CT-4830) today', false).text).toBe('I opened CT-4830 today')
  })

  it('an address at the very end is plain text until something follows it; a complete one earlier on the line stays a link', () => {
    const growing = shown('Details are at https://desk-fx.test/tick', true)
    expect(growing.buttons).toBe(0)
    expect(growing.text).toBe('Details are at https://desk-fx.test/tick')
    expect(shown('Details are at https://desk-fx.test/tickets/CT-4830 and more', true).buttons).toBe(1)
    // the same address once the answer is final is the link it always was
    expect(shown('Details are at https://desk-fx.test/tickets/CT-4830', false).buttons).toBe(1)
  })

  it('an unfinished bold, italic, code or strike-through shows its words without the marks', () => {
    expect(shown('The total is **$49.0', true).text).toBe('The total is $49.0')
    expect(shown('Run `npm inst', true).text).toBe('Run npm inst')
    expect(shown('It is *very', true).text).toBe('It is very')
    expect(shown('~~old pri', true).text).toBe('old pri')
    expect(shown('Done: **all** and **partly', true).text).toBe('Done: all and partly')
    expect(shown('Done: **all** and **partly', true).strong).toBe(1)
  })

  it('a list or heading mark with nothing after it yet is not shown; one with text is a list item', () => {
    for (const lone of ['Steps:\n-', 'Steps:\n- ', 'Steps:\n1.', 'Steps:\n##', 'Steps:\n>', 'Steps:\n•']) expect(shown(lone, true).text, JSON.stringify(lone)).toBe('Steps:')
    const r = shown('Steps:\n- first\n- sec', true)
    expect(r.container.querySelectorAll('li')).toHaveLength(2)
    expect(r.text).toBe('Steps:firstsec')
  })

  it('inside an unclosed code block the text is shown as written', () => {
    expect(unfinished('```js\nconst a = [1](2')).toBe('```js\nconst a = [1](2')
    expect(unfinished('```js\nx\n```\nafter [a](b')).toBe('```js\nx\n```\nafter a')
  })

  it('finished lines and an empty text pass through unchanged', () => {
    for (const t of ['', 'Plain sentence.', 'A **bold** and `code` and [a](https://a.example/x) done.', '- one\n- two']) expect(unfinished(t), t).toBe(t)
  })
})
