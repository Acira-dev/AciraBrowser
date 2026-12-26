// SPDX-License-Identifier: AGPL-3.0-only
// R101 PARITY (22 Nov 2026): the founder's rule "add the integrations BrowserOS and Aside have". Aside's provider table (the pi-ai provider registry its daemon carries) is the list;
// this file pins (1) which host each Aside provider talks to against the preset / region that carries it here, (2) the answers the real vendors gave on 22 Nov 2026 to a request
// with a made-up key (nothing generated, no account), and (3) the shape of OpenCode's public model list. No secret, no paid key: every request was unauthenticated or carried a made-up key.
import { APICallError } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'
import { toChatError } from '../../src/providers/chat-error'
import { fetchLiveModelIds, buildPresetRow, resolvedFromParts } from '../../src/providers/preset-service'
import { presetById, resolvePresetBaseUrl } from '../../src/providers/presets'

/** Aside provider id -> the host it uses (read from its provider table) and where the same host lives here. */
const ASIDE: Array<{ aside: string; host: string; preset: string; fields?: Record<string, string> }> = [
  { aside: 'ant-ling', host: 'api.ant-ling.com', preset: 'ant-ling' },
  { aside: 'baseten', host: 'inference.baseten.co', preset: 'baseten' },
  { aside: 'cerebras', host: 'api.cerebras.ai', preset: 'cerebras' },
  { aside: 'deepseek', host: 'api.deepseek.com', preset: 'deepseek' },
  { aside: 'fireworks', host: 'api.fireworks.ai', preset: 'fireworks' },
  { aside: 'groq', host: 'api.groq.com', preset: 'groq' },
  { aside: 'huggingface', host: 'router.huggingface.co', preset: 'huggingface' },
  { aside: 'kimi-coding', host: 'api.kimi.com', preset: 'kimi-coding' },
  { aside: 'meta', host: 'api.meta.ai', preset: 'meta' },
  { aside: 'minimax', host: 'api.minimax.io', preset: 'minimax' },
  { aside: 'minimax-cn', host: 'api.minimaxi.com', preset: 'minimax', fields: { region: 'china' } },
  { aside: 'mistral', host: 'api.mistral.ai', preset: 'mistral' },
  { aside: 'moonshotai', host: 'api.moonshot.ai', preset: 'moonshot' },
  { aside: 'moonshotai-cn', host: 'api.moonshot.cn', preset: 'moonshot', fields: { region: 'china' } },
  { aside: 'nvidia', host: 'integrate.api.nvidia.com', preset: 'nvidia' },
  { aside: 'opencode', host: 'opencode.ai', preset: 'opencode' },
  { aside: 'opencode-go', host: 'opencode.ai', preset: 'opencode-go' },
  { aside: 'qwen-token-plan', host: 'token-plan.ap-southeast-1.maas.aliyuncs.com', preset: 'qwen', fields: { region: 'token-plan' } },
  { aside: 'qwen-token-plan-individual', host: 'token-plan.ap-southeast-1.maas.aliyuncs.com', preset: 'qwen', fields: { region: 'token-plan' } },
  { aside: 'qwen-token-plan-cn', host: 'token-plan.cn-beijing.maas.aliyuncs.com', preset: 'qwen', fields: { region: 'token-plan-china' } },
  { aside: 'together', host: 'api.together.ai', preset: 'together' },
  { aside: 'vercel-ai-gateway', host: 'ai-gateway.vercel.sh', preset: 'vercel' },
  { aside: 'xai', host: 'api.x.ai', preset: 'xai' },
  { aside: 'xiaomi', host: 'api.xiaomimimo.com', preset: 'xiaomi', fields: { region: 'api' } },
  { aside: 'xiaomi-token-plan-sgp', host: 'token-plan-sgp.xiaomimimo.com', preset: 'xiaomi', fields: { region: 'token-plan-sgp' } },
  { aside: 'xiaomi-token-plan-cn', host: 'token-plan-cn.xiaomimimo.com', preset: 'xiaomi', fields: { region: 'token-plan-cn' } },
  { aside: 'xiaomi-token-plan-ams', host: 'token-plan-ams.xiaomimimo.com', preset: 'xiaomi', fields: { region: 'token-plan-ams' } },
  { aside: 'zai (coding plan)', host: 'api.z.ai', preset: 'zai', fields: { region: 'coding' } },
  { aside: 'zai-coding-cn', host: 'open.bigmodel.cn', preset: 'zai', fields: { region: 'coding-china' } },
]

describe('every provider in Aside\'s table that has an address reaches the same host here', () => {
  for (const row of ASIDE) {
    it(`${row.aside} -> ${row.preset}${row.fields ? ` ${JSON.stringify(row.fields)}` : ''} -> ${row.host}`, () => {
      const preset = presetById(row.preset)
      expect(preset, `preset ${row.preset}`).toBeDefined()
      const url = resolvePresetBaseUrl(preset!, row.fields ?? {})
      expect(new URL(url!).host).toBe(row.host)
    })
  }
})

// the answers of the real services on 22 Nov 2026 to GET /models or POST /chat/completions with a made-up key (bodies as sent; non-English messages kept as they are)
const answer = (status: number, body: unknown, message: string) =>
  toChatError(new APICallError({ message, url: 'https://vendor.example/v1/x', requestBodyValues: {}, statusCode: status, responseBody: typeof body === 'string' ? body : JSON.stringify(body) }), { provider: 'openai-compatible' })

const REAL_401: Array<[name: string, body: unknown, message: string]> = [
  ['Ant Ling', { id: '0b248fac17953016666006447e7b84', type: 'error', error: { code: 401, message: '授权令牌无效', type: 'ling_auth_not_exist' } }, '授权令牌无效'],
  ['Kimi Code', { error: { message: 'The API Key appears to be invalid or may have expired. Please verify your credentials and try again.', type: 'invalid_authentication_error' } }, 'The API Key appears to be invalid or may have expired.'],
  ['OpenCode Zen / Go', { error: { type: 'authentication_error', message: 'Invalid credential' } }, 'Invalid credential'],
  ['Qwen Token Plan (Alibaba)', { request_id: 'cee823e3-b79e-4794-82d4-05d9c46f5076', code: 'InvalidApiKey', message: 'Invalid API-key provided.' }, 'Invalid API-key provided.'],
  ['Xiaomi MiMo (API and the three Token Plans)', { error: { message: 'Invalid API Key', param: 'Please provide valid API Key', code: '401', type: 'invalid_key' } }, 'Invalid API Key'],
  ['Z.AI Coding, China (Chinese message)', { error: { code: '401', message: '令牌已过期或验证不正确' } }, '令牌已过期或验证不正确'],
  ['Meta Muse', { error: { code: 'invalid_api_key', message: 'Unauthorized', param: null, type: 'authentication_error' } }, 'Unauthorized'],
  ['Together (api.together.ai)', { error: { message: 'Unauthorized' } }, 'Unauthorized'],
]

describe('what the real services answer to a made-up key, and what the person is told', () => {
  for (const [name, body, message] of REAL_401) {
    it(`${name}: 401 -> the key was refused`, () => {
      expect(answer(401, body, message).code).toBe('auth_failed')
    })
  }

  it('OpenCode Go without its routing header (400 MissingSessionID) is not a key problem', () => {
    const e = answer(400, { type: 'error', error: { type: 'MissingSessionID', message: 'Request is missing x-opencode-session and cannot be routed efficiently.' } }, 'Bad Request')
    expect(e.code).not.toBe('auth_failed')
  })
})

describe('OpenCode Zen / Go model list (public: it answers 200 with no key)', () => {
  // a trimmed copy of the real GET https://opencode.ai/inference/v1/models: each model says its type and which request formats it takes
  const LIST = {
    object: 'list',
    data: [
      { id: 'glm-5.3', object: 'model', type: 'chat', api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } }, recommended_api: 'chat-completions' },
      { id: 'kimi-k3', object: 'model', type: 'chat', api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } } },
      { id: 'claude-fable-5', object: 'model', type: 'chat', api: { messages: { base_url: 'https://opencode.ai/inference/anthropic/v1' } }, recommended_api: 'messages' },
      { id: 'gpt-5.5', object: 'model', type: 'chat', api: { responses: { base_url: 'https://opencode.ai/inference/openai/v1' } } },
      { id: 'gemini-3.6-flash', object: 'model', type: 'chat', api: { 'generate-content': { base_url: 'https://opencode.ai/inference/google/v1beta' } } },
      { id: 'text-embedding-3-small', object: 'model', type: 'embedding', api: { embeddings: { base_url: 'https://opencode.ai/inference/openai/v1' } } },
      { id: 'gpt-image-2.5-sunburst', object: 'model', type: 'image', api: { images: { base_url: 'https://opencode.ai/inference/openai/v1' } } },
    ],
  }

  for (const id of ['opencode', 'opencode-go']) {
    it(`${id}: only the models that take the OpenAI chat format are offered`, async () => {
      const built = buildPresetRow({ preset: id, model: 'glm-5.3', fields: { apiKey: 'test-key-9a8b7c6d5e4f' } })
      if (!built.ok) throw new Error(built.error)
      const seen: Array<{ url: string; session: string | null; auth: string | null }> = []
      const f: typeof fetch = async (input, init) => {
        const h = new Headers(init?.headers)
        seen.push({ url: String(input), session: h.get('x-opencode-session'), auth: h.get('authorization') })
        return new Response(JSON.stringify(LIST), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const r = await fetchLiveModelIds(resolvedFromParts('t', built.parts, built.parts.packedSecret), { fetch: f })
      expect(r).toEqual({ ok: true, ids: [{ id: 'glm-5.3' }, { id: 'kimi-k3' }] })
      expect(seen).toHaveLength(1)
      expect(seen[0]!.url).toBe(`${presetById(id)!.baseUrl}/models`)
      expect(seen[0]!.session).toMatch(/^acira-[0-9a-f-]{36}$/)
      expect(seen[0]!.auth).toBe('Bearer test-key-9a8b7c6d5e4f')
    })
  }
})
