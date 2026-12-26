// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat): the live line of a task at work ("Opening shop.example", "Reading shop.example", "Working") is in the person’s language.
import { setLocale } from '@browser/i18n'
import type { StepEvent } from '@contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { nowText } from './WorkLog'

afterEach(async () => { await setLocale('en') })
const home = { profileId: 'p', label: 'A', name: 'P', home: true }
const step = (kind: string, origin?: string, summary = 'Did something'): StepEvent => ({ workerId: 'w0', tool: 't', kind, profile: home, summary, delivery: 'done', ...(origin ? { origin } : {}) } as StepEvent)

describe('the live line’s words', () => {
  it('English keeps its words', () => {
    expect(nowText(step('navigate', 'https://shop.example/x'))).toBe('Opening shop.example')
    expect(nowText(step('read', 'https://shop.example/x'))).toBe('Reading shop.example')
    expect(nowText(step('click'))).toBe('Working')
  })
  it.each(['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const)('%s: no English word', async lang => {
    await setLocale(lang)
    for (const s of [step('navigate', 'https://shop.example/x'), step('read', 'https://shop.example/x'), step('click')]) {
      const text = nowText(s)
      expect(text).not.toMatch(/Opening|Reading|^Working$/)
    }
  })
})
