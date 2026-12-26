// SPDX-License-Identifier: AGPL-3.0-only
// R101 RA-3 (real run): a provider failure cut an answer after 671 characters; "Try again" gave only the continuation (457 characters, starting mid-sentence). After a retry
// or Resume the cut-off text is removed from the chat and the model writes the complete answer: the person sees ONE complete answer.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { CONTINUE_TEXT, dropFailedFragment } from '../../src/runtime/failed-fragment'
import { MAX_AUTO_RESUMES } from '../../src/runtime/resume'
import { type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const FRAGMENT = 'Here are the three main opinions. First, commenters doubt that a new platform will'
const FULL = 'The three main opinions: 1. doubt about a new platform; 2. cost; 3. moderation.'
// every attempt streams the same cut-off text and then fails inside the stream (a provider 503 after the first token): the automatic resumes are used up, the run ends in error
const cutSteps = () => Array.from({ length: MAX_AUTO_RESUMES + 1 }, () => ({ text: FRAGMENT, streamError: 'overloaded', statusCode: 529 }) as never)

async function failedRun(h: Harness, chatId: string, text: string) {
  const { runId } = await h.rt.send({ chatId, text })
  await h.rt.idle()
  expect(h.runObj(runId).state).toBe('error')
  return runId
}
const storedAssistantText = (h: Harness, chatId: string): string =>
  h.store
    .repo<any>('messages')
    .list({ chatId })
    .filter((m: any) => m.role === 'assistant')
    .map((m: any) => (m.ui.parts ?? []).map((p: any) => (p.type === 'text' ? p.text : '')).join(''))
    .join('|')

describe('R101 RA-3: a retry after an answer cut by a provider failure shows one complete answer', () => {
  it('Try again (the same request again): the cut-off text is gone from the chat and the model is told to write the whole answer', async () => {
    const scripted = createScriptedModel({ steps: [...cutSteps(), { text: FULL }] })
    const h = makeHarness({ model: scripted.model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
    hs.push(h)
    await failedRun(h, 'c-retry', 'tell me the three main opinions in the comments')
    expect(storedAssistantText(h, 'c-retry')).toContain('First, commenters doubt')
    const before = scripted.callCount
    const { runId } = await h.rt.send({ chatId: 'c-retry', text: 'tell me the three main opinions in the comments' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    const prompt = JSON.stringify(scripted.calls[before].prompt)
    expect(prompt).not.toContain('First, commenters doubt') // the model does not see its cut-off text and cannot carry on from it
    expect(prompt).toContain('cut off by a failure of the model service')
    expect(prompt).toContain('Write the complete answer now, from the start')
    expect(storedAssistantText(h, 'c-retry')).toBe(FULL) // after a reload the chat holds one complete answer, no fragment
  })

  it('Resume ("Continue where you stopped.") does the same', async () => {
    const scripted = createScriptedModel({ steps: [...cutSteps(), { text: FULL }] })
    const h = makeHarness({ model: scripted.model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
    hs.push(h)
    await failedRun(h, 'c-resume', 'tell me the three main opinions in the comments')
    const before = scripted.callCount
    await h.rt.send({ chatId: 'c-resume', text: CONTINUE_TEXT })
    await h.rt.idle()
    expect(JSON.stringify(scripted.calls[before].prompt)).not.toContain('First, commenters doubt')
    expect(storedAssistantText(h, 'c-resume')).toBe(FULL)
  })

  it('a different request keeps what was written; a run that did not end in an error is untouched', async () => {
    const scripted = createScriptedModel({ steps: [...cutSteps(), { text: 'something else' }] })
    const h = makeHarness({ model: scripted.model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
    hs.push(h)
    await failedRun(h, 'c-other', 'tell me the three main opinions in the comments')
    expect(dropFailedFragment(h.store as never, 'c-other', 'and what about the weather?')).toBeUndefined()
    expect(storedAssistantText(h, 'c-other')).toContain('First, commenters doubt')
    const ok = createScriptedModel({ steps: [{ text: 'fine' }, { text: 'fine again' }] })
    const h2 = makeHarness({ model: ok.model as never })
    hs.push(h2)
    await h2.rt.send({ chatId: 'c-ok', text: 'say fine' })
    await h2.rt.idle()
    expect(dropFailedFragment(h2.store as never, 'c-ok', 'say fine')).toBeUndefined()
    expect(storedAssistantText(h2, 'c-ok')).toBe('fine')
  })
})
