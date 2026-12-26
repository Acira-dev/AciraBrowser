// SPDX-License-Identifier: AGPL-3.0-only
// A fake Supabase Realtime server (Phoenix v1.0.0 JSON over WebSocket, broadcast only) for the phone relay tests. It behaves like the real one
// where it matters: apikey check, phx_join / phx_leave replies, heartbeat replies, broadcast fan-out to the OTHER members of a topic (self:false).
// It records every broadcast it relayed, so tests can assert what an operator of the relay could see. No network beyond loopback.

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const { WebSocketServer } = require(join(here, '..', '..', '..', '..', 'apps', 'agent-panel', 'node_modules', 'ws')) as { WebSocketServer: new (o: any) => any }

export interface FakeRealtime {
  /** http://127.0.0.1:<port> (the project URL the app is configured with). */
  url: string
  port: number
  apikey: string
  /** Every broadcast payload relayed (what the relay operator can see). */
  seen: Array<{ topic: string; payload: any }>
  /** Raw frames received from clients (join payloads included). */
  received: any[]
  /** Connection URLs (query strings included) used by clients. */
  urls: string[]
  members(topic: string): number
  /** Deliver a broadcast to every member of the topic as if another client had sent it (for forgery / replay tests). */
  inject(topic: string, payload: unknown): void
  dropAll(): void
  silenceHeartbeats(on: boolean): void
  close(): Promise<void>
}

export async function startFakeRealtime(opts: { apikey?: string } = {}): Promise<FakeRealtime> {
  const apikey = opts.apikey ?? 'anon-test-key'
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => wss.once('listening', resolve))
  const port = (wss.address() as { port: number }).port
  const topics = new Map<string, Set<any>>()
  const seen: FakeRealtime['seen'] = []
  const received: any[] = []
  const urls: string[] = []
  let silent = false

  wss.on('connection', (socket: any, request: { url?: string }) => {
    urls.push(String(request.url))
    const query = new URL(String(request.url), 'http://x').searchParams
    if (query.get('apikey') !== apikey) {
      socket.close(1008, 'bad apikey')
      return
    }
    const joined = new Set<string>()
    socket.on('message', (data: Buffer) => {
      let m: any
      try {
        m = JSON.parse(data.toString())
      } catch {
        return
      }
      received.push(m)
      if (m.event === 'heartbeat') {
        if (!silent) socket.send(JSON.stringify({ topic: 'phoenix', event: 'phx_reply', payload: { status: 'ok', response: {} }, ref: m.ref }))
      } else if (m.event === 'phx_join') {
        if (m.payload?.access_token !== apikey) {
          socket.send(JSON.stringify({ topic: m.topic, event: 'phx_reply', payload: { status: 'error', response: { reason: 'unauthorized' } }, ref: m.ref }))
          return
        }
        let set = topics.get(m.topic)
        if (!set) topics.set(m.topic, (set = new Set()))
        set.add(socket)
        joined.add(m.topic)
        socket.send(JSON.stringify({ topic: m.topic, event: 'phx_reply', payload: { status: 'ok', response: { postgres_changes: [] } }, ref: m.ref }))
      } else if (m.event === 'phx_leave') {
        topics.get(m.topic)?.delete(socket)
        joined.delete(m.topic)
        socket.send(JSON.stringify({ topic: m.topic, event: 'phx_reply', payload: { status: 'ok', response: {} }, ref: m.ref }))
      } else if (m.event === 'broadcast') {
        if (!joined.has(m.topic)) return
        seen.push({ topic: m.topic, payload: m.payload?.payload })
        for (const other of topics.get(m.topic) ?? []) if (other !== socket && other.readyState === 1) other.send(JSON.stringify({ topic: m.topic, event: 'broadcast', payload: m.payload }))
      }
    })
    socket.on('close', () => {
      for (const topic of joined) topics.get(topic)?.delete(socket)
    })
  })

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    apikey,
    seen,
    received,
    urls,
    members: (topic) => [...(topics.get(topic) ?? [])].filter((s) => s.readyState === 1).length,
    inject: (topic, payload) => {
      for (const s of topics.get(topic) ?? []) if (s.readyState === 1) s.send(JSON.stringify({ topic, event: 'broadcast', payload: { type: 'broadcast', event: 'm', payload } }))
    },
    dropAll: () => {
      for (const c of wss.clients) c.terminate()
    },
    silenceHeartbeats: (on) => {
      silent = on
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of wss.clients) c.terminate()
        wss.close(() => resolve())
      }),
  }
}
