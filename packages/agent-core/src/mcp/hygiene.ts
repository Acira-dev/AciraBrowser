// SPDX-License-Identifier: AGPL-3.0-only
// MCP endpoint hygiene (12-security §4). Runs BEFORE authentication and before any body is read.
// Idea of rejecting Origin / Sec-Fetch-Site follows BrowserOS neo `mcp_request_hygiene`; the Host check against
// DNS rebinding is Acira's addition (BrowserOS lacks it).
//
// A browser page can reach 127.0.0.1 with `fetch`. Browsers always attach `Origin` to cross-origin POSTs and
// `Sec-Fetch-Site` to every fetch, and a rebound DNS name arrives with a foreign `Host`. A real MCP client
// (Claude Code, Codex, Cursor) sends none of these browser headers, so any of them means "a web page is calling".

import type { IncomingHttpHeaders } from 'node:http'

export const MAX_BODY_BYTES = 1024 * 1024

export type HygieneResult =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 405 | 413 | 415; code: string; message: string }

// NOT 'sec-fetch-mode': Node's own fetch (undici, used by Node-based MCP clients and by the SDK client) sends
// 'sec-fetch-mode: cors' on every request, so rejecting it would lock out real clients. Browsers also send
// 'sec-fetch-site' on every fetch, which is what this check relies on.
const BROWSER_ONLY_HEADERS = ['origin', 'sec-fetch-site'] as const

function single(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v
}

/** Hosts a legitimate local client may use, for the actually bound port. */
export function allowedHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`]
}

export function checkHygiene(req: { method?: string; headers: IncomingHttpHeaders; rawHeaders?: string[] }, port: number): HygieneResult {
  const h = req.headers

  // 0. More than one Host header is a malformed request (RFC 9112 3.2): Node keeps the first and drops the rest, so the check below would
  //    only ever see the one a smuggler chose to show it. Browsers never send two.
  if (req.rawHeaders) {
    let hosts = 0
    for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i]!.toLowerCase() === 'host') hosts++
    if (hosts > 1) return { ok: false, status: 400, code: 'bad_host', message: 'Exactly one Host header is required.' }
  }

  // 1. Browser-originated requests. Presence is enough; the value is irrelevant (`Origin: null` is still a browser).
  for (const name of BROWSER_ONLY_HEADERS) {
    if (h[name] !== undefined) {
      return { ok: false, status: 403, code: 'browser_request_rejected', message: 'Requests from web pages are not accepted.' }
    }
  }

  // 2. DNS rebinding: the Host header must be exactly the loopback name and the bound port.
  const host = single(h.host)?.toLowerCase()
  if (!host || !allowedHosts(port).includes(host)) {
    return { ok: false, status: 403, code: 'host_not_allowed', message: 'Host header not allowed.' }
  }

  // 3. Methods of the Streamable HTTP transport: POST (JSON-RPC), GET (server stream), DELETE (end session).
  const method = (req.method ?? 'GET').toUpperCase()
  if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
    return { ok: false, status: 405, code: 'method_not_allowed', message: 'Method not allowed.' }
  }

  // 4. POST bodies are JSON and bounded.
  if (method === 'POST') {
    const ct = single(h['content-type'])?.toLowerCase() ?? ''
    const media = ct.split(';')[0]!.trim()
    if (media !== 'application/json') {
      return { ok: false, status: 415, code: 'unsupported_media_type', message: 'Content-Type must be application/json.' }
    }
    const len = single(h['content-length'])
    if (len !== undefined) {
      const n = Number(len)
      if (!Number.isFinite(n) || n < 0) return { ok: false, status: 400, code: 'bad_content_length', message: 'Bad Content-Length.' }
      if (n > MAX_BODY_BYTES) return { ok: false, status: 413, code: 'body_too_large', message: 'Request body too large.' }
    }
  }
  return { ok: true }
}

/** Parses `Authorization: Bearer <token>`. Returns undefined when absent or malformed. */
export function bearerFrom(headers: IncomingHttpHeaders): string | undefined {
  const raw = single(headers.authorization)
  if (!raw) return undefined
  const m = /^Bearer[ ]+([A-Za-z0-9_\-+/=.~]{16,512})$/.exec(raw.trim())
  return m ? m[1] : undefined
}
