// SPDX-License-Identifier: AGPL-3.0-only
// LEFT1 item 7b (real-app sweep NIGHT2-A row 5): Acira's own tool hints appended to a page result ("call list_saved_logins ... request_user_help with kind login") reached the person's answer when a local model echoed them.
// Path: runtime/dispatcher.ts login-wall note (withNote) -> tool result text -> model -> answer. Every such hint now opens with a fixed private line (runtime/model-messages.ts PRIVATE_HINT_LEAD).
import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness } from './helpers'
import { PRIVATE_HINT_LEAD } from '../../src/runtime/model-messages'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })

describe('LEFT1: tool hints are marked private to the model', () => {
  it('the lead names the rule and never contains a tool name of its own', () => {
    expect(PRIVATE_HINT_LEAD).toMatch(/for you only/)
    expect(PRIVATE_HINT_LEAD).toMatch(/never repeat/)
  })
  it('a note added to a page result opens with the lead (and keeps the page text before it)', async () => {
    const h = makeHarness({ agent: fakeAgentFactory(() => Promise.resolve()) })
    hs.push(h)
    const out = (h.rt.dispatcher as unknown as { withNote(o: unknown, n: string): { data: { text: string } } }).withNote({ ok: true, delivery: 'done', data: { text: 'Garden tips' } }, 'This page is asking for a login. Never type a username or password yourself.')
    expect(out.data.text.startsWith('Garden tips\n' + PRIVATE_HINT_LEAD)).toBe(true)
    expect(out.data.text).toContain('This page is asking for a login.')
  })
})
