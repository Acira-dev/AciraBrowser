// SPDX-License-Identifier: AGPL-3.0-only
// TABLOAD2: the line under an answer tells the truth when the run read no page BECAUSE the page never loaded; a run that read no page for any other reason keeps the generic warning.
import { describe, expect, it } from 'vitest'
import type { RunEvent, StepEvent } from '../../src/contracts'
import { evidenceOf, neverLoadedSite } from '../../src/runtime/evidence'
import { sayEnglish } from '../../src/say'

const notice = (site: string): RunEvent => ({ type: 'notice', level: 'warn', tpl: 'notice.page_never_loaded', values: { site } }) as unknown as RunEvent
const failedOpen = { type: 'step', step: { workerId: 'root', tool: 'tabs', kind: 'tab_open', delivery: 'not_sent', profile: { profileId: 'p', name: 'P' }, summary: '' } as StepEvent } as RunEvent
const readStep = { type: 'step', step: { workerId: 'root', tool: 'read', kind: 'read', tabId: 't1', origin: 'https://shop.test', path: '/', delivery: 'done', profile: { profileId: 'p', name: 'P' }, summary: '' } as StepEvent } as RunEvent

describe('evidence line after a page that never loaded', () => {
  it('says plainly that no page could be read and which site did not answer', () => {
    const ev = evidenceOf([failedOpen, notice('shop.test')])
    expect(neverLoadedSite([notice('shop.test')])).toBe('shop.test')
    const ids = ev.says.map((s) => s.id)
    expect(ids).toContain('say.evidence.pages_0_never')
    expect(ids).not.toContain('say.evidence.pages_0')
    expect(sayEnglish(ev.says.find((s) => s.id === 'say.evidence.pages_0_never')!)).toBe('No page could be read: shop.test did not answer')
  })

  it('an answer with no page read and no failed load keeps the generic warning (the answer may claim page content it never saw)', () => {
    const ev = evidenceOf([failedOpen])
    const ids = ev.says.map((s) => s.id)
    expect(ids).toContain('say.evidence.pages_0')
    expect(ids).not.toContain('say.evidence.pages_0_never')
  })

  it('a run that DID read a page after another one never loaded names the pages it read, not the failure', () => {
    const ev = evidenceOf([failedOpen, notice('gone.test'), readStep])
    const ids = ev.says.map((s) => s.id)
    expect(ids).toContain('say.evidence.pages_1')
    expect(ids).not.toContain('say.evidence.pages_0_never')
  })
})
