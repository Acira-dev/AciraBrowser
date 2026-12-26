// SPDX-License-Identifier: AGPL-3.0-only
// "Browse more connectors": search the OFFICIAL MCP Registry (https://registry.modelcontextprotocol.io, public, no key; shape verified live on
// 2026-11-16). This is browse-only metadata: nothing here connects anything. Adding an entry goes through the ordinary Add-a-connector path
// (`connectors.add`), where the person sees the exact address and confirms it first.
//
// Smithery: its hosted MCP proxy and managed identity shut down on 31 Oct 2026 and its own registry API answered 500 without a key, so it is
// not used as a source. Official-registry entries whose remote lives on `server.smithery.ai` are hidden (that hosting is gone).
//
// A registry entry is a stranger's text: names and descriptions are sanitized and bounded, addresses must be plain https without template
// variables, and only streamable-http remotes are offered (a package that needs `npx` is out of scope here).

import { sanitizeText } from '../../text'
import { IntegrationError, arr, httpJson, isSafeApiUrl, obj, str, type FetchFn } from '../util'

export const REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0/servers'

export interface RegistryHeader {
  name: string
  description: string
  required: boolean
  secret: boolean
}

export interface RegistryEntry {
  /** e.g. `io.github.user/server` */
  id: string
  name: string
  description: string
  version?: string
  url: string
  host: string
  headers: RegistryHeader[]
  repository?: string
}

export interface RegistryPage {
  entries: RegistryEntry[]
  next?: string
}

const clean = (v: unknown, max: number): string => sanitizeText(str(v, max * 2), { max })
const HEADER = /^[A-Za-z0-9-]{1,100}$/

export function parseRegistry(json: unknown): RegistryPage {
  const root = obj(json)
  const entries: RegistryEntry[] = []
  const seen = new Set<string>()
  for (const item of arr(root.servers)) {
    const s = obj(obj(item).server ?? item)
    const id = str(s.name, 200)
    if (!id || seen.has(id)) continue
    const remote = arr(s.remotes)
      .map(obj)
      .find((r) => {
        const type = str(r.type, 40).toLowerCase()
        const u = str(r.url, 2048)
        return (type === 'streamable-http' || type === 'http') && u.startsWith('https://') && !/[{}]/.test(u) && isSafeApiUrl(u)
      })
    if (!remote) continue
    const url = str(remote.url, 2048)
    let host: string
    try {
      host = new URL(url).host
    } catch {
      continue
    }
    if (host === 'server.smithery.ai' || host.endsWith('.smithery.ai')) continue
    const headers: RegistryHeader[] = arr(remote.headers)
      .map(obj)
      .map((h) => ({ name: str(h.name, 100), description: clean(h.description, 200), required: h.isRequired === true, secret: h.isSecret === true }))
      .filter((h) => HEADER.test(h.name))
      .slice(0, 10)
    seen.add(id)
    const repo = str(obj(s.repository).url, 300)
    entries.push({
      id,
      name: clean(s.title ?? id.split('/').pop() ?? id, 80),
      description: clean(s.description, 240),
      ...(str(s.version, 40) ? { version: str(s.version, 40) } : {}),
      url,
      host,
      headers,
      ...(repo.startsWith('https://') ? { repository: repo } : {}),
    })
  }
  const next = str(obj(root.metadata).nextCursor, 300)
  return { entries, ...(next ? { next } : {}) }
}

export async function searchRegistry(o: { q?: string; cursor?: string; limit?: number; fetch?: FetchFn; base?: string; signal?: AbortSignal } = {}): Promise<RegistryPage> {
  const base = o.base ?? REGISTRY_URL
  const limit = Math.min(50, Math.max(1, o.limit ?? 30))
  const qs = new URLSearchParams({ limit: String(limit), version: 'latest' })
  const q = (o.q ?? '').trim().slice(0, 80)
  if (q) qs.set('search', q)
  if (o.cursor) qs.set('cursor', o.cursor.slice(0, 300))
  const res = await httpJson(`${base}?${qs.toString()}`, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.signal ? { signal: o.signal } : {}), timeoutMs: 15_000 })
  if (!res.ok) throw new IntegrationError('registry_unavailable', 'The connector registry is not answering right now.')
  return parseRegistry(res.json)
}
