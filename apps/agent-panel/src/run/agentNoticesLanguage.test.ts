// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat): the coding agent's stop notices, the cost words and the words of a refused step are in the person’s language.
import { setLocale } from '@browser/i18n'
import type { RunEvent } from '@contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { costText, formatCost } from './format'
import { noticeText, refusedText } from './WorkLog'

afterEach(async () => { await setLocale('en') })
const notice = (tpl: string, values: Record<string, string | number | boolean>): Extract<RunEvent, { type: 'notice' }> => ({ type: 'notice', runId: 'r', chatId: 'c', seq: 1, at: 1, level: 'warn', tpl, values })
const OTHER = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const TOOLS = ['click', 'type', 'select', 'press_key', 'navigate', 'tab_open', 'upload', 'download', 'scroll', 'hover', 'other_thing'] as const

describe('coding-agent notices, cost words and refused steps', () => {
  it('English keeps its words', () => {
    expect(noticeText(notice('acp.budget', { agent: 'Codex', limit: 'steps' }))).toBe('Codex reached its step limit for one task and was stopped.')
    expect(noticeText(notice('acp.budget', { agent: 'Codex', limit: 'output' }))).toBe('Codex reached its length limit for one task and was stopped.')
    expect(noticeText(notice('acp.agent_warning', { agent: 'Codex', detail: 'x' }))).toBe('Codex noted: x')
    expect(formatCost(1.234)).toBe('about $1.23')
    expect(costText({})).toBe('not estimated')
    expect(refusedText('click')).toBe('Couldn’t click that')
    expect(refusedText('weird')).toBe('Couldn’t do that step')
  })
  it.each(OTHER)('%s: no English word is left', async lang => {
    await setLocale(lang)
    for (const limit of ['steps', 'output', 'time']) expect(noticeText(notice('acp.budget', { agent: 'Codex', limit })), limit).not.toMatch(/\b(reached|limit|stopped)\b/)
    expect(noticeText(notice('acp.effort_not_set', { agent: 'Codex' }))).not.toMatch(/used the model|thinking level/)
    expect(noticeText(notice('acp.agent_warning', { agent: 'Codex', detail: 'x' }))).not.toMatch(/noted/)
    expect(formatCost(1.234)).not.toMatch(/about/)
    expect(costText({})).not.toMatch(/not estimated/)
    for (const t of TOOLS) expect(refusedText(t), t).not.toMatch(/Couldn.t/)
  })
})

// EFF-U12: the one quiet line for the page's own images / fonts the guard cancelled (count and site only; the run details and the Audit, never a question)
describe('EFF-U12: page requests that were not sent', () => {
  it('English: how many and which site, nothing else', () => {
    expect(noticeText({ ...notice('notice.page_requests_not_sent', { count: 12, host: 'shopcdn.example' }), level: 'info' })).toBe('The step ran; 12 page requests to shopcdn.example were not sent.')
  })
  it.each(OTHER)('%s: no English word is left, the site and the count stay', async lang => {
    await setLocale(lang)
    const t = noticeText({ ...notice('notice.page_requests_not_sent', { count: 12, host: 'shopcdn.example' }), level: 'info' })
    expect(t).toContain('shopcdn.example')
    expect(t).toContain('12')
    expect(t).not.toMatch(/\b(The step ran|page requests|were not sent)\b/)
  })
})

// EFF-U13: the one folded line for the web searches of a worker whose only source is one site, answered at once (count only: no query word, no site)
describe('EFF-U13: web searches that were not sent', () => {
  it('English: how many, nothing else', () => {
    expect(noticeText({ ...notice('notice.searches_not_sent', { count: 7, worker: 'w1' }), level: 'info' })).toBe('7 more web searches were not sent.')
  })
  it.each(OTHER)('%s: no English word is left, the count stays', async lang => {
    await setLocale(lang)
    const t = noticeText({ ...notice('notice.searches_not_sent', { count: 7, worker: 'w1' }), level: 'info' })
    expect(t).toContain('7')
    expect(t).not.toMatch(/\b(more web searches|were not sent)\b/)
    expect(t).not.toContain('w1')
  })
})

// EFF-U14: one search reads as one (the folded count is often 1)
describe('EFF-U14: the folded line for a single search', () => {
  it('English: "1 more web search was not sent."', () => {
    expect(noticeText({ ...notice('notice.searches_not_sent', { count: 1, worker: 'w1' }), level: 'info' })).toBe('1 more web search was not sent.')
  })
})
