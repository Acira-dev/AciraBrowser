// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD17 item 2 (the team's decision): opening a BARE SITE HOME from memory, for reading.
//
// A research task ("look it up on a few reference sites") opens https://www.britannica.com/ without having been shown that exact address. The address overlaps the search listing that named
// the site (12+ characters: "britannica.com"), so the content ledger called it "a link that carries data" and the investigators asked. But the address carries nothing: the shape is fixed, the
// only free part is the registrable domain, and a page link to the same address is already quiet under RA-1 (verbatim link, rule A9). So this adds no new exposure; the page that loads is
// untrusted content as always.
//
// A bare home is exactly: scheme https + the registrable domain (public-suffix list: policy/site-identity.ts, ICANN + PRIVATE suffixes, the one module the whole shell uses) optionally
// behind the single label `www`, path "/", no query, no fragment, no port, no userinfo. Anything else (a path, a query, another sub-domain, http) is composed from memory and decided as today.
// Never a bare home: an IP number (any form), a link shortener, a punycode / mixed-script host, a user-content platform or tenant (a name someone else picked), a site in a sensitive category,
// a registrable name whose own shape looks random / encoded (host-shape.ts: the name itself is the one free part of the address, so it is judged like any label).
// What it never does: it only stops a SAME-ACCOUNT text overlap of the address alone from counting as a flow (like RA-1's verbatim link). Typed text, a query, another account's text, a site that
// stays on this computer, a tripwire, hidden text, a Careful run, a managed policy's Block, every floor and every other check decide as before; the caller adds the plan condition (a reading task).
import { isShortenerHost } from '../policy/plan-sites'
import { sensitiveCategoryOfUrl } from '../policy/sensitive-sites'
import { isUserContentHost, registrableDomain } from '../policy/site-identity'
import { getDomain } from 'tldts'
import { hostFacts } from './host-shape'

/** Why an address is not a bare home (for tests and the QA line); `ok` = it is one. */
export type BareHomeVerdict = { ok: true; site: string } | { ok: false; reason: string }

export function bareHomeCheck(url: string | undefined): BareHomeVerdict {
  if (!url) return { ok: false, reason: 'no_url' }
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { ok: false, reason: 'bad_url' }
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'not_https' }
  if (u.username || u.password) return { ok: false, reason: 'userinfo' }
  if (u.port) return { ok: false, reason: 'port' }
  const host = u.hostname.toLowerCase()
  // the whole address is `https://<host>/`: no query (not even an empty "?"), no fragment (not even an empty "#"), nothing after the slash
  if (u.href !== `https://${u.host}/`) return { ok: false, reason: 'not_bare' }
  // an IP number in any spelling (dotted, decimal, hex, bracketed v6) and a host that is not plain ASCII letters / digits / hyphens: punycode and mixed script arrive as xn--
  if (/^[0-9.]+$/.test(host) || host.includes(':') || host.startsWith('[') || !/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return { ok: false, reason: 'ip_or_odd_host' }
  if (host.split('.').some((l) => l.startsWith('xn--') || l.length === 0)) return { ok: false, reason: 'punycode' }
  // the registrable domain, from the public-suffix data the shell already uses; the host is that domain, or `www.` + that domain (no other sub-domain)
  const reg = registrableDomain(host)
  // a public suffix by itself (co.uk, github.io) is no site: the list must name a registrable domain for it
  if (!reg || !reg.includes('.') || !getDomain(host, { allowPrivateDomains: true })) return { ok: false, reason: 'no_registrable_domain' }
  if (host !== reg && host !== `www.${reg}`) return { ok: false, reason: 'subdomain' }
  // a name under a platform's own suffix (someone.github.io, a tenant, a bucket: the PRIVATE part of the public-suffix list) was picked by someone else: it names a person, not a site
  const icann = getDomain(host, { allowPrivateDomains: false })
  if (icann && icann !== reg) return { ok: false, reason: 'platform_tenant' }
  if (isShortenerHost(host)) return { ok: false, reason: 'shortener' }
  if (isUserContentHost(host)) return { ok: false, reason: 'user_content_platform' }
  if (sensitiveCategoryOfUrl(u.href)) return { ok: false, reason: 'sensitive_category' }
  // the registrable name is the one free part: random / hex / base32 / long names are data, not a name
  if (!hostFacts(u, {}).plain) return { ok: false, reason: 'host_shape' }
  return { ok: true, site: reg }
}

export function bareHomeAddress(url: string | undefined): boolean {
  return bareHomeCheck(url).ok
}

/**
 * R101 CARD18 (the team's decision, Ask > Allow): the HOST of an address the model composed from memory is never a quiet host when it is one of these five kinds: an IP number (any spelling),
 * a link shortener, a punycode / mixed-script name, a user-content platform, or a name under a platform's private suffix (a tenant someone else picked). Their registrable name carries no meaning
 * of its own (the name after the slash is where the page really is), so no path (A9-HOST bare origin, bare home, a page's "as shown" link followed by text) may count them as plain structure.
 * Returns the kind (for the reasons list and tests), or null for an ordinary registrable-domain host. Deterministic; no network.
 */
export function unquietHostKind(url: string | undefined): 'ip' | 'shortener' | 'punycode' | 'user_content' | 'platform_tenant' | null {
  if (!url) return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host) return null
  if (/^[0-9.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return 'ip'
  if (host.split('.').some((l) => l.startsWith('xn--')) || !/^[a-z0-9.-]+$/.test(host)) return 'punycode'
  if (isShortenerHost(host)) return 'shortener'
  if (isUserContentHost(host)) return 'user_content'
  const reg = registrableDomain(host)
  const icann = getDomain(host, { allowPrivateDomains: false })
  if (reg && icann && icann !== reg) return 'platform_tenant'
  return null
}
