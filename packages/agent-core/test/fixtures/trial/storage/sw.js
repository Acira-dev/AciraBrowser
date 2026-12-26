// Trial fixture service worker. Installs and activates immediately; does nothing else.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
