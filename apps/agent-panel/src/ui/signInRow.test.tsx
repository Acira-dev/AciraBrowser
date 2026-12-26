// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The team, 25 Dec 2026, seen in Settings > Your AI: in "Continue with Google" the mark stuck to the words and stood too high, "Last used" was glued on, and the "or" line was shorter than the keys.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Key } from '@browser/features/agent-ui/Parts'

const css = readFileSync(path.resolve(__dirname, '../approvals/askCard.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1]!.trim() === selector).at(-1)?.[2] ?? ''

describe('the sign-in form\'s provider keys', () => {
  it('the key wraps what it is given in one span, so that span is the row: mark, 12 px, words, "Last used" at the far end, on one middle line', () => {
    const { container } = render(<Key className="ap-prov"><span className="ap-pmark" /><span>Continue with Google</span><span className="ap-prov__last">Last used</span></Key>)
    expect(container.querySelectorAll('.ap-prov > span')).toHaveLength(1)
    expect(container.querySelectorAll('.ap-prov > span > span')).toHaveLength(3)
    const row = rule('#root.app .ac-form .ap-prov > span')
    expect(row).toMatch(/display: flex/)
    expect(row).toMatch(/align-items: center/)
    expect(row).toMatch(/padding-inline-start: 30px/) // 18 px of mark and 12 px
    expect(rule('#root.app .ac-form .ap-prov > span > .ap-pmark')).toMatch(/position: absolute; inset-inline-start: 0; top: calc\(50% - 9px\)/)
    expect(rule('#root.app .ac-form .ap-prov > span > span')).toMatch(/flex: 1 1 auto/) // the words take the room, so what follows stands at the end
    expect(rule('#root.app .ac-form .ap-prov > span > .ap-prov__last')).toMatch(/flex: 0 1 auto/)
  })
  it('where the two do not fit beside each other the key grows and nothing leaves it', () => {
    expect(rule('#root.app .ac-form .ap-prov > span')).toMatch(/flex-wrap: wrap/)
    expect(rule('#root.app .ac-form .ap-prov')).toMatch(/height: auto; min-height: 36px/)
  })
  it('the "or" line is as wide as the keys, also in Settings, which caps its paragraphs', () => {
    expect(rule('#root.app .ac-form .ap-acc-or')).toMatch(/max-width: none/)
  })
  it('light: a quiet key is a step darker than what lies under it, never a white plate on a white page', () => {
    expect(rule("#root.app[data-theme='light'] .ac-form")).toMatch(/--au-key: var\(--btn-glass-fill, rgb\(0 0 0 \/ \.06\)\)/)
    const buttons = readFileSync(path.resolve(__dirname, '../../../../src/styles/buttons.css'), 'utf8')
    expect(buttons).toMatch(/\n\.app \{\s*--btn-glass-fill: rgb\(0 0 0 \/ 0?\.06\)/)
  })
})
