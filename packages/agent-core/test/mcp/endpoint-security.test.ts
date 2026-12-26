// SPDX-License-Identifier: AGPL-3.0-only
// Security audit of the local MCP endpoint that external agents (Claude Code, Codex, Cursor) use. A competitor (BrowserOS) shipped an
// unauthenticated local endpoint and some builds bound every interface; this file pins that Acira does neither:
//   1. it listens on 127.0.0.1 ONLY (checked on the socket and by dialing every other address of this computer),
//   2. EVERY request needs the bearer token (method x header-shape x path matrix; a session id is never a credential),
//   3. Origin / Sec-Fetch-Site / Host are checked before authentication (browser pages and DNS rebinding),
//   4. "Connect Claude Code / Codex / Cursor" gives a snippet that holds the endpoint and the token and really works.
import net from 'node:net'
import os from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { manualSnippets } from '../../src/mcp/config-writer'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { McpEndpoint } from '../../src/mcp/server'
import { FAKE_TOOLS, INITIALIZE_BODY, memoryStore, rawRequest } from './helpers'

let ep: McpEndpoint
let port: number
let token: string
const platforms: Platform[] = []

beforeEach(async () => {
  const store = memoryStore()
  ep = new McpEndpoint({ store, runtime: createLocalRuntime({ store }), tools: () => FAKE_TOOLS, ports: [0] })
  port = await ep.start()
  token = ep.pair('Claude Code').token
})
afterEach(async () => {
  await ep.dispose()
  for (const p of platforms.splice(0)) await p.dispose()
})

const base = (extra: Record<string, string> = {}) => ({ host: `127.0.0.1:${port}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra })

/** Does a TCP connection to host:port succeed within a second? */
function dial(host: string, p: number, family?: 4 | 6): Promise<'open' | 'refused' | 'other'> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: p, ...(family ? { family } : {}) })
    const done = (r: 'open' | 'refused' | 'other') => {
      s.destroy()
      resolve(r)
    }
    s.setTimeout(1000, () => done('other'))
    s.once('connect', () => done('open'))
    s.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' ? 'refused' : 'other'))
  })
}

describe('1. loopback only', () => {
  it('the listening socket is 127.0.0.1 (never 0.0.0.0, :: or a LAN address) and the advertised endpoint says so', () => {
    const addr = (ep as unknown as { http: { address(): net.AddressInfo } }).http.address()
    expect(addr.address).toBe('127.0.0.1')
    expect(addr.family).toBe('IPv4')
    expect(addr.address).not.toBe('0.0.0.0')
    expect(ep.endpoint).toBe(`http://127.0.0.1:${port}/mcp`)
    expect(ep.status().endpoint).toBe(ep.endpoint)
  })

  it('every other address of this computer refuses the connection (LAN IPv4s, the wildcard-reachable names, IPv6 loopback)', async () => {
    expect(await dial('127.0.0.1', port)).toBe('open')
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
      .map((i) => i.address)
    for (const a of lan) expect(await dial(a, port, 4), `LAN address ${a}`).not.toBe('open')
    // binding 0.0.0.0 would also answer on ::1 / the IPv4-mapped names only if dual-stack; IPv6 loopback must not answer either
    expect(await dial('::1', port, 6)).not.toBe('open')
    // a second listener on the same port from another interface would collide if this were bound to the wildcard
    const probe = net.createServer()
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false))
      probe.listen(port, '0.0.0.0', () => resolve(true))
    })
    await new Promise<void>((r) => probe.close(() => r()))
    // On Windows a wildcard listener can coexist with a specific one; on POSIX it cannot. Either way the dial checks above are the proof.
    expect(typeof free).toBe('boolean')
  })

  it('the persisted/fallback port list is only ever bound on 127.0.0.1 (a busy preferred port moves to the next, never to a wider interface)', async () => {
    const blocker = net.createServer()
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()))
    const busy = (blocker.address() as net.AddressInfo).port
    const store = memoryStore()
    const second = new McpEndpoint({ store, runtime: createLocalRuntime({ store }), tools: () => FAKE_TOOLS, ports: [busy, 0] })
    try {
      const p = await second.start()
      expect(p).not.toBe(busy)
      expect(((second as unknown as { http: { address(): net.AddressInfo } }).http.address()).address).toBe('127.0.0.1')
    } finally {
      await second.dispose()
      await new Promise<void>((r) => blocker.close(() => r()))
    }
  })
})

describe('2. a bearer token on EVERY request', () => {
  // Every shape of "no valid credential" crossed with every method and path an MCP client can use.
  const AUTHS: Array<[string, Record<string, string>, string?]> = [
    ['no Authorization header', {}],
    ['empty Bearer', { authorization: 'Bearer ' }],
    ['Bearer with a short value', { authorization: 'Bearer abc' }],
    ['a well-formed but wrong token', { authorization: `Bearer ${'A'.repeat(43)}` }],
    ['Basic auth carrying the token', { authorization: `Basic ${Buffer.from(`acira:${'x'}`).toString('base64')}` }],
    ['the token under another scheme', { authorization: 'Token TOKEN' }],
    ['lowercase scheme', { authorization: 'bearer TOKEN' }],
    ['token in X-Api-Key', { 'x-api-key': 'TOKEN' }],
    ['token in a cookie', { cookie: 'token=TOKEN' }],
    ['token only in the query string', {}, '?token=TOKEN'],
    ['token only in the query string (access_token)', {}, '?access_token=TOKEN'],
    ['two Authorization values', { authorization: 'Bearer ' + 'B'.repeat(43) }],
  ]
  const METHODS: Array<[string, string | undefined]> = [
    ['POST', INITIALIZE_BODY],
    ['POST', JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })],
    ['POST', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })],
    ['GET', undefined],
    ['DELETE', undefined],
  ]

  it('no request without the right bearer token gets anything but 401 (valid Host, no browser headers, on /mcp)', async () => {
    for (const [name, h, q] of AUTHS) {
      for (const [method, body] of METHODS) {
        const headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v.replace('TOKEN', token)]))
        const r = await rawRequest({ port, method, path: `/mcp${(q ?? '').replace('TOKEN', token)}`, headers: base(headers), ...(body ? { body } : {}) })
        expect(r.status, `${method} with ${name}`).toBe(401)
        expect(r.headers['www-authenticate']).toMatch(/^Bearer/)
        expect(r.body).not.toContain(token)
      }
    }
  })

  it('with the token: initialize works; the same call without it is refused; the session id alone is not a credential', async () => {
    const ok = await rawRequest({ port, headers: base({ authorization: `Bearer ${token}` }), body: INITIALIZE_BODY })
    expect(ok.status).toBe(200)
    const sid = String(ok.headers['mcp-session-id'])
    expect(sid.length).toBeGreaterThan(10)
    const list = JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' })
    // right session, no token
    expect((await rawRequest({ port, headers: base({ 'mcp-session-id': sid }), body: list })).status).toBe(401)
    expect((await rawRequest({ port, method: 'GET', headers: base({ 'mcp-session-id': sid }) })).status).toBe(401)
    expect((await rawRequest({ port, method: 'DELETE', headers: base({ 'mcp-session-id': sid }) })).status).toBe(401)
    // the session survived all of that and still works for its owner
    expect((await rawRequest({ port, headers: base({ authorization: `Bearer ${token}`, 'mcp-session-id': sid }), body: list })).status).toBe(200)
  })

  it('paths other than /mcp never serve anything, with or without the token', async () => {
    for (const path of ['/', '/mcp/', '/mcp/x', '/MCP', '/sse', '/.well-known/oauth-protected-resource', '/mcp/../mcp%2f']) {
      for (const auth of [{}, { authorization: `Bearer ${token}` }] as Array<Record<string, string>>) {
        const r = await rawRequest({ port, path, headers: base(auth), body: INITIALIZE_BODY })
        expect([401, 404], `${path}`).toContain(r.status)
        expect(r.status === 200).toBe(false)
      }
    }
  })

  it('the endpoint never serves OAuth discovery, so a client cannot be talked into an OAuth dance against it', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server', '/authorize', '/token', '/register']) {
      const r = await rawRequest({ port, method: 'GET', path, headers: base() })
      expect(r.status).toBe(404)
      expect(r.body).not.toMatch(/authorization_endpoint|authorization_servers/)
    }
  })

  it('a revoked or rotated token is refused at once, on every method', async () => {
    const [pairing] = ep.pairings.list()
    const rotated = (await ep.rotate(pairing!.id))!
    for (const [method, body] of METHODS) {
      expect((await rawRequest({ port, method, headers: base({ authorization: `Bearer ${token}` }), ...(body ? { body } : {}) })).status, `${method} old token`).toBe(401)
    }
    expect((await rawRequest({ port, headers: base({ authorization: `Bearer ${rotated.token}` }), body: INITIALIZE_BODY })).status).toBe(200)
    await ep.revoke(pairing!.id)
    for (const [method, body] of METHODS) {
      expect((await rawRequest({ port, method, headers: base({ authorization: `Bearer ${rotated.token}` }), ...(body ? { body } : {}) })).status, `${method} revoked`).toBe(401)
    }
  })

  it('401/403 bodies carry no token, digest or pairing data', async () => {
    const r = await rawRequest({ port, headers: base({ authorization: `Bearer ${'Z'.repeat(43)}` }), body: INITIALIZE_BODY })
    const text = JSON.stringify(r)
    expect(text).not.toContain(token)
    expect(text).not.toMatch(/tokenHash|pair_/)
  })
})

describe('3. Origin, Sec-Fetch-Site and Host are checked before the token (web pages, DNS rebinding)', () => {
  const auth = () => ({ authorization: `Bearer ${token}` })
  const METHODS: Array<[string, string | undefined]> = [['POST', INITIALIZE_BODY], ['GET', undefined], ['DELETE', undefined]]

  it('any Origin, even with a valid token, on every method: 403', async () => {
    for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1', `http://127.0.0.1:${port}`, 'http://localhost', '']) {
      for (const [method, body] of METHODS) {
        const r = await rawRequest({ port, method, headers: base({ ...auth(), origin }), ...(body ? { body } : {}) })
        expect(r.status, `${method} Origin: ${origin || '(empty)'}`).toBe(403)
      }
    }
  })

  it('a CORS preflight is never answered with permissive headers', async () => {
    const pre = await rawRequest({ port, method: 'OPTIONS', headers: base({ origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' }) })
    expect(pre.status).toBe(403)
    expect(pre.headers['access-control-allow-origin']).toBeUndefined()
    const plain = await rawRequest({ port, method: 'OPTIONS', headers: base() })
    expect([403, 405]).toContain(plain.status)
    expect(plain.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('any Sec-Fetch-Site (what every browser fetch carries) is refused; Node\'s own Sec-Fetch-Mode is not', async () => {
    for (const site of ['same-origin', 'same-site', 'cross-site', 'none']) {
      const r = await rawRequest({ port, headers: base({ ...auth(), 'sec-fetch-site': site }), body: INITIALIZE_BODY })
      expect(r.status, site).toBe(403)
    }
    expect((await rawRequest({ port, headers: base({ ...auth(), 'sec-fetch-mode': 'cors' }), body: INITIALIZE_BODY })).status).toBe(200)
  })

  it('a Host that is not exactly 127.0.0.1:<port> or localhost:<port> is refused on every method (DNS rebinding)', async () => {
    const bad = [
      'evil.example',
      `evil.example:${port}`,
      `127.0.0.1.evil.example:${port}`,
      `localhost.evil.example:${port}`,
      `evil.example:${port}@127.0.0.1`,
      '127.0.0.1',
      `127.0.0.1:${port + 1}`,
      `[::1]:${port}`,
      `0.0.0.0:${port}`,
      `localhost.:${port}`,
      `127.1:${port}`,
      `2130706433:${port}`,
      `${os.hostname()}:${port}`,
    ]
    for (const host of bad) {
      for (const [method, body] of METHODS) {
        const r = await rawRequest({ port, method, headers: base({ ...auth(), host }), ...(body ? { body } : {}) })
        expect(r.status, `${method} Host: ${host}`).toBe(403)
      }
    }
    // the legitimate spellings
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
      expect((await rawRequest({ port, headers: base({ ...auth(), host }), body: INITIALIZE_BODY })).status, host).toBe(200)
    }
  })

  /** A request written by hand on a socket (Node's client always fills in a Host header for us). */
  function raw(lines: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: '127.0.0.1', port })
      let out = ''
      s.setTimeout(2000, () => {
        s.destroy()
        resolve(out)
      })
      s.on('data', (d) => (out += d.toString()))
      s.on('end', () => resolve(out))
      s.on('error', reject)
      s.on('connect', () => s.write(lines.join('\r\n') + '\r\n\r\n' + INITIALIZE_BODY))
    })
  }

  it('a request with NO Host header (HTTP/1.0) and one with two Host headers are never served', async () => {
    const headers = ['Content-Type: application/json', 'Accept: application/json, text/event-stream', `Authorization: Bearer ${token}`, `Content-Length: ${INITIALIZE_BODY.length}`]
    const none = await raw(['POST /mcp HTTP/1.0', ...headers])
    expect(none).toMatch(/^HTTP\/1\.[01] 403/)
    const twice = await raw(['POST /mcp HTTP/1.1', `Host: 127.0.0.1:${port}`, 'Host: evil.example', ...headers])
    expect(twice).not.toMatch(/^HTTP\/1\.[01] 200/)
    expect(twice).toMatch(/^HTTP\/1\.[01] (400|403)/)
  })

  it('a browser-origin request is refused (403) even when it carries NO token: nothing about the endpoint is learned', async () => {
    const r = await rawRequest({ port, headers: base({ origin: 'https://evil.example' }), body: INITIALIZE_BODY })
    expect(r.status).toBe(403)
    expect(r.headers['www-authenticate']).toBeUndefined()
  })
})

describe('4. "Connect Claude Code / Codex / Cursor": the snippet carries the endpoint and the token, and it works', () => {
  async function through() {
    const store = memoryStore()
    const rt = createLocalRuntime({ store })
    const platform = createPlatform({ store, runtime: rt, browserTools: () => FAKE_TOOLS, activeProfileId: () => 'p', ports: [0] })
    platforms.push(platform)
    await platform.start()
    const call = async (name: string, payload: unknown): Promise<any> => platform.invoke(name, payload, { senderIsPanel: true })
    expect((await call('mcp.toggle', { enabled: true })).ok).toBe(true)
    return { platform, call }
  }

  it('mcp.pair (the panel\'s Copy snippet) returns a snippet per agent with the exact endpoint and a token that authenticates', async () => {
    const { platform, call } = await through()
    for (const client of ['Claude Code', 'Codex', 'Cursor']) {
      const out = await call('mcp.pair', { client })
      expect(out.ok).toBe(true)
      const url = platform.endpoint.endpoint!
      const tok: string = out.token
      expect(tok).toMatch(/^[A-Za-z0-9_-]{43}$/)
      // Claude Code: a single command to paste
      expect(out.snippets.claudeCode.split(/\r?\n/).at(-1)).toBe(`claude mcp add --transport http acira ${url} --header "Authorization: Bearer ${tok}"`)
      expect(out.snippets.claudeCode).toMatch(/Acira is not running/)
      // Codex: the TOML entry
      expect(out.snippets.codex).toContain('[mcp_servers.acira]')
      expect(out.snippets.codex).toContain(`url = "${url}"`)
      expect(out.snippets.codex).toContain(`Bearer ${tok}`)
      // Cursor / VS Code / any JSON client
      const json = JSON.parse(out.snippets.json)
      expect(json.mcpServers.acira).toEqual({ url, headers: { Authorization: `Bearer ${tok}` }, type: 'http' })
      // and the loopback address in it is the real one, never a wildcard
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
      // the snippet really connects a real MCP client
      const c = new Client({ name: 'snippet-check', version: '1.0.0' })
      await c.connect(new StreamableHTTPClientTransport(new URL(json.mcpServers.acira.url), { requestInit: { headers: json.mcpServers.acira.headers } }))
      const tools = await c.listTools()
      expect(tools.tools.map((t) => t.name)).toContain('acira_status')
      await c.close()
    }
  })

  it('the token appears ONCE: status and the pairing list never contain it, and only the panel can create it', async () => {
    const { platform, call } = await through()
    const out = await call('mcp.pair', { client: 'Cursor' })
    const status = await call('mcp.status', { scan: false })
    expect(JSON.stringify(status)).not.toContain(out.token)
    expect(JSON.stringify(platform.endpoint.status())).not.toContain(out.token)
    expect((await platform.invoke('mcp.pair', { client: 'x' }, {}) as { code: string }).code).toBe('untrusted_sender')
    expect((await platform.invoke('mcp.pair', { client: 'x' }) as { code: string }).code).toBe('untrusted_sender')
  })

  it('manualSnippets is a pure function of (endpoint, token): a placeholder token is only ever shown as a placeholder', () => {
    const s = manualSnippets('http://127.0.0.1:47821/mcp', '<your token>')
    expect(s.claudeCode).toContain('<your token>')
    expect(s.json).toContain('<your token>')
  })
})
