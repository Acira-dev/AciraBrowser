// SPDX-License-Identifier: AGPL-3.0-only
// "This computer" in every spelling a URL parser leaves. Shared by the connector manager (a connector must never point at
// Acira's own endpoint) and the OAuth layer (plain http is allowed only to loopback, for local development servers).

/** This computer: localhost (any case, trailing dot, *.localhost), 127.0.0.0/8, 0.0.0.0, ::, ::1, ::ffff:127.x. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h === '0.0.0.0') return true
  if (h === '::' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true
  // the URL parser writes ::ffff:127.0.0.1 as ::ffff:7f00:1
  const mapped = /^::ffff:(?:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(h)
  if (mapped) {
    if (mapped[1] !== undefined) return mapped[1] === '127' || (mapped[1] === '0' && mapped[2] === '0' && mapped[3] === '0' && mapped[4] === '0')
    const hi = parseInt(mapped[5]!, 16)
    return hi >> 8 === 127 || (hi === 0 && parseInt(mapped[6]!, 16) === 0)
  }
  return false
}
