// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 17 Dec 2026 (founder): a step read "Did not click generic: the task was stopped". "generic" is the accessibility role of an element without a name. The core now says
// "an element on the page" (packages/agent-core/src/runtime/summary.ts); chats and replays saved before still hold the role, so the panel words it the same way when it shows them.
import { afterEach, describe, expect, it } from 'vitest'
import { applyPanelLanguage, currentLocale, sayText, tr } from './tr'
import { stepWords } from '../features/replay/ReplayView'
import type { Say } from '@contracts'

const wait = async (lang: string) => {
  applyPanelLanguage(lang)
  for (let i = 0; i < 50 && currentLocale() !== lang; i++) await new Promise((r) => setTimeout(r, 20))
  expect(currentLocale()).toBe(lang)
}
afterEach(async () => { await wait('en') })

const stopped = (el: Say): Say => ({ id: 'say.step.out.refused', p: { do: { id: 'say.do.click', p: { el } }, why: { id: 'say.step.why.stopped' } } })

describe('an element with no word of its own, in a chat saved before the fix', () => {
  it('reads "an element on the page", never the role', () => {
    expect(sayText(stopped({ id: 'say.el.role', p: { role: 'generic' } }), 'x')).toBe('Did not click an element on the page: the task was stopped')
    expect(sayText(stopped({ id: 'say.el.role', p: { role: 'presentation' } }), 'x')).toBe('Did not click an element on the page: the task was stopped')
    expect(sayText({ id: 'say.step.click', p: { el: { id: 'say.el.named', p: { role: 'generic', name: 'Save' } } } }, 'x')).toBe('Clicked element “Save”')
    // a name made only of icon glyphs is no name: the role was said alone
    expect(sayText({ id: 'say.step.click', p: { el: { id: 'say.el.named', p: { role: 'generic', name: '' } } } }, 'x')).toBe('Clicked an element on the page')
    expect(sayText({ id: 'say.step.click', p: { el: { id: 'say.el.role', p: { role: 'button' } } } }, 'x'), 'a real role keeps its word').toBe('Clicked button')
  })

  it('in another language too', async () => {
    await wait('de')
    const german = sayText(stopped({ id: 'say.el.role', p: { role: 'generic' } }), 'x')
    expect(german).toContain(tr('say.el.on_page'))
    expect(german).not.toMatch(/generic/i)
  })

  it('the replay\'s line of an old step says it the same way', () => {
    const step = (summary: string) => ({ eventSeq: 1, tMs: 0, tool: 'click', kind: 'click', summary, delivery: 'not_sent', workerId: 'w1' }) as never
    expect(stepWords(step('Clicked generic'), false)).toBe('Did not click an element on the page')
    expect(stepWords(step('Clicked generic “Save”'), false)).toBe('Did not click element “Save”')
    expect(stepWords(step('Clicked button “Place order”'), false)).toBe('Did not click button “Place order”')
  })

  it('the replay in another language says the step\'s own sentence whole, with no English verb in it', async () => {
    await wait('de')
    const step = { eventSeq: 1, tMs: 0, tool: 'click', kind: 'click', summary: 'Clicked button “Senden”', say: { id: 'say.class.click' }, delivery: 'not_sent', workerId: 'w1' } as never
    expect(stepWords(step, true)).toBe('Nicht erledigt: Klicken (Sie haben abgelehnt)')
  })
})
