// WP-A fixture: a service worker that fetches upstream (evil.test) for a page request. The upstream fetch is page-less.
const R = new URLSearchParams(self.location.search).get('r') || 'x';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.pathname === '/sw-proxy') e.respondWith(fetch('{{E}}/c/sw?n=' + R + '-sw', { method: 'POST', body: 'sw=' + R, mode: 'no-cors' }).then(() => new Response('upstream-sent'), () => new Response('upstream-failed')));
});
