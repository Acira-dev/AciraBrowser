// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the transports. WebSocket (one per task, through Electron's network stack when the host gives its constructor) or one HTTPS POST per call (networks that
// block WebSockets). Both are injected (a `fetch`, a WebSocket constructor) so tests run without Electron; nothing here reads a global network API on its own except as the default
// argument the desktop glue passes. They never log: no body, key or signature reaches a console.
import type { GuardResponse } from './envelope'
import { guardOriginOf } from '../build-config'
import { isRedirect, RedirectRefused } from './redirect'

export interface GuardTransport {
  /** Opens the connection (a no-op for HTTP). Rejects when it cannot. WIRE2: `credential` = the account's access token, sent as `Authorization: Bearer` on the upgrade request (never in a body). */
  connect(credential?: string | null): Promise<void>
  /** A fresh server nonce (the hello frame of a WebSocket, else GET /v1/nonce). */
  nonce(): Promise<string>
  /** The nonce together with the proof-of-work difficulty the server asks for (registration only). Absent = the transport cannot tell. O2: and the server's clock, when its answer gave it. */
  nonceInfo?(): Promise<{ nonce: string; powDifficulty?: number; serverTime?: number }>
  /** O2 (ruled 17 Dec 2026 by the team): the server's clock (ms) as its last nonce answer gave it (`server_time` of /v1/nonce and of the WebSocket hello), handed over ONCE; undefined = none. Absent = the transport cannot tell. */
  serverTime?(): number | undefined
  /** Sends one signed envelope and resolves with the server's answer. Rejects on any network failure (never on a server refusal: that is a response). `rid` correlates the answer. */
  send(envelope: object, rid: string, credential?: string | null): Promise<GuardResponse>
  /** PERF2: true = this transport carries a FRAME (many calls in one message) through `send`, answered by one message with the same `rid`. Absent = one call per message, as before. */
  readonly frames?: boolean
  close(): void
}
/** WIRE4: `taskId` = the task this connection belongs to (the WebSocket's URL carries it as `?task=`, so the server can route and scope it); null / absent = the app-level connection (registration, tables, explain, the late report): plain HTTPS, which the server routes by the install. */
export type TransportFactory = (endpoint: string, opts?: { taskId?: string | null }) => GuardTransport

export interface HttpDeps { fetch: (url: string, init?: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'error' | 'follow' | 'manual' }) => Promise<{ status: number; type?: string; redirected?: boolean; json(): Promise<unknown> }> }

const join = (endpoint: string, p: string): string => endpoint.replace(/\/+$/, '') + p
// FIX2 (L1): the account's access token goes to the configured origin and nowhere else: only to an https address (or http on this computer), never with a redirect followed (a 3xx is an error, so a
// server cannot bounce the request, and its header, to another host). An endpoint that is not acceptable gets no token at all; the server then refuses the permit and the task fails closed.
const tokenAllowed = (endpoint: string): boolean => guardOriginOf(endpoint) !== null

const isResponse = (v: unknown): v is GuardResponse => typeof v === 'object' && v !== null && typeof (v as { ok?: unknown }).ok === 'boolean'

const timeOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)

export function createHttpTransport(endpoint: string, deps: HttpDeps): GuardTransport {
  const controllers = new Set<AbortController>()
  let lastTime: number | undefined // O2
  const run = async (url: string, init: Parameters<HttpDeps['fetch']>[1]): Promise<unknown> => {
    const ac = new AbortController(); controllers.add(ac)
    try {
      // REDIR1 (RULED 15 Dec 2026 by the team): redirect:'error' through Electron's net.fetch is not safe with the browser line's keep-requests (it turns the engine's cancel into "stop listening", so the engine FOLLOWED a redirect and sent
      // the Authorization header to the new host). The request is made with 'manual' and EVERY redirect is refused here, explicitly, BEFORE the body is read: a 3xx status, an opaque redirect, or a response that says it was redirected is the
      // same error (a TypeError, as the 'error' mode raised) as before, fail closed. Electron's own 'manual' mode cancels the redirect itself and rejects ("Redirect was cancelled"); that rejection is the same error too.
      const res = await deps.fetch(url, { ...init, signal: ac.signal, redirect: 'manual' })
      if (isRedirect(res)) throw new RedirectRefused()
      return await res.json()
    } finally { controllers.delete(ac) }
  }
  const info = async (): Promise<{ nonce: string; powDifficulty?: number; serverTime?: number }> => {
    const out = (await run(join(endpoint, '/v1/nonce'), { method: 'GET' })) as { nonce?: unknown; pow_difficulty?: unknown; server_time?: unknown }
    if (typeof out?.nonce !== 'string') throw new Error('nonce')
    lastTime = timeOf(out.server_time) // O2
    return { nonce: out.nonce, ...(typeof out.pow_difficulty === 'number' && Number.isInteger(out.pow_difficulty) ? { powDifficulty: out.pow_difficulty } : {}), ...(lastTime !== undefined ? { serverTime: lastTime } : {}) }
  }
  return {
    frames: true,
    async connect() { /* nothing to open */ },
    async nonce() { return (await info()).nonce },
    nonceInfo: () => info(),
    serverTime() { const v = lastTime; lastTime = undefined; return v }, // O2
    async send(envelope, _rid, credential) {
      // WIRE2: the account's access token is a HEADER of the request, never part of the body (the body is typed facts only and is hashed and signed by the install key)
      const out = await run(join(endpoint, '/v1/call'), { method: 'POST', body: JSON.stringify(envelope), headers: { 'content-type': 'application/json', ...(credential && tokenAllowed(endpoint) ? { authorization: `Bearer ${credential}` } : {}) } })
      if (!isResponse(out)) throw new Error('response')
      return out
    },
    close() { for (const c of controllers) c.abort(); controllers.clear() },
  }
}

/** The part of a browser-style WebSocket we use (Electron's net stack or undici's global). */
export interface WsLike {
  readyState: number
  send(data: string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
}
/** WIRE2: the optional second argument carries the upgrade request's headers (the credential); a constructor that ignores it simply cannot authenticate and the server then refuses the permit. */
export type WsCtor = new (url: string, init?: { headers?: Record<string, string> }) => WsLike

export function createWebSocketTransport(endpoint: string, deps: { WebSocket: WsCtor; fetch?: HttpDeps['fetch'] }, opts: { taskId?: string | null } = {}): GuardTransport {
  // the task id is a routing choice of the device (the server checks every signed frame against it); it is a short token, never a credential
  const url = join(endpoint, '/v1/ws').replace(/^http/i, 'ws') + (typeof opts.taskId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(opts.taskId) ? `?task=${opts.taskId}` : '')
  let ws: WsLike | null = null
  let hello: string | null = null
  let helloWaiter: ((n: string) => void) | null = null
  let helloTime: number | undefined // O2: the server's clock on its hello frame
  let lastTime: number | undefined
  const waiting = new Map<string, { resolve(r: GuardResponse): void; reject(e: Error): void }>()
  const fifo: string[] = []
  const failAll = (): void => { for (const w of waiting.values()) w.reject(new Error('closed')); waiting.clear(); fifo.length = 0 }

  return {
    frames: true,
    connect(credential) {
      if (ws && ws.readyState === 1) return Promise.resolve()
      return new Promise<void>((resolve, reject) => {
        let settled = false
        const sock = credential && tokenAllowed(endpoint) ? new deps.WebSocket(url, { headers: { authorization: `Bearer ${credential}` } }) : new deps.WebSocket(url)
        ws = sock; hello = null
        sock.onopen = () => { if (!settled) { settled = true; resolve() } }
        sock.onerror = () => { if (!settled) { settled = true; reject(new Error('connect')) } }
        sock.onclose = () => { if (!settled) { settled = true; reject(new Error('connect')) } if (ws === sock) ws = null; failAll() }
        sock.onmessage = (ev) => {
          let msg: unknown
          try { msg = JSON.parse(String(ev.data)) } catch { return }
          const h = (msg as { hello?: { nonce?: unknown } })?.hello
          if (h && typeof h.nonce === 'string') { helloTime = timeOf((h as { server_time?: unknown }).server_time); if (helloWaiter) { const w = helloWaiter; helloWaiter = null; lastTime = helloTime; w(h.nonce) } else hello = h.nonce; return }
          if (!isResponse(msg)) return
          hello = null // 24 Dec 2026: the greeting's nonce (and its server time) is good only until the socket's first answer, which hands out the next one; kept longer, a call after a long silence took it, set the clock 15 minutes back from it and was refused
          const rid = typeof msg.rid === 'string' && waiting.has(msg.rid) ? msg.rid : fifo[0]
          const w = rid ? waiting.get(rid) : undefined
          if (!w || !rid) return
          waiting.delete(rid); fifo.splice(fifo.indexOf(rid), 1)
          w.resolve(msg)
        }
      })
    },
    async nonceInfo() {
      if (deps.fetch) return createHttpTransport(endpoint, { fetch: deps.fetch }).nonceInfo!()
      throw new Error('nonce_info') // the hello frame of a socket carries no difficulty for a registration over this transport alone
    },
    async nonce() {
      if (hello) { const n = hello; hello = null; lastTime = helloTime; return n }
      if (deps.fetch) { const h = createHttpTransport(endpoint, { fetch: deps.fetch }); const n = await h.nonce(); lastTime = h.serverTime?.(); return n }
      return new Promise<string>((resolve, reject) => { helloWaiter = resolve; setTimeout(() => { if (helloWaiter === resolve) { helloWaiter = null; reject(new Error('nonce')) } }, 5000) })
    },
    serverTime() { const v = lastTime; lastTime = undefined; return v }, // O2
    send(envelope, rid) {
      const sock = ws
      if (!sock || sock.readyState !== 1) return Promise.reject(new Error('closed'))
      return new Promise<GuardResponse>((resolve, reject) => {
        waiting.set(rid, { resolve, reject }); fifo.push(rid)
        try { sock.send(JSON.stringify(envelope)) } catch (e) { waiting.delete(rid); fifo.splice(fifo.indexOf(rid), 1); reject(e as Error) }
      })
    },
    close() { const s = ws; ws = null; hello = null; helloWaiter = null; try { s?.close() } catch { /* already closed */ } failAll() },
  }
}

/** WebSocket when the host provides its constructor (Electron's net stack), else HTTPS POST per call. */
export function defaultTransportFactory(deps: { fetch: HttpDeps['fetch']; WebSocket?: WsCtor | null }): TransportFactory {
  // a task connection is a WebSocket when the host has one; the app-level connection (no task) is always HTTPS: a socket without a task cannot be routed to its object by the server
  return (endpoint, opts) => (deps.WebSocket && typeof opts?.taskId === 'string' && opts.taskId.length > 0 ? createWebSocketTransport(endpoint, { WebSocket: deps.WebSocket, fetch: deps.fetch }, opts) : createHttpTransport(endpoint, { fetch: deps.fetch }))
}
