// SPDX-License-Identifier: AGPL-3.0-only
// Premium pass (words: the connected AI is the actor): the card's "Suggested by" label and its proposals name the AI once one is connected, and are read when the
// card is drawn (the label map was built when the file loaded, before the AI's name or the language were known).
import { afterEach, describe, expect, it } from 'vitest'
import { setAiName, t } from '@browser/i18n'
import type { CardRow } from '@contracts'
import { sourceLabel } from './CardRule'

const row = (o: Partial<CardRow>): CardRow => ({ provenance: 'ai_suggestion', ...o }) as CardRow

describe('the permission card names the connected AI', () => {
  afterEach(() => setAiName(''))
  it('says the AI by its name once one is connected, and the sentence as it was before', () => {
    expect(sourceLabel(row({ source: 'suggested' }))).toBe('Suggested by the AI')
    setAiName('Claude')
    expect(sourceLabel(row({ source: 'suggested' }))).toBe('Suggested by Claude')
    expect(sourceLabel(row({}))).toBe('Suggested by Claude')
    expect(t('pc.site.proposed')).toBe('To do what you asked, Claude also proposes:')
    expect(t('pc.plan.hint')).toBe('Written by Claude and not checked by Acira. Only the rules below are enforced.')
  })
})
