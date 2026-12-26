// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (review): a connected coding agent that starts one of its own tools is stopped. The line the person reads says plainly what happened and that the task can be run again:
// no raw tool kind such as "(fetch)", no "not allowed", and no placeholder left over, in every language.
import { setLocale } from '@browser/i18n'
import type { RunEvent } from '@contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { noticeText } from './WorkLog'

afterEach(async () => { await setLocale('en') })
const own = (kind: string): Extract<RunEvent, { type: 'notice' }> => ({ type: 'notice', runId: 'r', chatId: 'c', seq: 1, at: 1, level: 'warn', tpl: 'acp.own_tool_used', values: { agent: 'Claude Code', kind } })
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const

describe('a coding agent stopped for using its own tool', () => {
  it('English: what happened and the way on, with no tool name', () => {
    const t = noticeText(own('fetch'))
    expect(t).toBe('Claude Code was stopped: it tried to use a tool of its own instead of the browser. You can run the task again.')
    expect(t).not.toMatch(/fetch|\(|not allowed/)
  })
  it.each(LANGS)('%s: names the agent, shows no raw kind and no placeholder', async lang => {
    await setLocale(lang)
    for (const kind of ['fetch', 'execute', 'search', 'read', 'edit', 'other']) {
      const t = noticeText(own(kind))
      expect(t, kind).toContain('Claude Code')
      expect(t, kind).not.toMatch(/[{}]/)
      expect(t.toLowerCase(), kind).not.toContain(kind)
    }
  })
})

// The work log cuts a step to one line with an ellipsis (design.css), which hid "You can run the task again." (jsdom has no layout, so the sources are read): a warning or stop notice row is marked data-prose and wraps whole.
import fs from 'node:fs'
import path from 'node:path'
describe('a warning notice in the work log wraps instead of being cut', () => {
  const here = path.dirname(new URL(import.meta.url).pathname)
  const workLog = fs.readFileSync(path.join(here, 'WorkLog.tsx'), 'utf8')
  const css = fs.readFileSync(path.join(here, '../ui/premium/design.css'), 'utf8')
  it('only the notice rows that are not info or a retry carry data-prose, and the stylesheet lets that text wrap', () => {
    expect(workLog).toMatch(/data-prose=\{e\.level === 'info' \|\| retry \? undefined : ''\}/)
    expect(css).toMatch(/\.ap-log__list > \.ap-step\[data-prose\] \.ap-step__text \{ white-space: normal; overflow: visible; text-overflow: clip; \}/)
  })
})
