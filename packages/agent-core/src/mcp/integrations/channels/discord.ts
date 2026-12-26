// SPDX-License-Identifier: AGPL-3.0-only
// Discord transport: the person's OWN bot (Discord developer portal > Bot > token). Gateway v10 over an outbound WebSocket, direct messages only
// (intent DIRECT_MESSAGES; DMs deliver their text without the privileged Message Content intent). Server (guild) messages are never delivered,
// bot-authored messages are dropped. Buttons arrive as component interactions and are answered through the interaction callback.

import { IntegrationError, httpJson, obj, str, sleep, type FetchFn } from '../util'
import { chunkText } from './messages'
import type { ChannelSecrets, ChannelTransport, Handlers, Inbound, InboundAction, Outbound } from './types'

const API = 'https://discord.com/api/v10'
const TEXT_MAX = 2000
const INTENT_DIRECT_MESSAGES = 1 << 12

/** S3 / SEC-I3a: Discord renders `[label](url)` as a masked link in a bot's message. Page-chosen text must not disguise an address: a zero-width space breaks the syntax, the address stays visible. */
const plain = (text: string, max = TEXT_MAX): string => text.slice(0, max).replace(/\]\(/g, ']\u200b(')

export interface DiscordOptions {
  fetch?: FetchFn
  apiBase?: string
  /** Test seam: the gateway address (ws://127.0.0.1:...). */
  gatewayUrl?: string
  webSocket?: typeof WebSocket
  maxBackoffMs?: number
}

export function discordTransport(secrets: ChannelSecrets, o: DiscordOptions = {}): ChannelTransport {
  const base = (o.apiBase ?? API).replace(/\/+$/, '')
  const token = secrets.botToken.trim()
  const WS = o.webSocket ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
  let abort: AbortController | undefined
  let socket: WebSocket | undefined
  let loop: Promise<void> | undefined
  let beat: ReturnType<typeof setInterval> | undefined

  const api = async (method: string, path: string, body?: unknown, signal?: AbortSignal, raw?: FormData): Promise<Record<string, unknown>> => {
    const res = await httpJson(`${base}${path}`, {
      ...(o.fetch ? { fetch: o.fetch } : {}),
      method,
      headers: { authorization: `Bot ${token}` },
      ...(raw ? { rawBody: raw } : body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
      timeoutMs: 20_000,
    })
    if (res.status === 401 || res.status === 403) throw new IntegrationError('bad_token', 'Discord did not accept that bot token.')
    if (res.status === 429) throw new IntegrationError('rate_limited', 'Discord is busy.')
    if (!res.ok && res.status !== 204) throw new IntegrationError('vendor_error', 'Discord could not do that.')
    return obj(res.json)
  }

  const components = (m: Outbound): unknown[] =>
    m.buttons?.length ? [{ type: 1, components: m.buttons.map((b) => ({ type: 2, style: b.style === 'danger' ? 4 : b.style === 'primary' ? 1 : 2, label: b.label.slice(0, 80), custom_id: b.data.slice(0, 100) })) }] : []

  function dispatch(h: Handlers, frame: Record<string, unknown>): void {
    if (frame.op !== 0) return
    const d = obj(frame.d)
    if (frame.t === 'MESSAGE_CREATE') {
      const author = obj(d.author)
      const text = str(d.content, 8000)
      if (author.bot === true || !text || typeof author.id !== 'string' || typeof d.channel_id !== 'string') return
      const at = Date.parse(str(d.timestamp, 40))
      const m: Inbound = { userId: author.id, chatId: d.channel_id, direct: d.guild_id === undefined || d.guild_id === null, text, at: Number.isFinite(at) ? at : Date.now(), ...(str(author.username, 60) ? { senderName: str(author.username, 60) } : {}) }
      h.onMessage(m)
    } else if (frame.t === 'INTERACTION_CREATE' && d.type === 3) {
      const user = obj(d.user ?? obj(d.member).user)
      const data = str(obj(d.data).custom_id, 100)
      if (typeof user.id !== 'string' || typeof d.channel_id !== 'string' || !data || typeof d.id !== 'string' || typeof d.token !== 'string') return
      const a: InboundAction = { userId: user.id, chatId: d.channel_id, direct: d.guild_id === undefined || d.guild_id === null, data, at: Date.now(), ack: `${d.id}/${d.token}`, messageRef: str(obj(d.message).id, 40) }
      h.onAction(a)
    }
  }

  async function connectOnce(h: Handlers, signal: AbortSignal): Promise<void> {
    const url = o.gatewayUrl ?? `${str((await api('GET', '/gateway/bot', undefined, signal)).url, 300) || 'wss://gateway.discord.gg'}/?v=10&encoding=json`
    if (!WS) throw new IntegrationError('unavailable', 'WebSocket is not available.')
    await new Promise<void>((resolve, reject) => {
      const ws = new WS(url)
      socket = ws
      let seq: number | null = null
      let opened = false
      const stopBeat = (): void => {
        if (beat) clearInterval(beat)
        beat = undefined
      }
      const onAbort = (): void => {
        try {
          ws.close()
        } catch {
          /* closing */
        }
      }
      signal.addEventListener('abort', onAbort, { once: true })
      ws.onopen = () => {
        opened = true
      }
      ws.onmessage = (ev) => {
        let frame: Record<string, unknown>
        try {
          frame = obj(JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)))
        } catch {
          return
        }
        if (typeof frame.s === 'number') seq = frame.s
        if (frame.op === 10) {
          const every = Number(obj(frame.d).heartbeat_interval)
          stopBeat()
          if (Number.isFinite(every) && every > 0) beat = setInterval(() => ws.send(JSON.stringify({ op: 1, d: seq })), every)
          beat?.unref?.()
          ws.send(JSON.stringify({ op: 2, d: { token, intents: INTENT_DIRECT_MESSAGES, properties: { os: 'desktop', browser: 'acira', device: 'acira' } } }))
        } else if (frame.op === 7 || frame.op === 9) {
          // reconnect / invalid session: start over (nothing sent while we were away is replayed on purpose)
          try {
            ws.close()
          } catch {
            /* reconnect handles it */
          }
        } else if (frame.op === 0 && frame.t === 'READY') {
          // identified
        }
        dispatch(h, frame)
      }
      ws.onerror = () => {
        if (!opened) reject(new IntegrationError('network', 'Could not reach Discord.'))
      }
      ws.onclose = (ev) => {
        stopBeat()
        signal.removeEventListener('abort', onAbort)
        // 4004 = authentication failed; 4013/4014 = a disallowed intent: not something retrying fixes
        const code = (ev as { code?: number }).code
        if (code === 4004) reject(new IntegrationError('bad_token', 'Discord did not accept that bot token.'))
        else resolve()
      }
    })
  }

  async function run(h: Handlers, signal: AbortSignal): Promise<void> {
    let backoff = 1000
    while (!signal.aborted) {
      const startedAt = Date.now()
      try {
        await connectOnce(h, signal)
        if (Date.now() - startedAt > 20_000) backoff = 1000
      } catch (e) {
        if (signal.aborted) return
        if (e instanceof IntegrationError && e.code === 'bad_token') {
          h.onProblem('auth_failed')
          return
        }
        h.onProblem(e instanceof IntegrationError && e.code === 'rate_limited' ? 'rate_limited' : 'connection_lost')
      }
      if (signal.aborted) return
      await sleep(backoff, signal)
      backoff = Math.min(backoff * 2, o.maxBackoffMs ?? 30_000)
    }
  }

  return {
    platform: 'discord',
    limits: { maxText: TEXT_MAX, images: true, documents: true },
    async identify(signal) {
      if (token.length < 30 || /\s/.test(token)) throw new IntegrationError('bad_token', 'That does not look like a Discord bot token.')
      const me = await api('GET', '/users/@me', undefined, signal)
      return { botName: str(me.username, 80) || 'bot', ...(str(me.id, 40) ? { botId: str(me.id, 40) } : {}) }
    },
    async start(h) {
      if (loop) return
      abort = new AbortController()
      await this.identify(abort.signal)
      loop = run(h, abort.signal)
    },
    async stop() {
      abort?.abort()
      if (beat) clearInterval(beat)
      beat = undefined
      try {
        socket?.close()
      } catch {
        /* already closed */
      }
      const l = loop
      loop = undefined
      await l?.catch(() => undefined)
    },
    async send(chatId, m) {
      // Breaking "](" adds a character each time, so the escaped text can be longer than the 2000 characters it was cut to, and Discord refuses the whole message over 2000: escape first, then send it in as many messages as it takes
      const parts = chunkText(m.text.replace(/\]\(/g, ']\u200b('), TEXT_MAX)
      if (parts.length === 0) parts.push('')
      for (const part of parts.slice(0, -1)) await api('POST', `/channels/${encodeURIComponent(chatId)}/messages`, { content: part, allowed_mentions: { parse: [] } })
      const content = parts[parts.length - 1]!
      const comps = components(m)
      const file = m.image ?? m.document
      if (file) {
        const form = new FormData()
        form.set('payload_json', JSON.stringify({ content, components: comps, allowed_mentions: { parse: [] }, attachments: [{ id: 0, filename: file.name }] }))
        form.set('files[0]', new Blob([file.bytes as BlobPart], { type: file.mime }), file.name)
        const j = await api('POST', `/channels/${encodeURIComponent(chatId)}/messages`, undefined, undefined, form)
        return { ref: str(j.id, 40) }
      }
      const j = await api('POST', `/channels/${encodeURIComponent(chatId)}/messages`, { content, components: comps, allowed_mentions: { parse: [] } })
      return { ref: str(j.id, 40) }
    },
    async edit(chatId, ref, m) {
      await api('PATCH', `/channels/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(ref)}`, { content: plain(m.text), components: components(m), allowed_mentions: { parse: [] } })
    },
    async ack(a) {
      // type 6 = DEFERRED_UPDATE_MESSAGE: stops the "interaction failed" banner; the service edits the message itself.
      const [id, tok] = a.ack.split('/')
      if (!id || !tok) return
      try {
        await api('POST', `/interactions/${encodeURIComponent(id)}/${encodeURIComponent(tok)}/callback`, { type: 6 })
      } catch {
        /* the banner just shows */
      }
    },
  }
}
