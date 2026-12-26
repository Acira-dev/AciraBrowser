// SPDX-License-Identifier: AGPL-3.0-only
// Telegram transport: a bot the person made with @BotFather, long polling (`getUpdates`) straight from this computer: no relay, no webhook, no
// public address. Backlog is skipped at start (what was typed while remote control was off is never replayed), only text messages and button
// presses are delivered, and plain text only is sent (no parse mode, so nothing a page or a mail contains can be formatted into a link or command).
// The token travels in the request path to api.telegram.org only and is never put into an error or a log line.

import { IntegrationError, httpJson, arr, obj, str, sleep, type FetchFn } from '../util'
import { clipText } from './messages'
import type { ChannelSecrets, ChannelTransport, Handlers, Inbound, InboundAction, Outbound } from './types'

export const TELEGRAM_TOKEN = /^\d{6,12}:[A-Za-z0-9_-]{30,}$/
const TEXT_MAX = 4096
const CAPTION_MAX = 1024

export interface TelegramOptions {
  fetch?: FetchFn
  apiBase?: string
  /** Long-poll seconds (default 25; tests use 0-1). */
  pollSeconds?: number
  /** Backoff ceiling after failures, ms. */
  maxBackoffMs?: number
}

export function telegramTransport(secrets: ChannelSecrets, o: TelegramOptions = {}): ChannelTransport {
  const base = (o.apiBase ?? 'https://api.telegram.org').replace(/\/+$/, '')
  const token = secrets.botToken.trim()
  const poll = o.pollSeconds ?? 25
  let abort: AbortController | undefined
  let loop: Promise<void> | undefined
  let handlers: Handlers | undefined

  const call = async (method: string, body: unknown, signal?: AbortSignal, timeoutMs = 20_000): Promise<unknown> => {
    const res = await httpJson(`${base}/bot${token}/${method}`, { ...(o.fetch ? { fetch: o.fetch } : {}), method: 'POST', body, ...(signal ? { signal } : {}), timeoutMs })
    if (res.status === 401 || res.status === 404) throw new IntegrationError('bad_token', 'Telegram did not accept that bot token.')
    if (res.status === 409) throw new IntegrationError('conflict', 'Another program is using this bot right now.')
    if (res.status === 429) throw new IntegrationError('rate_limited', 'Telegram is busy.')
    const j = obj(res.json)
    if (!res.ok || j.ok !== true) throw new IntegrationError('vendor_error', 'Telegram could not do that.')
    return j.result
  }

  const asInbound = (m: Record<string, unknown>): Inbound | undefined => {
    const from = obj(m.from)
    const chat = obj(m.chat)
    const text = str(m.text, 8000)
    if (from.is_bot === true || from.id === undefined || chat.id === undefined || !text) return undefined
    const date = Number(m.date)
    return {
      userId: String(from.id),
      chatId: String(chat.id),
      direct: chat.type === 'private',
      text,
      at: Number.isFinite(date) ? date * 1000 : Date.now(),
      ...(str(from.first_name, 60) ? { senderName: str(from.first_name, 60) } : {}),
    }
  }

  const asAction = (q: Record<string, unknown>): InboundAction | undefined => {
    const from = obj(q.from)
    const msg = obj(q.message)
    const chat = obj(msg.chat)
    const data = str(q.data, 100)
    if (from.id === undefined || chat.id === undefined || !data || typeof q.id !== 'string') return undefined
    return { userId: String(from.id), chatId: String(chat.id), direct: chat.type === 'private', data, at: Date.now(), ack: q.id, ...(msg.message_id !== undefined ? { messageRef: String(msg.message_id) } : {}) }
  }

  async function run(h: Handlers, signal: AbortSignal, firstOffset: number): Promise<void> {
    let offset = firstOffset
    let backoff = 1000
    while (!signal.aborted) {
      try {
        const updates = arr(await call('getUpdates', { offset, timeout: poll, allowed_updates: ['message', 'callback_query'] }, signal, (poll + 15) * 1000))
        backoff = 1000
        for (const u of updates.map(obj)) {
          const id = Number(u.update_id)
          if (Number.isFinite(id) && id >= offset) offset = id + 1
          const m = u.message ? asInbound(obj(u.message)) : undefined
          if (m) h.onMessage(m)
          const a = u.callback_query ? asAction(obj(u.callback_query)) : undefined
          if (a) h.onAction(a)
        }
      } catch (e) {
        if (signal.aborted) return
        if (e instanceof IntegrationError && e.code === 'bad_token') {
          h.onProblem('auth_failed')
          return
        }
        h.onProblem(e instanceof IntegrationError && e.code === 'rate_limited' ? 'rate_limited' : 'connection_lost')
        await sleep(backoff, signal)
        backoff = Math.min(backoff * 2, o.maxBackoffMs ?? 30_000)
      }
    }
  }

  const keyboard = (m: Outbound): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } | undefined =>
    m.buttons?.length ? { inline_keyboard: [m.buttons.map((b) => ({ text: b.label.slice(0, 40), callback_data: b.data.slice(0, 64) }))] } : undefined

  return {
    platform: 'telegram',
    limits: { maxText: TEXT_MAX, images: true, documents: true },
    async identify(signal) {
      if (!TELEGRAM_TOKEN.test(token)) throw new IntegrationError('bad_token', 'That does not look like a Telegram bot token (123456789:ABC...).')
      const me = obj(await call('getMe', {}, signal))
      return { botName: str(me.username, 64) || str(me.first_name, 64) || 'bot', ...(me.id !== undefined ? { botId: String(me.id) } : {}) }
    },
    async start(h) {
      if (loop) return
      handlers = h
      abort = new AbortController()
      await this.identify(abort.signal)
      // What was typed while this was off is never replayed: jump to the newest update.
      let offset = 0
      try {
        const last = arr(await call('getUpdates', { offset: -1, limit: 1, timeout: 0 }, abort.signal))
        const id = Number(obj(last[0]).update_id)
        if (Number.isFinite(id)) offset = id + 1
      } catch (e) {
        if (e instanceof IntegrationError && e.code !== 'bad_token') offset = 0
        else throw e
      }
      loop = run(h, abort.signal, offset)
    },
    async stop() {
      abort?.abort()
      const l = loop
      loop = undefined
      handlers = undefined
      await l?.catch(() => undefined)
    },
    async send(chatId, m) {
      if (m.document) {
        // the report text goes first (it can be long), the file follows with a one-line caption
        const first = m.text.trim() ? await this.send(chatId, { text: m.text, ...(m.buttons ? { buttons: m.buttons } : {}) }) : undefined
        const form = new FormData()
        form.set('chat_id', chatId)
        form.set('caption', 'Evidence file')
        form.set('document', new Blob([m.document.bytes as BlobPart], { type: m.document.mime }), m.document.name)
        const res = await httpJson(`${base}/bot${token}/sendDocument`, { ...(o.fetch ? { fetch: o.fetch } : {}), method: 'POST', rawBody: form, timeoutMs: 60_000, maxBytes: 1_000_000 })
        const j = obj(res.json)
        if (!res.ok || j.ok !== true) throw new IntegrationError('vendor_error', 'Telegram could not send the file.')
        return { ref: first?.ref ?? `d:${String(obj(j.result).message_id)}` }
      }
      const text = clipText(m.text, m.image ? CAPTION_MAX : TEXT_MAX)
      if (m.image) {
        const form = new FormData()
        form.set('chat_id', chatId)
        form.set('caption', text)
        const kb = keyboard(m)
        if (kb) form.set('reply_markup', JSON.stringify(kb))
        form.set('photo', new Blob([m.image.bytes as BlobPart], { type: m.image.mime }), m.image.name)
        const res = await httpJson(`${base}/bot${token}/sendPhoto`, { ...(o.fetch ? { fetch: o.fetch } : {}), method: 'POST', rawBody: form, timeoutMs: 30_000 })
        const j = obj(res.json)
        if (!res.ok || j.ok !== true) throw new IntegrationError('vendor_error', 'Telegram could not send that.')
        return { ref: `p:${String(obj(j.result).message_id)}` }
      }
      const kb = keyboard(m)
      const r = obj(await call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...(kb ? { reply_markup: kb } : {}) }))
      return { ref: `t:${String(r.message_id)}` }
    },
    async edit(chatId, ref, m) {
      const [kind, id] = ref.split(':')
      if (!id) return
      const kb = keyboard(m)
      const reply_markup = kb ?? { inline_keyboard: [] }
      if (kind === 'p') await call('editMessageCaption', { chat_id: chatId, message_id: Number(id), caption: clipText(m.text, CAPTION_MAX), reply_markup })
      else await call('editMessageText', { chat_id: chatId, message_id: Number(id), text: clipText(m.text, TEXT_MAX), disable_web_page_preview: true, reply_markup })
    },
    async ack(a, note) {
      try {
        await call('answerCallbackQuery', { callback_query_id: a.ack, ...(note ? { text: note.slice(0, 190) } : {}) })
      } catch {
        /* the spinner just times out */
      }
    },
  }
}
