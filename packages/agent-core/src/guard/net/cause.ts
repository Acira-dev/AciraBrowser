// SPDX-License-Identifier: AGPL-3.0-only
// CONN2: why a call or a connect to the guard server failed, as a short CONTENT-FREE code for the app log (never a message, an address, a header or a token): dns, refused, reset, tls, timeout, deadline, closed,
// connect (a socket that never opened: the browser's WebSocket gives no more), nonce, bad_response, http:<status>, other. Pure.
const code = (e: unknown): string => {
  const x = e as { code?: unknown; cause?: { code?: unknown }; name?: unknown; message?: unknown; status?: unknown } | null | undefined
  const c = typeof x?.cause?.code === 'string' ? x.cause.code : typeof x?.code === 'string' ? x.code : ''
  return c.toUpperCase()
}
export function failureCause(e: unknown): string {
  const x = e as { message?: unknown; status?: unknown } | null | undefined
  const msg = typeof x?.message === 'string' ? x.message : ''
  const c = code(e)
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN' || c === 'EAI_NODATA') return 'dns'
  if (c === 'ECONNREFUSED') return 'refused'
  if (c === 'ECONNRESET' || c === 'EPIPE') return 'reset'
  if (c === 'ETIMEDOUT' || c === 'UND_ERR_CONNECT_TIMEOUT' || c === 'UND_ERR_HEADERS_TIMEOUT') return 'timeout'
  if (/CERT|TLS|SSL|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(c)) return 'tls'
  const status = typeof x?.status === 'number' ? x.status : Number(/\b(?:HTTP|status|response:?)\s*(\d{3})\b/i.exec(msg)?.[1])
  if (Number.isInteger(status) && (status as number) >= 100 && (status as number) < 600) return `http:${status}`
  if (/^(timeout|deadline)$/i.test(msg)) return msg.toLowerCase()
  if (/redirect/i.test(msg)) return 'redirect' // REDIR2: our own refusal ("redirect refused") and Electron's manual-mode rejection ("Redirect was cancelled" / "...redirect policy was 'error'"): a code, never the address
  if (msg === 'closed' || msg === 'connect' || msg === 'nonce' || msg === 'response') return msg === 'response' ? 'bad_response' : msg
  return 'other'
}
