// SPDX-License-Identifier: AGPL-3.0-only
// SHOP1 (14.10 sweep): a site that refused the task is not a page the answer is "based on". Its page was opened, but its text was withheld from the model, so the line under the answer
// said "Based on 1 page it read: refuse.test" right under "refuse.test isn't letting the agent in". Opening a page of a refusing site is not reading it; a page of it that WAS read stays.
import { describe, expect, it } from 'vitest'
import type { RunEvent, StepEvent } from '../../src/contracts'
import { evidenceOf, refusedSites } from '../../src/runtime/evidence'

const step = (kind: string, origin: string, path = '/'): RunEvent => ({ type: 'step', step: { workerId: 'root', tool: kind === 'read' ? 'read' : 'tabs', kind, tabId: 't1', origin, path, delivery: 'done', profile: { profileId: 'p', name: 'P' }, summary: '' } as StepEvent }) as RunEvent
const refusing = (site: string): RunEvent => ({ type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site, why: 'status' } }) as unknown as RunEvent

describe('evidence after a site refused the task', () => {
  it('a refused page that was only opened is not counted as read', () => {
    const ev = evidenceOf([step('tab_open', 'https://refuse.test', '/item/42'), refusing('refuse.test')])
    expect(ev.pages).toEqual([])
    expect(ev.says.map((s) => s.id)).toContain('say.evidence.pages_0')
    expect(refusedSites([refusing('refuse.test'), refusing('other.test')])).toEqual(new Set(['refuse.test', 'other.test']))
  })
  it('another site, and a page of the refusing site that was really read, still count', () => {
    const ev = evidenceOf([step('tab_open', 'https://shop.test'), step('read', 'https://shop.test'), step('read', 'https://www.refuse.test', '/a'), step('tab_open', 'https://www.refuse.test', '/b'), refusing('refuse.test')])
    expect(ev.pages.map((p) => `${p.origin}${p.path}`)).toEqual(['https://shop.test/', 'https://www.refuse.test/a'])
  })
})
