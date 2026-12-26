// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW U10 (19 Dec 2026, RULED by the team: an unattended run never waits on a person): the core says once per scheduled run that a step which needed the person's OK was not done.
// The panel shows it in plain words (a catalog message, so it follows the person's language); an unknown notice would have shown nothing at all.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '@contracts'
import { NOTICE_TEXT, noticeText } from './WorkLog'

describe('notice.unattended_skipped', () => {
  it('is a known notice with plain words and the normal way on', () => {
    expect(NOTICE_TEXT['notice.unattended_skipped']).toBeDefined()
    const text = noticeText({ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'notice', level: 'warn', tpl: 'notice.unattended_skipped', values: {} } as Extract<RunEvent, { type: 'notice' }>)
    // 14.12 clarity: the run is in its schedule's own chat now, so the way on is "ask here"
    expect(text).toContain("so it wasn't done")
    expect(text).toContain('Ask here')
  })
})
