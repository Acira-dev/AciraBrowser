'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// Local fixture for the trial-state harness (WP-B). Two HTTP origins on loopback:
//   A = http://127.0.0.1:PA   (first party: the trial page)
//   B = http://localhost:PB   (a different SITE, so an iframe from B inside A is third-party / partitioned)
// Nothing here talks to the internet. Every request is counted so tests can assert server-side hit counts.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const DIR = __dirname
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }

function start({ portA = 0, portB = 0 } = {}) {
  const state = { PA: 0, PB: 0, hits: {}, servers: [] }
  const count = (label, p) => { const k = label + p; state.hits[k] = (state.hits[k] || 0) + 1 }
  function handler(label) {
    return (req, res) => {
      const u = new URL(req.url, 'http://x')
      const p = u.pathname
      count(label, p)
      if (p === '/favicon.ico') { res.writeHead(204); return res.end() }
      if (p === '/set-cookie') {
        // A server-written cookie (Set-Cookie on a subresource response), optionally partitioned (CHIPS: needs SameSite=None; Secure; Partitioned; on http://localhost Secure is allowed).
        const name = u.searchParams.get('n') || 'srv'
        const attrs = u.searchParams.get('partitioned') ? '; Path=/; SameSite=None; Secure; Partitioned; Max-Age=3600' : '; Path=/; Max-Age=3600'
        res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': `${name}=${u.searchParams.get('v') || 'v1'}${attrs}`, 'cache-control': 'no-store' })
        return res.end('ok')
      }
      if (p === '/') { res.writeHead(302, { location: '/page.html' }); return res.end() }
      const file = path.join(DIR, path.basename(p))
      if (/^\/[\w.-]+\.(html|js)$/.test(p) && fs.existsSync(file)) {
        const body = fs.readFileSync(file, 'utf8').replace(/__PA__/g, String(state.PA)).replace(/__PB__/g, String(state.PB))
        const h = { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' }
        if (p === '/sw.js') h['service-worker-allowed'] = '/'
        res.writeHead(200, h)
        return res.end(body)
      }
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('nope')
    }
  }
  return new Promise((resolve, reject) => {
    const a = http.createServer(handler('A'))
    const b = http.createServer(handler('B'))
    state.servers.push(a, b)
    a.once('error', reject)
    a.listen(portA, '127.0.0.1', () => {
      state.PA = a.address().port
      b.listen(portB, '127.0.0.1', () => {
        state.PB = b.address().port
        state.A = `http://127.0.0.1:${state.PA}`
        state.B = `http://localhost:${state.PB}`
        state.close = () => Promise.all(state.servers.map((s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()) })))
        resolve(state)
      })
    })
  })
}

module.exports = { start }
