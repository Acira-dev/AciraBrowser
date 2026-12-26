// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review 2 (providers area): the sign-in landing page's provider mark. A backspace character in the source stood where \b was meant, so Meta never matched.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LANDING_MARKS, landingMarkFor } from '../../../src/providers/subscriptions/landing-marks'

describe('landingMarkFor', () => {
  it.each(['Meta', 'Meta AI', 'meta ai', 'Muse', 'Muse Spark'])('%s gets the Meta mark', (name) => {
    expect(landingMarkFor(name)).toBe(LANDING_MARKS.meta)
  })
  it.each(['ChatGPT', 'Claude', 'GitHub Copilot', 'Gemini', 'OpenRouter', 'Grok', 'Kimi', 'Qwen', 'Anthropic'])('%s keeps its own mark', (name) => {
    expect(landingMarkFor(name)).toBeDefined()
    expect(landingMarkFor(name)).not.toBe(LANDING_MARKS.meta)
  })
  it('a word that only contains "meta" is not Meta, and an unknown name has no mark', () => {
    expect(landingMarkFor('Metadata Cloud')).toBeUndefined()
    expect(landingMarkFor('Acme')).toBeUndefined()
  })
  it('the source holds no control character (the backspace that stood for \\b)', () => {
    const src = readFileSync(new URL('../../../src/providers/subscriptions/landing-marks.ts', import.meta.url), 'utf8')
    // eslint-disable-next-line no-control-regex
    expect(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(src)).toBe(false)
  })
})
