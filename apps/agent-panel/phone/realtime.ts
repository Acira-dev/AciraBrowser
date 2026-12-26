// SPDX-License-Identifier: AGPL-3.0-only
// Minimal Supabase Realtime client (Phoenix v1.0.0 JSON over WebSocket) for the phone page: join ONE broadcast channel, send and receive
// broadcasts, heartbeat. No library: the page ships only this and @noble/hashes. Mirrors RealtimeClient in desktop/agent/phone-relay.cjs.
// The anon key is public by design (it only identifies the Acira Cloud project); the channel name is derived from the pairing secret.

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (id: unknown) => void
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (id: unknown) => void
}

export const defaultTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as number),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as number),
}

export type SocketCtor = new (url: string) => {
  readyState: number
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: ((e: unknown) => void) | null
  onerror: ((e: unknown) => void) | null
  send(data: string): void
  close(): void
}

const HEARTBEAT_MS = 25_000
export const BROADCAST_EVENT = 'm'

export function realtimeUrl(projectUrl: string, anonKey: string): string {
  const u = new URL(projectUrl)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/realtime/v1/websocket`
  u.search = `apikey=${encodeURIComponent(anonKey)}&vsn=1.0.0`
  return u.toString()
}

export interface RealtimeOptions {
  url: string
  anonKey: string
  channel: string
  Socket: SocketCtor
  timers?: Timers
  onBroadcast: (payload: unknown) => void
  /** 'joined' once the channel is usable; 'closed' when the socket is gone (the caller reconnects with a new client). */
  onState: (state: 'joined' | 'closed') => void
}

export class RealtimeChannel {
  private socket: InstanceType<SocketCtor> | null = null
  private ref = 0
  private joinRef: string | null = null
  private awaiting: string | null = null
  private heartbeat: unknown = null
  private joined = false
  private closedByUs = false
  private readonly timers: Timers
  private readonly topic: string

  constructor(private readonly o: RealtimeOptions) {
    this.timers = o.timers ?? defaultTimers
    this.topic = `realtime:${o.channel}`
  }

  get isJoined(): boolean {
    return this.joined
  }

  connect(): void {
    let socket: InstanceType<SocketCtor>
    try {
      socket = new this.o.Socket(this.o.url)
    } catch {
      this.timers.setTimeout(() => this.o.onState('closed'), 0)
      return
    }
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.joinRef = String(++this.ref)
      this.send({
        topic: this.topic,
        event: 'phx_join',
        payload: { config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: [], private: false }, access_token: this.o.anonKey },
        ref: this.joinRef,
        join_ref: this.joinRef,
      })
      this.heartbeat = this.timers.setInterval(() => this.beat(), HEARTBEAT_MS)
    }
    socket.onmessage = (event) => {
      if (this.socket === socket) this.receive(event.data)
    }
    socket.onerror = () => undefined
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.cleanup()
      if (!this.closedByUs) this.o.onState('closed')
    }
  }

  private cleanup(): void {
    if (this.heartbeat) this.timers.clearInterval(this.heartbeat)
    this.heartbeat = null
    this.joined = false
    this.awaiting = null
    this.socket = null
  }

  close(): void {
    this.closedByUs = true
    const socket = this.socket
    this.cleanup()
    if (socket) {
      socket.onclose = null
      try {
        socket.close()
      } catch {
        /* already closed */
      }
    }
  }

  /** The server refused the join: drop the socket and let the caller reconnect. */
  private fail(): void {
    const socket = this.socket
    this.cleanup()
    if (socket) {
      socket.onclose = null
      try {
        socket.close()
      } catch {
        /* ignore */
      }
    }
    if (!this.closedByUs) this.o.onState('closed')
  }

  private send(message: unknown): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false
    try {
      this.socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  private beat(): void {
    if (this.awaiting) {
      try {
        this.socket?.close()
      } catch {
        /* ignore */
      }
      return
    }
    this.awaiting = String(++this.ref)
    this.send({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: this.awaiting })
  }

  broadcast(payload: unknown): boolean {
    if (!this.joined) return false
    return this.send({ topic: this.topic, event: 'broadcast', payload: { type: 'broadcast', event: BROADCAST_EVENT, payload }, ref: String(++this.ref) })
  }

  private receive(raw: unknown): void {
    let m: any
    try {
      m = JSON.parse(typeof raw === 'string' ? raw : String(raw))
    } catch {
      return
    }
    if (!m || typeof m !== 'object') return
    if (m.event === 'phx_reply') {
      if (m.topic === 'phoenix') {
        if (m.ref === this.awaiting) this.awaiting = null
      } else if (m.ref === this.joinRef) {
        if (m.payload?.status === 'ok') {
          this.joined = true
          this.o.onState('joined')
        } else {
          this.fail()
        }
      }
      return
    }
    if ((m.event === 'phx_close' || m.event === 'phx_error') && m.topic === this.topic) {
      this.joined = false
      try {
        this.socket?.close()
      } catch {
        /* ignore */
      }
      return
    }
    if (m.event === 'broadcast' && m.topic === this.topic && m.payload?.type === 'broadcast' && m.payload?.event === BROADCAST_EVENT) {
      this.o.onBroadcast(m.payload.payload)
    }
  }
}
