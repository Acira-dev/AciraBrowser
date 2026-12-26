// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U1-34): Copy writes the Markdown as plain text AND the formatted answer as HTML; without a two-form clipboard it still copies the text.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { answerHtml, copyAnswer } from './copyRich'

afterEach(() => { vi.unstubAllGlobals(); delete (navigator as unknown as { clipboard?: unknown }).clipboard })

describe('copy an answer', () => {
  it('renders a list as a list (no controls, no classes)', () => {
    const html = answerHtml('Pick one:\n\n- the 2 m cable\n- the 3 m cable')
    expect(html).toMatch(/<ul(?: dir="auto")?>\s*<li>the 2 m cable<\/li>\s*<li>the 3 m cable<\/li>\s*<\/ul>/)
    expect(html).not.toMatch(/class=|<button/)
  })

  it('writes both forms when the browser can, plain text otherwise', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    class Item { constructor(public data: Record<string, Blob>) {} }
    vi.stubGlobal('ClipboardItem', Item)
    Object.assign(navigator, { clipboard: { write, writeText: vi.fn() } })
    await copyAnswer('- a\n- b')
    expect(write).toHaveBeenCalledTimes(1)
    const item = write.mock.calls[0]![0][0] as Item
    expect(Object.keys(item.data).sort()).toEqual(['text/html', 'text/plain'])
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.unstubAllGlobals()
    Object.assign(navigator, { clipboard: { writeText } })
    await copyAnswer('- a\n- b')
    expect(writeText).toHaveBeenCalledWith('- a\n- b')
  })
})
