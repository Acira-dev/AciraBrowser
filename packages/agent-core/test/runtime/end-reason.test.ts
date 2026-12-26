// SPDX-License-Identifier: AGPL-3.0-only
// I1: a provider failure no retry cures ends the run WITH the provider's plain sentence as the run.state reason, so the status line says
// what to do ("Sign in again in Settings > Model") rather than a bare "Something went wrong". Retryable failures keep the AC-16 path.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

describe('the run says why it ended', () => {
  it('a subscription that needs a new sign-in: run.state error carries the sentence', async () => {
    const said = 'Your ChatGPT sign-in has expired or was revoked. Sign in again in Settings > Model.'
    const scripted = createScriptedModel({ steps: [{ error: said, statusCode: 401 } as never] })
    const h = makeHarness({ model: scripted.model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'chat-end-reason', text: 'hello' })
    await h.rt.idle()
    const end = h.events.filter((e) => e.type === 'run.state' && e.runId === runId).at(-1) as { state?: string; reason?: string } | undefined
    expect(end?.state).toBe('error')
    expect(end?.reason).toContain('Sign in again in Settings > Model')
    expect(scripted.callCount).toBe(1)
  })
})
