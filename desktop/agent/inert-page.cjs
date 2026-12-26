'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2a (item 1): the agent's own inert page. A tab the agent opens on an address the person did not type must not start with a browser-initiated navigation (the site would
// receive SameSite=Strict cookies and `Sec-Fetch-Site: none`, as if the person had typed it). The browser's own tab.new refuses about:blank and has no blank web tab (browser-owned
// validation, not changed here), so the agent layer serves ONE page of its own on the loopback address: nothing in it (no script, no link, no request), no referrer, never cached. The
// tab opens on it and the core then navigates from the page itself (renderer-initiated), so the site sees a cross-site navigation. The server starts on first use, listens on 127.0.0.1 only,
// answers exactly one path and nothing else, and never keeps the process alive.
const http = require('node:http');

const PATH = '/acira-agent-inert';
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Acira</title></head><body></body></html>';
const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** Pure: is this address the inert page of the server listening on `port` (or of any port when `port` is omitted)? */
function isInertUrl(url, port) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.pathname === PATH && !u.search && !u.hash && (port === undefined || u.port === String(port));
  } catch {
    return false;
  }
}

function createInertPage() {
  let server = null;
  let starting = null;
  let address = '';
  const start = () => new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => {
      const ok = (req.method === 'GET' || req.method === 'HEAD') && String(req.url || '').split('?')[0] === PATH;
      if (!ok) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      res.writeHead(200, HEADERS);
      res.end(req.method === 'HEAD' ? undefined : PAGE);
    });
    s.on('error', reject);
    s.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      s.off('error', reject);
      s.on('error', () => { /* a late socket error never reaches the app */ });
      s.unref();
      server = s;
      address = 'http://127.0.0.1:' + s.address().port + PATH;
      resolve(address);
    });
  });
  return {
    /** The page's address (starts the server on first use). */
    url() {
      if (server && address) return Promise.resolve(address);
      if (!starting) starting = start().catch((error) => { starting = null; throw error; });
      return starting;
    },
    /** True for this server's page only. */
    is(url) { return Boolean(address) && isInertUrl(url, new URL(address).port); },
    close() {
      const s = server;
      server = null; starting = null; address = '';
      if (s) { try { s.close(); if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); } catch { /* already closed */ } }
    },
  };
}

module.exports = { createInertPage, isInertUrl, PATH };
