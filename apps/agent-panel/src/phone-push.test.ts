// SPDX-License-Identifier: AGPL-3.0-only
// Builder P2, PL-11: the phone page's notification module (apps/agent-panel/phone/push.ts) with a fake browser. What the page offers (install first on an iPhone,
// off / on / denied / unavailable), the subscribe flow (permission on a tap, VAPID key, token hash, token handed to the PC), retrying the hand-over, turning off.
// Also the shipped PWA files: manifest, service worker words, icons, and that the page links them.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LS_ANNOUNCE, LS_TOKEN, PUSH_COPY, currentView, disable, enable, retryAnnounce, supported, type PushEnv, type PushManagerLike, type PushSubscriptionLike, type PushTarget } from '../phone/push'

const TARGET: PushTarget = { functionsBase: 'https://abcdefghijklmnopqrst.supabase.co/functions/v1', anonKey: 'anon-public', channelId: 'a'.repeat(40) }
// a real P-256 public key in the VAPID format (65 bytes, base64url)
const VAPID_PUBLIC = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

function fakeSubscription(): PushSubscriptionLike & { removed: boolean } {
  const sub = {
    removed: false,
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p256dh-key', auth: 'auth-secret' } }),
    unsubscribe: async () => { sub.removed = true; return true },
  }
  return sub
}

function env(over: Partial<PushEnv> & { config?: unknown; subscribeFails?: boolean; existing?: PushSubscriptionLike | null; subscribeStatus?: number } = {}) {
  const store = new Map<string, string>()
  const requests: Array<{ url: string; init?: RequestInit; body?: any }> = []
  let current: PushSubscriptionLike | null = over.existing ?? null
  const manager: PushManagerLike = {
    getSubscription: async () => current,
    subscribe: vi.fn(async (opts) => {
      if (over.subscribeFails && !(manager as any).retried) { (manager as any).retried = true; throw new Error('InvalidStateError') }
      expect(opts.userVisibleOnly).toBe(true)
      expect(opts.applicationServerKey).toBeInstanceOf(Uint8Array)
      expect(opts.applicationServerKey.length).toBe(65)
      current = fakeSubscription()
      return current
    }),
  }
  const e: PushEnv = {
    isSecureContext: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130',
    standalone: false,
    hasServiceWorker: true, hasPushManager: true, hasNotification: true,
    permission: () => 'default',
    requestPermission: vi.fn(async () => 'granted' as NotificationPermission),
    registerWorker: vi.fn(async () => ({ pushManager: manager })),
    fetchImpl: (async (url: any, init?: RequestInit) => {
      const u = String(url)
      requests.push({ url: u, init, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (u.endsWith('/phone-push/config')) return new Response(JSON.stringify(over.config ?? { configured: true, publicKey: VAPID_PUBLIC }), { status: 200 })
      return new Response('{}', { status: over.subscribeStatus ?? 200 })
    }) as typeof fetch,
    storage: { get: (k) => store.get(k) ?? '', set: (k, v) => { store.set(k, v) }, remove: (k) => { store.delete(k) } },
    randomBytes: (n) => new Uint8Array(n).map((_, i) => (i * 7 + 3) & 255),
    sha256Hex: async (text) => sha(text),
    ...over,
  }
  return { e, store, requests, manager: manager as PushManagerLike & { subscribe: ReturnType<typeof vi.fn> }, current: () => current }
}

describe('what the page offers', () => {
  it('nothing on the plain-http LAN page or a browser without push (no card at all)', async () => {
    expect(await currentView(TARGET, env({ isSecureContext: false }).e)).toBe('unsupported')
    expect(await currentView(TARGET, env({ hasPushManager: false }).e)).toBe('unsupported')
    expect(await currentView(TARGET, env({ hasServiceWorker: false }).e)).toBe('unsupported')
    expect(supported(env().e)).toBe(true)
  })

  it('an iPhone must add the page to the Home Screen first (Safari only allows push for installed pages); installed, it behaves like any other', async () => {
    const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1'
    expect(await currentView(TARGET, env({ userAgent: ios, standalone: false }).e)).toBe('install-first')
    expect(await currentView(TARGET, env({ userAgent: ios, standalone: true }).e)).toBe('off')
    expect(PUSH_COPY.installFirst).toMatch(/Add to Home Screen/)
  })

  it('unavailable when the server has no VAPID keys; denied when the person blocked notifications; off by default; on only when granted, token kept and a subscription exists', async () => {
    expect(await currentView(TARGET, env({ config: { configured: false } }).e)).toBe('unavailable')
    expect(await currentView(TARGET, env({ permission: () => 'denied' }).e)).toBe('denied')
    expect(await currentView(TARGET, env().e)).toBe('off')
    const on = env({ permission: () => 'granted', existing: fakeSubscription() })
    on.store.set(LS_TOKEN, 'tok')
    expect(await currentView(TARGET, on.e)).toBe('on')
    const noToken = env({ permission: () => 'granted', existing: fakeSubscription() })
    expect(await currentView(TARGET, noToken.e)).toBe('off')
    const lost = env({ permission: () => 'granted', existing: null })
    lost.store.set(LS_TOKEN, 'tok')
    expect(await currentView(TARGET, lost.e)).toBe('off') // the browser dropped the subscription: offer to set it up again
  })

  it('an unreachable server (or garbage) means "unavailable", never an error on screen', async () => {
    expect(await currentView(TARGET, env({ fetchImpl: (async () => { throw new TypeError('offline') }) as typeof fetch }).e)).toBe('unavailable')
    expect(await currentView(TARGET, env({ config: 'nope' }).e)).toBe('unavailable')
  })
})

describe('turning notifications on (from a tap)', () => {
  it('asks permission, subscribes with the VAPID key, registers the subscription with the HASH of a fresh token, and hands the token to the PC', async () => {
    const { e, store, requests, manager } = env()
    const announce = vi.fn(async () => true)
    expect(await enable(TARGET, e, announce)).toBe('on')
    expect(e.requestPermission).toHaveBeenCalledTimes(1)
    expect(manager.subscribe).toHaveBeenCalledTimes(1)
    const token = store.get(LS_TOKEN)!
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/) // 32 random bytes
    const sub = requests.find((r) => r.url.endsWith('/phone-push/subscribe'))!
    expect(sub.init?.method).toBe('POST')
    expect((sub.init?.headers as Record<string, string>).apikey).toBe('anon-public')
    expect(sub.body).toEqual({ channel: 'a'.repeat(40), subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p256dh-key', auth: 'auth-secret' } }, tokenHash: sha(token) })
    expect(JSON.stringify(sub.body)).not.toContain(token) // the server never sees the token itself here
    expect(announce).toHaveBeenCalledWith(token)
    expect(store.has(LS_ANNOUNCE)).toBe(false) // the PC knows it
  })

  it('does nothing without permission: a refusal is "denied", a dismissed prompt stays "off"; no subscription, no token', async () => {
    const denied = env({ requestPermission: async () => 'denied' })
    expect(await enable(TARGET, denied.e, async () => true)).toBe('denied')
    const dismissed = env({ requestPermission: async () => 'default' })
    expect(await enable(TARGET, dismissed.e, async () => true)).toBe('off')
    for (const x of [denied, dismissed]) {
      expect(x.manager.subscribe).not.toHaveBeenCalled()
      expect(x.store.has(LS_TOKEN)).toBe(false)
    }
  })

  it('is unavailable (and asks nothing) when the server has no push configured', async () => {
    const x = env({ config: { configured: false } })
    expect(await enable(TARGET, x.e, async () => true)).toBe('unavailable')
    expect(x.e.requestPermission).not.toHaveBeenCalled()
  })

  it('an older subscription made with another key is dropped and the subscription is made again once', async () => {
    const x = env({ subscribeFails: true, existing: null })
    expect(await enable(TARGET, x.e, async () => true)).toBe('on')
    expect(x.manager.subscribe).toHaveBeenCalledTimes(2)
  })

  it('if the PC cannot be told right now (it is off), the token is kept and handed over the next time the page connects', async () => {
    const { e, store } = env({ permission: () => 'granted' })
    expect(await enable(TARGET, e, async () => false)).toBe('on')
    expect(store.get(LS_ANNOUNCE)).toBe('1')
    const retry = vi.fn(async () => true)
    expect(await retryAnnounce(e, retry)).toBe(true)
    expect(retry).toHaveBeenCalledWith(store.get(LS_TOKEN))
    expect(store.has(LS_ANNOUNCE)).toBe(false)
    expect(await retryAnnounce(e, retry)).toBe(false) // nothing pending any more
    expect(retry).toHaveBeenCalledTimes(1)
    expect(await retryAnnounce(e, retry, { always: true })).toBe(true) // the "PC may have restarted" insurance
  })

  it('a server error while registering is an error for the caller (the page shows the plain failure text), and no half state is claimed as "on"', async () => {
    const { e } = env({ subscribeStatus: 500 })
    await expect(enable(TARGET, e, async () => true)).rejects.toThrow(/subscribe failed/)
  })

  it('a browser without push support is refused up front', async () => {
    expect(await enable(TARGET, env({ hasPushManager: false }).e, async () => true)).toBe('unsupported')
  })
})

describe('turning notifications off', () => {
  it('removes the browser subscription, Acira Cloud\'s copy (token holder only), the PC\'s copy, and the local token', async () => {
    const x = env({ permission: () => 'granted' })
    await enable(TARGET, x.e, async () => true)
    const token = x.store.get(LS_TOKEN)!
    const sub = x.current() as ReturnType<typeof fakeSubscription>
    const announce = vi.fn(async () => true)
    expect(await disable(TARGET, x.e, announce)).toBe('off')
    expect(sub.removed).toBe(true)
    const un = x.requests.find((r) => r.url.endsWith('/phone-push/unsubscribe'))!
    expect(un.body).toEqual({ channel: 'a'.repeat(40), token })
    expect(announce).toHaveBeenCalledWith(null)
    expect(x.store.has(LS_TOKEN)).toBe(false)
  })

  it('every step is best effort: a dead network still leaves the page "off"', async () => {
    const x = env({ permission: () => 'granted' })
    await enable(TARGET, x.e, async () => true)
    const broken = { ...x.e, fetchImpl: (async () => { throw new TypeError('offline') }) as typeof fetch, registerWorker: async () => { throw new Error('no worker') } }
    expect(await disable(TARGET, broken, async () => { throw new Error('pc offline') })).toBe('off')
    expect(x.store.has(LS_TOKEN)).toBe(false)
  })
})

describe('the shipped web app files', () => {
  const dir = path.resolve(__dirname, '../phone')
  const publicDir = path.join(dir, 'public')

  it('the manifest makes the page installable (standalone, name, icons that exist)', () => {
    const manifest = JSON.parse(readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf8'))
    expect(manifest).toMatchObject({ name: 'Acira', display: 'standalone', start_url: './', scope: './' })
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3)
    for (const icon of manifest.icons) {
      expect(existsSync(path.join(publicDir, icon.src)), icon.src).toBe(true)
      expect(readFileSync(path.join(publicDir, icon.src)).subarray(1, 4).toString()).toBe('PNG')
    }
    expect(manifest.icons.some((i: { purpose?: string }) => i.purpose === 'maskable')).toBe(true)
    expect(existsSync(path.join(publicDir, 'apple-touch-icon.png'))).toBe(true)
  })

  it('index.html links the manifest and the iOS home-screen icon, with no inline script or style (the strict CSP forbids them)', () => {
    const html = readFileSync(path.join(dir, 'index.html'), 'utf8')
    expect(html).toContain('rel="manifest" href="./manifest.webmanifest"')
    expect(html).toContain('rel="apple-touch-icon" href="./apple-touch-icon.png"')
    expect(html).toContain('apple-mobile-web-app-capable')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i)
    expect(html).not.toMatch(/<style[\s>]|\sstyle=|\son\w+=/i)
  })

  it('the service worker shows the short text the PC sent as PLAIN TEXT when the encrypted payload carries it, fixed words otherwise; caches nothing; opens the page when tapped', () => {
    const sw = readFileSync(path.join(publicDir, 'sw.js'), 'utf8')
    expect(sw).toContain("self.addEventListener('push'")
    expect(sw).toContain("self.addEventListener('notificationclick'")
    expect(sw).toContain('Acira needs you')
    expect(sw).toContain('Acira finished a task')
    expect(sw).not.toMatch(/caches\.|cache\.put|importScripts|eval\(|new Function|innerHTML|openWindow\(\s*data/)
    // run it against a fake worker scope
    const listeners: Record<string, (e: any) => void> = {}
    const shown: Array<[string, any]> = []
    const scope: any = { addEventListener: (type: string, fn: (e: any) => void) => { listeners[type] = fn }, registration: { showNotification: async (title: string, opts: any) => { shown.push([title, opts]) } }, clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} }, skipWaiting: () => {} }
    new Function('self', sw)(scope)
    const push = (data: unknown) => { let waited: Promise<unknown> = Promise.resolve(); listeners.push!({ data: data === undefined ? null : { json: () => { if (data === 'garbage') throw new Error('not json'); return data } }, waitUntil: (p: Promise<unknown>) => { waited = p } }); return waited }
    return (async () => {
      await push({ t: 'approval', title: 'Acira needs your OK', body: 'Approve purchase of $12.99 on example.com' })
      await push({ t: 'attention', title: 'Acira is paused and needs you', body: 'Sign in to mail.google.com to continue' })
      await push({ t: 'done', title: 'Acira finished', body: 'Your task is done.' })
      await push({ t: 'approval' })                       // no text: fixed words
      await push({ t: 'done', title: 'Only a title' })    // text needs both
      await push('garbage')
      await push(undefined)
      expect(shown.map(([t, o]) => [t, o.body])).toEqual([
        ['Acira needs your OK', 'Approve purchase of $12.99 on example.com'],
        ['Acira is paused and needs you', 'Sign in to mail.google.com to continue'],
        ['Acira finished', 'Your task is done.'],
        ['Acira needs you', 'An action is waiting for your OK. Tap to review it.'],
        ['Acira finished a task', 'Open Acira to see it. The result is on your computer.'],
        ['Acira needs you', 'An action is waiting for your OK. Tap to review it.'],
        ['Acira needs you', 'An action is waiting for your OK. Tap to review it.'],
      ])
      expect(shown[0]![1]).toMatchObject({ tag: 'approval', renotify: true, requireInteraction: true })
      expect(shown[1]![1]).toMatchObject({ tag: 'attention', requireInteraction: true })
      expect(shown[2]![1]).toMatchObject({ tag: 'done', requireInteraction: false })
      // the worker cleans and caps what it was sent, even though only the PC can send it
      shown.length = 0
      await push({ t: 'approval', title: 'Hi\u202e there\u0000', body: 'x'.repeat(500) })
      expect(shown[0]![0]).toBe('Hi there')
      expect(shown[0]![1].body.length).toBe(160)
      // an unknown kind falls back to the safe default, never to something the sender chose
      shown.length = 0
      await push({ t: 'run-this', title: 'Hello', body: 'World' })
      expect(shown[0]![1].tag).toBe('approval')
    })()
  })
})
