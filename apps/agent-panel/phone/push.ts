// SPDX-License-Identifier: AGPL-3.0-only
// Notifications for the phone page (Web Push), so a LOCKED phone is woken when Acira needs a decision or finishes a task. Only the hosted https page can do this
// (a service worker needs a secure context; the LAN page is plain http), and on an iPhone only once the page is added to the Home Screen.
//
//   1. the page registers ./sw.js and asks permission (on a tap: browsers require it),
//   2. subscribes with the project's VAPID public key (GET <functions>/phone-push/config) and sends the subscription to <functions>/phone-push/subscribe together with the SHA-256
//      of a random token it generates and keeps,
//   3. gives the token to the PC over the SIGNED API (POST /api/push): the PC then asks Acira Cloud to wake this phone (phone-push.cjs). Cloud only wakes whoever holds the token.
// The push carries no content; sw.js shows fixed words. Nothing here reads page text, sites or task titles.

import { w } from './words'
import { base64urlToBytes, bytesToBase64url } from './sign'

export const LS_TOKEN = 'acira.phone.pt'
export const LS_ANNOUNCE = 'acira.phone.pa' // '1' while the PC has not yet been told the token

export type PushView = 'unsupported' | 'install-first' | 'unavailable' | 'off' | 'on' | 'denied'

/** Everything the module touches, injectable so it can be tested without a phone. */
export interface PushEnv {
  isSecureContext: boolean
  userAgent: string
  standalone: boolean
  hasServiceWorker: boolean
  hasPushManager: boolean
  hasNotification: boolean
  permission(): NotificationPermission
  requestPermission(): Promise<NotificationPermission>
  registerWorker(): Promise<{ pushManager: PushManagerLike }>
  fetchImpl: typeof fetch
  storage: { get(key: string): string; set(key: string, value: string): void; remove(key: string): void }
  randomBytes(n: number): Uint8Array
  sha256Hex(text: string): Promise<string>
}

export interface PushSubscriptionLike {
  endpoint: string
  toJSON(): { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
  unsubscribe(): Promise<boolean>
}
export interface PushManagerLike {
  getSubscription(): Promise<PushSubscriptionLike | null>
  subscribe(options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }): Promise<PushSubscriptionLike>
}

export function browserEnv(): PushEnv {
  const w = window as unknown as { Notification?: typeof Notification; PushManager?: unknown }
  return {
    isSecureContext: window.isSecureContext === true,
    userAgent: navigator.userAgent,
    standalone: window.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as unknown as { standalone?: boolean }).standalone === true,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: typeof w.PushManager !== 'undefined',
    hasNotification: typeof w.Notification !== 'undefined',
    permission: () => (typeof Notification !== 'undefined' ? Notification.permission : 'denied'),
    requestPermission: () => Notification.requestPermission(),
    registerWorker: async () => {
      await navigator.serviceWorker.register('./sw.js', { scope: './' })
      return (await navigator.serviceWorker.ready) as unknown as { pushManager: PushManagerLike }
    },
    fetchImpl: (...a) => fetch(...a),
    storage: {
      get: (k) => { try { return localStorage.getItem(k) ?? '' } catch { return '' } },
      set: (k, v) => { try { localStorage.setItem(k, v) } catch { /* private mode: it will not survive a reload */ } },
      remove: (k) => { try { localStorage.removeItem(k) } catch { /* ignore */ } },
    },
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    sha256Hex: async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join(''),
  }
}

export interface PushTarget {
  /** <project>/functions/v1 */
  functionsBase: string
  anonKey: string
  /** The 40-hex relay channel id derived from the pairing secret. */
  channelId: string
}

/** iPhone / iPad: web push exists only for pages added to the Home Screen. */
export const isIos = (env: PushEnv): boolean => /iPhone|iPad|iPod/.test(env.userAgent)

export function supported(env: PushEnv): boolean {
  return env.isSecureContext && env.hasServiceWorker && env.hasPushManager && env.hasNotification
}

const headers = (anonKey: string): Record<string, string> => ({ apikey: anonKey, 'content-type': 'application/json' })

export async function loadConfig(target: PushTarget, env: PushEnv): Promise<{ configured: boolean; publicKey?: string }> {
  try {
    const res = await env.fetchImpl(`${target.functionsBase}/phone-push/config`, { headers: { apikey: target.anonKey } })
    if (!res.ok) return { configured: false }
    const body = (await res.json()) as { configured?: boolean; publicKey?: string }
    return body.configured === true && typeof body.publicKey === 'string' ? { configured: true, publicKey: body.publicKey } : { configured: false }
  } catch {
    return { configured: false }
  }
}

/** What the page should offer right now (never asks for anything). */
export async function currentView(target: PushTarget, env: PushEnv): Promise<PushView> {
  if (!env.isSecureContext) return 'unsupported' // the LAN page (plain http) cannot do push
  if (isIos(env) && !env.standalone) return env.hasServiceWorker ? 'install-first' : 'unsupported'
  if (!supported(env)) return 'unsupported'
  if (env.permission() === 'denied') return 'denied'
  const cfg = await loadConfig(target, env)
  if (!cfg.configured) return 'unavailable'
  if (env.permission() === 'granted' && env.storage.get(LS_TOKEN)) {
    try {
      const reg = await env.registerWorker()
      if (await reg.pushManager.getSubscription()) return 'on'
    } catch { /* fall through to off */ }
  }
  return 'off'
}

function applicationServerKey(publicKey: string): Uint8Array {
  return base64urlToBytes(publicKey)
}

/**
 * Turns notifications on. Must run from a tap. `announce(token)` tells the PC the token over the signed API; when that fails (PC offline) the token is kept and
 * `retryAnnounce` sends it the next time the page is connected. Resolves with the view to show.
 */
export async function enable(target: PushTarget, env: PushEnv, announce: (token: string) => Promise<boolean>): Promise<PushView> {
  if (!supported(env)) return 'unsupported'
  const cfg = await loadConfig(target, env)
  if (!cfg.configured || !cfg.publicKey) return 'unavailable'
  const permission = env.permission() === 'granted' ? 'granted' : await env.requestPermission()
  if (permission === 'denied') return 'denied'
  if (permission !== 'granted') return 'off'
  const reg = await env.registerWorker()
  const key = applicationServerKey(cfg.publicKey)
  let sub = await reg.pushManager.getSubscription()
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  } catch {
    // an older subscription made with a different key: drop it and start over once
    try { await (await reg.pushManager.getSubscription())?.unsubscribe() } catch { /* ignore */ }
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  }
  const json = sub.toJSON()
  let token = env.storage.get(LS_TOKEN)
  if (!token) { token = bytesToBase64url(env.randomBytes(32)); env.storage.set(LS_TOKEN, token) }
  const res = await env.fetchImpl(`${target.functionsBase}/phone-push/subscribe`, {
    method: 'POST', headers: headers(target.anonKey),
    body: JSON.stringify({ channel: target.channelId, subscription: { endpoint: json.endpoint ?? sub.endpoint, keys: json.keys }, tokenHash: await env.sha256Hex(token) }),
  })
  if (!res.ok) throw new Error('subscribe failed')
  env.storage.set(LS_ANNOUNCE, '1')
  if (await announce(token).catch(() => false)) env.storage.remove(LS_ANNOUNCE)
  return 'on'
}

/** After (re)connecting: make sure the PC knows the token. Cheap and idempotent; sends nothing when notifications are not on. */
export async function retryAnnounce(env: PushEnv, announce: (token: string) => Promise<boolean>, { always = false } = {}): Promise<boolean> {
  const token = env.storage.get(LS_TOKEN)
  if (!token || env.permission() !== 'granted') return false
  if (!always && env.storage.get(LS_ANNOUNCE) !== '1') return false
  const ok = await announce(token).catch(() => false)
  if (ok) env.storage.remove(LS_ANNOUNCE)
  return ok
}

/** Turns notifications off: browser subscription, Acira Cloud's copy (only the token holder may), and the PC's copy. Every step is best effort. */
export async function disable(target: PushTarget, env: PushEnv, announce: (token: string | null) => Promise<boolean>): Promise<PushView> {
  const token = env.storage.get(LS_TOKEN)
  try {
    const reg = await env.registerWorker()
    await (await reg.pushManager.getSubscription())?.unsubscribe()
  } catch { /* ignore */ }
  if (token) {
    try { await env.fetchImpl(`${target.functionsBase}/phone-push/unsubscribe`, { method: 'POST', headers: headers(target.anonKey), body: JSON.stringify({ channel: target.channelId, token }) }) } catch { /* ignore */ }
    await announce(null).catch(() => false)
  }
  env.storage.remove(LS_TOKEN)
  env.storage.remove(LS_ANNOUNCE)
  return 'off'
}

export const PUSH_COPY = {
  heading: w('push.heading', 'Notifications'),
  off: w('push.off', 'Get a notification when Acira needs you, even when this phone is locked.'),
  enable: w('push.enable', 'Notify me'),
  working: w('push.working', 'Setting up...'),
  on: w('push.on', 'Notifications are on. This phone will buzz when Acira needs you.'),
  disable: w('push.disable', 'Turn off'),
  denied: w('push.denied', 'Notifications are blocked for this page. Allow them in your phone settings to turn this on.'),
  installFirst: w('push.installFirst', 'To get notifications on this iPhone, add Acira to your Home Screen (Share, then Add to Home Screen) and open it from there.'),
  failed: w('push.failed', 'Could not turn notifications on. Check the connection and try again.'),
} as const
