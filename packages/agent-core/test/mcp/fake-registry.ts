// SPDX-License-Identifier: AGPL-3.0-only
// Test doubles for the connector directory (R101 MARKET): a FAKE MCP registry (the official one's /v0.1 API: search by name substring, version=latest, cursor,
// /servers/{name}/versions/latest) and a FAKE MCP server (JSON-RPC over POST) that can require a header, answer 401 with or without OAuth metadata, and
// change its tool list. Loopback only; no real vendor and no real registry is ever contacted.
import http from 'node:http'

export interface RegistryServerJson {
  name: string
  title?: string
  description?: string
  version?: string
  websiteUrl?: string
  remotes?: Array<Record<string, unknown>>
  packages?: Array<Record<string, unknown>>
}

export function registryItem(server: RegistryServerJson, status: 'active' | 'deprecated' | 'deleted' = 'active'): Record<string, unknown> {
  return { server: { $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json', version: '1.0.0', ...server }, _meta: { 'io.modelcontextprotocol.registry/official': { status, isLatest: true } } }
}

export class FakeRegistry {
  readonly srv: http.Server
  base = ''
  items: Array<Record<string, unknown>> = []
  /** Every request as "GET /path?query". */
  hits: string[] = []
  down = false
  pageSize = 100
  constructor() {
    this.srv = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      this.hits.push(`${req.method} ${url.pathname}${url.search}`)
      if (this.down) return void res.writeHead(503).end('down')
      const send = (code: number, body: unknown) => {
        const t = JSON.stringify(body)
        res.writeHead(code, { 'content-type': 'application/json' }).end(t)
      }
      const one = /^\/v0\.1\/servers\/(.+)\/versions\/latest$/.exec(url.pathname)
      if (one) {
        const name = decodeURIComponent(one[1]!)
        const it = this.items.find((i) => (i as { server?: { name?: string } })?.server?.name === name)
        return it ? send(200, it) : send(404, { error: 'not found' })
      }
      if (url.pathname === '/v0.1/servers') {
        const q = (url.searchParams.get('search') ?? '').toLowerCase()
        const cursor = Number(url.searchParams.get('cursor') ?? 0) || 0
        const all = this.items.filter((i) => !q || (i as { __always?: boolean }).__always === true || String((i as { server?: { name?: string } })?.server?.name ?? '').toLowerCase().includes(q))
        const page = all.slice(cursor, cursor + this.pageSize)
        return send(200, { servers: page, metadata: { count: page.length, ...(cursor + this.pageSize < all.length ? { nextCursor: String(cursor + this.pageSize) } : {}) } })
      }
      send(404, { error: 'nope' })
    })
  }
  async start(): Promise<this> {
    await new Promise<void>((r) => this.srv.listen(0, '127.0.0.1', () => r()))
    this.base = `http://127.0.0.1:${(this.srv.address() as { port: number }).port}`
    return this
  }
  async stop(): Promise<void> {
    this.srv.closeAllConnections?.()
    await new Promise<void>((r) => this.srv.close(() => r()))
  }
  searches(): number {
    return this.hits.filter((h) => h.startsWith('GET /v0.1/servers?')).length
  }
}

export interface FakeTool {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

export class FakeMcp {
  readonly srv: http.Server
  base = ''
  tools: FakeTool[] = []
  /** Headers of every POST (lower-cased names). */
  seen: Array<Record<string, string | undefined>> = []
  calls: Array<{ name: string; args: unknown }> = []
  /** Require this header (else 401 with a bare Bearer challenge: "an access token"). */
  requireHeader?: { name: string; value: string }
  /** Answer every request 401 with OAuth resource metadata (a server that signs you in on its own page). */
  oauthChallenge = false
  serverName = 'Fake Notes'
  constructor() {
    this.srv = http.createServer((req, res) => void this.handle(req, res))
  }
  async start(): Promise<this> {
    await new Promise<void>((r) => this.srv.listen(0, '127.0.0.1', () => r()))
    this.base = `http://127.0.0.1:${(this.srv.address() as { port: number }).port}`
    return this
  }
  async stop(): Promise<void> {
    this.srv.closeAllConnections?.()
    await new Promise<void>((r) => this.srv.close(() => r()))
  }
  get url(): string {
    return `${this.base}/mcp`
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { id?: number; method?: string; params?: Record<string, unknown> }
    const headers: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v
    this.seen.push(headers)
    if (this.oauthChallenge) return void res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${this.base}/.well-known/oauth-protected-resource"` }).end()
    if (this.requireHeader && headers[this.requireHeader.name.toLowerCase()] !== this.requireHeader.value) return void res.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
    const reply = (result: unknown): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
    switch (body.method) {
      case 'initialize':
        return reply({ protocolVersion: (body.params?.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: this.serverName, version: '1.0.0' } })
      case 'tools/list':
        return reply({ tools: this.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema ?? { type: 'object', properties: {} }, ...(t.annotations ? { annotations: t.annotations } : {}) })) })
      case 'tools/call':
        this.calls.push({ name: body.params?.name as string, args: body.params?.arguments })
        return reply({ content: [{ type: 'text', text: 'done' }] })
      default:
        if (body.method?.startsWith('notifications/')) return void res.writeHead(202).end()
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'no such method' } }))
    }
  }
}
