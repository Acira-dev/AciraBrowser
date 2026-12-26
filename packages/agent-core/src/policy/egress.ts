// SPDX-License-Identifier: AGPL-3.0-only
// Blast radius (F21): which destinations an agent tab may never reach on its own.
//  - private_network: literal loopback / private / link-local / CGNAT IPs (v4 and v6, incl. IPv4-mapped), `localhost`,
//    `*.localhost`, `.local` (mDNS), `.internal`, `.lan`, `.home.arpa`, single-label intranet names.
//  - blocked_scheme: everything except http(s) (and about:blank): file javascript data blob view-source devtools chrome
//    chrome-extension acira... ; mailto is a send, not a navigation (classified by classify.ts).
// WHATWG URL parsing already normalizes decimal / octal / hex IPv4 forms (http://2130706433/ -> 127.0.0.1).
// Subrequests from agent tabs are only observed (browser-host.observePrivateNetwork): onPrivateNetworkRequest tells the
// runtime to flag the run suspicious (Careful). Navigation blocking lives in the gate (classify -> evaluate).

export type SchemeClass = 'web' | 'mailto' | 'about_blank' | 'blocked'

/** http/https => web; mailto => mailto; about:blank => about_blank; anything else is blocked. */
export function classifyScheme(url: URL): SchemeClass {
  const p = url.protocol
  if (p === 'http:' || p === 'https:') return 'web'
  if (p === 'mailto:') return 'mailto'
  if (p === 'about:' && url.href === 'about:blank') return 'about_blank'
  return 'blocked'
}

function parseIPv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null
}

function privateIPv4(p: number[]): boolean {
  const [a, b, c] = p
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // link-local, cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a >= 224) return true // multicast / reserved / broadcast
  return false
}

/** Parses an IPv6 literal (no brackets) into 8 hextets, or null. */
export function parseIPv6(host: string): number[] | null {
  if (!host.includes(':')) return null
  let h = host
  const zone = h.indexOf('%')
  if (zone >= 0) h = h.slice(0, zone)
  // embedded IPv4 tail
  const tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h)
  if (tail) {
    const v4 = parseIPv4(tail[1])
    if (!v4) return null
    h = h.slice(0, h.length - tail[1].length) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16)
  }
  const dbl = h.split('::')
  if (dbl.length > 2) return null
  const toGroups = (s: string): string[] => (s === '' ? [] : s.split(':'))
  const head = toGroups(dbl[0])
  const rest = dbl.length === 2 ? toGroups(dbl[1]) : []
  let groups: string[]
  if (dbl.length === 2) {
    const fill = 8 - head.length - rest.length
    if (fill < 0) return null
    groups = [...head, ...Array<string>(fill).fill('0'), ...rest]
  } else {
    groups = head
  }
  if (groups.length !== 8) return null
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN))
  return nums.some(Number.isNaN) ? null : nums
}

function privateIPv6(g: number[]): boolean {
  const allZeroTo = (n: number) => g.slice(0, n).every((x) => x === 0)
  if (allZeroTo(7) && (g[7] === 0 || g[7] === 1)) return true // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d, NAT64 64:ff9b::/96
  const embedded = (hi: number, lo: number) => [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]
  if (allZeroTo(5) && g[5] === 0xffff) return privateIPv4(embedded(g[6], g[7]))
  if (allZeroTo(6)) return privateIPv4(embedded(g[6], g[7]))
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return privateIPv4(embedded(g[6], g[7]))
  if (g[0] === 0x2002) return privateIPv4(embedded(g[1], g[2])) // 6to4 carrying a private v4
  return false
}

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.localdomain', '.intranet', '.corp', '.home', '.private'] // ENGINE3: + .corp .home .private (non-public suffixes)

/** `host` as given by URL.hostname (IPv6 may still carry brackets). */
export function hostIsPrivate(rawHost: string): boolean {
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (!host) return true
  if (host === 'localhost') return true
  if (PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return true
  const v4 = parseIPv4(host)
  if (v4) return privateIPv4(v4)
  const v6 = parseIPv6(host)
  if (v6) return privateIPv6(v6)
  // single-label names (printer, intranet, nas) resolve through the local resolver
  if (!host.includes('.')) return true
  return false
}

export function isPrivateNetworkUrl(raw: string | URL): boolean {
  let u: URL
  try {
    u = typeof raw === 'string' ? new URL(raw) : raw
  } catch {
    return false
  }
  if (classifyScheme(u) !== 'web') return false
  return hostIsPrivate(u.hostname)
}

/**
 * SEC-REAL-1 r2: an address the network stack or a resolver returned (127.0.0.1, ::ffff:7f00:1, fe80::1%12). True for every private,
 * loopback, link-local (169.254/16: cloud metadata), CGNAT, unspecified, multicast and mapped / NAT64 / 6to4-private form. Anything that is
 * not an IP literal counts as private (fail closed: the caller asked about an address).
 */
export function addressIsPrivate(raw: string): boolean {
  let ip = String(raw ?? '').trim().toLowerCase()
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1)
  const v4 = parseIPv4(ip)
  if (v4) return privateIPv4(v4)
  const v6 = parseIPv6(ip)
  if (v6) return privateIPv6(v6)
  return true
}

/** True when the host is a name (not an IP literal, not a private-by-name host) whose addresses must be looked up before a decision. */
export function hostNeedsResolution(rawHost: string): boolean {
  let host = String(rawHost ?? '').trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host || hostIsPrivate(host)) return false
  return !parseIPv4(host) && !parseIPv6(host)
}

/**
 * SEC-REAL-1 r2: the host names of the urls (http/https) that resolve to a private address. A resolver failure or timeout counts as "not
 * private" here (the navigation then fails or is caught when it connects: the connect-time check in the shell reports the real address).
 */
export async function privateResolvedHosts(urls: ReadonlyArray<string | undefined>, resolve: (hostname: string) => Promise<string[]>, timeoutMs = 2500): Promise<string[]> {
  const hosts = new Set<string>()
  for (const raw of urls) {
    if (!raw) continue
    try {
      const u = new URL(raw)
      if (classifyScheme(u) === 'web' && hostNeedsResolution(u.hostname)) hosts.add(u.hostname.toLowerCase())
    } catch {
      /* not a URL */
    }
  }
  const out: string[] = []
  for (const host of hosts) {
    let addresses: string[] = []
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      addresses = await Promise.race([resolve(host), new Promise<string[]>((r) => { timer = setTimeout(() => r([]), timeoutMs) })]).finally(() => clearTimeout(timer))
    } catch {
      addresses = []
    }
    if ((addresses ?? []).some((a) => addressIsPrivate(a))) out.push(host)
  }
  return out
}

export interface PrivateNetworkEvent {
  tabId: string
  url: string
  /** SEC-REAL-1 r2: the address the request actually connected to (network stack). */
  ip?: string
  /** SEC-REAL-1 r2: a main-frame (document) response of the tab. */
  mainFrame?: boolean
}

/** SEC-REAL-1 r2: the event is a private-network request: by its connected address when the shell gave one, else by the URL text. */
export function isPrivateNetworkEvent(e: PrivateNetworkEvent): boolean {
  return e.ip ? addressIsPrivate(e.ip) : isPrivateNetworkUrl(e.url)
}

export interface PrivateNetworkObserverDeps {
  /** Run id that owns the tab right now, if any (runtime/tab-registry). */
  runForTab(tabId: string): string | undefined
  /** Mark the run suspicious (flips it to Careful and shows the chip; logs a notice). */
  markSuspicious(runId: string, reason: { tpl: 'private_network_request'; url: string; tabId: string }): void
}

/**
 * Handler for BrowserHost.observePrivateNetwork. Observe-only: the request already happened (or was blocked by the
 * request pipeline); we only escalate the run. The URL is re-checked here so a mis-fired event never flags a run.
 */
export function createPrivateNetworkObserver(deps: PrivateNetworkObserverDeps): (e: PrivateNetworkEvent) => void {
  return (e) => {
    if (!isPrivateNetworkEvent(e)) return
    const runId = deps.runForTab(e.tabId)
    if (!runId) return
    deps.markSuspicious(runId, { tpl: 'private_network_request', url: e.url, tabId: e.tabId })
  }
}

/**
 * Pure form of the observer for hosts that prefer a function over a factory: true when the event was a real
 * private-network request and the run was flagged. (R wires `host.observePrivateNetwork(createPrivateNetworkObserver(...))`.)
 */
export function onPrivateNetworkRequest(e: PrivateNetworkEvent, deps: PrivateNetworkObserverDeps): boolean {
  if (!isPrivateNetworkEvent(e)) return false
  const runId = deps.runForTab(e.tabId)
  if (!runId) return false
  deps.markSuspicious(runId, { tpl: 'private_network_request', url: e.url, tabId: e.tabId })
  return true
}
