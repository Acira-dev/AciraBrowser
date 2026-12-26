// SPDX-License-Identifier: AGPL-3.0-only
// What a person may type as a model server address (a preset's endpoint / base URL, a custom OpenAI-compatible address). The API key is sent to it,
// so the rules are about where a key may go:
//   - no credentials inside the address;
//   - never a cloud-metadata / link-local service (an address pasted from a page or a "how to" must not make Acira talk to 169.254.169.254);
//   - plain http:// only for this computer or the person's own network (loopback, private ranges, .local / Tailscale names, a single-label LAN name): a key
//     is not sent unencrypted across the internet. https:// is allowed anywhere.
// Internal DNS names that merely resolve to a private address cannot be seen from here; they need https:// (or the IP address).

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.goog', 'metadata', 'instance-data', 'instance-data.ec2.internal', '168.63.129.16', '100.100.100.200', '192.0.0.192', 'fd00:ec2::254'])

/** A host as one comparable word: lower case, no brackets, no trailing dot, and an IPv4 address written as IPv6 (`::ffff:169.254.169.254`, which the URL parser writes `::ffff:a9fe:a9fe`) as plain dotted IPv4. */
const bare = (host: string): string => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const mapped = /^(?:0{0,4}:){2,5}ffff:(?:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(h)
  if (!mapped) return h
  if (mapped[1]) return mapped[1]
  const hi = parseInt(mapped[2]!, 16)
  const lo = parseInt(mapped[3]!, 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}

/** A dotted IPv4 address as written (four numbers). A NAME that starts with numbers (`10.evil.example`) is not one: it is a public host and must never be taken for a private address. */
export function isIPv4Literal(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare(host))
}

/** Cloud-metadata and link-local addresses. */
export function isMetadataHost(host: string): boolean {
  const h = bare(host)
  return METADATA_HOSTS.has(h) || (isIPv4Literal(h) && /^169\.254\./.test(h)) || /^fe[89ab][0-9a-f]:/.test(h)
}

/** This computer or the person's own network (never a public internet host). */
export function isLocalOrPrivateHost(host: string): boolean {
  const h = bare(host)
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '::') return true
  if (isIPv4Literal(h) && (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h))) return true
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true
  if (/\.(local|lan|home\.arpa|ts\.net)$/.test(h)) return true
  return !h.includes('.') && !h.includes(':') // a single-label name is a LAN name
}

/** A plain-words problem with this address, or undefined when it is fine. Never contains the address itself. */
export function providerUrlProblem(raw: string, what = 'The address'): string | undefined {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return `${what} is not a valid web address.`
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${what} must start with https:// (or http:// for a server on this computer).`
  if (u.username || u.password) return 'Do not put a key or password in the address.'
  if (isMetadataHost(u.hostname)) return `${what} is a cloud metadata service, not a model server.`
  if (u.protocol === 'http:' && !isLocalOrPrivateHost(u.hostname)) {
    return `${what} must use https://. A key is never sent unencrypted over the internet; plain http:// is only for this computer or your own network.`
  }
  return undefined
}
