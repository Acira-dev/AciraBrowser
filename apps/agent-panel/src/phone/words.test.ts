// SPDX-License-Identifier: AGPL-3.0-only
// C18 (agent UI pass): the phone page speaks the phone's language. Every id has a text in all 13 languages, English stays the fallback, and a language the page does not ship reads English.
import { describe, expect, it } from 'vitest'
import { LANGUAGES, WORD_IDS, phoneLanguage, w } from '../../phone/words'
import { COPY, titleFor } from '../../phone/templates'
import { PUSH_COPY } from '../../phone/push'

describe('phone words', () => {
  it('has 12 languages besides English and every id in each', () => {
    expect(LANGUAGES).toHaveLength(12)
    expect(WORD_IDS.length).toBe(75)
    for (const lang of LANGUAGES) for (const id of WORD_IDS) expect(w(id, '', lang), `${lang} ${id}`).not.toBe('')
  })
  it('picks the closest shipped language, or English', () => {
    expect(phoneLanguage('de-AT')).toBe('de')
    expect(phoneLanguage('pt-PT')).toBe('pt-BR')
    expect(phoneLanguage('zh-TW')).toBe('zh-CN')
    expect(phoneLanguage('ar-EG')).toBe('ar')
    expect(phoneLanguage('sv')).toBe('en')
    expect(phoneLanguage(undefined)).toBe('en')
  })
  it('English is the text of the source; another language is not', () => {
    expect(COPY.allow).toBe('Allow once')
    expect(PUSH_COPY.heading).toBe('Notifications')
    expect(titleFor('purchase')).toBe('Place an order or pay')
    expect(w('copy.allow', 'Allow once', 'de')).toBe('Einmal erlauben')
    expect(w('title.purchase', 'x', 'ja')).not.toBe('x')
  })
  it('keeps the words the PC and the person rely on: the QR code, Settings > Phone and the sentences are not left English', () => {
    for (const lang of LANGUAGES) {
      expect(w('copy.unpaired', 'English', lang), lang).not.toBe('English')
      expect(w('copy.allow', 'Allow once', lang), lang).not.toBe('Allow once')
    }
  })
})
