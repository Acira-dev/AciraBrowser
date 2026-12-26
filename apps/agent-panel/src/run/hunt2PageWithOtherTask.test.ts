// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (25 Dec 2026, the team): the page the person sent with a message is held by a task in another chat (a plan waiting for its Run there). The core still makes its site the task's
// site and says once that the tab stays with the other task; the panel shows that in plain words (a catalog message), with the site when the core gave one.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '@contracts'
import { NOTICE_TEXT, noticeText } from './WorkLog'

const notice = (values: Record<string, string>) => ({ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'notice', level: 'info', tpl: 'notice.page_with_other_task', values }) as Extract<RunEvent, { type: 'notice' }>

describe('notice.page_with_other_task', () => {
  it('names the site and says the tab stays with the task in the other chat', () => {
    expect(NOTICE_TEXT['notice.page_with_other_task']).toBeDefined()
    const text = noticeText(notice({ host: 'shop.example' }))
    expect(text).toContain('shop.example')
    expect(text).toContain('another chat')
    expect(text).toContain('won’t use that tab')
  })
  it('without a site it still says it, in a whole sentence', () => {
    const text = noticeText(notice({}))
    expect(text).toMatch(/^This page is in use by a task in another chat/)
    expect(text).not.toContain('{host}')
  })
})
