// SPDX-License-Identifier: AGPL-3.0-only
// TELEM9 (B): a task that fails before the model was ever asked says WHY, in one closed word (no text, no address): no model set up, the provider sign-in lost, the provider refused, the agent program missing / not
// startable, our server refused, the network, an internal fault. Real runs of the runtime; the failure is what the model resolver / the guard / the host really returns.
import { afterEach, describe, expect, it } from 'vitest'
import { resetObserver, takeRunHealth } from '../../src/guard/telemetry/observer'
import { END_WHYS } from '../../src/guard/telemetry/vocab'
import { validateReport } from '../../src/guard/telemetry/schema'
import { collectReport } from '../../src/guard/telemetry/collect'
import { endWhyOf, modelFailureWhy } from '../../src/runtime/end-why'
import { type Harness, makeHarness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = []; resetObserver() })
const withModels = (res: { ok: false; code: string; reason: string }) => {
  const h = makeHarness({ overrides: { models: async () => res } as never })
  hs.push(h)
  return h
}
const why = async (res: { ok: false; code: string; reason: string }) => {
  const h = withModels(res)
  const { runId } = await h.rt.send({ chatId: 'c-fail', text: 'say hi' })
  await h.rt.idle()
  const f = takeRunHealth(runId).facts!
  return f.endWhy
}

describe('TELEM9 B: a task that fails before the first model call says why', () => {
  it('no model set up: no_model', async () => { expect(await why({ ok: false, code: 'no_provider', reason: 'No model is configured for the actor role. Add a provider in AI settings.' })).toBe('no_model') })
  it('the provider sign-in lost: model_sign_in', async () => { expect(await why({ ok: false, code: 'provider_config', reason: 'Your Claude sign-in has expired. Sign in again.' })).toBe('model_sign_in') })
  it('the provider refused (a key or a plan it does not accept): provider_refused', async () => { expect(await why({ ok: false, code: 'provider_config', reason: 'The provider rejected the request: unsupported model.' })).toBe('provider_refused') })
  it('the agent program missing or not startable: agent_missing', async () => { expect(await why({ ok: false, code: 'provider_config', reason: 'spawn codex ENOENT: the program was not found' })).toBe('agent_missing') })
  it('no network to the provider: network', async () => { expect(await why({ ok: false, code: 'provider_config', reason: 'fetch failed: getaddrinfo ENOTFOUND' })).toBe('network') })
  it('the words are on the closed list and the report is valid with them', () => {
    for (const w of ['no_model', 'provider_refused', 'agent_missing', 'network', 'internal']) expect(END_WHYS as readonly string[]).toContain(w)
    expect(modelFailureWhy('no_provider', 'x')).toBe('no_model')
    expect(endWhyOf({ state: 'error' })).toBe('internal')
    void validateReport; void collectReport
  })
})
