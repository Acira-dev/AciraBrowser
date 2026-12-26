// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat): the notices of a task that hit a limit or whose model was switched after a failure had English fragments glued into the translated sentence.
import { setLocale } from '@browser/i18n'
import type { RunEvent } from '@contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { noticeText } from './WorkLog'

afterEach(async () => { await setLocale('en') })
const notice = (tpl: string, values: Record<string, string | number | boolean>): Extract<RunEvent, { type: 'notice' }> => ({ type: 'notice', runId: 'r', chatId: 'c', seq: 1, at: 1, level: 'warn', tpl, values })
const OTHER = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const REASONS = ['rate_limited', 'overloaded', 'failing', 'timeout', 'error', 'auth', 'quota', 'credits'] as const
const LIMITS = ['max_steps', 'max_tokens', 'max_wall_ms', 'max_tool_calls', 'max_tabs', 'max_cost', 'max_daily_cost'] as const

describe('a limit and a model switch read as one sentence in the person’s language', () => {
  it('English keeps its words', () => {
    expect(noticeText(notice('notice.budget', { limit: 'max_steps' }))).toBe('Acira reached its step limit for this task and paused.')
    expect(noticeText(notice('notice.budget', { limit: 'max_daily_cost' }))).toBe('Acira reached your daily cost limit and paused.')
    expect(noticeText(notice('notice.model_switched', { from: 'anthropic/claude-sonnet-5-5', to: 'openai/gpt-5', reason: 'rate-limited' }))).toMatch(/because it was rate limited\. The task continues\.$/)
  })
  it.each(OTHER)('%s: no English word is left', async lang => {
    await setLocale(lang)
    for (const limit of LIMITS) expect(noticeText(notice('notice.budget', { limit })), limit).not.toMatch(/\b(its|your|limit|reached|paused|for this task|the cost)\b/)
    for (const reason of REASONS) expect(noticeText(notice('notice.model_switched', { from: 'anthropic/claude-sonnet-5-5', to: 'openai/gpt-5', reason })), reason).not.toMatch(/\bbecause\b|\bit (was|took|returned)\b|\bits (key|quota|credits)\b/)
    expect(noticeText(notice('connector.auth_required', {}))).not.toMatch(/\bA connector\b/)
    expect(noticeText(notice('profile.account_mismatch', {}))).not.toMatch(/another account|a different one/)
  })
})
