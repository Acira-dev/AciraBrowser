// SPDX-License-Identifier: AGPL-3.0-only
// Local mock OAuth / API servers for the subscription tests. Nothing here talks to a real provider.
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { Store } from '../../../src/contracts'
import { MemStore } from '../../runtime/helpers'

export interface Call {
  method: string
  path: string
  query: URLSearchParams
  headers: Record<string, string | string[] | undefined>
  body: string
  json?: Record<string, unknown>
  form?: URLSearchParams
}

export interface Reply {
  status?: number
  json?: unknown
  text?: string
  headers?: Record<string, string>
  redirect?: string
  sse?: unknown[]
}

export interface MockServer {
  url: string
  calls: Call[]
  close(): Promise<void>
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export async function mockServer(handler: (c: Call) => Reply | Promise<Reply>): Promise<MockServer> {
  const calls: Call[] = []
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const body = await readBody(req)
    const ct = String(req.headers['content-type'] ?? '')
    let json: Record<string, unknown> | undefined
    let form: URLSearchParams | undefined
    if (ct.includes('json') && body) {
      try {
        json = JSON.parse(body) as Record<string, unknown>
      } catch {
        json = undefined
      }
    }
    if (ct.includes('x-www-form-urlencoded')) form = new URLSearchParams(body)
    const call: Call = { method: req.method ?? 'GET', path: u.pathname, query: u.searchParams, headers: req.headers, body, ...(json ? { json } : {}), ...(form ? { form } : {}) }
    calls.push(call)
    let r: Reply
    try {
      r = await handler(call)
    } catch (error) {
      r = { status: 500, json: { error: String(error) } }
    }
    if (r.redirect) {
      res.writeHead(302, { Location: r.redirect })
      return res.end()
    }
    if (r.sse) {
      res.writeHead(r.status ?? 200, { 'content-type': 'text/event-stream', ...(r.headers ?? {}) })
      for (const ev of r.sse) res.write(`data: ${typeof ev === 'string' ? ev : JSON.stringify(ev)}\n\n`)
      return res.end()
    }
    const text = r.text ?? JSON.stringify(r.json ?? {})
    res.writeHead(r.status ?? 200, { 'content-type': r.text !== undefined ? 'text/plain' : 'application/json', ...(r.headers ?? {}) })
    res.end(text)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

export const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url')

export function jwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(payload)}.c2lnbmF0dXJl`
}

/** Plays the person's browser: follows the authorize redirect to the loopback receiver. */
export async function followAuthorize(url: string): Promise<void> {
  const r = await fetch(url, { redirect: 'manual' })
  const loc = r.headers.get('location')
  if (!loc) throw new Error(`authorize did not redirect (${r.status})`)
  const back = await fetch(loc)
  await back.text()
}

export function memSettings(init: Record<string, unknown> = {}) {
  const m = new Map<string, unknown>(Object.entries(init))
  return {
    map: m,
    get: (<T>(k: string, f?: T): T => (m.has(k) ? (m.get(k) as T) : (f as T))) as <T = unknown>(k: string, f?: T) => T,
    set: (k: string, v: unknown) => void m.set(k, v),
    all: () => Object.fromEntries(m),
  }
}

/** A SecretBox that really transforms the text (so a test can prove the stored row holds no token). */
export function fakeSecretBox(available = true) {
  return {
    available: () => available,
    encrypt: (s: string) => `v1:${Buffer.from(s).toString('base64').split('').reverse().join('')}`,
    decrypt: (c: string) => Buffer.from(c.slice(3).split('').reverse().join(''), 'base64').toString('utf8'),
  }
}

export const newStore = (): Store => new MemStore()

/** Instant poll sleeps that record the requested intervals. */
export function recordingSleep() {
  const waits: number[] = []
  return { waits, sleep: async (ms: number) => void waits.push(ms) }
}
