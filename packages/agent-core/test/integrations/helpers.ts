// SPDX-License-Identifier: AGPL-3.0-only
// Test rig for the integrations layer: a routed mock `fetch` (nothing reaches a network), a fake SecretBox, a fake "browser" that completes an OAuth
// sign-in against the REAL loopback listener, and a minimal WebSocket server for the Slack / Discord transports.
import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import type { Duplex } from 'node:stream'
import type { AciraTool, SecretBox, ToolContext, ToolResult } from '../../src/contracts'

export const secretBox = (available = true): SecretBox => ({
  available: () => available,
  encrypt: (p) => `enc:${Buffer.from(p).toString('base64')}`,
  decrypt: (c) => Buffer.from(c.slice(4), 'base64').toString('utf8'),
})

export const toolCtx = (runId = 'run1', signal = new AbortController().signal): ToolContext => ({ host: {} as never, runId, workerId: 'w', signal, canUseTab: () => true, claimTab() {} })

export interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

export type Reply = Response | Record<string, unknown> | undefined

export interface Route {
  match: RegExp | string
  method?: string
  handler(call: Call): Reply | Promise<Reply>
}

/** A fetch that answers from routes (first match wins), records every call, and answers 404 for anything else. */
export function mockFetch(routes: Route[] = []): { fetch: (url: string, init?: RequestInit) => Promise<Response>; calls: Call[]; routes: Route[] } {
  const calls: Call[] = []
  const fetchFn = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const headers: Record<string, string> = {}
    new Headers(init.headers).forEach((v, k) => (headers[k] = v))
    let body = ''
    if (typeof init.body === 'string') body = init.body
    else if (init.body instanceof URLSearchParams) body = init.body.toString()
    else if (init.body instanceof Uint8Array) body = new TextDecoder().decode(init.body)
    else if (init.body && typeof (init.body as FormData).get === 'function') body = '[form-data]'
    const call: Call = { url: String(url), method: (init.method ?? 'GET').toUpperCase(), headers, body }
    calls.push(call)
    for (const r of routes) {
      if (r.method && r.method.toUpperCase() !== call.method) continue
      const hit = typeof r.match === 'string' ? call.url.startsWith(r.match) || call.url.includes(r.match) : r.match.test(call.url)
      if (!hit) continue
      const out = await r.handler(call)
      if (out instanceof Response) return out
      if (out !== undefined) return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
  }
  return { fetch: fetchFn, calls, routes }
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** Completes an authorization request the way a browser would: reads redirect_uri + state from the page URL and calls the real loopback redirect. */
export function fakeBrowser(o: { code?: string; state?: (s: string) => string; deny?: boolean; delayMs?: number } = {}): { opened: string[]; openUrl(url: string): Promise<void> } {
  const opened: string[] = []
  return {
    opened,
    async openUrl(url: string) {
      opened.push(url)
      const u = new URL(url)
      const redirect = u.searchParams.get('redirect_uri')
      const state = u.searchParams.get('state') ?? ''
      if (!redirect) return
      setTimeout(() => {
        const q = o.deny ? `error=access_denied&state=${encodeURIComponent(state)}` : `code=${encodeURIComponent(o.code ?? 'authcode1')}&state=${encodeURIComponent(o.state ? o.state(state) : state)}`
        void fetch(`${redirect}?${q}`).catch(() => undefined)
      }, o.delayMs ?? 5)
    },
  }
}

export const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url')

export function form(body: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(body).entries())
}

export const until = async <T>(fn: () => T | undefined | false, timeoutMs = 3000): Promise<T> => {
  const start = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - start > timeoutMs) throw new Error('until: timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

export async function runTool(tool: AciraTool, args: unknown, ctx = toolCtx()): Promise<{ facts: Awaited<ReturnType<AciraTool['facts']>>; result: ToolResult }> {
  const facts = await tool.facts(ctx, args)
  const result = await tool.run(ctx, args, facts)
  return { facts, result }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Minimal WebSocket server (RFC 6455: handshake, text frames) for the Slack Socket Mode and Discord gateway transports.
// ---------------------------------------------------------------------------------------------------------------------------------

export interface WsPeer {
  send(text: string): void
  close(code?: number): void
  received: string[]
  onText?: (t: string) => void
}

export class MiniWsServer {
  private server = http.createServer((_req, res) => {
    res.writeHead(404).end()
  })
  readonly peers: WsPeer[] = []
  onPeer?: (p: WsPeer) => void
  port = 0

  async start(): Promise<this> {
    this.server.on('upgrade', (req, socket: Duplex) => {
      const key = String(req.headers['sec-websocket-key'] ?? '')
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      let buf = Buffer.alloc(0)
      const peer: WsPeer = {
        received: [],
        send: (text) => {
          const payload = Buffer.from(text, 'utf8')
          const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : payload.length < 65536 ? Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]) : Buffer.concat([Buffer.from([0x81, 127]), Buffer.alloc(8)])
          if (payload.length >= 65536) head.writeBigUInt64BE(BigInt(payload.length), 2)
          socket.write(Buffer.concat([head, payload]))
        },
        close: (code = 1000) => {
          const body = Buffer.alloc(2)
          body.writeUInt16BE(code)
          socket.write(Buffer.concat([Buffer.from([0x88, 2]), body]))
          socket.end()
        },
      }
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        for (;;) {
          if (buf.length < 2) return
          const opcode = buf[0]! & 0x0f
          const masked = (buf[1]! & 0x80) !== 0
          let len = buf[1]! & 0x7f
          let off = 2
          if (len === 126) {
            if (buf.length < 4) return
            len = buf.readUInt16BE(2)
            off = 4
          } else if (len === 127) {
            if (buf.length < 10) return
            len = Number(buf.readBigUInt64BE(2))
            off = 10
          }
          const need = off + (masked ? 4 : 0) + len
          if (buf.length < need) return
          const mask = masked ? buf.subarray(off, off + 4) : undefined
          const data = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need))
          if (mask) for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i % 4]!
          buf = buf.subarray(need)
          if (opcode === 1) {
            const t = data.toString('utf8')
            peer.received.push(t)
            peer.onText?.(t)
          } else if (opcode === 8) {
            socket.end()
            return
          } else if (opcode === 9) socket.write(Buffer.concat([Buffer.from([0x8a, data.length]), data]))
        }
      })
      socket.on('error', () => undefined)
      this.peers.push(peer)
      this.onPeer?.(peer)
    })
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r))
    this.port = (this.server.address() as { port: number }).port
    return this
  }

  get url(): string {
    return `ws://127.0.0.1:${this.port}`
  }

  async stop(): Promise<void> {
    for (const p of this.peers) {
      try {
        p.close()
      } catch {
        /* closed */
      }
    }
    this.server.closeAllConnections?.()
    await new Promise<void>((r) => this.server.close(() => r()))
  }
}

export const randomId = (n = 6): string => randomBytes(n).toString('hex')
