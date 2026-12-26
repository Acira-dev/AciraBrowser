// SPDX-License-Identifier: AGPL-3.0-only
// 19 Nov 2026: Google refuses the Gemini (Code Assist) sign-in for individual accounts. The raw sentence is turned into plain words
// that point at the way that works (an AI Studio API key).
import { describe, expect, it } from 'vitest'
import { GEMINI_SIGN_IN_RETIRED, GEMINI_SIGN_IN_RETIRED_TEXT } from '../../src/providers/subscriptions/flows'

describe('Gemini sign-in retired by Google', () => {
  it('recognises Google\'s refusal and explains the alternative', () => {
    expect(GEMINI_SIGN_IN_RETIRED.test('This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google')).toBe(true)
    expect(GEMINI_SIGN_IN_RETIRED.test('Google did not enable Gemini for this account (403).')).toBe(false)
    expect(GEMINI_SIGN_IN_RETIRED_TEXT).toMatch(/API key/)
    expect(GEMINI_SIGN_IN_RETIRED_TEXT).toMatch(/aistudio\.google\.com/)
  })
})
