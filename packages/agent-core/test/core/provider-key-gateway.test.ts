// SPDX-License-Identifier: AGPL-3.0-only
// A stored key goes only where it was saved for. Cloudflare AI Gateway names the account and the gateway in the PATH of one shared host: another account or gateway is another owner, so the saved provider key
// and gateway token are not sent there.
import { describe, expect, it } from 'vitest'
import type { SecretBox } from '../../src/contracts'
import { createProviderService } from '../../src/core/providers-service'
import type { SettingsPort } from '../../src/core/settings'
import { memoryStore } from '../mcp/helpers'

const secrets: SecretBox = { available: () => true, encrypt: (p) => `enc:${Buffer.from(p).toString('base64')}`, decrypt: (c) => Buffer.from(c.slice(4), 'base64').toString('utf8') }

function service() {
  const settings = new Map<string, unknown>()
  const sent: string[] = []
  const svc = createProviderService({
    store: memoryStore(),
    secrets,
    settings: { get: (k: string, d: unknown) => (settings.has(k) ? settings.get(k) : d), set: (k: string, v: unknown) => void settings.set(k, v) } as unknown as SettingsPort,
    env: {},
    fetch: (async (url: unknown) => { sent.push(String(url)); return new Response('', { status: 500 }) }) as typeof fetch,
  })
  return { svc, sent }
}

const FIRST = { accountId: 'account-one-12345', gatewayId: 'my-gateway', apiKey: 'sk-test-provider-key-0000000000', gatewayToken: 'gateway-token-0000000000' }

describe('Cloudflare AI Gateway: a saved key and gateway token stay with their account and gateway', () => {
  it('another gateway or account asks for the key again, for Save and for Test', async () => {
    const { svc, sent } = service()
    const saved = await svc.ipc['providers.save']({ preset: 'cloudflare-gateway', model: 'openai/gpt-5-mini', fields: FIRST })
    for (const moved of [{ gatewayId: 'someone-elses' }, { accountId: 'account-two-67890' }]) {
      await expect(svc.ipc['providers.save']({ id: saved.id, preset: 'cloudflare-gateway', fields: moved })).rejects.toMatchObject({ code: 'key_required' })
      expect(await svc.ipc['providers.test']({ id: saved.id, preset: 'cloudflare-gateway', fields: moved })).toMatchObject({ ok: false, error: expect.stringContaining('Enter the key again') })
    }
    expect(sent.filter((u) => /someone-elses|account-two/.test(u))).toEqual([])
    expect(svc.resolveById(saved.id)?.baseUrl).toBe('https://gateway.ai.cloudflare.com/v1/account-one-12345/my-gateway/compat')
  })

  it('with the key typed again only what was typed moves; the same gateway keeps the saved secrets', async () => {
    const { svc } = service()
    const saved = await svc.ipc['providers.save']({ preset: 'cloudflare-gateway', model: 'openai/gpt-5-mini', fields: FIRST })
    await svc.ipc['providers.save']({ id: saved.id, preset: 'cloudflare-gateway', model: 'openai/gpt-5', fields: {} })
    expect(svc.resolveById(saved.id)?.apiKey).toContain(FIRST.gatewayToken)
    await svc.ipc['providers.save']({ id: saved.id, preset: 'cloudflare-gateway', fields: { gatewayId: 'second-gateway', apiKey: 'sk-test-second-key-0000000000' } })
    const after = svc.resolveById(saved.id)
    expect(after?.apiKey).toContain('sk-test-second-key')
    expect(after?.apiKey).not.toContain(FIRST.gatewayToken)
    expect(after?.apiKey).not.toContain(FIRST.apiKey)
  })
})
