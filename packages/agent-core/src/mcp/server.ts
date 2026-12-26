// SPDX-License-Identifier: AGPL-3.0-only
// Acira as an MCP server for external agents (Claude Code, Codex, Cursor, VS Code).
// node:http on 127.0.0.1 + the SDK's StreamableHTTPServerTransport (one transport per MCP session).
// Order of checks for every request: hygiene (Origin/Sec-Fetch-*, Host, method, content type, size) ->
// path -> bearer token (SHA-256 digest compare) -> session binding -> body cap -> transport.
// Off until the user enables it. Every tool call then goes McpGateway -> lease -> R's dispatcher.

import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, isInitializeRequest, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { AciraTool, McpLease, McpPairing, Store } from '../contracts'
import { McpGateway, type McpSession } from './gateway'
import { bearerFrom, checkHygiene, MAX_BODY_BYTES } from './hygiene'
import { type DiscoveryFile } from './discovery'
import { LeaseManager, type PendingLease } from './lease'
import { PairingStore } from './pairings'
import { systemClock, type Clock, type Logger, type McpHost, type RuntimePort } from './ports'
import { forExternal } from './external-files'
import { ACIRA_AWAIT_TOOL, ACIRA_RUN_TASK_TOOL, ACIRA_STATUS_TOOL, SERVER_INSTRUCTIONS, toMcpToolDef } from './tool-defs'

export const PREFERRED_PORT = 47821
export const FALLBACK_PORTS = [47823, 47824, 47825, 47826, 47827, 47828, 47829, 47830]
const MAX_SESSIONS_PER_PAIRING = 8
/** Clients that vanish without DELETE leave a session behind; its run ends after this much silence. */
const SESSION_IDLE_MS = 30 * 60 * 1000

export interface McpEndpointDeps {
  store: Store
  runtime: RuntimePort
  /** Tools published to external agents: A's `browserTools`. */
  tools: () => AciraTool[]
  /** G2: create_file / file_spec_help / read_file for outside agents (published only while the lease allows actions). Absent: no file tools. */
  fileTools?: () => AciraTool[]
  /** R1-ACTSAFE: the saved-login / saved-card tools, offered ONLY to the person's own hosted coding agent (see GatewayDeps.hostedTools). */
  hostedTools?: () => AciraTool[]
  /** G2: the attachments folder (<agent data>/uploads), for read_file on files the person attached to the run's own chat. */
  uploadsRoot?: () => string | undefined
  host?: McpHost
  clock?: Clock
  log?: Logger
  holdMs?: number
  cardTtlMs?: number
  cardOrphanMs?: number
  /** Ports to try in order. Default: persisted port, 47821, then 47823-47830. `[0]` = any free port (tests). */
  ports?: number[]
  version?: string
  /** AC-15c: rewritten with the current address whenever the endpoint starts or stops, so launchers never use a stale port. Off when absent. */
  discovery?: DiscoveryFile
  /** The endpoint came up on a different port than last time: agent configs that Acira wrote (with the person's consent) can be updated. */
  onPortChanged?: (previous: number, current: number) => void
}

interface SettingsRow {
  id: string
  enabled: boolean
  port?: number
}

interface LiveSession {
  session: McpSession
  transport: StreamableHTTPServerTransport
  server: Server
}

export interface McpStatus {
  enabled: boolean
  running: boolean
  port?: number
  endpoint?: string
  pairings: McpPairing[]
  sessions: Array<{ sessionId: string; pairingId: string; client: string; runId?: string; chatId?: string; createdAt: number; lastActivityAt: number; stopped: boolean }>
  leases: McpLease[]
  pendingLeases: PendingLease[]
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end()
    return
  }
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), 'Cache-Control': 'no-store', ...headers })
  res.end(payload)
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c)
    total += b.length
    if (total > max) throw new HttpError(413, 'body_too_large', 'Request body too large.')
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}

export class McpEndpoint {
  readonly pairings: PairingStore
  readonly leases: LeaseManager
  readonly gateway: McpGateway
  private readonly clock: Clock
  private http?: HttpServer
  private boundPort?: number
  private readonly live = new Map<string, LiveSession>()
  private sweeper?: ReturnType<typeof setInterval>

  constructor(private readonly deps: McpEndpointDeps) {
    this.clock = deps.clock ?? systemClock
    this.pairings = new PairingStore(deps.store, this.clock)
    this.leases = new LeaseManager({ store: deps.store, emit: (e) => deps.runtime.emit(e), clock: this.clock })
    this.gateway = new McpGateway({
      runtime: deps.runtime,
      leases: this.leases,
      tools: deps.tools,
      ...(deps.fileTools ? { fileTools: deps.fileTools } : {}),
      ...(deps.hostedTools ? { hostedTools: deps.hostedTools } : {}),
      ...(deps.uploadsRoot ? { uploadsRoot: deps.uploadsRoot } : {}),
      host: deps.host,
      clock: this.clock,
      log: deps.log,
      holdMs: deps.holdMs,
      ...(deps.cardTtlMs !== undefined ? { cardTtlMs: deps.cardTtlMs } : {}),
      ...(deps.cardOrphanMs !== undefined ? { cardOrphanMs: deps.cardOrphanMs } : {}),
      store: deps.store,
    })
    // G2: the file tools appear with "allow actions" and go with it: tell the agent's connected sessions that its tool list changed
    if (deps.fileTools) {
      this.leases.onGranted((lease) => lease.allowActions && this.toolsChanged(lease.pairingId))
      this.leases.onEnded((lease) => lease.allowActions && this.toolsChanged(lease.pairingId))
    }
  }

  /** `notifications/tools/list_changed` to every live session of the pairing (best effort: a session that is not connected yet lists the current tools when it does). */
  private toolsChanged(pairingId: string): void {
    for (const l of [...this.live.values()]) {
      if (l.session.pairingId !== pairingId) continue
      void l.server.sendToolListChanged().catch(() => undefined)
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------------------------------------

  get running(): boolean {
    return !!this.http?.listening
  }

  get port(): number | undefined {
    return this.boundPort
  }

  get endpoint(): string | undefined {
    return this.boundPort ? `http://127.0.0.1:${this.boundPort}/mcp` : undefined
  }

  private settings(): SettingsRow {
    return this.deps.store.repo<SettingsRow>('settings').get('mcp.server') ?? { id: 'mcp.server', enabled: false }
  }

  /** Enabled in settings (persisted across restarts); the host calls `startIfEnabled()` at launch. */
  get enabled(): boolean {
    return this.settings().enabled
  }

  async startIfEnabled(): Promise<number | undefined> {
    return this.enabled ? this.start() : undefined
  }

  /**
   * Enable and listen on 127.0.0.1 only. Returns the bound port.
   * I4: `persist: false` listens for the person's OWN hosted coding agent without turning "let other agents use Acira" on: the persisted `enabled`
   * flag keeps whatever the person chose (off => it stays off at the next launch, and the host stops the listener when its last hosted run ends).
   */
  async start(opts: { persist?: boolean } = {}): Promise<number> {
    if (this.http?.listening && this.boundPort) return this.boundPort
    const saved = this.settings()
    const candidates = this.deps.ports ?? [...new Set([saved.port, PREFERRED_PORT, ...FALLBACK_PORTS].filter((p): p is number => typeof p === 'number'))]
    let lastErr: unknown
    for (const port of candidates) {
      try {
        const http = createServer((req, res) => void this.onRequest(req, res))
        // Local agent calls can hold ~50 s plus transport time; never let Node cut an idle stream.
        http.requestTimeout = 0
        http.headersTimeout = 30_000
        await new Promise<void>((resolve, reject) => {
          http.once('error', reject)
          http.listen(port, '127.0.0.1', () => {
            http.off('error', reject)
            resolve()
          })
        })
        this.http = http
        const addr = http.address()
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port
        break
      } catch (e) {
        lastErr = e
        if ((e as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') throw e
      }
    }
    if (!this.http || !this.boundPort) throw lastErr instanceof Error ? lastErr : new Error('No free port for the MCP server.')
    this.deps.store.repo<SettingsRow>('settings').put({ id: 'mcp.server', enabled: opts.persist === false ? saved.enabled : true, port: this.boundPort })
    if (saved.port !== undefined && saved.port !== this.boundPort) {
      try {
        this.deps.onPortChanged?.(saved.port, this.boundPort)
      } catch {
        /* never blocks the endpoint */
      }
    }
    this.sweeper = setInterval(() => void this.sweepIdle(), 60_000)
    this.sweeper.unref?.()
    this.deps.log?.('info', 'mcp server listening', { port: this.boundPort })
    try {
      this.deps.discovery?.markRunning(`http://127.0.0.1:${this.boundPort}/mcp`, this.boundPort)
    } catch (e) {
      this.deps.log?.('warn', 'mcp discovery file not written', { error: e instanceof Error ? e.name : 'unknown' })
    }
    return this.boundPort
  }

  /** Disable: close the listener, end every session and lease. Persisted as off. */
  async stop(opts: { persist?: boolean } = {}): Promise<void> {
    const persist = opts.persist !== false
    if (this.sweeper) clearInterval(this.sweeper)
    this.sweeper = undefined
    for (const { session, transport, server } of [...this.live.values()]) {
      await this.gateway.endSession(session, 'server_stopped')
      this.leases.revoke(session.pairingId)
      void transport.close().catch(() => undefined)
      void server.close().catch(() => undefined)
    }
    this.live.clear()
    const http = this.http
    this.http = undefined
    this.boundPort = undefined
    if (http) {
      http.closeAllConnections?.()
      await new Promise<void>((resolve) => http.close(() => resolve()))
    }
    try {
      this.deps.discovery?.markStopped()
    } catch {
      /* the file is advisory */
    }
    if (persist) {
      const saved = this.settings()
      this.deps.store.repo<SettingsRow>('settings').put({ ...saved, enabled: false })
    }
  }

  /** Final teardown (app quit): stop without changing the persisted enabled flag, and unhook runtime events. */
  async dispose(): Promise<void> {
    await this.stop({ persist: false })
    this.gateway.dispose()
    this.leases.dispose()
  }

  // ---------------------------------------------------------------------------------------------------------
  // Pairings
  // ---------------------------------------------------------------------------------------------------------

  /** New pairing + token (shown once). */
  pair(client: string, opts: { hosted?: boolean } = {}): { pairing: McpPairing; token: string } {
    return this.pairings.create(client, opts)
  }

  /** New token for a pairing; the old token stops working at once and its sessions end. */
  async rotate(pairingId: string): Promise<{ pairing: McpPairing; token: string } | undefined> {
    const r = this.pairings.rotate(pairingId)
    if (r) {
      await this.endPairingSessions(pairingId, 'revoked')
      // a bridge client's token lives in the discovery file: keep it in step (an HTTP agent's token lives in its own config)
      try {
        if (!r.pairing.hosted && this.deps.discovery?.read()?.clients[r.pairing.client]) this.deps.discovery.setClientToken(r.pairing.client, r.token)
      } catch {
        /* advisory */
      }
    }
    return r
  }

  async revoke(pairingId: string): Promise<boolean> {
    const row = this.pairings.get(pairingId)
    // Q-SEC (security board #8a): revoking a HOSTED task's pairing never touches the person's own client token of the same name
    const client = row && !row.hosted ? row.client : undefined
    const ok = this.pairings.revoke(pairingId)
    if (ok) {
      await this.endPairingSessions(pairingId, 'revoked')
      try {
        if (client) this.deps.discovery?.removeClientToken(client)
      } catch {
        /* advisory */
      }
    }
    return ok
  }

  private async endPairingSessions(pairingId: string, why: 'revoked'): Promise<void> {
    await this.closeSessions(pairingId, why)
    this.leases.revoke(pairingId)
  }

  /**
   * Q-SEC: ends the live sessions of a pairing but keeps its lease. A hosted coding-agent task that finished normally in a chat whose lease still has
   * time: the next task in that chat reuses the lease (with a new token), so the person is not asked again.
   */
  async closeSessions(pairingId: string, why: 'revoked' | 'session_closed' = 'session_closed'): Promise<void> {
    for (const [sid, l] of [...this.live.entries()]) {
      if (l.session.pairingId !== pairingId) continue
      await this.gateway.endSession(l.session, why)
      this.live.delete(sid)
      void l.transport.close().catch(() => undefined)
    }
  }

  status(): McpStatus {
    return {
      enabled: this.enabled,
      running: this.running,
      port: this.boundPort,
      endpoint: this.endpoint,
      pairings: this.pairings.list(),
      sessions: [...this.live.values()].map(({ session: s }) => ({
        sessionId: s.id,
        pairingId: s.pairingId,
        client: s.client,
        runId: s.run?.runId,
        chatId: s.run?.chatId,
        createdAt: s.createdAt,
        lastActivityAt: s.lastActivityAt,
        stopped: s.stopped,
      })),
      leases: this.leases.listActive(),
      pendingLeases: this.leases.listPending(),
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------------------------------------

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await this.handle(req, res)
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.status === 413) res.setHeader('Connection', 'close')
        return sendJson(res, e.status, { error: { code: e.code, message: e.message } })
      }
      // Never include request headers or bodies in logs: the bearer token travels there.
      this.deps.log?.('error', 'mcp request failed', { error: e instanceof Error ? e.name : 'unknown' })
      sendJson(res, 500, { error: { code: 'internal', message: 'Internal error.' } })
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = this.boundPort
    if (!port) throw new HttpError(503, 'not_running', 'The MCP server is not running.')

    // 1. Hygiene, before auth and before reading any body.
    const hyg = checkHygiene(req, port)
    if (!hyg.ok) throw new HttpError(hyg.status, hyg.code, hyg.message)

    // 2. Path.
    let pathname = ''
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    } catch {
      throw new HttpError(400, 'bad_url', 'Bad request target.')
    }
    if (pathname !== '/mcp') throw new HttpError(404, 'not_found', 'Not found.')

    // 3. Bearer token: SHA-256 digest compare. Missing or wrong -> 401.
    const token = bearerFrom(req.headers)
    const pairing = token ? this.pairings.authenticate(token) : undefined
    if (!pairing) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="acira-mcp"')
      throw new HttpError(401, 'unauthorized', 'A valid bearer token is required.')
    }

    // 4. Body.
    const method = (req.method ?? 'GET').toUpperCase()
    let body: unknown
    if (method === 'POST') {
      const raw = await readBody(req, MAX_BODY_BYTES)
      try {
        body = JSON.parse(raw.toString('utf8'))
      } catch {
        return sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null })
      }
    }

    // 5. Session routing. A session is bound to the pairing that created it.
    const sidHeader = req.headers['mcp-session-id']
    const sid = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader
    if (sid) {
      const live = this.live.get(sid)
      if (!live) return sendJson(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null })
      if (live.session.pairingId !== pairing.id) throw new HttpError(403, 'session_mismatch', 'Session belongs to another pairing.')
      live.session.lastActivityAt = this.clock.now()
      await live.transport.handleRequest(req, res, body)
      if (method === 'DELETE') await this.closeSession(sid, 'session_closed')
      return
    }

    const isInit = method === 'POST' && (Array.isArray(body) ? body.some((m) => isInitializeRequest(m)) : isInitializeRequest(body))
    if (!isInit) {
      return sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'Bad Request: no valid session. Send initialize first.' }, id: null })
    }
    await this.openSession(pairing, req, res, body)
  }

  private async openSession(pairing: McpPairing, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    // Cap sessions per pairing: drop the oldest.
    const mine = [...this.live.values()].filter((l) => l.session.pairingId === pairing.id).sort((a, b) => a.session.createdAt - b.session.createdAt)
    while (mine.length >= MAX_SESSIONS_PER_PAIRING) {
      const old = mine.shift()!
      await this.closeSession(old.session.id, 'session_closed')
    }

    const now = this.clock.now()
    const session: McpSession = {
      id: '',
      pairingId: pairing.id,
      client: pairing.client,
      createdAt: now,
      lastActivityAt: now,
      stopped: false,
    }
    this.gateway.attach(session)
    const server = this.buildServer(session, pairing)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        session.id = id
        this.live.set(id, { session, transport, server })
      },
    })
    transport.onclose = () => {
      if (session.id && this.live.has(session.id)) void this.closeSession(session.id, 'session_closed')
    }
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  private buildServer(session: McpSession, pairing: McpPairing): Server {
    const server = new Server(
      { name: 'acira', version: this.deps.version ?? '0.1.0' },
      { capabilities: { tools: this.deps.fileTools ? { listChanged: true } : {} }, instructions: SERVER_INSTRUCTIONS },
    )
    server.oninitialized = () => {
      const info = server.getClientVersion()
      if (info) {
        session.clientInfo = { name: info.name, version: info.version }
        // The chat label: the pairing's client, or the MCP client name when the pairing says "Other".
        if (/^other$/i.test(pairing.client) && info.name) session.client = String(info.name).slice(0, 64)
      }
    }
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [...this.gateway.listTools(pairing.id).map((t) => toMcpToolDef(forExternal(t))), ...(this.gateway.canDelegate() && !this.gateway.isHosted(pairing.id) ? [ACIRA_RUN_TASK_TOOL] : []), ACIRA_STATUS_TOOL, ACIRA_AWAIT_TOOL],
    }))
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      // Progress for long calls (acira_run_task): only when the client asked for it with a progressToken.
      const progressToken = request.params._meta?.progressToken
      const onProgress =
        progressToken === undefined
          ? undefined
          : (p: { progress: number; message: string }): void => {
              void extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: p.progress, message: p.message } }).catch(() => undefined)
            }
      const r = await this.gateway.callTool(session, request.params.name, request.params.arguments, extra.signal, onProgress)
      return r as any
    })
    return server
  }

  private async closeSession(sid: string, why: 'session_closed' | 'revoked' | 'server_stopped'): Promise<void> {
    const live = this.live.get(sid)
    if (!live) return
    this.live.delete(sid)
    // The lease is the user's time-boxed grant to the pairing, not to the session: a client that restarts inside
    // the window keeps it. Stop, revoke, rotate and disabling the server end leases explicitly.
    await this.gateway.endSession(live.session, why)
    void live.server.close().catch(() => undefined)
  }

  /** Ends sessions that have been silent for 30 min (clients that left without DELETE). */
  async sweepIdle(): Promise<void> {
    const now = this.clock.now()
    for (const [sid, l] of [...this.live.entries()]) {
      if (now - l.session.lastActivityAt > SESSION_IDLE_MS) await this.closeSession(sid, 'session_closed')
    }
  }
}
