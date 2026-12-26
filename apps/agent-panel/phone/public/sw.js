// SPDX-License-Identifier: AGPL-3.0-only
// Service worker of the Acira phone page: it exists for ONE thing, showing a notification when Acira Cloud's phone-push function wakes the phone, and opening the page
// when that notification is tapped. The push payload is {"t":"approval"|"attention"|"done"} and, when the PC sends it, {"title","body"}: the same short words as the PC's own
// notification ("Approve purchase of $12.99 on example.com": an action type, a site host, an amount; never page text, a task title or a secret). The payload is end-to-end
// encrypted to this phone and can only be sent by the PC that holds this phone's token. It is shown as PLAIN TEXT (never HTML), cleaned and capped here too; without it
// this file shows fixed words. It caches nothing and answers no network request (the no-op fetch listener only makes the page installable).
'use strict'

const TEXT = {
  approval: { title: 'Acira needs you', body: 'An action is waiting for your OK. Tap to review it.' },
  attention: { title: 'Acira needs you', body: 'Something is waiting for you. Tap to open it.' },
  done: { title: 'Acira finished a task', body: 'Open Acira to see it. The result is on your computer.' },
}

/** Plain short single-line text, or '' (control and direction-changing characters become spaces). */
function clean(value, max) {
  if (typeof value !== 'string') return ''
  let out = ''
  for (const ch of value) {
    const c = ch.codePointAt(0)
    out += c < 32 || c === 127 || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff ? ' ' : ch
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, max)
}

self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()) })
self.addEventListener('fetch', () => { /* no caching, no interception */ })

self.addEventListener('push', (event) => {
  let kind = 'approval'
  let title = ''
  let body = ''
  try {
    const data = event.data ? event.data.json() : null
    if (data && (data.t === 'approval' || data.t === 'attention' || data.t === 'done')) kind = data.t
    if (data) { title = clean(data.title, 60); body = clean(data.body, 160) }
  } catch { /* not JSON: treat as an approval, the safe default */ }
  const fixed = TEXT[kind]
  const useSent = title !== '' && body !== ''
  event.waitUntil(self.registration.showNotification(useSent ? title : fixed.title, {
    body: useSent ? body : fixed.body,
    tag: kind, // a newer "needs you" replaces the older one instead of piling up
    renotify: true,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    requireInteraction: kind !== 'done',
    data: { kind },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of all) {
      if ('focus' in client) return client.focus()
    }
    return self.clients.openWindow('./')
  })())
})
