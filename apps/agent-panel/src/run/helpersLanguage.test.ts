// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, C22): the state of a parallel helper (working on a site, waiting for you, hit a problem ...) is in the person’s language.
import { setLocale } from '@browser/i18n'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkerView } from '../state/runs'
import { workerStateText } from './HelpersStrip'

afterEach(async () => { await setLocale('en') })
const w = (state: string): WorkerView => ({ workerId: 'w1', label: 'Helper 1', state } as WorkerView)
const STATES = ['running', 'awaiting_approval', 'awaiting_rules', 'user_control', 'stopping', 'stopped', 'interrupted', 'error', 'done'] as const

describe('a helper’s state words (C22)', () => {
  it('English keeps its words', () => {
    expect([workerStateText(w('running'), 'bestbuy.com'), workerStateText(w('running'), undefined), workerStateText(w('error'), undefined), workerStateText(w('done'), undefined), workerStateText(w('stopped'), undefined)]).toEqual(['working on bestbuy.com', 'working', 'hit a problem', 'done', 'stopped'])
  })
  it.each(['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const)('%s: no English word is left', async lang => {
    await setLocale(lang)
    for (const state of STATES) expect(workerStateText(w(state), 'bestbuy.com'), state).not.toMatch(/working|waiting|stopping|stopped|hit a problem|\bdone\b|interrupted/)
  })
})
