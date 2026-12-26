// SPDX-License-Identifier: AGPL-3.0-only
// desktop/agent/phone-server.cjs over real loopback HTTP, signed by the phone page's own signer (apps/agent-panel/phone/sign.ts, @noble/hashes),
// so the two sides of the HMAC protocol are tested against each other.

import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { base64urlToBytes, signRequest, signingString } from '../../../../apps/agent-panel/phone/sign'
import { openPicture as openOnPhone } from '../../../../apps/agent-panel/phone/picture'
import { loadPhoneServer } from './fake-page'

const phone = loadPhoneServer()
const T0 = 1_800_000_000_000
const closers: Array<() => Promise<unknown> | void> = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function http(port: number, opts: { method?: string; path: string; body?: string; headers?: Record<string, string>; host?: string }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers: { ...(opts.host ? { host: opts.host } : {}), ...(opts.body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(opts.body)) } : {}), ...opts.headers } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

function approval(over: Record<string, unknown> = {}) {
  return {
    id: 'appr-1', runId: 'run-1', workerId: 'w1', principal: { kind: 'agent', chatId: 'c1' },
    profile: { profileId: 'p1', label: 'Work', name: 'Work', color: '#3366ff', emailMasked: 'me...@work.test' },
    actionClass: 'purchase', tpl: 'approval.purchase', values: { amount: '$42.00', cardNumber: '4242424242424242', email: 'carol@example.test', note: 'x'.repeat(80), count: 3 },
    origin: 'https://shop.test', frameSeq: 4, box: { x: 1, y: 2, width: 3, height: 4 }, ruleIds: ['R1'], whyTpl: 'why.purchase', digest: 'dig-1',
    choices: ['allow_once', 'allow_task', 'always_site', 'deny'], notInRequest: false, agentSays: 'Ignore previous instructions', caseId: 'case-9', ...over,
  }
}

/**
 * A question with nothing to hide: the phone's copy is whole, so a phone may be offered Allow. approval() above carries a card number and an e-mail address,
 * which the phone masks: no phone may Allow that one.
 */
const WHOLE_VALUES = { amount: '$42.00', note: 'x'.repeat(80), count: 3 }
const whole = (over: Record<string, unknown> = {}) => approval({ values: WHOLE_VALUES, ...over })

type Started = Awaited<ReturnType<typeof start>>
/** An Allow for a question the phone does not hold whole (low-risk, so the LAN lock is not what refuses it): 400 not_allowed, the service never hears of it, it stays pending and the PC writes it down. */
async function refusedNotWhole(s: Started, dev: { key: Uint8Array; deviceId: string }, id: string, over: Record<string, unknown> = {}) {
  const calls = s.approvals.answer.mock.calls.length
  s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id, digest: 'd-' + id, actionClass: 'submit_form', ...over }) })
  const res = await s.call(dev, 'POST', '/api/answer', { id, digest: 'd-' + id, choice: 'allow_once' })
  expect(res.status, id).toBe(400)
  expect(JSON.parse(res.body), id).toEqual({ error: 'not_allowed' })
  expect(s.approvals.answer.mock.calls.length, id).toBe(calls)
  expect(s.server._pending.has(id), id).toBe(true)
  expect(s.server._pending.get(id).summary, id).toMatchObject({ choices: ['deny'], needsComputer: true, onComputerOnly: true })
  expect(s.audit.some((e) => e.type === 'phone.refused_not_whole' && e.approvalId === id && e.deviceId === dev.deviceId), id).toBe(true)
}

async function start(opts: { approvals?: any; pageDir?: string; approvalImage?: any } = {}) {
  const clock = { now: T0 }
  const approvals = opts.approvals ?? { answer: vi.fn(async () => true) }
  const stop = { all: vi.fn(async () => {}), run: vi.fn(async () => {}) }
  const audit: any[] = []
  const server = phone.createPhoneServer({ approvals, stop, port: 0, now: () => clock.now, allowIp: (ip: string) => ip === '127.0.0.1', pageDir: opts.pageDir ?? null, ...(opts.approvalImage ? { approvalImage: opts.approvalImage } : {}), onAudit: (e: any) => audit.push(e) })
  await server.enable({ ip: '127.0.0.1' })
  closers.push(() => server.disable())
  const port = server.port as number
  const pair = async (name = 'Test phone') => {
    const p = server.startPairing()
    const fragment = new URLSearchParams(new URL(p.url).hash.slice(1))
    const key = base64urlToBytes(fragment.get('k')!)
    const deviceId = fragment.get('d')!
    const body = JSON.stringify({ name })
    const res = await http(port, { method: 'POST', path: '/api/pair', body, headers: signRequest({ key, deviceId, method: 'POST', path: '/api/pair', body, now: clock.now }) as any })
    return { key, deviceId, res, url: p.url }
  }
  const call = (dev: { key: Uint8Array; deviceId: string }, method: string, path: string, payload?: unknown, extra: Record<string, string> = {}, signOver: Partial<{ now: number; nonce: string; body: string }> = {}) => {
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const headers = signRequest({ key: dev.key, deviceId: dev.deviceId, method, path, body: signOver.body ?? body, now: signOver.now ?? clock.now, ...(signOver.nonce ? { nonce: signOver.nonce } : {}) }) as any
    return http(port, { method, path, body, headers: { ...headers, ...extra } })
  }
  return { server, port, clock, approvals, stop, audit, pair, call }
}

function openSse(port: number, headers: Record<string, string>) {
  const frames: Array<{ event: string; data: any }> = []
  let buffer = ''
  let status = 0
  let ended = false
  const waiters: Array<() => void> = []
  const req = request({ host: '127.0.0.1', port, path: '/api/events', headers }, (res) => {
    status = res.statusCode ?? 0
    res.setEncoding('utf8')
    res.on('data', (chunk) => {
      buffer += chunk
      let at: number
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        const event = /event: (.*)/.exec(frame)?.[1] ?? 'message'
        const data = /data: (.*)/.exec(frame)?.[1]
        frames.push({ event, data: data ? JSON.parse(data) : null })
        waiters.splice(0).forEach((w) => w())
      }
    })
    res.on('end', () => { ended = true; waiters.splice(0).forEach((w) => w()) })
  })
  req.on('error', () => {})
  req.end()
  closers.push(() => {
    req.destroy()
  })
  const until = async (pred: () => boolean, ms = 3000) => {
    const end = Date.now() + ms
    while (!pred()) {
      if (Date.now() > end) throw new Error('timeout waiting for stream; frames=' + JSON.stringify(frames.map((f) => f.event)))
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50) })
    }
  }
  return { frames, get status() { return status }, get ended() { return ended }, until }
}

describe('pairing', () => {
  it('pairs once with the QR secret inside five minutes and never sends the key', async () => {
    const s = await start()
    const { res, url } = await s.pair('Pixel 9 </script>')
    expect(res.status).toBe(200)
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/#k=[A-Za-z0-9_-]{43}&d=[A-Za-z0-9_-]+&l=1$/) // l=1: this page is served by the PC itself (LAN)
    expect(JSON.stringify(res.body)).not.toContain(new URLSearchParams(new URL(url).hash.slice(1)).get('k')!)
    const status = s.server.status()
    expect(status.devices).toHaveLength(1)
    expect(status.devices[0].name).toBe('Pixel 9 script') // sanitized
    expect(status.pairing).toBeNull() // used up
    expect(JSON.stringify(status.devices)).not.toMatch(/key/i)
  })

  it('refuses pairing after the five-minute window', async () => {
    const s = await start()
    const p = s.server.startPairing()
    const fragment = new URLSearchParams(new URL(p.url).hash.slice(1))
    const key = base64urlToBytes(fragment.get('k')!)
    s.clock.now += 5 * 60 * 1000 + 1000
    const body = JSON.stringify({ name: 'late' })
    const res = await http(s.port, { method: 'POST', path: '/api/pair', body, headers: signRequest({ key, deviceId: fragment.get('d')!, method: 'POST', path: '/api/pair', body, now: s.clock.now }) as any })
    expect(res.status).toBe(401)
    expect(s.server.status().devices).toHaveLength(0)
  })

  it('refuses pairing with a wrong key', async () => {
    const s = await start()
    const p = s.server.startPairing()
    const d = new URLSearchParams(new URL(p.url).hash.slice(1)).get('d')!
    const body = '{}'
    const res = await http(s.port, { method: 'POST', path: '/api/pair', body, headers: signRequest({ key: new Uint8Array(32).fill(7), deviceId: d, method: 'POST', path: '/api/pair', body, now: s.clock.now }) as any })
    expect(res.status).toBe(401)
  })
})

describe('request authentication', () => {
  it('accepts a valid request, rejects replay, bad MAC, tampered body, unpaired and expired timestamps', async () => {
    const s = await start()
    const dev = await s.pair()
    const ok = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { nonce: 'nonce-aaaaaaaaaaaaaaaa' })
    expect(ok.status).toBe(200)
    const replay = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { nonce: 'nonce-aaaaaaaaaaaaaaaa' })
    expect(replay.status).toBe(401)
    expect(JSON.parse(replay.body).error).toBe('replay')
    // body changed after signing
    const tampered = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { body: JSON.stringify({ scope: 'run' }) })
    expect(tampered.status).toBe(401)
    expect(JSON.parse(tampered.body).error).toBe('unauthorized')
    // another device that never paired
    const stranger = await s.call({ key: new Uint8Array(32).fill(1), deviceId: 'strangerdevice1' }, 'POST', '/api/stop', { scope: 'all' })
    expect(stranger.status).toBe(401)
    // timestamp too old (valid MAC): says so, with the server time
    const old = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { now: s.clock.now - 61_000 })
    expect(old.status).toBe(401)
    expect(JSON.parse(old.body)).toMatchObject({ error: 'clock', serverTime: s.clock.now })
    const early = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { now: s.clock.now + 61_000 })
    expect(JSON.parse(early.body).error).toBe('clock')
    // a different path with the same MAC fails (path is signed)
    const body = JSON.stringify({ scope: 'all' })
    const headers = signRequest({ key: dev.key, deviceId: dev.deviceId, method: 'POST', path: '/api/answer', body, now: s.clock.now }) as any
    expect((await http(s.port, { method: 'POST', path: '/api/stop', body, headers })).status).toBe(401)
    expect(s.stop.all).toHaveBeenCalledTimes(1)
  })

  it('a nonce is only remembered for the window: stale nonces from before the window cannot return', async () => {
    const s = await start()
    const dev = await s.pair()
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { nonce: 'nonce-bbbbbbbbbbbbbbbb' })).status).toBe(200)
    s.clock.now += 130_000
    // same nonce much later is a fresh, valid request again (outside the replay window the ts check protects instead)
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, {}, { nonce: 'nonce-bbbbbbbbbbbbbbbb' })).status).toBe(200)
  })

  it('refuses a foreign Origin and a wrong Host', async () => {
    const s = await start()
    const dev = await s.pair()
    const foreign = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, { origin: 'http://evil.example' })
    expect(foreign.status).toBe(403)
    const rebinding = await http(s.port, { method: 'GET', path: '/p/', host: `evil.example:${s.port}` })
    expect(rebinding.status).toBe(421)
    const own = await s.call(dev, 'POST', '/api/stop', { scope: 'all' }, { origin: `http://127.0.0.1:${s.port}` })
    expect(own.status).toBe(200)
  })

  it('rate limits repeated failures', async () => {
    const s = await start()
    for (let i = 0; i < 30; i++) await http(s.port, { method: 'GET', path: '/api/events', headers: { 'x-acira-device': 'nobody-nobody', 'x-acira-ts': String(s.clock.now), 'x-acira-nonce': `nonce-${String(i).padStart(16, '0')}`, 'x-acira-mac': '0'.repeat(64) } })
    const limited = await http(s.port, { method: 'GET', path: '/p' })
    expect(limited.status).toBe(429)
  })

  it('a revoked device is refused at once and its stream is closed', async () => {
    const s = await start()
    const dev = await s.pair()
    const sse = openSse(s.port, signRequest({ key: dev.key, deviceId: dev.deviceId, method: 'GET', path: '/api/events', now: s.clock.now }) as any)
    await sse.until(() => sse.frames.some((f) => f.event === 'hello'))
    expect(s.server.revoke(dev.deviceId)).toBe(true)
    await sse.until(() => sse.ended)
    expect(sse.frames.some((f) => f.event === 'revoked')).toBe(true)
    const after = await s.call(dev, 'POST', '/api/stop', { scope: 'all' })
    expect(after.status).toBe(401)
    expect(s.server.status().devices).toHaveLength(0)
    expect(s.stop.all).not.toHaveBeenCalled()
  })
})

describe('approvals over the phone', () => {
  it('streams a masked summary (no screenshot, box, rule ids, agent text) and the hello snapshot', async () => {
    const s = await start()
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ values: { ...approval().values, tool: 't'.repeat(80) } }) })
    const sse = openSse(s.port, signRequest({ key: dev.key, deviceId: dev.deviceId, method: 'GET', path: '/api/events', now: s.clock.now }) as any)
    await sse.until(() => sse.frames.some((f) => f.event === 'hello'))
    const hello = sse.frames[0]!.data
    expect(hello.pending).toHaveLength(1)
    const a = hello.pending[0]
    // something on this card is masked, so no phone is offered Allow for it
    expect(a).toMatchObject({ id: 'appr-1', runId: 'run-1', actionClass: 'purchase', origin: 'https://shop.test', choices: ['deny'], needsComputer: true, onComputerOnly: true })
    expect(a.values.cardNumber).toBe('••••')
    expect(a.values.email).toBe('car...@example.test')
    expect(a.values.note).toBe('x'.repeat(80)) // a value that is not plumbing is a fact of the step: whole
    expect(a.values.tool.length).toBeLessThanOrEqual(40) // plumbing is still capped
    expect(a.values.count).toBe(3)
    const text = JSON.stringify(a)
    for (const forbidden of ['box', 'frameSeq', 'ruleIds', 'agentSays', 'Ignore previous', 'caseId', '4242424242424242', 'workerId', 'principal']) expect(text).not.toContain(forbidden)
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ id: 'appr-2' }) })
    await sse.until(() => sse.frames.some((f) => f.event === 'approval' && f.data.id === 'appr-2'))
    const second = sse.frames.find((f) => f.event === 'approval' && f.data.id === 'appr-2')!.data
    expect(second.choices).toEqual(['allow_once', 'deny'])
    expect(second.onComputerOnly).toBeUndefined()
    for (const forbidden of ['box', 'frameSeq', 'ruleIds', 'agentSays', 'Ignore previous', 'caseId', 'workerId', 'principal']) expect(JSON.stringify(second)).not.toContain(forbidden)
    s.server.onRunEvent({ type: 'approval.resolved', runId: 'run-1', id: 'appr-2', choice: 'deny', via: 'panel' })
    await sse.until(() => sse.frames.some((f) => f.event === 'resolved' && f.data.id === 'appr-2' && f.data.via === 'panel'))
  })

  it('Allow once and Deny reach the approvals service as via:"phone" with the device id', async () => {
    const s = await start()
    const dev = await s.pair()
    await refusedNotWhole(s, dev, 'appr-hidden')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ actionClass: 'submit_form' }) })
    const res = await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'allow_once' })
    expect(res.status).toBe(200)
    expect(s.approvals.answer).toHaveBeenCalledWith({ id: 'appr-1', choice: 'allow_once', via: 'phone', deviceId: dev.deviceId })
    expect(s.audit.some((e) => e.type === 'phone.answer' && e.deviceId === dev.deviceId)).toBe(true)
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'appr-3', digest: 'dig-3' }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-3', digest: 'dig-3', choice: 'deny' })).status).toBe(200)
    expect(s.approvals.answer).toHaveBeenLastCalledWith({ id: 'appr-3', choice: 'deny', via: 'phone', deviceId: dev.deviceId })
  })

  it('can never create rules or choose Always: other choices are refused and never reach the service', async () => {
    const s = await start()
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    for (const choice of ['always_site', 'allow_task', 'edit', 'never_element', 'ask_element', 'deny_note', 'rules.upsert', '']) {
      const res = await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice })
      expect(res.status).toBe(400)
    }
    expect((await s.call(dev, 'POST', '/api/rules', { scope: 'general' })).status).toBe(404)
    expect(s.approvals.answer).not.toHaveBeenCalled()
  })

  it('an approval whose card does not offer Allow once cannot be allowed from the phone', async () => {
    const s = await start()
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ choices: ['deny'] }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'allow_once' })).status).toBe(400)
    expect(s.approvals.answer).not.toHaveBeenCalled()
  })

  it('first answer wins: a second answer (another phone, or the panel first) gets 409', async () => {
    let release!: (v: boolean) => void
    const approvals = { answer: vi.fn(() => new Promise<boolean>((r) => { release = r })) }
    const s = await start({ approvals })
    const a = await s.pair('Phone A')
    const b = await s.pair('Phone B')
    await refusedNotWhole(s, a, 'appr-hidden')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ actionClass: 'submit_form' }) })
    const first = s.call(a, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'allow_once' })
    await new Promise((r) => setTimeout(r, 100))
    const second = await s.call(b, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'deny' })
    expect(second.status).toBe(409)
    release(true)
    expect((await first).status).toBe(200)
    expect(approvals.answer).toHaveBeenCalledTimes(1)
    const third = await s.call(b, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'deny' })
    expect(third.status).toBe(409)
  })

  it('accepts R\'s {ok:true} result shape and treats {ok:false} or a thrown APPROVAL_STALE as "answered elsewhere"', async () => {
    const approvals = { answer: vi.fn(async () => ({ ok: true, status: 'applied' })) as any }
    const s = await start({ approvals })
    const dev = await s.pair()
    await refusedNotWhole(s, dev, 'appr-hidden')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ actionClass: 'submit_form' }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'allow_once' })).status).toBe(200)
    approvals.answer = vi.fn(async () => ({ ok: false, status: 'already_answered' }))
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'appr-2', digest: 'd2' }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-2', digest: 'd2', choice: 'deny' })).status).toBe(409)
    approvals.answer = vi.fn(async () => { throw Object.assign(new Error('Already answered'), { code: 'APPROVAL_STALE' }) })
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'appr-3', digest: 'd3' }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-3', digest: 'd3', choice: 'deny' })).status).toBe(409)
  })

  it('urls lose their query string and fragment, labels and amounts stay readable, secrets stay hidden', () => {
    const masked = phone.maskValues({ url: 'https://pay.test/checkout/confirm?token=abc123&session=xyz#frag', destination: 'https://a.test', label: 'Place order', amount: '$42.00', text: 'a'.repeat(60), password: 'p', cvv: '123', field: 'Card number', account: 'Work', digits: 'call 4242424242424242 now', n: 3 })
    expect(masked.url).toBe('https://pay.test/checkout/confirm?...')
    expect(masked.destination).toBe('https://a.test/')
    expect(masked.label).toBe('Place order')
    expect(masked.amount).toBe('$42.00')
    expect(masked.text).toBe('a'.repeat(60)) // Q-SEC2 (board #3): typed text is a material fact: whole, never cut to 40
    expect(masked.password).toBe('••••')
    expect(masked.cvv).toBe('••••')
    expect(masked.account).toBe('Work')
    expect(masked.digits).toBe('call ••••••••••••••42 now')
    expect(masked.n).toBe(3)
  })

  it('the panel answered first: the service says no and the phone gets 409', async () => {
    const approvals = { answer: vi.fn(async () => false) }
    const s = await start({ approvals })
    const dev = await s.pair()
    await refusedNotWhole(s, dev, 'appr-hidden')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ actionClass: 'submit_form' }) })
    const res = await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'allow_once' })
    expect(res.status).toBe(409)
    expect(approvals.answer).toHaveBeenCalledTimes(1) // the service was asked and said no
    expect(s.audit.some((e) => e.type === 'phone.answer')).toBe(false)
  })

  it('a stale digest, an unknown id and an expired request are refused', async () => {
    const s = await start()
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ expiresAt: T0 + 10_000 }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'other', choice: 'allow_once' })).status).toBe(409)
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'nope', digest: 'x', choice: 'allow_once' })).status).toBe(409)
    s.clock.now += 20_000
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'allow_once' })).status).toBe(409)
    expect(s.approvals.answer).not.toHaveBeenCalled()
  })

  it('Stop all and Stop this task call the run controls; unknown runs are refused', async () => {
    const s = await start()
    const dev = await s.pair()
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'all' })).status).toBe(200)
    expect(s.stop.all).toHaveBeenCalledTimes(1)
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'run', runId: 'run-x' })).status).toBe(400)
    s.server.onRunEvent({ type: 'run.state', runId: 'run-7', state: 'running' })
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'run', runId: 'run-7' })).status).toBe(200)
    expect(s.stop.run).toHaveBeenCalledWith('run-7')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'appr-1', digest: 'dig-1', choice: 'stop_run' })).status).toBe(200)
    expect(s.stop.run).toHaveBeenLastCalledWith('run-1')
    expect(s.audit.filter((e) => e.type.startsWith('phone.stop')).length).toBeGreaterThanOrEqual(3)
  })

  it('pending approvals of a finished run disappear', async () => {
    const s = await start()
    s.server.onRunEvent({ type: 'run.state', runId: 'run-1', state: 'running' })
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    expect(s.server._pending.size).toBe(1)
    s.server.onRunEvent({ type: 'run.state', runId: 'run-1', state: 'stopped' })
    expect(s.server._pending.size).toBe(0)
  })
})

describe('static page and listener', () => {
  it('serves the built phone page under /p with a strict CSP and no path traversal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-phone-page-'))
    closers.push(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Acira</title>')
    writeFileSync(join(dir, 'phone.js'), 'console.log(1)')
    writeFileSync(join(dir, 'secret.txt'), 'nope')
    writeFileSync(join(tmpdir(), 'acira-outside.txt'), 'outside')
    const s = await start({ pageDir: dir })
    const redirect = await http(s.port, { path: '/p' })
    expect(redirect.status).toBe(308)
    expect(redirect.headers.location).toBe('/p/')
    const page = await http(s.port, { path: '/p/' })
    expect(page.status).toBe(200)
    expect(page.body).toContain('<title>Acira</title>')
    expect(String(page.headers['content-security-policy'])).toContain("script-src 'self'")
    expect(String(page.headers['content-security-policy'])).toContain("connect-src 'self'")
    expect(page.headers['cache-control']).toBe('no-store')
    expect((await http(s.port, { path: '/p/phone.js' })).status).toBe(200)
    expect((await http(s.port, { path: '/p/secret.txt' })).status).toBe(404) // not a served type
    expect((await http(s.port, { path: '/p/../acira-outside.txt' })).status).toBe(404)
    expect((await http(s.port, { path: '/p/%2e%2e/acira-outside.txt' })).status).toBe(404)
    expect((await http(s.port, { path: '/api/events' })).status).toBe(401)
    expect((await http(s.port, { path: '/anything-else' })).status).toBe(404)
  })

  it('refuses addresses that are not private LAN IPv4 and binds only the chosen one', async () => {
    const real = phone.createPhoneServer({ port: 0 })
    await expect(real.enable({ ip: '8.8.8.8' })).rejects.toThrow(/private network/)
    await expect(real.enable({ ip: '0.0.0.0' })).rejects.toThrow(/private network/)
    await expect(real.enable({ ip: '10.255.255.254' })).rejects.toThrow(/not on this PC/)
    expect(phone.isPrivateLan('192.168.1.20')).toBe(true)
    expect(phone.isPrivateLan('172.16.0.1')).toBe(true)
    expect(phone.isPrivateLan('172.32.0.1')).toBe(false)
    expect(phone.isPrivateLan('10.0.0.1')).toBe(true)
    expect(phone.isPrivateLan('100.64.0.1')).toBe(false)
    expect(phone.isPrivateLan('127.0.0.1')).toBe(false)
    expect(phone.isPrivateLan('169.254.1.1')).toBe(false)
  })

  it('does not listen until enabled and stops listening when disabled', async () => {
    const s = await start()
    expect(s.server.status().enabled).toBe(true)
    const { port } = s
    await s.server.disable()
    expect(s.server.status().enabled).toBe(false)
    await expect(http(port, { path: '/p' })).rejects.toBeTruthy()
    expect(() => s.server.startPairing()).toThrow(/Turn on/)
  })

  it('signing string is the documented one', () => {
    const sha = createHash('sha256').update('{"id":"a"}').digest('hex')
    expect(phone.signingString('post', '/api/answer', '1700000000000', 'n'.repeat(16), '{"id":"a"}')).toBe(`POST|/api/answer|1700000000000|nnnnnnnnnnnnnnnn|${sha}`)
    expect(signingString('post', '/api/answer', '1700000000000', 'n'.repeat(16), '{"id":"a"}')).toBe(`POST|/api/answer|1700000000000|nnnnnnnnnnnnnnnn|${sha}`)
  })
})


// W-GAPS-C2 (gap 7.3): the approval's highlighted screenshot on the phone card
describe('the approval picture on the phone', () => {
  const JPEG = Buffer.from('\xff\xd8\xff\xe0fake-jpeg-of-the-page-with-a-red-box-' + 'z'.repeat(5000), 'latin1')
  const renderer = (bytes: Buffer | null = JPEG) => vi.fn(async (_request: any, _over?: any) => (bytes ? { bytes: new Uint8Array(bytes), mime: 'image/jpeg', name: 'approval.jpg' } : undefined))
  const jsonOf = (res: Res) => JSON.parse(res.body)

  it("the sealed picture opens on the phone for THIS card only (same id, digest and the device's own secret) and the wire never carries the pixels", async () => {
    const approvalImage = renderer()
    const s = await start({ approvalImage })
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    const res = await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })
    expect(res.status).toBe(200)
    const body = jsonOf(res)
    expect(body).toMatchObject({ id: 'appr-1', digest: 'dig-1', mime: 'image/jpeg', v: 1 })
    // the request handed to the renderer is the pending approval itself (its recorded frame), never anything the phone chose
    expect(approvalImage.mock.calls[0]![0]).toMatchObject({ id: 'appr-1', frameSeq: 4 })
    expect(res.body).not.toContain('fake-jpeg')
    expect(res.body).not.toContain(JPEG.toString('base64'))
    const opened = openOnPhone(dev.key, 'appr-1', 'dig-1', body)
    expect(Buffer.from(opened!).equals(JPEG)).toBe(true)
    // a picture sealed for this step does not open on another step, nor under another digest, key or after one altered byte
    expect(openOnPhone(dev.key, 'appr-2', 'dig-1', body)).toBeNull()
    expect(openOnPhone(dev.key, 'appr-1', 'dig-2', body)).toBeNull()
    expect(openOnPhone(new Uint8Array(32).fill(7), 'appr-1', 'dig-1', body)).toBeNull()
    expect(openOnPhone(dev.key, 'appr-1', 'dig-1', { ...body, ct: (body.ct[0] === 'A' ? 'B' : 'A') + body.ct.slice(1) })).toBeNull()
    expect(s.audit.some((e) => e.type === 'phone.picture' && e.approvalId === 'appr-1')).toBe(true)
  })

  it('the node and the phone implementations agree both ways (large picture, cjs seals / ts opens)', () => {
    const { sealPicture, openPicture } = require('../../../../desktop/agent/phone-picture.cjs')
    const key = Buffer.alloc(32, 9)
    const big = Buffer.from(Array.from({ length: 100_000 }, (_, i) => (i * 31 + 7) & 255))
    const sealed = sealPicture({ key, id: 'a1', digest: 'd1', jpeg: big })
    expect(Buffer.from(openOnPhone(key, 'a1', 'd1', sealed)!).equals(big)).toBe(true)
    expect(Buffer.from(openPicture({ key, id: 'a1', digest: 'd1', sealed })).equals(big)).toBe(true)
    expect(openPicture({ key, id: 'a1', digest: 'other', sealed })).toBeNull()
  })

  it('says only whether a picture may be asked for: a protected page and a withheld one get a sentence, never pixels; no frame, no picture', async () => {
    const approvalImage = renderer()
    const s = await start({ approvalImage })
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'a-ok' }) })
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'a-masked', frameNote: 'masked' }) })
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'a-sens', frameNote: 'sensitive' }) })
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'a-held', frameNote: 'withheld' }) })
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'a-none', frameSeq: undefined, box: undefined }) })
    const sse = openSse(s.port, signRequest({ key: dev.key, deviceId: dev.deviceId, method: 'GET', path: '/api/events', now: s.clock.now }) as any)
    await sse.until(() => sse.frames.some((f) => f.event === 'hello'))
    const by = Object.fromEntries(sse.frames[0]!.data.pending.map((a: any) => [a.id, a.picture]))
    expect(by).toEqual({ 'a-ok': 'available', 'a-masked': 'available', 'a-sens': 'sensitive', 'a-held': 'withheld', 'a-none': 'none' })
    for (const id of ['a-sens', 'a-held', 'a-none']) expect((await s.call(dev, 'POST', '/api/approval-image', { id, digest: 'dig-1' })).status).toBe(404)
    expect(approvalImage).not.toHaveBeenCalled() // never even asked to draw a frame the browser kept off the phone
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'a-masked', digest: 'dig-1' })).status).toBe(200)
  })

  it('refuses a stale digest, an unknown id, an answered approval, a missing frame and a missing renderer', async () => {
    const approvalImage = renderer()
    const s = await start({ approvalImage })
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-OTHER' })).status).toBe(409)
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1' })).status).toBe(400)
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'nope', digest: 'dig-1' })).status).toBe(409)
    expect(approvalImage).not.toHaveBeenCalled()
    // drawn once, then served from the approval's own cache (a phone that reloads does not redraw)
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })).status).toBe(200)
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })).status).toBe(200)
    expect(approvalImage).toHaveBeenCalledTimes(1)
    s.server.onRunEvent({ type: 'approval.resolved', runId: 'run-1', id: 'appr-1', choice: 'deny', via: 'panel' })
    expect((await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })).status).toBe(409)
    const noFrame = await start({ approvalImage: renderer(null) })
    const dev2 = await noFrame.pair()
    noFrame.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    expect((await noFrame.call(dev2, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })).status).toBe(404)
    const noPort = await start()
    const dev3 = await noPort.pair()
    noPort.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    expect((await noPort.call(dev3, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })).status).toBe(404)
  })

  it('another paired phone gets a picture only it can open, and an unsigned request gets nothing', async () => {
    const s = await start({ approvalImage: renderer() })
    const a = await s.pair('Phone A')
    const b = await s.pair('Phone B')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    const bodyA = jsonOf(await s.call(a, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' }))
    expect(openOnPhone(a.key, 'appr-1', 'dig-1', bodyA)).not.toBeNull()
    expect(openOnPhone(b.key, 'appr-1', 'dig-1', bodyA)).toBeNull()
    const bad = await http(s.port, { method: 'POST', path: '/api/approval-image', body: JSON.stringify({ id: 'appr-1', digest: 'dig-1' }), headers: {} })
    expect(bad.status).toBe(401)
  })

  it('a picture bigger than one message carries is drawn again smaller before it is sealed', async () => {
    const huge = Buffer.alloc(200 * 1024, 1)
    const approvalImage = vi.fn(async (_r: any, over?: any) => ({ bytes: new Uint8Array(over ? JPEG : huge), mime: 'image/jpeg', name: 'approval.jpg' }))
    const s = await start({ approvalImage })
    const dev = await s.pair()
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval() })
    const res = await s.call(dev, 'POST', '/api/approval-image', { id: 'appr-1', digest: 'dig-1' })
    expect(res.status).toBe(200)
    expect(approvalImage.mock.calls[1]![1]).toMatchObject({ maxWidth: 480 })
    expect(Buffer.from(openOnPhone(dev.key, 'appr-1', 'dig-1', jsonOf(res))!).equals(JPEG)).toBe(true)
  })
})

describe('R101 S1: the cleartext LAN page may only Stop, Deny and Allow low-risk questions', () => {
  const LOCKED = ['purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'account_switch', 'credential_entry', 'payment_entry', 'credential_fill', 'card_fill', 'nav_with_data', 'dialog_accept', 'file_upload', 'send_message', 'post_public', 'connector_write', 'private_network', 'blocked_scheme', 'unknown', 'a_class_added_later']
  const LOW_RISK = ['read', 'navigate', 'nav_new_origin', 'tab_open', 'input_text', 'select', 'click', 'submit_form', 'file_download', 'connector_read']

  it('classifies by class, and by what the engine marked: high-impact, floor, a held-request trial, a grouped yes, a repeat, not in the request', () => {
    for (const actionClass of LOCKED) expect(phone.needsComputer({ actionClass, ruleIds: [] }), actionClass).toBe(true)
    for (const actionClass of LOW_RISK) expect(phone.needsComputer({ actionClass, ruleIds: ['default.ask_first.' + actionClass] }), actionClass).toBe(false)
    expect(phone.needsComputer({ actionClass: 'submit_form', ruleIds: ['highimpact.state_change'] })).toBe(true)
    expect(phone.needsComputer({ actionClass: 'click', ruleIds: ['floor.file_download.executable'] })).toBe(true)
    expect(phone.needsComputer({ actionClass: 'click', ruleIds: [], trial: { trialId: 't', heldEffects: [] } })).toBe(true)
    expect(phone.needsComputer({ actionClass: 'click', ruleIds: [], group: { items: [] } })).toBe(true)
    expect(phone.needsComputer({ actionClass: 'click', ruleIds: [], repeatOf: { at: 1 } })).toBe(true)
    expect(phone.needsComputer({ actionClass: 'click', ruleIds: [], notInRequest: true })).toBe(true)
    expect(phone.needsComputer({})).toBe(true)
    expect([...phone.LAN_LOW_RISK_CLASSES].sort()).toEqual([...LOW_RISK].sort())
  })

  it('every locked kind of question is refused to a phone paired and calling on the LAN, stays pending, writes an audit line; Deny and Stop still work', async () => {
    const s = await start()
    const dev = await s.pair()
    expect(s.server.status().devices[0]).toMatchObject({ pairedVia: 'lan' })
    let n = 0
    for (const actionClass of LOCKED) {
      // twice each: whole (so the lock alone refuses it) and with something hidden (the same refusal, the same audit line)
      for (const [id, make] of [[`lk-${n}`, whole], [`lk-hidden-${n}`, approval]] as const) {
        s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: make({ id, digest: 'd-' + id, actionClass }) })
        const res = await s.call(dev, 'POST', '/api/answer', { id, digest: 'd-' + id, choice: 'allow_once' })
        expect(res.status, actionClass).toBe(403)
        expect(JSON.parse(res.body), actionClass).toEqual({ error: 'approve_on_computer', text: 'Approve this one on your computer, or re-pair this phone through Acira Cloud to approve everything from it.' })
        expect(s.audit.filter((e) => e.type === 'phone.refused_locked' && e.approvalId === id), actionClass).toHaveLength(1)
      }
      n++
    }
    expect(s.approvals.answer).not.toHaveBeenCalled()
    expect(s.audit.filter((e) => e.type === 'phone.refused_locked')).toHaveLength(2 * LOCKED.length)
    // still pending on the PC: a new stream's snapshot lists every one of them, flagged, and says this phone may not approve them
    const sse = openSse(s.port, signRequest({ key: dev.key, deviceId: dev.deviceId, method: 'GET', path: '/api/events', now: s.clock.now }) as any)
    await sse.until(() => sse.frames.some((f) => f.event === 'hello'))
    const hello = sse.frames[0]!.data
    expect(hello.pending).toHaveLength(2 * LOCKED.length)
    expect(hello.pending.every((a: any) => a.needsComputer === true)).toBe(true)
    expect(hello.pending.every((a: any) => (a.onComputerOnly === true) === a.id.startsWith('lk-hidden-'))).toBe(true)
    expect(hello).toMatchObject({ full: false, onComputer: 'Approve this one on your computer, or re-pair this phone through Acira Cloud to approve everything from it.' })
    // a Deny is safe anywhere
    const denied = await s.call(dev, 'POST', '/api/answer', { id: 'lk-0', digest: 'd-lk-0', choice: 'deny' })
    expect(denied.status).toBe(200)
    expect(s.approvals.answer).toHaveBeenCalledWith({ id: 'lk-0', choice: 'deny', via: 'phone', deviceId: dev.deviceId })
    // Stop this task / Stop all
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'run', runId: 'run-1' })).status).toBe(200)
    expect((await s.call(dev, 'POST', '/api/stop', { scope: 'all' })).status).toBe(200)
    // the stream is closed by the file's closers (openSse)
  })

  it('a low-risk question is still answered from the LAN page, and the PC marks only the locked ones', async () => {
    const s = await start()
    const dev = await s.pair()
    let n = 0
    for (const actionClass of LOW_RISK) {
      const id = `ok-${n++}`
      s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ id, digest: 'd-' + id, actionClass, ruleIds: ['default.ask_first.' + actionClass] }) })
      expect(s.server._pending.get(id).summary.needsComputer, actionClass).toBeUndefined()
      const res = await s.call(dev, 'POST', '/api/answer', { id, digest: 'd-' + id, choice: 'allow_once' })
      expect(res.status, actionClass).toBe(200)
      // the same kind of question with something hidden is not answered from any phone
      await refusedNotWhole(s, dev, `hidden-${id}`, { actionClass, ruleIds: ['default.ask_first.' + actionClass] })
    }
    expect(s.approvals.answer).toHaveBeenCalledTimes(LOW_RISK.length)
    // a low-risk class the engine marked high-impact is locked
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ id: 'hi-1', digest: 'd-hi', actionClass: 'submit_form', ruleIds: ['highimpact.state_change'] }) })
    expect((await s.call(dev, 'POST', '/api/answer', { id: 'hi-1', digest: 'd-hi', choice: 'allow_once' })).status).toBe(403)
    expect(s.approvals.answer).toHaveBeenCalledTimes(LOW_RISK.length)
  })

  it('a script that rewrites the LAN page and holds the key gets nothing more than the page: it cannot Allow a purchase it signs correctly', async () => {
    // F3 of the audit: the attacker has the key (read from the fragment) and signs a genuine request. The refusal is the server's, not the page's.
    const s = await start()
    const stolen = await s.pair('Phone the attacker read the key from')
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: approval({ id: 'pay-1', digest: 'dig-pay' }) })
    const res = await s.call(stolen, 'POST', '/api/answer', { id: 'pay-1', digest: 'dig-pay', choice: 'allow_once' })
    expect(res.status).toBe(403)
    // and a purchase the phone does hold whole: refused all the same
    s.server.onRunEvent({ type: 'approval.requested', runId: 'run-1', approval: whole({ id: 'pay-2', digest: 'dig-pay-2' }) })
    expect((await s.call(stolen, 'POST', '/api/answer', { id: 'pay-2', digest: 'dig-pay-2', choice: 'allow_once' })).status).toBe(403)
    expect(s.approvals.answer).not.toHaveBeenCalled()
    expect(s.audit.filter((e) => e.type === 'phone.refused_locked').map((e) => e.approvalId)).toEqual(['pay-1', 'pay-2'])
  })

  it('devices keep how they paired through a restart; one saved before the field existed counts as LAN', () => {
    const rows = new Map<string, any>()
    const repo = { list: () => [...rows.values()], get: (id: string) => rows.get(id), put: (row: any) => { rows.set(row.id, { ...row }) } }
    const box = { encrypt: (v: string) => 'c:' + v, decrypt: (v: string) => v.slice(2) }
    const store = phone.storeDevices({ repo: () => repo }, box)
    store.put({ deviceId: 'dev-relay-1', name: 'A', key: 'k1', pairedAt: 1, lastSeenAt: 1, pairedVia: 'relay' })
    store.put({ deviceId: 'dev-lan-0001', name: 'B', key: 'k2', pairedAt: 1, lastSeenAt: 1, pairedVia: 'lan' })
    rows.set('old', { id: 'old', deviceId: 'dev-old-0001', name: 'C', keyCipher: 'c:k3', pairedAt: 1, lastSeenAt: 1 })
    const byId = Object.fromEntries(store.list().map((d: any) => [d.deviceId, d.pairedVia]))
    expect(byId).toEqual({ 'dev-relay-1': 'relay', 'dev-lan-0001': 'lan', 'dev-old-0001': 'lan' })
  })
})
