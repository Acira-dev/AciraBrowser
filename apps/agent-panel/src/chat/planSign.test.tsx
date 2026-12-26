// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The list sign on the mode ("plan first" is on) had no rule of its own: an svg is a block here, so it fell into a second line under "Ask first" and the word jumped up. It stands in the word's line, and takes only room the row has.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ModeButton } from './ChipRow'

const css = readFileSync(join(__dirname, 'composer.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string): string => { const at = css.indexOf(`\n${selector} {`); return at < 0 ? '' : css.slice(at, css.indexOf('}', at)) }

describe('the "plan first" sign on the mode', () => {
  it('has a rule that keeps it in the line, and the line keeps its height', () => {
    expect(rule('.ap-mode__plan')).toMatch(/display: inline(-flex|-block)?;/)
    expect(rule('.ap-mode > .au-tb__word')).toMatch(/height: 18px;/)
    expect(rule('.ap-mode__word')).toMatch(/white-space: nowrap;/)
  })
  it('takes its room out of the row\'s gap, never from the names beside it', () => {
    expect(rule('.ap-composer__opens[data-opens="mode"]:has(.ap-mode__plan[data-on])')).toMatch(/width: calc-size\(max-content, size - var\(--ap-plan\)\); max-width: max-content;/)
  })
  it('comes and goes without touching the word: the same nodes, on and off', () => {
    const key = (planFirst: boolean) => <ModeButton posture="ask_first" open={false} onToggle={() => undefined} planFirst={planFirst} />
    const { container, rerender } = render(key(false))
    const word = container.querySelector('.ap-mode__word')!, sign = container.querySelector('.ap-mode__plan')!
    expect(sign.hasAttribute('data-on')).toBe(false)
    rerender(key(true))
    expect(container.querySelector('.ap-mode__word')).toBe(word); expect(container.querySelector('.ap-mode__plan')).toBe(sign)
    expect(sign.hasAttribute('data-on')).toBe(true); expect(sign.querySelector('[data-icon="list"]')).not.toBeNull()
    expect(container.querySelector('.ap-mode')!.textContent).toBe(word.textContent)
  })
})
