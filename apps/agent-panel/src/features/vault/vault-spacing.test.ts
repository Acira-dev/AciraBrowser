// SPDX-License-Identifier: AGPL-3.0-only
// UI pass (settings area): Passwords & cards' sub-headings have a size and room of their own; Behaviour's "Fine tuning" note stands clear of the group above it
// (at 24px it read as the last help line of Background).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
describe('settings spacing', () => {
  it('the vault sub-sections have a heading type and a gap', () => {
    const css = read('vault.css')
    expect(css).toMatch(/\.ap-vault__guard, \.ap-vault__signins\)\s*>\s*strong\s*\{[^}]*font:\s*var\(--ap-t-ui\)/)
    expect(css).toMatch(/\.ap-vault__guard, \.ap-vault__signins\)\s*\{[^}]*gap:\s*8px;[^}]*margin-top:\s*20px/)
  })
  it('the Fine tuning note stands at least 40px under the group above', () => {
    const m = read('../behaviour/behaviour.css').match(/\.ap-behaviour__fine\s*\{[^}]*margin:\s*(\d+)px/)
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(40)
  })
})

describe('the password managers\' "Check again"', () => {
  it('is a button like the other two Check again buttons, not a bare grey word', () => {
    const tsx = readFileSync(path.resolve(__dirname, 'BridgesSection.tsx'), 'utf8')
    expect(tsx).toMatch(/className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-bridges__check"/)
    expect(read('vault.css')).not.toMatch(/\.ap-bridges__check\s*\{[^}]*color:/)
  })
})
