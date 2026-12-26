// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B15: what opens in the agent (Details, Show more, Why, the lists of Settings) uses ONE curve and ONE length, the one of agent-ui/motion.ts; reduced motion respected.
import { act, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EZ } from '@browser/features/agent-ui/motion'
import { UNFOLD_MS, Unfold } from './Unfold'

const css = (f: string) => readFileSync(path.resolve(__dirname, f), 'utf8')
describe('one curve for everything that opens', () => {
  it('look.css names the same curve and length as the code', () => {
    const look = css('look.css')
    expect(look).toContain(`--au-ez: ${EZ.replace(/,\s*/g, ', ')};`)
    expect(look).toContain(`--au-ms: ${UNFOLD_MS}ms;`)
  })
  it('Show more uses those two and no other curve', () => {
    expect(css('../features/rules/ruleEffect.css')).toMatch(/\.ap-effect__more-wrap \{[^}]*var\(--au-ms[^}]*var\(--au-ez/)
  })
})
describe('Unfold', () => {
  it('is not in the page while closed; opens and closes; with no motion (jsdom) it is there or not at once', () => {
    const v = render(<Unfold open={false}><p>more</p></Unfold>)
    expect(v.container.querySelector('.ap-unfold')).toBeNull()
    v.rerender(<Unfold open><p>more</p></Unfold>)
    const el = v.container.querySelector('.ap-unfold')!
    expect(el.hasAttribute('data-open')).toBe(true)
    expect(el.hasAttribute('inert')).toBe(false)
    act(() => v.rerender(<Unfold open={false}><p>more</p></Unfold>))
    expect(v.container.querySelector('.ap-unfold')).toBeNull()
  })
})
