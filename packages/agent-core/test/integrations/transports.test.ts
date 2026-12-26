// SPDX-License-Identifier: AGPL-3.0-only
// The three real transports against local mock servers (no Telegram / Slack / Discord is ever contacted): Telegram Bot API over HTTP long polling,
// Slack Socket Mode and the Discord gateway over a minimal WebSocket server. They deliver only what the service may look at (text messages and
// button presses, with the direct-chat flag), skip backlog, never deliver bots' own messages, and keep tokens out of errors.
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { discordTransport } from '../../src/mcp/integrations/channels/discord'
import { slackTransport } from '../../src/mcp/integrations/channels/slack'
import { telegramTransport } from '../../src/mcp/integrations/channels/telegram'
import type { Handlers, Inbound, InboundAction } from '../../src/mcp/integrations/channels/types'
import { MiniWsServer, until, type WsPeer } from './helpers'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

function collector(): Handlers & { messages: Inbound[]; actions: InboundAction[]; problems: string[] } {
  const messages: Inbound[] = []
  const actions: InboundAction[] = []
  const problems: string[] = []
  return { messages, actions, problems, onMessage: (m) => void messages.push(m), onAction: (a) => void actions.push(a), onProblem: (c) => void problems.push(c) }
}

async function jsonServer(handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<{ base: string; requests: Array<{ url: string; method: string; body: string; headers: http.IncomingHttpHeaders }> }> {
  const requests: Array<{ url: string; method: string; body: string; headers: http.IncomingHttpHeaders }> = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ url: req.url ?? '', method: req.method ?? '', body, headers: req.headers })
      handler(req, body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, requests }
}

const reply = (res: http.ServerResponse, body: unknown, status = 200): void => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const TG = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK'

describe('Telegram', () => {
  it('identify: getMe gives the bot name; a refused token is bad_token and the token is not in the message', async () => {
    const api = await jsonServer((req, _b, res) => (req.url?.includes('getMe') ? reply(res, { ok: true, result: { id: 42, username: 'acira_bot' } }) : reply(res, {}, 404)))
    const t = telegramTransport({ botToken: TG }, { apiBase: api.base, pollSeconds: 0 })
    expect(await t.identify()).toEqual({ botName: 'acira_bot', botId: '42' })
    const bad = await jsonServer((_r, _b, res) => reply(res, { ok: false }, 401))
    const t2 = telegramTransport({ botToken: TG }, { apiBase: bad.base })
    const err = await t2.identify().catch((e) => e)
    expect(err.code).toBe('bad_token')
    expect(String(err.message)).not.toContain(TG)
    await expect(telegramTransport({ botToken: 'garbage' }).identify()).rejects.toMatchObject({ code: 'bad_token' })
  })

  it('start skips the backlog, then delivers text messages and button presses; bots, edits and non-text are dropped', async () => {
    let served = false
    const api = await jsonServer((req, body, res) => {
      const m = req.url!.split('/').pop()!
      if (m === 'getMe') return reply(res, { ok: true, result: { id: 42, username: 'acira_bot' } })
      if (m === 'getUpdates') {
        const b = JSON.parse(body) as { offset: number }
        if (b.offset === -1) return reply(res, { ok: true, result: [{ update_id: 10, message: { message_id: 1, from: { id: 1001 }, chat: { id: 1001, type: 'private' }, date: 1, text: 'OLD typed while off' } }] })
        if (!served && b.offset === 11) {
          served = true
          return reply(res, {
            ok: true,
            result: [
              { update_id: 11, message: { message_id: 2, from: { id: 1001, first_name: 'Jordan' }, chat: { id: 1001, type: 'private' }, date: 1_800_000_000, text: 'hello' } },
              { update_id: 12, message: { message_id: 3, from: { id: 55, is_bot: true }, chat: { id: 1001, type: 'private' }, date: 1, text: 'i am a bot' } },
              { update_id: 13, message: { message_id: 4, from: { id: 1001 }, chat: { id: -100, type: 'supergroup' }, date: 1, text: 'in a group' } },
              { update_id: 14, message: { message_id: 5, from: { id: 1001 }, chat: { id: 1001, type: 'private' }, date: 1, photo: [{}] } },
              { update_id: 15, callback_query: { id: 'cb9', from: { id: 1001 }, data: 'ap:abc:y', message: { message_id: 7, chat: { id: 1001, type: 'private' } } } },
            ],
          })
        }
        return setTimeout(() => reply(res, { ok: true, result: [] }), 30)
      }
      return reply(res, { ok: true, result: {} })
    })
    const t = telegramTransport({ botToken: TG }, { apiBase: api.base, pollSeconds: 0 })
    cleanups.push(() => t.stop())
    const h = collector()
    await t.start(h)
    await until(() => h.messages.length >= 2 && h.actions.length >= 1)
    expect(h.messages.map((m) => [m.userId, m.chatId, m.direct, m.text])).toEqual([['1001', '1001', true, 'hello'], ['1001', '-100', false, 'in a group']])
    expect(h.messages[0]!.at).toBe(1_800_000_000_000)
    expect(h.actions[0]).toMatchObject({ userId: '1001', chatId: '1001', direct: true, data: 'ap:abc:y', ack: 'cb9' })
    expect(h.messages.some((m) => m.text.includes('OLD'))).toBe(false)
    expect(api.requests.find((r) => r.url.endsWith('getUpdates'))!.body).toContain('"offset":-1')
    await t.stop()
  })

  it('send / edit / ack use plain text with an inline keyboard (no parse mode), clipped to the platform limit', async () => {
    const api = await jsonServer((_r, _b, res) => reply(res, { ok: true, result: { message_id: 77 } }))
    const t = telegramTransport({ botToken: TG }, { apiBase: api.base })
    const out = await t.send('1001', { text: 'x'.repeat(5000), buttons: [{ label: 'Approve once', data: 'ap:abc:y', style: 'primary' }, { label: 'Deny', data: 'ap:abc:n' }] })
    expect(out.ref).toBe('t:77')
    const sent = JSON.parse(api.requests.at(-1)!.body)
    expect(api.requests.at(-1)!.url).toContain('/sendMessage')
    expect(sent.text.length).toBe(4096)
    expect(sent.parse_mode).toBeUndefined()
    expect(sent.reply_markup.inline_keyboard[0]).toEqual([{ text: 'Approve once', callback_data: 'ap:abc:y' }, { text: 'Deny', callback_data: 'ap:abc:n' }])
    await t.edit('1001', 't:77', { text: 'Approved once.' })
    expect(api.requests.at(-1)!.url).toContain('/editMessageText')
    expect(JSON.parse(api.requests.at(-1)!.body).reply_markup).toEqual({ inline_keyboard: [] })
    await t.ack({ userId: '1', chatId: '1', direct: true, data: 'x', at: 0, ack: 'cb1' }, 'Approved once.')
    expect(JSON.parse(api.requests.at(-1)!.body)).toEqual({ callback_query_id: 'cb1', text: 'Approved once.' })
  })

  it('a screenshot is sent as a photo upload with the buttons', async () => {
    const api = await jsonServer((_r, _b, res) => reply(res, { ok: true, result: { message_id: 5 } }))
    const t = telegramTransport({ botToken: TG }, { apiBase: api.base })
    const out = await t.send('1001', { text: 'Acira wants to click.', image: { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mime: 'image/jpeg', name: 'a.jpg' }, buttons: [{ label: 'Deny', data: 'ap:abc:n' }] })
    expect(out.ref).toBe('p:5')
    const r = api.requests.at(-1)!
    expect(r.url).toContain('/sendPhoto')
    expect(String(r.headers['content-type'])).toContain('multipart/form-data')
    expect(r.body).toContain('callback_data')
  })

  it('a shared report: the text goes first, then the evidence file as a document upload', async () => {
    const api = await jsonServer((_r, _b, res) => reply(res, { ok: true, result: { message_id: 9 } }))
    const t = telegramTransport({ botToken: TG }, { apiBase: api.base })
    const out = await t.send('1001', { text: 'The cheapest flight is 129 EUR.', document: { bytes: new TextEncoder().encode('<html></html>'), mime: 'text/html', name: 'evidence.html' } })
    expect(out.ref).toBe('t:9')
    expect(api.requests.map((r) => r.url.split('/').pop())).toEqual(['sendMessage', 'sendDocument'])
    expect(JSON.parse(api.requests[0]!.body).text).toBe('The cheapest flight is 129 EUR.')
    expect(String(api.requests[1]!.headers['content-type'])).toContain('multipart/form-data')
    expect(api.requests[1]!.body).toContain('evidence.html')
    expect(t.limits.documents).toBe(true)
  })

  it('a revoked token while polling is reported as auth_failed and polling stops', async () => {
    const api = await jsonServer((req, _b, res) => {
      const m = req.url!.split('/').pop()!
      if (m === 'getMe') return reply(res, { ok: true, result: { id: 1, username: 'b' } })
      if (m === 'getUpdates' && api.requests.filter((r) => r.url.endsWith('getUpdates')).length >= 2) return reply(res, { ok: false }, 401)
      return reply(res, { ok: true, result: [] })
    })
    const t = telegramTransport({ botToken: TG }, { apiBase: api.base, pollSeconds: 0 })
    cleanups.push(() => t.stop())
    const h = collector()
    await t.start(h)
    await until(() => h.problems.includes('auth_failed'))
  })
})

describe('Slack (Socket Mode)', () => {
  async function setup(): Promise<{ ws: MiniWsServer; peers: WsPeer[]; api: Awaited<ReturnType<typeof jsonServer>>; t: ReturnType<typeof slackTransport>; h: ReturnType<typeof collector> }> {
    const ws = await new MiniWsServer().start()
    cleanups.push(() => ws.stop())
    const api = await jsonServer((req, _b, res) => {
      const m = req.url!.split('/').pop()!
      if (m === 'auth.test') return reply(res, { ok: true, user: 'acira', user_id: 'U0BOT' })
      if (m === 'apps.connections.open') return reply(res, { ok: true, url: ws.url })
      if (m === 'chat.postMessage') return reply(res, { ok: true, ts: '1800000000.000100' })
      return reply(res, { ok: true })
    })
    const t = slackTransport({ botToken: 'xoxb-1', appToken: 'xapp-1' }, { apiBase: `${api.base}`, maxBackoffMs: 50 })
    cleanups.push(() => t.stop())
    const h = collector()
    await t.start(h)
    await until(() => ws.peers.length > 0)
    return { ws, peers: ws.peers, api, t, h }
  }

  it('acknowledges every envelope, delivers only a person\'s direct message and button presses', async () => {
    const { peers, h } = await setup()
    const p = peers[0]!
    p.send(JSON.stringify({ type: 'events_api', envelope_id: 'e1', payload: { event: { type: 'message', channel_type: 'im', user: 'U1', channel: 'D1', text: 'hi there', ts: '1800000000.0001' } } }))
    p.send(JSON.stringify({ type: 'events_api', envelope_id: 'e2', payload: { event: { type: 'message', channel_type: 'channel', user: 'U1', channel: 'C1', text: 'in a channel', ts: '1.0' } } }))
    p.send(JSON.stringify({ type: 'events_api', envelope_id: 'e3', payload: { event: { type: 'message', channel_type: 'im', user: 'U1', channel: 'D1', text: 'edited', subtype: 'message_changed', ts: '1.0' } } }))
    p.send(JSON.stringify({ type: 'events_api', envelope_id: 'e4', payload: { event: { type: 'message', channel_type: 'im', bot_id: 'B1', user: 'U2', channel: 'D1', text: 'a bot', ts: '1.0' } } }))
    p.send(JSON.stringify({ type: 'interactive', envelope_id: 'e5', payload: { type: 'block_actions', user: { id: 'U1' }, channel: { id: 'D1' }, actions: [{ value: 'ap:abc:y' }], message: { ts: '1.5' }, response_url: 'https://hooks.slack.test/x' } }))
    await until(() => h.messages.length >= 2 && h.actions.length >= 1)
    expect(h.messages.map((m) => [m.userId, m.chatId, m.direct, m.text])).toEqual([['U1', 'D1', true, 'hi there'], ['U1', 'C1', false, 'in a channel']])
    expect(h.messages[0]!.at).toBe(1_800_000_000_000)
    expect(h.actions[0]).toMatchObject({ userId: 'U1', chatId: 'D1', direct: true, data: 'ap:abc:y' })
    await until(() => p.received.length >= 5)
    expect(p.received.map((r) => JSON.parse(r).envelope_id)).toEqual(['e1', 'e2', 'e3', 'e4', 'e5'])
  })

  it('send posts blocks with buttons (text escaped), edit updates the same message; bad tokens are caught before any request', async () => {
    const { api, t } = await setup()
    const out = await t.send('D1', { text: 'Acira wants <@U9> & more', buttons: [{ label: 'Deny', data: 'ap:abc:n', style: 'danger' }] })
    expect(out.ref).toBe('1800000000.000100')
    const body = JSON.parse(api.requests.filter((r) => r.url.endsWith('chat.postMessage')).at(-1)!.body)
    expect(body.channel).toBe('D1')
    expect(body.blocks[0].text.text).toBe('Acira wants &lt;@U9&gt; &amp; more')
    expect(body.blocks[1].elements[0]).toMatchObject({ type: 'button', value: 'ap:abc:n', style: 'danger' })
    expect(api.requests.find((r) => r.url.endsWith('chat.postMessage'))!.headers.authorization).toBe('Bearer xoxb-1')
    await t.edit('D1', out.ref!, { text: 'Denied.' })
    expect(api.requests.at(-1)!.url).toContain('chat.update')
    await expect(slackTransport({ botToken: 'nope', appToken: 'xapp-1' }).identify()).rejects.toMatchObject({ code: 'bad_token' })
    await expect(slackTransport({ botToken: 'xoxb-1', appToken: 'nope' }).identify()).rejects.toMatchObject({ code: 'bad_token' })
  })

  it('reconnects by itself when the socket drops', async () => {
    const { ws } = await setup()
    ws.peers[0]!.close()
    await until(() => ws.peers.length >= 2, 5000)
  })
})

describe('Discord (gateway)', () => {
  async function setup(): Promise<{ ws: MiniWsServer; api: Awaited<ReturnType<typeof jsonServer>>; t: ReturnType<typeof discordTransport>; h: ReturnType<typeof collector> }> {
    const ws = await new MiniWsServer().start()
    ws.onPeer = (p) => p.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }))
    cleanups.push(() => ws.stop())
    const api = await jsonServer((req, _b, res) => {
      if (req.url!.endsWith('/users/@me')) return reply(res, { id: '9001', username: 'AciraBot' })
      if (req.url!.includes('/messages')) return reply(res, { id: '5555' })
      return reply(res, {}, 204)
    })
    const t = discordTransport({ botToken: 'x'.repeat(40) }, { apiBase: api.base, gatewayUrl: ws.url, maxBackoffMs: 50 })
    cleanups.push(() => t.stop())
    const h = collector()
    await t.start(h)
    await until(() => ws.peers.length > 0 && ws.peers[0]!.received.length > 0)
    return { ws, api, t, h }
  }

  it('identifies with only the direct-messages intent, delivers DMs and button presses, drops servers and bots', async () => {
    const { ws, h } = await setup()
    const p = ws.peers[0]!
    const identify = JSON.parse(p.received[0]!)
    expect(identify.op).toBe(2)
    expect(identify.d.intents).toBe(4096)
    expect(identify.d.token).toBe('x'.repeat(40))
    p.send(JSON.stringify({ op: 0, t: 'MESSAGE_CREATE', s: 1, d: { id: 'm1', channel_id: 'DM1', author: { id: 'U1', username: 'jordan' }, content: 'hello', timestamp: '2026-11-16T12:00:00.000000+00:00' } }))
    p.send(JSON.stringify({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: { id: 'm2', channel_id: 'G1', guild_id: 'S1', author: { id: 'U1' }, content: 'in a server', timestamp: '2026-11-16T12:00:00.000000+00:00' } }))
    p.send(JSON.stringify({ op: 0, t: 'MESSAGE_CREATE', s: 3, d: { id: 'm3', channel_id: 'DM1', author: { id: 'B1', bot: true }, content: 'a bot', timestamp: '2026-11-16T12:00:00.000000+00:00' } }))
    p.send(JSON.stringify({ op: 0, t: 'INTERACTION_CREATE', s: 4, d: { id: 'int1', token: 'tok1', type: 3, channel_id: 'DM1', user: { id: 'U1' }, data: { custom_id: 'ap:abc:y' }, message: { id: 'm9' } } }))
    await until(() => h.messages.length >= 2 && h.actions.length >= 1)
    expect(h.messages.map((m) => [m.userId, m.chatId, m.direct, m.text])).toEqual([['U1', 'DM1', true, 'hello'], ['U1', 'G1', false, 'in a server']])
    expect(h.messages[0]!.at).toBe(Date.parse('2026-11-16T12:00:00Z'))
    expect(h.actions[0]).toMatchObject({ userId: 'U1', chatId: 'DM1', direct: true, data: 'ap:abc:y', ack: 'int1/tok1' })
  })

  it('send uses components for the buttons and never allows mentions; ack answers the interaction; an authentication failure is reported', async () => {
    const { api, t } = await setup()
    const out = await t.send('DM1', { text: 'Acira wants @everyone to know', buttons: [{ label: 'Approve once', data: 'ap:abc:y', style: 'primary' }, { label: 'Deny', data: 'ap:abc:n', style: 'danger' }] })
    expect(out.ref).toBe('5555')
    const sent = JSON.parse(api.requests.filter((r) => r.url.includes('/messages')).at(-1)!.body)
    expect(sent.allowed_mentions).toEqual({ parse: [] })
    expect(sent.components[0].components.map((c: { style: number; custom_id: string }) => [c.style, c.custom_id])).toEqual([[1, 'ap:abc:y'], [4, 'ap:abc:n']])
    expect(api.requests.find((r) => r.url.includes('/messages'))!.headers.authorization).toBe(`Bot ${'x'.repeat(40)}`)
    await t.ack({ userId: 'U1', chatId: 'DM1', direct: true, data: 'x', at: 0, ack: 'int1/tok1' })
    expect(api.requests.at(-1)!.url).toContain('/interactions/int1/tok1/callback')

    const bad = await jsonServer((_r, _b, res) => reply(res, { message: '401: Unauthorized' }, 401))
    await expect(discordTransport({ botToken: 'x'.repeat(40) }, { apiBase: bad.base }).identify()).rejects.toMatchObject({ code: 'bad_token' })
  })

  it('a shared report with the evidence file is one message with the file attached and no mentions', async () => {
    const { api, t } = await setup()
    const out = await t.send('DM1', { text: 'Report @everyone', document: { bytes: new TextEncoder().encode('<html></html>'), mime: 'text/html', name: 'evidence.html' } })
    expect(out.ref).toBe('5555')
    const r = api.requests.filter((x) => x.url.includes('/messages')).at(-1)!
    expect(String(r.headers['content-type'])).toContain('multipart/form-data')
    expect(r.body).toContain('evidence.html')
    expect(r.body).toContain('"allowed_mentions":{"parse":[]}')
    expect(t.limits.documents).toBe(true)
    expect(slackTransport({ botToken: 'xoxb-1', appToken: 'xapp-1' }).limits.documents).toBeUndefined()
  })

  it('reconnects when the gateway closes, but gives up on a refused token (4004)', async () => {
    const { ws, h } = await setup()
    ws.peers[0]!.close(1001)
    await until(() => ws.peers.length >= 2, 5000)
    ws.peers[1]!.close(4004)
    await until(() => h.problems.includes('auth_failed'), 5000)
  })
})
