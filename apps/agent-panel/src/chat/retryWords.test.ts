// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The founder's try build 19 (10 Dec): the "isn't signed in" card said "then press Retry" over a button that reads "Try again". The card's sentences that
// name its button name it as the button reads (ChatError.tsx RETRY: error.tryAgain), in all 13 languages.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const browser = path.resolve(__dirname, '../../../..')
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
// the turn's failure sentences shown on the card above its Try again button (run/WorkLog.tsx acp.failed, during the turn)
const ON_THE_CARD = ['pn.run.WorkLog.couldNotFinishThisTask', 'pn.run.WorkLog.isNotSignedInOpen2', 'pn.run.WorkLog.cannotUseItsModelWith']

describe('the card names its button as the button reads', () => {
  it('says the Try again label in every language', () => {
    const bad: string[] = []
    for (const lang of LANGS) {
      const words = JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>
      const button = words['error.tryAgain']
      if (!button) { bad.push(`${lang}: no error.tryAgain`); continue }
      for (const id of ON_THE_CARD) if (!words[id]?.includes(button)) bad.push(`${lang} ${id}: does not say "${button}"`)
    }
    expect(bad).toEqual([])
  })
})
