// SPDX-License-Identifier: AGPL-3.0-only
// URL validation shared by navigate / tabs(open) / download. The agent may only load http(s) pages: no
// javascript:, file:, data:, blob:, view-source:, chrome:/devtools:/about:/acira internal schemes. The policy
// layer applies the same floor (security doc rule 5); the tools enforce it again because they are the last
// line before CDP.

import { CdpToolError } from '../cdp/errors'

export interface ParsedUrl {
  url: URL
  href: string
}

/** Last labels that are file endings, not top-level domains: "report.pdf" and "index.html" are paths relative to the page, never sites. */
const FILE_ENDINGS = new Set(['html', 'htm', 'xhtml', 'php', 'asp', 'aspx', 'jsp', 'cgi', 'js', 'mjs', 'css', 'json', 'xml', 'txt', 'md', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'csv', 'zip', 'gz', 'tar', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'mp3', 'mp4', 'wav', 'avi', 'mov'])

/**
 * REVIEW H5 (19 Dec 2026): an address written without its scheme ("reddit.com/r/agentbrowsers") is a site, so it gets https://. Before, `new URL("reddit.com/r/x", base)` made a made-up path on the page the tab showed
 * (https://news.ycombinator.com/reddit.com/r/x) and, from a blank tab, failed as "Not a valid URL". Only the shape host.tld[:port][/path|?query|#fragment] counts, with a real top-level label (letters, not a file ending
 * such as .pdf / .html); a path, a file name, a query or a fragment on its own, an IP address and every address that already has a scheme are left exactly as they were.
 */
export function withDefaultScheme(input: string): string {
  const t = input.trim()
  const m = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{1,5})?(?:[/?#]|$)/i.exec(t)
  if (!m) return t
  const tld = m[1]!.toLowerCase().split('.').pop() ?? ''
  if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{1,40})$/.test(tld) || FILE_ENDINGS.has(tld)) return t
  return `https://${t}`
}

/** Resolves `input` (absolute, or relative to `base`) and returns it when it is http/https; otherwise throws. */
export function parseWebUrl(input: string, base?: string): ParsedUrl {
  let url: URL
  try {
    const text = withDefaultScheme(input)
    url = base ? new URL(text, base) : new URL(text)
  } catch {
    throw new CdpToolError('invalid_args', `Not a valid URL: ${input.slice(0, 200)}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CdpToolError(
      'blocked_by_policy',
      `Only http and https pages can be opened by the agent (refused ${url.protocol}).`,
    )
  }
  if (url.username || url.password) {
    throw new CdpToolError(
      'blocked_by_policy',
      'URLs with embedded credentials are not allowed.',
    )
  }
  return { url, href: url.href }
}

/** Best-effort absolute URL for facts: never throws, so the policy layer can still see (and block) odd schemes. */
export function lenientAbsoluteUrl(input: string, base?: string): string {
  try {
    const text = withDefaultScheme(input)
    return (base ? new URL(text, base) : new URL(text)).href
  } catch {
    return input.trim().slice(0, 2048)
  }
}
