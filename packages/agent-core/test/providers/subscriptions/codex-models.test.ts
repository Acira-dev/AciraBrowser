// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL: the ChatGPT (Codex) route lists the models of THE ACCOUNT, the way the Codex CLI does (`GET chatgpt.com/backend-api/codex/models?client_version=`), instead of trusting a catalogue
// that goes stale. The answer below is the real one (the Codex CLI's own cache on this computer, 21 Nov 2026), reduced to what carries the shape: slug, visibility, supported_in_api, priority.
import { afterEach, describe, expect, it } from 'vitest'
import { FLOWS } from '../../../src/providers/subscriptions'
import { CODEX_CLIENT_VERSION, SUBSCRIPTIONS } from '../../../src/providers/subscriptions/defs'
import { codexModelSlugs } from '../../../src/providers/subscriptions/flows'
import { verifyConnection } from '../../../src/providers/subscriptions/verify'
import { jwt, type Call, type MockServer, mockServer } from './mock-servers'

const REAL_SHAPE = {
  models: [
    ['gpt-6.2-sol', 'list', 1],
    ['gpt-6.2-astra', 'list', 2],
    ['gpt-6.1-terra', 'list', 3],
    ['gpt-reserve', 'hide', 4],
    ['gpt-6.1-sol', 'list', 5],
    ['gpt-6-astra', 'list', 6],
    ['gpt-6-sol', 'list', 7],
    ['gpt-6-luna', 'list', 8],
    ['gpt-5.6-sol', 'list', 9],
    ['gpt-5.6-terra', 'list', 10],
    ['gpt-5.6-luna', 'list', 11],
    ['codex-auto-review', 'hide', 12],
  ].map(([slug, visibility, priority]) => ({ slug, display_name: slug, visibility, supported_in_api: true, priority, context_window: 272000 })),
}

const servers: MockServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

describe('ChatGPT (Codex): the account\'s own model list', () => {
  it('reads the real shape: hidden entries dropped, the backend\'s priority order kept', () => {
    expect(codexModelSlugs(REAL_SHAPE)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'])
    expect(codexModelSlugs({ models: [{ slug: 'x', visibility: 'hide' }] })).toBeUndefined()
    expect(codexModelSlugs({ models: [{ slug: 'x y' }] })).toBeUndefined()
    expect(codexModelSlugs({ detail: 'Unauthorized' })).toBeUndefined()
    expect(codexModelSlugs(null)).toBeUndefined()
  })

  it('the call carries the account id, the bearer token, the originator and the client version; an answer is listed, a refusal is "no list"', async () => {
    const seen: Call[] = []
    const s = await mockServer((c) => {
      seen.push(c)
      return c.headers.authorization === 'Bearer good' ? { json: REAL_SHAPE } : { status: 401, json: { detail: 'Unauthorized' } }
    })
    servers.push(s)
    const io = { fetch: (i: string | URL | Request, n?: RequestInit) => fetch(i, n), ep: { ...SUBSCRIPTIONS['chatgpt-codex'].endpoints, api: `${s.url}/codex` } }
    const ok = await FLOWS['chatgpt-codex'].listModels!({ access: 'good', expires: 0, accountId: 'acct-7' }, io)
    expect(ok?.[0]).toBe('gpt-6.2-sol')
    expect(seen[0]).toMatchObject({ method: 'GET', path: '/codex/models' })
    expect(seen[0]!.query.get('client_version')).toBe(CODEX_CLIENT_VERSION)
    expect(seen[0]!.headers).toMatchObject({ authorization: 'Bearer good', 'chatgpt-account-id': 'acct-7', originator: 'acira' })
    expect(await FLOWS['chatgpt-codex'].listModels!({ access: 'bad', expires: 0, accountId: 'acct-7' }, io)).toBeUndefined()
  })

  it('the offline catalogue is the real one: no model the backend refuses for ChatGPT accounts, and every id in it is in the real list', () => {
    const real = new Set(codexModelSlugs(REAL_SHAPE))
    for (const m of SUBSCRIPTIONS['chatgpt-codex'].models) expect(real.has(m.id), m.id).toBe(true)
    expect(SUBSCRIPTIONS['chatgpt-codex'].models.map((m) => m.id)).not.toContain('gpt-5.4')
    expect(real.has(SUBSCRIPTIONS['chatgpt-codex'].defaultModel)).toBe(true)
    expect(real.has(SUBSCRIPTIONS['chatgpt-codex'].investigatorModel)).toBe(true)
  })

  it('sign-in verification tries the account\'s own models first, then ours: a catalogue gone stale does not decide whether the sign-in works', async () => {
    const asked: string[] = []
    const s = await mockServer((c) => {
      const model = String((c.json as { model?: string } | undefined)?.model)
      asked.push(model)
      // this account only has a model Acira's catalogue has never heard of
      return model === 'gpt-7-nova' ? { sse: [{ type: 'response.created' }] } : { status: 400, json: { detail: `The '${model}' model is not supported when using Codex with a ChatGPT account.` } }
    })
    servers.push(s)
    const cred = { access: jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'a' } }), expires: 0, accountId: 'a', refresh: 'r' }
    const ep = { ...SUBSCRIPTIONS['chatgpt-codex'].endpoints, api: `${s.url}/codex` }
    const out = await verifyConnection('chatgpt-codex', cred, { fetch: (i, n) => fetch(i, n), ep, models: ['gpt-7-nova'] })
    expect(out?.model).toBe('gpt-7-nova')
    expect(asked[0]).toBe('gpt-7-nova')
  })
})
