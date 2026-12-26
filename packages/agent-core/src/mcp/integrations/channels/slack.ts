// SPDX-License-Identifier: AGPL-3.0-only
// Slack transport: the person's OWN Slack app with Socket Mode (an outbound WebSocket from this computer; no public address, no relay).
// Needed in that app: Socket Mode on (app-level token `xapp-...`, scope connections:write), bot token `xoxb-...` with chat:write and im:history,
// the event subscription `message.im`, and Interactivity on. Only direct messages to the bot are delivered (channels and group DMs are dropped
// here), bot-authored and edited messages are dropped, and every envelope is acknowledged at once (Slack redelivers otherwise).

import { IntegrationError, httpJson, obj, str, sleep, type FetchFn } from '../util'
import type { ChannelSecrets, ChannelTransport, Handlers, Inbound, InboundAction, Outbound } from './types'

const TEXT_MAX = 3000

/**
 * S3 / SEC-I3a: Slack turns `<https://x|label>` into a link with a label that is not its address and `<!channel>` / `<@U..>` into mentions. What a
 * channel says can contain page-chosen text, so every text field goes out with & < > escaped (cut first, so an entity is never split).
 */
const plain = (text: string, max = TEXT_MAX): string => text.slice(0, max).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

export interface SlackOptions {
  fetch?: FetchFn
  apiBase?: string
  /** Test seam: the WebSocket constructor. */
  webSocket?: typeof WebSocket
  maxBackoffMs?: number
}

export function slackTransport(secrets: ChannelSecrets, o: SlackOptions = {}): ChannelTransport {
  const base = (o.apiBase ?? 'https://slack.com/api').replace(/\/+$/, '')
  const bot = secrets.botToken.trim()
  const app = (secrets.appToken ?? '').trim()
  const WS = o.webSocket ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
  let abort: AbortController | undefined
  let socket: WebSocket | undefined
  let loop: Promise<void> | undefined

  const api = async (method: string, token: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    const res = await httpJson(`${base}/${method}`, { ...(o.fetch ? { fetch: o.fetch } : {}), method: 'POST', headers: { authorization: `Bearer ${token}` }, body, ...(signal ? { signal } : {}), timeoutMs: 20_000 })
    const j = obj(res.json)
    if (res.status === 429) throw new IntegrationError('rate_limited', 'Slack is busy.')
    if (j.ok !== true) {
      const err = str(j.error, 60)
      if (['invalid_auth', 'not_authed', 'token_revoked', 'account_inactive', 'token_expired'].includes(err)) throw new IntegrationError('bad_token', 'Slack did not accept that token.')
      throw new IntegrationError('vendor_error', 'Slack could not do that.')
    }
    return j
  }

  const blocks = (m: Outbound): unknown[] | undefined => {
    if (!m.buttons?.length) return undefined
    return [
      { type: 'section', text: { type: 'mrkdwn', text: plain(m.text) } },
      { type: 'actions', elements: m.buttons.map((b, i) => ({ type: 'button', action_id: `acira_${i}`, text: { type: 'plain_text', text: b.label.slice(0, 40) }, value: b.data.slice(0, 200), ...(b.style ? { style: b.style } : {}) })) },
    ]
  }

  function handle(h: Handlers, raw: string, ws: WebSocket): void {
    let env: Record<string, unknown>
    try {
      env = obj(JSON.parse(raw))
    } catch {
      return
    }
    const id = str(env.envelope_id, 100)
    if (id) ws.send(JSON.stringify({ envelope_id: id }))
    const payload = obj(env.payload)
    if (env.type === 'events_api') {
      const e = obj(payload.event)
      // Only a person's plain message in a direct message with the bot: no edits / deletions / bots / threads' system rows.
      if (e.type !== 'message' || e.subtype !== undefined || e.bot_id !== undefined) return
      const text = str(e.text, 8000)
      const user = str(e.user, 40)
      const channel = str(e.channel, 40)
      if (!text || !user || !channel) return
      const ts = Number.parseFloat(str(e.ts, 30))
      const m: Inbound = { userId: user, chatId: channel, direct: e.channel_type === 'im', text, at: Number.isFinite(ts) ? Math.round(ts * 1000) : Date.now() }
      h.onMessage(m)
    } else if (env.type === 'interactive' && payload.type === 'block_actions') {
      const a = obj((Array.isArray(payload.actions) ? payload.actions : [])[0])
      const user = str(obj(payload.user).id, 40)
      const channel = str(obj(payload.channel).id, 40)
      const data = str(a.value, 200)
      if (!user || !channel || !data) return
      const act: InboundAction = { userId: user, chatId: channel, direct: channel.startsWith('D'), data, at: Date.now(), ack: str(payload.response_url, 500), messageRef: str(obj(payload.message).ts, 40) }
      h.onAction(act)
    } else if (env.type === 'disconnect') {
      try {
        ws.close()
      } catch {
        /* reconnect handles it */
      }
    }
  }

  async function connectOnce(h: Handlers, signal: AbortSignal): Promise<void> {
    const open = await api('apps.connections.open', app, {}, signal)
    const url = str(open.url, 1000)
    if (!url.startsWith('wss://') && !url.startsWith('ws://127.0.0.1')) throw new IntegrationError('vendor_error', 'Slack did not give a usable address.')
    if (!WS) throw new IntegrationError('unavailable', 'WebSocket is not available.')
    await new Promise<void>((resolve, reject) => {
      const ws = new WS(url)
      socket = ws
      let opened = false
      const onAbort = (): void => {
        try {
          ws.close()
        } catch {
          /* closing */
        }
      }
      signal.addEventListener('abort', onAbort, { once: true })
      ws.onmessage = (ev) => handle(h, typeof ev.data === 'string' ? ev.data : String(ev.data), ws)
      ws.onopen = () => {
        opened = true
      }
      ws.onerror = () => {
        if (!opened) reject(new IntegrationError('network', 'Could not reach Slack.'))
      }
      ws.onclose = () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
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
    platform: 'slack',
    limits: { maxText: TEXT_MAX, images: false },
    async identify(signal) {
      if (!bot.startsWith('xoxb-')) throw new IntegrationError('bad_token', 'The bot token starts with xoxb-.')
      if (!app.startsWith('xapp-')) throw new IntegrationError('bad_token', 'The app-level token starts with xapp-.')
      const j = await api('auth.test', bot, {}, signal)
      return { botName: str(j.user, 80) || 'bot', ...(str(j.user_id, 40) ? { botId: str(j.user_id, 40) } : {}) }
    },
    async start(h) {
      if (loop) return
      abort = new AbortController()
      await this.identify(abort.signal)
      // Fail fast on a bad app-level token; afterwards the loop reconnects by itself.
      await api('apps.connections.open', app, {}, abort.signal)
      loop = run(h, abort.signal)
    },
    async stop() {
      abort?.abort()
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
      const b = blocks(m)
      const j = await api('chat.postMessage', bot, { channel: chatId, text: plain(m.text), unfurl_links: false, unfurl_media: false, ...(b ? { blocks: b } : {}) })
      return { ref: str(j.ts, 40) }
    },
    async edit(chatId, ref, m) {
      const b = blocks(m)
      await api('chat.update', bot, { channel: chatId, ts: ref, text: plain(m.text), blocks: b ?? [{ type: 'section', text: { type: 'mrkdwn', text: plain(m.text) } }] })
    },
    async ack() {
      /* Socket Mode envelopes are acknowledged on receipt; the message itself is edited by the service. */
    },
  }
}
