// SPDX-License-Identifier: AGPL-3.0-only
// How the phone page talks to the PC: two links that carry the SAME HMAC-signed API.
//   LAN    fetch + a signed event stream straight to the PC (http://<lan-ip>:47822), only when the page itself is served by the PC.
//   Relay  Acira Cloud (Supabase Realtime broadcast): signed requests go out, signed answers and events come back. The pairing secret never
//          leaves the phone and the PC; the relay sees masked template values and signatures.
// `Connection` prefers LAN (fast, private to the network), falls back to the relay when LAN is not reachable, and goes back to LAN when it is.
// Every message from the PC over the relay is verified here (MAC, timestamp window, strictly increasing sequence) before it is believed.

import { RealtimeChannel, defaultTimers, realtimeUrl, type SocketCtor, type Timers } from './realtime'
import { hostMac, relayChannelName, safeEqualHex, signRequest } from './sign'
import { openMessage, relaySecure, RelayInsecureError, sealMessage } from './seal'

export interface ApiResult {
  status: number
  body: any
}

export interface Credentials {
  key: Uint8Array
  deviceId: string
}

export interface RelayHint {
  /** Acira Cloud project URL. */
  u: string
  /** Its public anon key. */
  a: string
}

export interface LinkHooks {
  onFrame: (event: string, data: any) => void
  /** The event feed ended (network lost, server gone). The connection decides what to do next. */
  onDown: () => void
}

export interface Link {
  readonly kind: 'lan' | 'relay'
  request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<ApiResult>
  /** Starts the event feed; resolves with the first snapshot (already delivered as a 'hello' frame), rejects when the link cannot be used. */
  open(hooks: LinkHooks): Promise<void>
  close(): void
}

export interface Deps {
  fetchImpl?: typeof fetch
  Socket?: SocketCtor
  now?: () => number
  timers?: Timers
  randomId?: () => string
}

const b64url = (bytes: Uint8Array): string => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const defaultRandomId = (): string => {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return b64url(bytes)
}

// ---------------------------------------------------------------------------------------------
// LAN
// ---------------------------------------------------------------------------------------------

export function createLanLink(base: string, creds: Credentials, deps: Deps = {}): Link {
  const fetchImpl = deps.fetchImpl ?? fetch.bind(globalThis)
  const now = deps.now ?? Date.now
  let controller: AbortController | null = null

  async function signed(method: 'GET' | 'POST', path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const headers: Record<string, string> = { ...signRequest({ key: creds.key, deviceId: creds.deviceId, method, path, body, now: now() }) }
    if (body) headers['content-type'] = 'application/json'
    return fetchImpl(`${base}${path}`, { method, headers, ...(body ? { body } : {}), cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}) })
  }

  return {
    kind: 'lan',
    async request(method, path, payload) {
      const res = await signed(method, path, payload)
      return { status: res.status, body: await res.json().catch(() => ({})) }
    },
    async open(hooks) {
      controller?.abort()
      const mine = new AbortController()
      controller = mine
      const res = await signed('GET', '/api/events', undefined, mine.signal)
      if (res.status !== 200 || !res.body) {
        const err: any = new Error(`events ${res.status}`)
        err.status = res.status
        err.body = await res.json().catch(() => ({}))
        throw err
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let first = true
      let gotHello: () => void
      const hello = new Promise<void>((resolve) => (gotHello = resolve))
      const pump = async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let at: number
            while ((at = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, at)
              buffer = buffer.slice(at + 2)
              let event = 'message'
              const dataLines: string[] = []
              for (const line of frame.split('\n')) {
                if (line.startsWith('event:')) event = line.slice(6).trim()
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
              }
              let data: any = {}
              try {
                data = dataLines.length ? JSON.parse(dataLines.join('\n')) : {}
              } catch {
                continue
              }
              hooks.onFrame(event, data)
              if (first && event === 'hello') {
                first = false
                gotHello()
              }
            }
          }
        } catch {
          /* aborted or network lost */
        }
        if (controller === mine) hooks.onDown()
      }
      void pump()
      await Promise.race([hello, new Promise<never>((_, reject) => mine.signal.addEventListener('abort', () => reject(new Error('closed'))))])
    },
    close() {
      controller?.abort()
      controller = null
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Relay
// ---------------------------------------------------------------------------------------------

const HOST_TS_WINDOW_MS = 5 * 60 * 1000
const WATCHDOG_MS = 90_000
const REQUEST_TIMEOUT_MS = 12_000
const JOIN_TIMEOUT_MS = 12_000

export function createRelayLink(hint: RelayHint, creds: Credentials, deps: Deps = {}): Link {
  const Socket = deps.Socket ?? (globalThis.WebSocket as unknown as SocketCtor)
  const now = deps.now ?? Date.now
  const timers = deps.timers ?? defaultTimers
  const randomId = deps.randomId ?? defaultRandomId
  const channel = relayChannelName(creds.key)
  const pending = new Map<string, { resolve: (r: ApiResult) => void; reject: (e: Error) => void; timer: unknown }>()
  let rt: RealtimeChannel | null = null
  let joining: Promise<void> | null = null
  let lastSeq = 0
  let hooks: LinkHooks | null = null
  let watchdog: unknown = null
  let lastHeard = 0
  let closed = false

  function failAll(error: Error): void {
    for (const [id, p] of pending) {
      timers.clearTimeout(p.timer)
      p.reject(error)
      pending.delete(id)
    }
  }

  function down(): void {
    if (watchdog) timers.clearInterval(watchdog)
    watchdog = null
    rt = null
    joining = null
    failAll(new Error('relay closed'))
    const h = hooks
    hooks = null
    if (!closed) h?.onDown()
  }

  /** Verifies a message from the PC; returns the parsed message or null (forged, stale, replayed, for another phone). */
  function verify(m: any): { kind: 'res' | 'evt'; ref: string; status?: number; payload: string } | null {
    if (!m || typeof m !== 'object' || m.v !== 1 || m.from !== 'host' || m.device !== creds.deviceId) return null
    const kind = m.kind
    if (kind !== 'res' && kind !== 'evt') return null
    const ref = kind === 'res' ? m.id : m.event
    const payload = kind === 'res' ? m.body : m.data
    if (typeof ref !== 'string' || typeof payload !== 'string' || typeof m.seq !== 'string' || typeof m.ts !== 'string' || typeof m.mac !== 'string') return null
    if (!/^\d{1,20}$/.test(m.seq) || !/^\d{10,16}$/.test(m.ts)) return null
    const expected = hostMac(creds.key, { device: creds.deviceId, kind, ref, status: kind === 'res' ? m.status : undefined, seq: m.seq, ts: m.ts, payload })
    if (!safeEqualHex(m.mac, expected)) return null
    if (Math.abs(now() - Number(m.ts)) > HOST_TS_WINDOW_MS) return null
    const seq = Number(m.seq)
    if (!(seq > lastSeq)) return null // a replay or an old message
    lastSeq = seq
    return { kind, ref, ...(kind === 'res' ? { status: Number(m.status) } : {}), payload }
  }

  // PHONE1: relay messages are AES-GCM boxes (version 2). They are opened one at a time, in arrival order, and the unchanged checks run on what is inside.
  let opening: Promise<void> = Promise.resolve()
  function onBroadcast(raw: unknown): void {
    opening = opening.then(() => handleBox(raw)).catch(() => undefined)
  }
  async function handleBox(raw: any): Promise<void> {
    if (!raw || typeof raw !== 'object' || raw.v !== 2 || raw.from !== 'host' || raw.device !== creds.deviceId || (raw.kind !== 'res' && raw.kind !== 'evt')) return // a v1 (plaintext) message is never believed
    const inner = await openMessage(creds.key, raw, 'host', creds.deviceId)
    if (!inner) return
    const v = verify({ ...inner, v: 1, from: 'host', device: creds.deviceId, kind: raw.kind }) // the bound fields last: nothing inside the box can override them (review L1)
    if (!v) return
    lastHeard = now()
    if (v.kind === 'res') {
      const p = pending.get(v.ref)
      if (!p) return
      pending.delete(v.ref)
      timers.clearTimeout(p.timer)
      let body: any = {}
      try {
        body = v.payload ? JSON.parse(v.payload) : {}
      } catch {
        /* an unreadable body from the PC is treated as empty */
      }
      p.resolve({ status: v.status ?? 0, body })
      return
    }
    let data: any = {}
    try {
      data = v.payload ? JSON.parse(v.payload) : {}
    } catch {
      return
    }
    hooks?.onFrame(v.ref, data)
  }

  function ensureJoined(): Promise<void> {
    if (rt && rt.isJoined) return Promise.resolve()
    if (joining) return joining
    closed = false
    joining = new Promise<void>((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        reject(new Error('relay join timeout'))
        rt?.close()
        rt = null
        joining = null
      }, JOIN_TIMEOUT_MS)
      const channelClient = new RealtimeChannel({
        url: realtimeUrl(hint.u, hint.a),
        anonKey: hint.a,
        channel,
        Socket,
        timers,
        onBroadcast,
        onState: (state) => {
          if (state === 'joined') {
            timers.clearTimeout(timer)
            resolve()
          } else {
            timers.clearTimeout(timer)
            reject(new Error('relay closed'))
            if (rt === channelClient) down()
          }
        },
      })
      rt = channelClient
      channelClient.connect()
    })
    return joining
  }

  async function request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<ApiResult> {
    if (!relaySecure()) throw new RelayInsecureError() // no Web Crypto on a plain-http page: never fall back to plaintext
    await ensureJoined()
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const id = randomId()
    const signed = signRequest({ key: creds.key, deviceId: creds.deviceId, method, path, body, now: now() })
    const inner = { id, method, path, ts: signed['x-acira-ts'], nonce: signed['x-acira-nonce'], mac: signed['x-acira-mac'], body }
    const message = await sealMessage(creds.key, 'phone', creds.deviceId, 'req', inner)
    return new Promise<ApiResult>((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        pending.delete(id)
        reject(new Error('relay timeout'))
      }, REQUEST_TIMEOUT_MS)
      pending.set(id, { resolve, reject, timer })
      if (!rt || !rt.broadcast(message)) {
        pending.delete(id)
        timers.clearTimeout(timer)
        reject(new Error('relay not joined'))
      }
    })
  }

  return {
    kind: 'relay',
    request,
    async open(h) {
      hooks = h
      lastHeard = now()
      const res = await request('GET', '/api/events')
      if (res.status !== 200) {
        const err: any = new Error(`events ${res.status}`)
        err.status = res.status
        err.body = res.body
        throw err
      }
      h.onFrame('hello', res.body)
      // The PC pings every 30 s. Silence for 90 s means the pipe is dead or the PC is away: ask for the snapshot again, and give up if that fails.
      watchdog = timers.setInterval(() => {
        if (now() - lastHeard < WATCHDOG_MS) return
        request('GET', '/api/events').then(
          (r) => {
            if (r.status === 200) {
              lastHeard = now()
              h.onFrame('hello', r.body)
            } else down()
          },
          () => down(),
        )
      }, WATCHDOG_MS / 3)
    },
    close() {
      closed = true
      if (watchdog) timers.clearInterval(watchdog)
      watchdog = null
      hooks = null
      failAll(new Error('relay closed'))
      rt?.close()
      rt = null
      joining = null
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Connection: LAN first, relay as the fallback, back to LAN when it returns
// ---------------------------------------------------------------------------------------------

export type LinkState = 'connecting' | 'up' | 'down'

export interface ConnectionOptions {
  lan: Link | null
  relay: Link | null
  onFrame: (event: string, data: any, via: 'lan' | 'relay') => void
  onStatus: (via: 'lan' | 'relay' | null, state: LinkState) => void
  /** A link answered 401: the key is no longer accepted (removed in Acira) or the clock is off; the page decides. */
  onRejected: (via: 'lan' | 'relay', status: number, body: any) => void
  timers?: Timers
  lanTimeoutMs?: number
  relayTimeoutMs?: number
  /** How often to look for the LAN again while on the relay. */
  lanProbeMs?: number
}

export class Connection {
  private active: Link | null = null
  private stopped = true
  private readonly timers: Timers
  private probeTimer: unknown = null
  private loopId = 0

  constructor(private readonly o: ConnectionOptions) {
    this.timers = o.timers ?? defaultTimers
  }

  get via(): 'lan' | 'relay' | null {
    return this.active?.kind ?? null
  }

  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = this.timers.setTimeout(() => reject(new Error('timeout')), ms)
      p.then(
        (v) => {
          this.timers.clearTimeout(t)
          resolve(v)
        },
        (e) => {
          this.timers.clearTimeout(t)
          reject(e)
        },
      )
    })
  }

  /** One request over whichever link works: the active one, else LAN, else relay. */
  async request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<ApiResult & { via: 'lan' | 'relay' }> {
    const order = this.active ? [this.active] : ([this.o.lan, this.o.relay].filter(Boolean) as Link[])
    let last: unknown = new Error('offline')
    for (const link of order) {
      try {
        const out = await this.withTimeout(link.request(method, path, payload), link.kind === 'lan' ? (this.o.lanTimeoutMs ?? 4000) : (this.o.relayTimeoutMs ?? 15000))
        return { ...out, via: link.kind }
      } catch (error) {
        last = error
      }
    }
    throw last
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    const id = ++this.loopId
    void this.loop(id)
  }

  stop(): void {
    this.stopped = true
    this.loopId++
    if (this.probeTimer) this.timers.clearTimeout(this.probeTimer)
    this.probeTimer = null
    this.o.lan?.close()
    this.o.relay?.close()
    this.active = null
  }

  private opening: Link | null = null

  private async tryOpen(link: Link, ms: number, id: number): Promise<boolean> {
    this.opening = link
    try {
      await this.withTimeout(
        link.open({
          // Frames count while the link is the active one or is being opened (its first frame is the snapshot).
          onFrame: (event, data) => {
            if (this.active === link || this.opening === link) this.o.onFrame(event, data, link.kind)
          },
          onDown: () => {
            if (this.active === link && id === this.loopId) {
              this.active = null
              this.o.onStatus(null, 'down')
              this.wake?.()
            }
          },
        }),
        ms,
      )
      return true
    } catch (error: any) {
      link.close()
      if (error && (error.status === 401 || error.status === 403)) this.o.onRejected(link.kind, error.status, error.body)
      return false
    } finally {
      if (this.opening === link) this.opening = null
    }
  }

  private wake: (() => void) | null = null

  private async loop(id: number): Promise<void> {
    let backoff = 1000
    while (!this.stopped && id === this.loopId) {
      this.o.onStatus(null, 'connecting')
      let opened: Link | null = null
      for (const link of [this.o.lan, this.o.relay]) {
        if (!link) continue
        // The first frame ('hello') may arrive before `active` is set; frames from a link that is opening are accepted.
        if (await this.tryOpen(link, link.kind === 'lan' ? (this.o.lanTimeoutMs ?? 4000) : (this.o.relayTimeoutMs ?? 15000), id)) {
          opened = link
          break
        }
        if (this.stopped || id !== this.loopId) return
      }
      if (!opened) {
        this.o.onStatus(null, 'down')
        await new Promise<void>((resolve) => {
          const t = this.timers.setTimeout(resolve, backoff)
          this.wake = () => {
            this.timers.clearTimeout(t)
            resolve()
          }
        })
        this.wake = null
        backoff = Math.min(backoff * 2, 15000)
        continue
      }
      backoff = 1000
      this.active = opened
      this.o.onStatus(opened.kind, 'up')
      if (opened.kind === 'relay' && this.o.lan) this.scheduleLanProbe(id)
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
      this.wake = null
    }
  }

  /** While on the relay, look for the LAN again from time to time and switch back when it answers. */
  private scheduleLanProbe(id: number): void {
    if (this.probeTimer) this.timers.clearTimeout(this.probeTimer)
    this.probeTimer = this.timers.setTimeout(async () => {
      this.probeTimer = null
      const lan = this.o.lan
      if (!lan || this.stopped || id !== this.loopId || this.active?.kind !== 'relay') return
      const relay = this.active
      if (await this.tryOpen(lan, this.o.lanTimeoutMs ?? 4000, id)) {
        this.active = lan
        relay.close()
        this.o.onStatus('lan', 'up')
      } else if (this.active === relay) this.scheduleLanProbe(id)
    }, this.o.lanProbeMs ?? 45_000)
  }
}

// ---------------------------------------------------------------------------------------------
// Page configuration (what the QR code and the page's own address say)
// ---------------------------------------------------------------------------------------------

export function isLanHost(protocol: string, hostname: string): boolean {
  if (protocol !== 'http:') return false
  return /^(10\.|192\.168\.|127\.)/.test(hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) || hostname === 'localhost' || hostname.endsWith('.localhost')
}

export function parseRelayHint(raw: string | null): RelayHint | null {
  if (!raw || raw.length > 6000) return null
  try {
    const pad = '='.repeat((4 - (raw.length % 4)) % 4)
    const json = JSON.parse(atob(raw.replace(/-/g, '+').replace(/_/g, '/') + pad))
    if (typeof json?.u !== 'string' || typeof json?.a !== 'string') return null
    const url = new URL(json.u)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return { u: json.u, a: json.a }
  } catch {
    return null
  }
}
