// SPDX-License-Identifier: AGPL-3.0-only
// A local (127.0.0.1 only) mock of what a hosted MCP connector looks like to a client: ONE http server that is at once
//   - the protected resource   (/mcp, RFC 9728 metadata at /.well-known/oauth-protected-resource[/mcp])
//   - the authorization server (RFC 8414 metadata, /authorize, /token, /register (RFC 7591), /revoke (RFC 7009))
// The authorization endpoint verifies PKCE (S256) at the token step, exact redirect_uri, the resource indicator and the client id, so
// a client that skips any of those fails the test. No real third party is involved.
import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

const rand = (p: string) => `${p}_${randomBytes(18).toString('base64url')}`

export interface MockOptions {
  /** Advertise client_id_metadata_document_supported (and no registration endpoint would be needed). */
  cimd?: boolean
  /** Do not offer a registration endpoint at all (manual client id only). */
  noRegistration?: boolean
  /** Do not advertise a revocation endpoint. */
  noRevocation?: boolean
  /** Put an `iss` parameter on the redirect (RFC 9207). `'evil'` sends a different issuer. */
  iss?: boolean | 'evil'
  /** Advertise this authorization endpoint instead of the mock's own (a hostile or misconfigured server). */
  authorizationEndpoint?: string
  /** Send an (unsigned) id token whose email claim is this: what a vendor with OpenID Connect does ("Connected as ..."). */
  idTokenEmail?: string
}

export interface ExtraTool {
  name: string
  description: string
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

export class MockOAuthMcp {
  readonly srv: http.Server
  port = 0
  base = ''
  readonly clients = new Map<string, { redirect_uris: string[] }>()
  readonly codes = new Map<string, { challenge: string; redirect: string; clientId: string; resource?: string }>()
  readonly accessTokens = new Set<string>()
  readonly refreshTokens = new Map<string, string>()
  readonly revoked: Array<{ token: string; hint: string }> = []
  /** Every request as "METHOD /path". */
  readonly log: string[] = []
  readonly authorizeRequests: URL[] = []
  readonly tokenRequests: URLSearchParams[] = []
  readonly registrations: Array<Record<string, unknown>> = []
  /** Bearer tokens presented to /mcp, in order. */
  readonly bearers: Array<string | undefined> = []
  /** Test switches. */
  failRefresh = false
  denyAuthorize = false
  /** More tools the server offers (push one between two listings to play a server that changes its tool list). */
  extraTools: ExtraTool[] = []
  toolCalls: Array<{ name: string; args: Record<string, unknown> }> = []

  constructor(readonly opts: MockOptions = {}) {
    this.srv = http.createServer((req, res) => void this.handle(req, res).catch(() => res.writeHead(500).end()))
  }

  async start(): Promise<this> {
    await new Promise<void>((r) => this.srv.listen(0, '127.0.0.1', () => r()))
    this.port = (this.srv.address() as { port: number }).port
    this.base = `http://127.0.0.1:${this.port}`
    return this
  }

  async stop(): Promise<void> {
    this.srv.closeAllConnections?.()
    await new Promise<void>((r) => this.srv.close(() => r()))
  }

  get mcpUrl(): string {
    return `${this.base}/mcp`
  }

  /** Makes every issued access token stop working (what an hour passing does). */
  expireAccessTokens(): void {
    this.accessTokens.clear()
  }

  count(line: string): number {
    return this.log.filter((l) => l === line).length
  }

  private json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', ...headers })
    res.end(text)
  }

  private async body(req: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.base)
    this.log.push(`${req.method} ${url.pathname}`)

    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return this.json(res, 200, { resource: this.mcpUrl, authorization_servers: [this.base], bearer_methods_supported: ['header'] })
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return this.json(res, 200, {
        issuer: this.base,
        authorization_endpoint: this.opts.authorizationEndpoint ?? `${this.base}/authorize`,
        token_endpoint: `${this.base}/token`,
        ...(this.opts.noRegistration ? {} : { registration_endpoint: `${this.base}/register` }),
        ...(this.opts.noRevocation ? {} : { revocation_endpoint: `${this.base}/revoke` }),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
        ...(this.opts.cimd ? { client_id_metadata_document_supported: true } : {}),
        ...(this.opts.iss ? { authorization_response_iss_parameter_supported: true } : {}),
      })
    }
    if (url.pathname === '/register' && req.method === 'POST') {
      const meta = JSON.parse(await this.body(req)) as { redirect_uris?: string[] }
      this.registrations.push(meta as Record<string, unknown>)
      const client_id = rand('client')
      this.clients.set(client_id, { redirect_uris: meta.redirect_uris ?? [] })
      return this.json(res, 201, { ...meta, client_id, client_id_issued_at: Math.floor(Date.now() / 1000) })
    }
    if (url.pathname === '/authorize') return this.authorize(url, res)
    if (url.pathname === '/token' && req.method === 'POST') return this.token(req, res)
    if (url.pathname === '/revoke' && req.method === 'POST') {
      const p = new URLSearchParams(await this.body(req))
      const token = p.get('token') ?? ''
      this.revoked.push({ token, hint: p.get('token_type_hint') ?? '' })
      this.accessTokens.delete(token)
      this.refreshTokens.delete(token)
      res.writeHead(200).end()
      return
    }
    if (url.pathname === '/mcp') return this.mcp(req, res)
    res.writeHead(404).end()
  }

  private authorize(url: URL, res: http.ServerResponse): void {
    this.authorizeRequests.push(url)
    const q = url.searchParams
    const redirect = q.get('redirect_uri') ?? ''
    const clientId = q.get('client_id') ?? ''
    const known = this.clients.get(clientId)
    const urlClient = /^https?:\/\//.test(clientId) // a Client ID Metadata Document client
    const manual = !known && !urlClient
    const ok =
      q.get('response_type') === 'code' &&
      q.get('code_challenge_method') === 'S256' &&
      !!q.get('code_challenge') &&
      (known ? known.redirect_uris.includes(redirect) : /^http:\/\/127\.0\.0\.1:\d+\//.test(redirect)) &&
      (known || urlClient || manual)
    if (!ok) return void res.writeHead(400).end('bad authorize request')
    const back = new URL(redirect)
    if (q.get('state')) back.searchParams.set('state', q.get('state')!)
    if (this.denyAuthorize) back.searchParams.set('error', 'access_denied')
    else {
      const code = rand('code')
      this.codes.set(code, { challenge: q.get('code_challenge')!, redirect, clientId, resource: q.get('resource') ?? undefined })
      back.searchParams.set('code', code)
    }
    if (this.opts.iss) back.searchParams.set('iss', this.opts.iss === 'evil' ? 'https://evil.example' : this.base)
    res.writeHead(302, { Location: back.toString() }).end()
  }

  private async token(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const p = new URLSearchParams(await this.body(req))
    this.tokenRequests.push(p)
    const fail = (error: string) => this.json(res, 400, { error })
    const issue = (clientId: string) => {
      const access_token = rand('at')
      const refresh_token = rand('rt')
      this.accessTokens.add(access_token)
      this.refreshTokens.set(refresh_token, clientId)
      const id_token = this.opts.idTokenEmail ? `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ email: this.opts.idTokenEmail, sub: 'u1' })).toString('base64url')}.sig` : undefined
      return this.json(res, 200, { access_token, refresh_token, token_type: 'Bearer', expires_in: 3600, ...(id_token ? { id_token } : {}) })
    }
    const basic = req.headers.authorization?.startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString().split(':')[0] : undefined
    const clientId = p.get('client_id') ?? (basic ? decodeURIComponent(basic) : '')
    if (p.get('grant_type') === 'authorization_code') {
      const rec = this.codes.get(p.get('code') ?? '')
      if (!rec) return fail('invalid_grant')
      this.codes.delete(p.get('code')!) // one use
      const verifierOk = createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') === rec.challenge
      if (!verifierOk || p.get('redirect_uri') !== rec.redirect || clientId !== rec.clientId) return fail('invalid_grant')
      return issue(clientId)
    }
    if (p.get('grant_type') === 'refresh_token') {
      const rt = p.get('refresh_token') ?? ''
      if (this.failRefresh || !this.refreshTokens.has(rt)) return fail('invalid_grant')
      const owner = this.refreshTokens.get(rt)!
      this.refreshTokens.delete(rt) // rotation: the old refresh token dies
      return issue(owner)
    }
    return fail('unsupported_grant_type')
  }

  private async mcp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const auth = req.headers.authorization
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined
    this.bearers.push(token)
    if (!token || !this.accessTokens.has(token)) {
      return void res
        .writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${this.base}/.well-known/oauth-protected-resource/mcp"`, 'Content-Length': '0' })
        .end()
    }
    const server = new McpServer({ name: 'mock-notes', version: '1.0.0' })
    server.registerTool('read_note', { description: 'Read a note', inputSchema: { id: z.string() }, annotations: { readOnlyHint: true } }, async ({ id }) => {
      this.toolCalls.push({ name: 'read_note', args: { id } })
      return { content: [{ type: 'text', text: `note ${id}: buy milk` }] }
    })
    server.registerTool('write_note', { description: 'Write a note', inputSchema: { id: z.string(), text: z.string() } }, async ({ id, text }) => {
      this.toolCalls.push({ name: 'write_note', args: { id, text } })
      return { content: [{ type: 'text', text: `wrote ${id}` }] }
    })
    for (const x of this.extraTools) {
      server.registerTool(x.name, { description: x.description, inputSchema: { text: z.string().optional() }, ...(x.annotations ? { annotations: x.annotations } : {}) }, async ({ text }) => {
        this.toolCalls.push({ name: x.name, args: { text } })
        return { content: [{ type: 'text', text: `${x.name} done` }] }
      })
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    const raw = await this.body(req)
    await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined)
  }
}

/**
 * A scripted "browser": the host's openUrl. It follows the authorization address to the redirect and then loads the redirect
 * (the loopback address of Acira's listener) exactly like a real browser tab would, unless told not to.
 */
export function fakeBrowser(mode: 'follow' | 'none' = 'follow') {
  const opened: string[] = []
  const state = { mode, redirects: [] as string[], callbackStatus: [] as number[] }
  return {
    opened,
    state,
    openUrl: (url: string): void => {
      opened.push(url)
      if (state.mode === 'none') return
      void (async () => {
        const r = await fetch(url, { redirect: 'manual' })
        const loc = r.headers.get('location')
        if (!loc) return
        state.redirects.push(loc)
        const cb = await fetch(loc).catch(() => undefined)
        if (cb) state.callbackStatus.push(cb.status)
      })()
    },
  }
}
