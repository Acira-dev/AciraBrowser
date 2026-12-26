// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkHygiene, bearerFrom, MAX_BODY_BYTES } from '../../src/mcp/hygiene'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { McpEndpoint } from '../../src/mcp/server'
import { generateToken, hashToken, matchToken } from '../../src/mcp/tokens'
import { FAKE_TOOLS, INITIALIZE_BODY, memoryStore, rawRequest } from './helpers'

describe('checkHygiene (pure)', () => {
  const ok = { host: '127.0.0.1:47821', 'content-type': 'application/json' }
  it('accepts a plain local MCP client request', () => {
    expect(checkHygiene({ method: 'POST', headers: ok }, 47821)).toEqual({ ok: true })
    expect(checkHygiene({ method: 'POST', headers: { ...ok, host: 'localhost:47821', 'content-type': 'application/json; charset=utf-8' } }, 47821)).toEqual({ ok: true })
    expect(checkHygiene({ method: 'GET', headers: { host: '127.0.0.1:47821' } }, 47821)).toEqual({ ok: true })
  })
  it('rejects Origin of any value, including "null"', () => {
    for (const origin of ['https://evil.example', 'http://127.0.0.1:47821', 'null', '']) {
      const r = checkHygiene({ method: 'POST', headers: { ...ok, origin } }, 47821)
      expect(r.ok, `origin=${origin}`).toBe(false)
      if (!r.ok) expect(r.status).toBe(403)
    }
  })
  it('rejects Sec-Fetch-Site of any value, but accepts the Sec-Fetch-Mode that Node fetch sends', () => {
    for (const v of ['none', 'same-origin', 'cross-site']) {
      const r = checkHygiene({ method: 'POST', headers: { ...ok, 'sec-fetch-site': v } }, 47821)
      expect(r.ok, v).toBe(false)
    }
    expect(checkHygiene({ method: 'POST', headers: { ...ok, 'sec-fetch-mode': 'cors' } }, 47821)).toEqual({ ok: true })
  })
  it('rejects a wrong, missing or rebound Host', () => {
    for (const host of ['evil.example:47821', '127.0.0.1:1', 'localhost', '127.0.0.1', 'localhost:47821.evil.example', '[::1]:47821', undefined]) {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (host) headers.host = host
      const r = checkHygiene({ method: 'POST', headers }, 47821)
      expect(r.ok, String(host)).toBe(false)
      if (!r.ok) expect(r.status).toBe(403)
    }
  })
  it('requires JSON on POST and bounds the body', () => {
    const noct = checkHygiene({ method: 'POST', headers: { host: '127.0.0.1:47821' } }, 47821)
    expect(noct.ok === false && noct.status).toBe(415)
    const form = checkHygiene({ method: 'POST', headers: { ...ok, 'content-type': 'application/x-www-form-urlencoded' } }, 47821)
    expect(form.ok === false && form.status).toBe(415)
    const big = checkHygiene({ method: 'POST', headers: { ...ok, 'content-length': String(MAX_BODY_BYTES + 1) } }, 47821)
    expect(big.ok === false && big.status).toBe(413)
    const put = checkHygiene({ method: 'PUT', headers: ok }, 47821)
    expect(put.ok === false && put.status).toBe(405)
  })
  it('parses a Bearer header strictly', () => {
    const t = generateToken()
    expect(bearerFrom({ authorization: `Bearer ${t}` })).toBe(t)
    expect(bearerFrom({ authorization: `bearer ${t}` })).toBeUndefined()
    expect(bearerFrom({ authorization: t })).toBeUndefined()
    expect(bearerFrom({ authorization: 'Bearer short' })).toBeUndefined()
    expect(bearerFrom({})).toBeUndefined()
  })
})

describe('tokens', () => {
  it('are 32 random bytes in base64url and compared by digest', () => {
    const t = generateToken()
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(generateToken()).not.toBe(t)
    const entries = [{ tokenHash: hashToken('other-token-aaaaaaaaaaaaaaaaaaaa'), id: 1 }, { tokenHash: hashToken(t), id: 2 }]
    expect(matchToken(t, entries)?.id).toBe(2)
    expect(matchToken(t + 'x', entries)).toBeUndefined()
    expect(matchToken(t, [{ tokenHash: 'zz' }])).toBeUndefined()
  })
})

describe('MCP endpoint hygiene over real HTTP', () => {
  let store: ReturnType<typeof memoryStore>
  let ep: McpEndpoint
  let port: number
  let token: string
  let logs: string[]

  beforeEach(async () => {
    store = memoryStore()
    logs = []
    const runtime = createLocalRuntime({ store })
    ep = new McpEndpoint({ store, runtime, tools: () => FAKE_TOOLS, ports: [0], log: (l, m, f) => void logs.push(`${l} ${m} ${JSON.stringify(f ?? {})}`) })
    port = await ep.start()
    token = ep.pair('Claude Code').token
  })
  afterEach(async () => {
    await ep.dispose()
  })

  const json = (extra: Record<string, string> = {}) => ({
    host: `127.0.0.1:${port}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extra,
  })

  it('serves an authenticated initialize and hands out a session id', async () => {
    const r = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}` }), body: INITIALIZE_BODY })
    expect(r.status).toBe(200)
    expect(r.headers['mcp-session-id']).toBeTruthy()
    expect(r.body).toContain('"name":"acira"')
  })

  it('Origin present -> 403, even with a valid token', async () => {
    const r = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, origin: 'https://evil.example' }), body: INITIALIZE_BODY })
    expect(r.status).toBe(403)
  })

  it('Sec-Fetch-Site present -> 403', async () => {
    const r = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, 'sec-fetch-site': 'cross-site' }), body: INITIALIZE_BODY })
    expect(r.status).toBe(403)
  })

  it('wrong Host (DNS rebinding) -> 403, even with a valid token', async () => {
    const r = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, host: `rebind.attacker.example:${port}` }), body: INITIALIZE_BODY })
    expect(r.status).toBe(403)
    const r2 = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, host: '127.0.0.1:9' }), body: INITIALIZE_BODY })
    expect(r2.status).toBe(403)
  })

  it('localhost:<port> is an allowed Host', async () => {
    const r = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, host: `localhost:${port}` }), body: INITIALIZE_BODY })
    expect(r.status).toBe(200)
  })

  it('missing token -> 401 with a challenge; wrong token -> 401', async () => {
    const none = await rawRequest({ port, headers: json(), body: INITIALIZE_BODY })
    expect(none.status).toBe(401)
    expect(String(none.headers['www-authenticate'])).toContain('Bearer')
    const wrong = await rawRequest({ port, headers: json({ authorization: `Bearer ${generateToken()}` }), body: INITIALIZE_BODY })
    expect(wrong.status).toBe(401)
    const malformed = await rawRequest({ port, headers: json({ authorization: 'Bearer nope' }), body: INITIALIZE_BODY })
    expect(malformed.status).toBe(401)
  })

  it('hygiene runs before auth: Origin with no token is 403, not 401', async () => {
    const r = await rawRequest({ port, headers: json({ origin: 'https://evil.example' }), body: INITIALIZE_BODY })
    expect(r.status).toBe(403)
  })

  it('a token in the URL does not authenticate', async () => {
    const r = await rawRequest({ port, path: `/mcp?token=${token}&access_token=${token}`, headers: json(), body: INITIALIZE_BODY })
    expect(r.status).toBe(401)
  })

  it('rejects non-JSON content type (415), oversized bodies (413), bad JSON (400), other paths (404)', async () => {
    const auth = { authorization: `Bearer ${token}` }
    expect((await rawRequest({ port, headers: json({ ...auth, 'content-type': 'text/plain' }), body: 'x' })).status).toBe(415)
    const big = 'a'.repeat(MAX_BODY_BYTES + 10)
    expect((await rawRequest({ port, headers: json(auth), body: big })).status).toBe(413)
    expect((await rawRequest({ port, headers: json(auth), body: '{not json' })).status).toBe(400)
    expect((await rawRequest({ port, path: '/admin', headers: json(auth), body: INITIALIZE_BODY })).status).toBe(404)
    expect((await rawRequest({ port, method: 'PUT', headers: json(auth), body: '{}' })).status).toBe(405)
  })

  it('a request without a session that is not initialize is a 400', async () => {
    const r = await rawRequest({
      port,
      headers: json({ authorization: `Bearer ${token}` }),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    })
    expect(r.status).toBe(400)
  })

  it('a session cannot be used with another pairing\'s token', async () => {
    const init = await rawRequest({ port, headers: json({ authorization: `Bearer ${token}` }), body: INITIALIZE_BODY })
    const sid = String(init.headers['mcp-session-id'])
    const other = ep.pair('Cursor').token
    const r = await rawRequest({
      port,
      headers: json({ authorization: `Bearer ${other}`, 'mcp-session-id': sid }),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    })
    expect(r.status).toBe(403)
  })

  it('a revoked pairing and a rotated-out token stop working at once', async () => {
    const pair = ep.pair('Codex')
    const ok = await rawRequest({ port, headers: json({ authorization: `Bearer ${pair.token}` }), body: INITIALIZE_BODY })
    expect(ok.status).toBe(200)
    const rotated = await ep.rotate(pair.pairing.id)
    expect(rotated?.token).toBeTruthy()
    const old = await rawRequest({ port, headers: json({ authorization: `Bearer ${pair.token}` }), body: INITIALIZE_BODY })
    expect(old.status).toBe(401)
    const fresh = await rawRequest({ port, headers: json({ authorization: `Bearer ${rotated!.token}` }), body: INITIALIZE_BODY })
    expect(fresh.status).toBe(200)
    await ep.revoke(pair.pairing.id)
    const gone = await rawRequest({ port, headers: json({ authorization: `Bearer ${rotated!.token}` }), body: INITIALIZE_BODY })
    expect(gone.status).toBe(401)
  })

  it('listens on loopback only and the token never appears in logs, store rows or console output', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => undefined))
    // good, bad, and hostile requests
    await rawRequest({ port, headers: json({ authorization: `Bearer ${token}` }), body: INITIALIZE_BODY })
    await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, origin: 'https://evil.example' }), body: INITIALIZE_BODY })
    await rawRequest({ port, headers: json({ authorization: `Bearer ${token}`, host: 'evil.example' }), body: INITIALIZE_BODY })
    await rawRequest({ port, headers: json({ authorization: `Bearer ${token}` }), body: '{bad' })
    await rawRequest({ port, headers: json({ authorization: `Bearer ${generateToken()}` }), body: INITIALIZE_BODY })
    const printed = spies.flatMap((s) => s.mock.calls.map((c) => JSON.stringify(c))).join('\n')
    spies.forEach((s) => s.mockRestore())
    expect(logs.join('\n')).not.toContain(token)
    expect(printed).not.toContain(token)
    const rows = JSON.stringify([...store.tables.get('mcp_pairings')!.values()])
    expect(rows).not.toContain(token)
    expect(rows).toContain(hashToken(token))
    expect(JSON.stringify(store.eventLog)).not.toContain(token)
    expect(ep.endpoint).toBe(`http://127.0.0.1:${port}/mcp`)
    // status() (the only thing IPC returns) has no token or digest
    expect(JSON.stringify(ep.status())).not.toContain(hashToken(token))
    expect(JSON.stringify(ep.status())).not.toContain(token)
  })

  it('off means off: after stop the port refuses connections and the setting persists', async () => {
    await ep.stop()
    await expect(rawRequest({ port, headers: json({ authorization: `Bearer ${token}` }), body: INITIALIZE_BODY })).rejects.toBeTruthy()
    expect(ep.enabled).toBe(false)
    expect(ep.running).toBe(false)
  })
})
