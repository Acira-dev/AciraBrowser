// SPDX-License-Identifier: AGPL-3.0-only
// The vendor APIs behind the connector platforms, each in two shapes that answer the same interface:
//   direct   the person's OWN key / credentials, called from this computer (never leaves it except to that vendor);
//   broker   Acira Cloud's `connect-broker` (the founder's vendor account; the person only needs to be signed in to Acira).
// Mechanism: Klavis Strata = one MCP server per person (the address is the capability); Pipedream Connect = a hosted "connect link" per app +
// an MCP server per app slug; Composio = a tool-router session per person whose MCP endpoint takes the project key.
// Endpoints below were checked against the vendors' own documentation on 2026-11-16 (see .scratch/builders/I3.md).
// Everything a vendor sends is shape-checked and bounded before anything else sees it; vendor sentences never reach the model or the UI.

import { randomBytes } from 'node:crypto'
import { brokerError, type BrokerPort } from '../broker'
import { IntegrationError, arr, httpJson, isSafeApiUrl, obj, str, type FetchFn } from '../util'

// ---------------------------------------------------------------------------------------------------------------
// Klavis
// ---------------------------------------------------------------------------------------------------------------

export interface KlavisStrata {
  strataServerUrl: string
  addedServers: string[]
  oauthUrls: Record<string, string>
  apiKeyUrls: Record<string, string>
}

export interface KlavisBackend {
  strata(servers: string[], signal?: AbortSignal): Promise<KlavisStrata>
  integrations(signal?: AbortSignal): Promise<Array<{ name: string; isAuthenticated: boolean }>>
  removeServers(servers: string[], signal?: AbortSignal): Promise<void>
  submitApiKey(server: string, apiKey: string, signal?: AbortSignal): Promise<void>
}

function httpsMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(obj(v)).slice(0, 80)) {
    if (typeof val === 'string' && isSafeApiUrl(val) && val.startsWith('https://')) out[k.slice(0, 60)] = val
  }
  return out
}

function parseStrata(json: unknown): KlavisStrata {
  const j = obj(json)
  const url = str(j.strataServerUrl, 2048)
  if (!url || !url.startsWith('https://') || !isSafeApiUrl(url)) throw new IntegrationError('vendor_error', 'The service did not give a usable address.')
  return {
    strataServerUrl: url,
    addedServers: arr(j.addedServers).filter((s): s is string => typeof s === 'string').slice(0, 80),
    oauthUrls: httpsMap(j.oauthUrls),
    apiKeyUrls: httpsMap(j.apiKeyUrls),
  }
}

export function klavisDirect(o: { apiKey: string; userId: string; base?: string; fetch?: FetchFn }): KlavisBackend {
  const base = (o.base ?? 'https://api.klavis.ai').replace(/\/+$/, '')
  const call = async (path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}) => {
    const res = await httpJson(`${base}${path}`, { ...(o.fetch ? { fetch: o.fetch } : {}), headers: { authorization: `Bearer ${o.apiKey}` }, ...init })
    if (res.status === 401 || res.status === 403) throw new IntegrationError('bad_key', 'Klavis did not accept that API key.')
    if (res.status === 429) throw new IntegrationError('rate_limited', 'Klavis is busy. Try again in a moment.')
    if (!res.ok) throw new IntegrationError('vendor_error', 'Klavis could not do that right now.')
    return res
  }
  return {
    async strata(servers, signal) {
      const made = parseStrata((await call('/mcp-server/strata/create', { method: 'POST', body: { userId: o.userId, servers }, ...(signal ? { signal } : {}) })).json)
      const missing = servers.filter((s) => !made.addedServers.includes(s))
      if (missing.length) {
        const sid = new URL(made.strataServerUrl).searchParams.get('strata_id')
        if (sid) await call('/mcp-server/strata/add', { method: 'POST', body: { strataId: sid, servers: missing }, ...(signal ? { signal } : {}) }).catch(() => undefined)
      }
      return made
    },
    async integrations(signal) {
      const j = obj((await call(`/user/${encodeURIComponent(o.userId)}/integrations`, signal ? { signal } : {})).json)
      return arr(j.integrations)
        .map((i) => (typeof i === 'string' ? { name: i, isAuthenticated: false } : { name: str(obj(i).name, 60), isAuthenticated: obj(i).is_authenticated === true || obj(i).isAuthenticated === true }))
        .filter((i) => i.name)
        .slice(0, 200)
    },
    async removeServers(servers, signal) {
      const made = await this.strata(servers, signal)
      const sid = new URL(made.strataServerUrl).searchParams.get('strata_id')
      if (!sid) return
      await call(`/mcp-server/strata/${encodeURIComponent(sid)}/servers?servers=${servers.map(encodeURIComponent).join(',')}`, { method: 'DELETE', ...(signal ? { signal } : {}) })
    },
    async submitApiKey(server, apiKey, signal) {
      const made = await this.strata([server], signal)
      const link = authKeyLink(made, server)
      const instanceId = link ? new URL(link).searchParams.get('instance_id') : null
      if (!instanceId) throw new IntegrationError('not_applicable', 'That app does not use a pasted key.')
      await call('/mcp-server/instance/set-auth', { method: 'POST', body: { instanceId, authData: { api_key: apiKey } }, ...(signal ? { signal } : {}) })
    },
  }
}

function authKeyLink(made: KlavisStrata, server: string): string | undefined {
  return made.apiKeyUrls[server] ?? Object.entries(made.apiKeyUrls).find(([k]) => k.toLowerCase().replace(/[^a-z0-9]/g, '') === server.toLowerCase().replace(/[^a-z0-9]/g, ''))?.[1]
}

export function klavisBroker(broker: BrokerPort): KlavisBackend {
  const need = (res: Awaited<ReturnType<BrokerPort['call']>>) => {
    if (!res.ok) throw brokerError(res)
    return res
  }
  return {
    async strata(servers, signal) {
      return parseStrata(need(await broker.call('/klavis/strata', { method: 'POST', body: { servers }, ...(signal ? { signal } : {}) })).json)
    },
    async integrations(signal) {
      const j = obj(need(await broker.call('/klavis/integrations', signal ? { signal } : {})).json)
      return arr(j.integrations)
        .map((i) => ({ name: str(obj(i).name, 60), isAuthenticated: obj(i).isAuthenticated === true }))
        .filter((i) => i.name)
    },
    async removeServers(servers, signal) {
      need(await broker.call('/klavis/servers', { method: 'DELETE', body: { servers }, ...(signal ? { signal } : {}) }))
    },
    async submitApiKey(server, apiKey, signal) {
      need(await broker.call('/klavis/api-key', { method: 'POST', body: { server, apiKey }, ...(signal ? { signal } : {}) }))
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Pipedream
// ---------------------------------------------------------------------------------------------------------------

export interface PipedreamApp {
  slug: string
  name: string
  description: string
  logo?: string
}

export interface PipedreamAccount {
  id: string
  app: string
  name?: string
  healthy: boolean
}

export interface PipedreamBackend {
  apps(q: string, after?: string, signal?: AbortSignal): Promise<{ apps: PipedreamApp[]; next?: string }>
  connectLink(app: string, signal?: AbortSignal): Promise<{ connectUrl: string; expiresAt?: string }>
  accounts(app?: string, signal?: AbortSignal): Promise<PipedreamAccount[]>
  removeAccount(id: string, signal?: AbortSignal): Promise<void>
  /** How the connector for one app is reached. `headers` are fixed; `fresh()` is read on every request. */
  mcp(app: string): { url: string; headers: Record<string, string>; fresh: () => Promise<Record<string, string> | undefined> }
}

const SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/

function parseApps(json: unknown): { apps: PipedreamApp[]; next?: string } {
  const j = obj(json)
  const apps: PipedreamApp[] = []
  for (const a of arr(j.data ?? j.apps)) {
    const o = obj(a)
    const slug = str(o.name_slug ?? o.slug, 130)
    const name = str(o.name, 120)
    if (!SLUG.test(slug) || !name) continue
    const logo = str(o.img_src ?? o.logo, 500)
    apps.push({ slug, name, description: str(o.description, 240), ...(logo.startsWith('https://') ? { logo } : {}) })
  }
  const next = str(obj(j.page_info).end_cursor ?? j.next, 200)
  return { apps: apps.slice(0, 60), ...(next ? { next } : {}) }
}

function parseAccounts(json: unknown): PipedreamAccount[] {
  const out: PipedreamAccount[] = []
  for (const a of arr(obj(json).data ?? obj(json).accounts)) {
    const o = obj(a)
    const id = str(o.id, 60)
    const app = typeof o.app === 'string' ? o.app : str(obj(o.app).name_slug, 130)
    if (!/^apn_[A-Za-z0-9]+$/.test(id) || !SLUG.test(app)) continue
    const name = str(o.name, 120)
    out.push({ id, app, ...(name ? { name } : {}), healthy: o.healthy !== false })
  }
  return out.slice(0, 200)
}

export interface PipedreamOwnKey {
  clientId: string
  clientSecret: string
  projectId: string
  environment: 'development' | 'production'
}

export const PIPEDREAM_MCP_URL = 'https://remote.mcp.pipedream.net/v3'
const PIPEDREAM_API = 'https://api.pipedream.com'

export function pipedreamDirect(o: { key: PipedreamOwnKey; externalUserId: string; fetch?: FetchFn; now?: () => number; api?: string; mcpUrl?: string }): PipedreamBackend {
  const api = (o.api ?? PIPEDREAM_API).replace(/\/+$/, '')
  const now = o.now ?? Date.now
  let cached: { value: string; exp: number } | undefined
  const token = async (signal?: AbortSignal): Promise<string> => {
    if (cached && cached.exp > now() + 60_000) return cached.value
    const res = await httpJson(`${api}/v1/oauth/token`, { ...(o.fetch ? { fetch: o.fetch } : {}), method: 'POST', body: { grant_type: 'client_credentials', client_id: o.key.clientId, client_secret: o.key.clientSecret }, ...(signal ? { signal } : {}) })
    const t = str(obj(res.json).access_token, 4096)
    if (!res.ok || !t) throw new IntegrationError('bad_key', 'Pipedream did not accept that client id and secret.')
    const ttl = Number(obj(res.json).expires_in)
    cached = { value: t, exp: now() + Math.max(60, Number.isFinite(ttl) ? ttl : 3600) * 1000 }
    return t
  }
  const call = async (path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}) => {
    const t = await token(init.signal)
    const res = await httpJson(`${api}${path}`, { ...(o.fetch ? { fetch: o.fetch } : {}), headers: { authorization: `Bearer ${t}`, 'x-pd-environment': o.key.environment }, ...init })
    if (res.status === 429) throw new IntegrationError('rate_limited', 'Pipedream is busy. Try again in a moment.')
    if (!res.ok) throw new IntegrationError('vendor_error', 'Pipedream could not do that right now.')
    return res
  }
  const project = encodeURIComponent(o.key.projectId)
  return {
    async apps(q, after, signal) {
      const qs = `limit=20&has_actions=true${q ? `&q=${encodeURIComponent(q)}` : ''}${after ? `&after=${encodeURIComponent(after)}` : ''}`
      return parseApps((await call(`/v1/connect/apps?${qs}`, signal ? { signal } : {})).json)
    },
    async connectLink(app, signal) {
      if (!SLUG.test(app)) throw new IntegrationError('invalid', 'Pick an app.')
      const j = obj((await call(`/v1/connect/${project}/tokens`, { method: 'POST', body: { external_user_id: o.externalUserId }, ...(signal ? { signal } : {}) })).json)
      const link = str(j.connect_link_url, 2048)
      if (!link.startsWith('https://') || !isSafeApiUrl(link)) throw new IntegrationError('vendor_error', 'Pipedream did not give a usable link.')
      const u = new URL(link)
      u.searchParams.set('app', app)
      return { connectUrl: u.toString(), ...(str(j.expires_at, 40) ? { expiresAt: str(j.expires_at, 40) } : {}) }
    },
    async accounts(app, signal) {
      return parseAccounts((await call(`/v1/connect/${project}/accounts?external_user_id=${encodeURIComponent(o.externalUserId)}&limit=100${app ? `&app=${encodeURIComponent(app)}` : ''}`, signal ? { signal } : {})).json)
    },
    async removeAccount(id, signal) {
      if (!/^apn_[A-Za-z0-9]+$/.test(id)) throw new IntegrationError('invalid', 'Bad account.')
      const mine = await this.accounts(undefined, signal)
      if (!mine.some((a) => a.id === id)) return
      await call(`/v1/connect/${project}/accounts/${encodeURIComponent(id)}`, { method: 'DELETE', ...(signal ? { signal } : {}) })
    },
    mcp(app) {
      return {
        url: o.mcpUrl ?? PIPEDREAM_MCP_URL,
        headers: { 'x-pd-project-id': o.key.projectId, 'x-pd-environment': o.key.environment, 'x-pd-external-user-id': o.externalUserId, 'x-pd-app-slug': app },
        fresh: async () => ({ authorization: `Bearer ${await token()}` }),
      }
    },
  }
}

export function pipedreamBroker(broker: BrokerPort): PipedreamBackend {
  const need = (res: Awaited<ReturnType<BrokerPort['call']>>) => {
    if (!res.ok) throw brokerError(res)
    return res
  }
  return {
    async apps(q, after, signal) {
      const j = obj(need(await broker.call(`/pipedream/apps?limit=20${q ? `&q=${encodeURIComponent(q)}` : ''}${after ? `&after=${encodeURIComponent(after)}` : ''}`, signal ? { signal } : {})).json)
      return parseApps({ data: arr(j.apps).map((a) => ({ name_slug: obj(a).slug, name: obj(a).name, description: obj(a).description, img_src: obj(a).logo })), page_info: { end_cursor: j.next } })
    },
    async connectLink(app, signal) {
      if (!SLUG.test(app)) throw new IntegrationError('invalid', 'Pick an app.')
      const j = obj(need(await broker.call('/pipedream/connect', { method: 'POST', body: { app }, ...(signal ? { signal } : {}) })).json)
      const link = str(j.connectUrl, 2048)
      if (!link.startsWith('https://') || !isSafeApiUrl(link)) throw new IntegrationError('vendor_error', 'The service did not give a usable link.')
      return { connectUrl: link, ...(str(j.expiresAt, 40) ? { expiresAt: str(j.expiresAt, 40) } : {}) }
    },
    async accounts(app, signal) {
      return parseAccounts({ data: arr(obj(need(await broker.call(`/pipedream/accounts${app ? `?app=${encodeURIComponent(app)}` : ''}`, signal ? { signal } : {})).json).accounts) })
    },
    async removeAccount(id, signal) {
      need(await broker.call(`/pipedream/accounts/${encodeURIComponent(id)}`, { method: 'DELETE', ...(signal ? { signal } : {}) }))
    },
    mcp(app) {
      return { url: broker.mcpUrl('pipedream', app), headers: {}, fresh: async () => {
        const h = await broker.authHeader()
        return h ? { authorization: h } : undefined
      } }
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Composio (bring your own key)
// ---------------------------------------------------------------------------------------------------------------

export interface ComposioSession {
  url: string
  headers: Record<string, string>
}

export async function composioSession(o: { apiKey: string; userId: string; base?: string; fetch?: FetchFn; signal?: AbortSignal }): Promise<ComposioSession> {
  const base = (o.base ?? 'https://backend.composio.dev').replace(/\/+$/, '')
  const res = await httpJson(`${base}/api/v3.1/tool_router/session`, { ...(o.fetch ? { fetch: o.fetch } : {}), method: 'POST', headers: { 'x-api-key': o.apiKey }, body: { user_id: o.userId }, ...(o.signal ? { signal: o.signal } : {}) })
  if (res.status === 401 || res.status === 403) throw new IntegrationError('bad_key', 'Composio did not accept that API key.')
  if (res.status === 429) throw new IntegrationError('rate_limited', 'Composio is busy. Try again in a moment.')
  const mcp = obj(obj(res.json).mcp)
  const url = str(mcp.url, 2048)
  if (!res.ok || !url.startsWith('https://') || !isSafeApiUrl(url)) throw new IntegrationError('vendor_error', 'Composio could not do that right now.')
  // The session's own headers are used as returned (they carry the project key); fall back to the documented x-api-key.
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj(mcp.headers)).slice(0, 10)) if (/^[A-Za-z0-9-]{1,60}$/.test(k) && typeof v === 'string' && v.length < 2000) headers[k] = v
  if (Object.keys(headers).length === 0) headers['x-api-key'] = o.apiKey
  return { url, headers }
}

/** A stable vendor-side user id for a person who brings their own key (never an e-mail address or other personal data). */
export function newExternalUserId(): string {
  return `acira-${randomBytes(9).toString('hex')}`
}
