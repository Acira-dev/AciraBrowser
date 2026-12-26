// SPDX-License-Identifier: AGPL-3.0-only
// Connector PLATFORMS: "connect many apps at once" providers. Each platform ends in ordinary MCP connector rows (mcp/client.ts), so everything
// that already protects connectors applies unchanged: the exact address is shown and confirmed before the first start, tool lists are pinned
// (SC-02 rug-pull check), every call goes through the dispatcher gate with its arguments in the facts, results are untrusted text.
//
//   klavis     one Strata MCP server per person (Gmail, Calendar, Slack, Notion, GitHub ...). Managed (Acira Cloud holds the Klavis account) or the
//              person's own Klavis API key.
//   pipedream  Pipedream Connect, 3,000+ apps, one connector per app. Managed (Acira Cloud proxies MCP and pins the vendor user id to the signed-in
//              person) or the person's own Pipedream client.
//   composio   the person's own Composio API key (its MCP endpoint is authorised by the project key itself, so there is no safe managed mode).
//   zapier     handled by the Zapier MCP tile of the Apps catalog (personal address); listed here so it is discoverable next to the others.
//
// Nothing in this file executes a tool, opens a page by itself, or holds a vendor secret outside a SecretBox cipher.

import type { SecretBox, Store } from '../../../contracts'
import { ConnectorError, type ConnectorManager, type ConnectorRow, type ConnectorView, type DynamicHeaders } from '../../client'
import { systemClock, type Clock, type Logger } from '../../ports'
import { createBroker, dailyLimitError, parseDailyLimit, type BrokerPort } from '../broker'
import { SecretStore } from '../secrets'
import { IntegrationError, type FetchFn, safeMessage } from '../util'
import { KLAVIS_APPS, authUrlFor, klavisApp } from './klavis-catalog'
import {
  composioSession,
  klavisBroker,
  klavisDirect,
  newExternalUserId,
  pipedreamBroker,
  pipedreamDirect,
  type KlavisBackend,
  type PipedreamBackend,
  type PipedreamOwnKey,
} from './vendors'

export type PlatformId = 'klavis' | 'pipedream' | 'composio' | 'zapier'
export type PlatformMode = 'managed' | 'own_key'

export interface PlatformRow {
  id: string
  kind: 'platform'
  platform: PlatformId
  mode: PlatformMode
  /** SecretBox cipher of {apiKey?, pipedream?}. */
  secret?: string
  /** The vendor-side user id (own key only; managed derives it from the Acira session on the server). */
  externalUserId?: string
  /** Apps the person asked for (Klavis) or connected (Pipedream). */
  apps: string[]
  /** app key -> connector id (Pipedream per app; Klavis/Composio use key `*`). */
  connectors: Record<string, string>
  createdAt: number
  updatedAt: number
}

export interface PlatformAppView {
  key: string
  name: string
  description?: string
  connected: boolean
  /** The person pressed Connect and the vendor page is (or was) open. */
  waiting?: boolean
  needsKey?: boolean
}

export interface PlatformField {
  key: string
  label: string
  secret: boolean
  placeholder?: string
}

export interface PlatformView {
  id: PlatformId
  name: string
  tagline: string
  scale: string
  helpUrl: string
  managed: { available: boolean; reason?: 'sign_in' | 'not_configured' | 'cloud_off' }
  ownKey: { supported: boolean; fields: PlatformField[] }
  connected: boolean
  mode?: PlatformMode
  apps: PlatformAppView[]
  /** The connector(s) this platform made: the panel shows their exact address and the confirm button. */
  connectors: ConnectorView[]
  secretsInMemoryOnly: boolean
  /** Use the Apps catalog tile of this id instead (Zapier). */
  catalogId?: string
  note?: string
}

const INFO: Record<PlatformId, Pick<PlatformView, 'name' | 'tagline' | 'scale' | 'helpUrl' | 'note'> & { fields: PlatformField[] }> = {
  klavis: {
    name: 'Klavis Strata',
    tagline: 'Gmail, Calendar, Docs, Sheets, Drive, Slack, Notion, GitHub, Linear and more in one connection.',
    scale: '45+ apps, OAuth in one click',
    helpUrl: 'https://www.klavis.ai',
    note: 'Klavis sees what the agent asks it to do in these apps. Every action still asks you first.',
    fields: [{ key: 'apiKey', label: 'Your Klavis API key', secret: true, placeholder: 'klavis-…' }],
  },
  pipedream: {
    name: 'Pipedream Connect',
    tagline: 'Search thousands of apps, connect the ones you use, and let the agent act in them.',
    scale: '3,000+ apps',
    helpUrl: 'https://pipedream.com/connect',
    note: 'Pipedream stores the sign-in for each app. Disconnect removes it there too.',
    fields: [
      { key: 'clientId', label: 'Pipedream OAuth client id', secret: false },
      { key: 'clientSecret', label: 'Pipedream OAuth client secret', secret: true },
      { key: 'projectId', label: 'Project id', secret: false, placeholder: 'proj_…' },
    ],
  },
  composio: {
    name: 'Composio',
    tagline: 'One connection to 1,500+ apps; the agent asks Composio to authorise an app the first time it needs it.',
    scale: '1,500+ apps',
    helpUrl: 'https://docs.composio.dev',
    note: 'Bring your own Composio API key. Acira does not offer a managed Composio connection.',
    fields: [{ key: 'apiKey', label: 'Your Composio API key', secret: true }],
  },
  zapier: {
    name: 'Zapier MCP',
    tagline: 'Actions from your own Zapier account, thousands of apps.',
    scale: '7,000+ apps',
    helpUrl: 'https://mcp.zapier.com',
    note: 'Create a Zapier MCP server on zapier.com, then add it with the Zapier MCP tile in Apps.',
    fields: [],
  },
}

export interface PlatformManagerDeps {
  store: Store
  secrets?: SecretBox
  connectors: ConnectorManager
  broker?: BrokerPort
  /** Opens an https page in an Acira tab (a vendor's connect page). */
  openUrl?: (url: string) => void | Promise<void>
  fetch?: FetchFn
  clock?: Clock
  log?: Logger
  /** Test seams: vendor backends. */
  klavis?: (row: PlatformRow, key: { apiKey?: string }) => KlavisBackend
  pipedream?: (row: PlatformRow, key: { pipedream?: PipedreamOwnKey }) => PipedreamBackend
}

interface PlatformSecret {
  apiKey?: string
  pipedream?: PipedreamOwnKey
}

const rowId = (p: PlatformId): string => `platform:${p}`
const CATALOG_TAG = 'platform'
export const platformCatalogId = (p: PlatformId): string => `${CATALOG_TAG}:${p}`
const SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/

export class PlatformManager {
  private readonly secrets: SecretStore
  private readonly clock: Clock
  private readonly broker: BrokerPort
  /** Vendor links the person asked for, kept in memory only (they expire; they are never persisted or shown). */
  private readonly links = new Map<string, { url: string; at: number }>()
  private readonly waiting = new Map<string, number>()
  private statusCache: { at: number; value: { pipedream: boolean; klavis: boolean } } | undefined
  private readonly backends = new Map<string, KlavisBackend | PipedreamBackend>()

  constructor(private readonly deps: PlatformManagerDeps) {
    this.secrets = new SecretStore(deps.secrets)
    this.clock = deps.clock ?? systemClock
    this.broker = deps.broker ?? createBroker({})
  }

  private repo() {
    return this.deps.store.repo<PlatformRow>('integrations')
  }

  private row(p: PlatformId): PlatformRow | undefined {
    const r = this.repo().get(rowId(p))
    return r && r.kind === 'platform' ? r : undefined
  }

  private secretOf(row: PlatformRow): PlatformSecret {
    return this.secrets.open<PlatformSecret>(row.id, row.secret) ?? {}
  }

  private save(row: PlatformRow, secret?: PlatformSecret): PlatformRow {
    const next: PlatformRow = { ...row, updatedAt: this.clock.now() }
    if (secret !== undefined) {
      const cipher = this.secrets.seal(next.id, secret)
      if (cipher) next.secret = cipher
      else delete next.secret
    }
    this.repo().put(next)
    this.backends.delete(next.id)
    return next
  }

  // ---- backends ---------------------------------------------------------------------------------------------------

  private klavisBackend(row: PlatformRow): KlavisBackend {
    const hit = this.backends.get(row.id)
    if (hit) return hit as KlavisBackend
    const s = this.secretOf(row)
    const b = this.deps.klavis
      ? this.deps.klavis(row, s)
      : row.mode === 'managed'
        ? klavisBroker(this.broker)
        : klavisDirect({ apiKey: s.apiKey ?? '', userId: row.externalUserId ?? 'acira', ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}) })
    this.backends.set(row.id, b)
    return b
  }

  private pipedreamBackend(row: PlatformRow): PipedreamBackend {
    const hit = this.backends.get(row.id)
    if (hit) return hit as PipedreamBackend
    const s = this.secretOf(row)
    const b = this.deps.pipedream
      ? this.deps.pipedream(row, s)
      : row.mode === 'managed'
        ? pipedreamBroker(this.broker)
        : pipedreamDirect({ key: s.pipedream ?? { clientId: '', clientSecret: '', projectId: '', environment: 'production' }, externalUserId: row.externalUserId ?? 'acira', ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}) })
    this.backends.set(row.id, b)
    return b
  }

  /** What the connector manager asks before every MCP request of a connector this module made (see ConnectorManagerDeps.dynamicHeaders). */
  dynamicHeaders(row: ConnectorRow): DynamicHeaders | undefined {
    if (row.catalogId !== platformCatalogId('pipedream')) return undefined
    const pr = this.row('pipedream')
    if (!pr) return undefined
    const app = Object.entries(pr.connectors).find(([, id]) => id === row.id)?.[0]
    if (!app) return undefined
    const managed = pr.mode === 'managed'
    const fresh: DynamicHeaders = async () => {
      // Acira's daily allowance for managed connectors is used up and has not reset: no request, no header (the connector manager answers 429 from memory)
      const wait = managed ? this.broker.limited() : undefined
      if (wait) throw dailyLimitError(wait)
      return this.pipedreamBackend(pr).mcp(app).fresh()
    }
    // a 429 the proxy sent for a connector call: remember it, so nothing more is sent before it resets and the panel can say so
    fresh.onResponse = async (res) => {
      if (!managed) return
      const hit = parseDailyLimit(await res.json().catch(() => undefined))
      if (hit) this.broker.noteLimit(hit)
    }
    return fresh
  }

  // ---- status of the managed side -------------------------------------------------------------------------------------

  private async managedStatus(): Promise<{ pipedream: boolean; klavis: boolean } | undefined> {
    if (!this.broker.configured) return undefined
    if (this.statusCache && this.clock.now() - this.statusCache.at < 60_000) return this.statusCache.value
    try {
      const res = await this.broker.status()
      if (!res.ok) return undefined
      const j = res.json as { pipedream?: unknown; klavis?: unknown } | undefined
      const value = { pipedream: j?.pipedream === true, klavis: j?.klavis === true }
      this.statusCache = { at: this.clock.now(), value }
      return value
    } catch {
      return undefined
    }
  }

  private managedFor(p: PlatformId, status: { pipedream: boolean; klavis: boolean } | undefined): PlatformView['managed'] {
    if (p === 'composio' || p === 'zapier') return { available: false, reason: 'not_configured' }
    if (!this.broker.configured) return { available: false, reason: 'cloud_off' }
    if (!status || !status[p]) return { available: false, reason: 'not_configured' }
    if (!this.broker.signedIn()) return { available: false, reason: 'sign_in' }
    return { available: true }
  }

  // ---- view -----------------------------------------------------------------------------------------------------------

  async list(): Promise<PlatformView[]> {
    const status = await this.managedStatus()
    return (['klavis', 'pipedream', 'composio', 'zapier'] as PlatformId[]).map((p) => this.view(p, status))
  }

  private connectorViews(row: PlatformRow | undefined): ConnectorView[] {
    if (!row) return []
    return Object.values(row.connectors)
      .map((id) => this.deps.connectors.get(id))
      .filter((v): v is ConnectorView => !!v)
  }

  private view(p: PlatformId, status: { pipedream: boolean; klavis: boolean } | undefined): PlatformView {
    const info = INFO[p]
    const row = this.row(p)
    const apps = this.appViews(p, row)
    return {
      id: p,
      name: info.name,
      tagline: info.tagline,
      scale: info.scale,
      helpUrl: info.helpUrl,
      managed: this.managedFor(p, status),
      ownKey: { supported: p !== 'zapier', fields: info.fields },
      connected: !!row,
      ...(row ? { mode: row.mode } : {}),
      apps,
      connectors: this.connectorViews(row),
      secretsInMemoryOnly: !this.secrets.onDisk && !!row && row.mode === 'own_key',
      ...(p === 'zapier' ? { catalogId: 'zapier' } : {}),
      ...(info.note ? { note: info.note } : {}),
    }
  }

  private appViews(p: PlatformId, row: PlatformRow | undefined): PlatformAppView[] {
    if (p === 'klavis') {
      const wanted = new Set(row?.apps ?? [])
      return KLAVIS_APPS.map((a) => ({
        key: a.name,
        name: a.name,
        description: a.description,
        connected: !!row && wanted.has(a.name) && this.authed.get(row.id)?.has(a.name) === true,
        ...(this.waiting.has(`klavis:${a.name}`) ? { waiting: true } : {}),
      }))
    }
    if (p === 'pipedream' && row) {
      return Object.keys(row.connectors).map((slug) => ({ key: slug, name: slug, connected: true }))
    }
    return []
  }

  /** Klavis apps the vendor reports as signed in, per platform row (refreshed by `status`). */
  private readonly authed = new Map<string, Set<string>>()

  // ---- connect / disconnect ---------------------------------------------------------------------------------------------

  private requireManaged(p: 'klavis' | 'pipedream'): void {
    if (!this.broker.configured) throw new IntegrationError('cloud_unavailable', 'Acira Cloud is not set up in this build. Paste your own key instead.')
    if (!this.broker.signedIn()) throw new IntegrationError('not_signed_in', 'Sign in to Acira first, or paste your own key.')
    if (this.statusCache && this.statusCache.value[p] === false) throw new IntegrationError('not_configured', 'This connection is not available on Acira right now. Paste your own key instead.')
  }

  /** Create (or update the credentials of) a platform connection. For own-key platforms the credentials are checked with one harmless call first. */
  async connect(input: { platform: PlatformId; mode: PlatformMode; apiKey?: string; clientId?: string; clientSecret?: string; projectId?: string; environment?: 'development' | 'production' }): Promise<PlatformView> {
    const p = input.platform
    if (p === 'zapier') throw new IntegrationError('use_catalog', 'Add Zapier with the Zapier MCP tile in Apps.')
    if (p === 'composio' && input.mode === 'managed') throw new IntegrationError('own_key_only', 'Composio needs your own API key.')
    if (input.mode === 'managed') {
      this.requireManaged(p as 'klavis' | 'pipedream')
      const existing = this.row(p)
      if (existing && existing.mode !== 'managed') await this.disconnect(p)
      const row = this.row(p) ?? { id: rowId(p), kind: 'platform' as const, platform: p, mode: 'managed' as const, apps: [], connectors: {}, createdAt: this.clock.now(), updatedAt: this.clock.now() }
      this.save(row, {})
      return this.view(p, await this.managedStatus())
    }
    // own key
    const before = this.row(p)
    if (before && before.mode !== 'own_key') await this.disconnect(p)
    const prev = this.row(p)
    const externalUserId = prev?.externalUserId ?? newExternalUserId()
    const secret: PlatformSecret = {}
    if (p === 'pipedream') {
      const clientId = (input.clientId ?? '').trim()
      const clientSecret = (input.clientSecret ?? '').trim()
      const projectId = (input.projectId ?? '').trim()
      if (!clientId || !clientSecret || !/^proj_[A-Za-z0-9]+$/.test(projectId)) throw new IntegrationError('invalid', 'Enter the client id, the client secret and the project id (it starts with proj_).')
      secret.pipedream = { clientId, clientSecret, projectId, environment: input.environment === 'development' ? 'development' : 'production' }
    } else {
      const key = (input.apiKey ?? '').trim()
      if (!key || key.length > 500) throw new IntegrationError('invalid', 'Paste your API key.')
      secret.apiKey = key
    }
    const draft: PlatformRow = { id: rowId(p), kind: 'platform', platform: p, mode: 'own_key', externalUserId, apps: prev?.apps ?? [], connectors: prev?.connectors ?? {}, createdAt: prev?.createdAt ?? this.clock.now(), updatedAt: this.clock.now() }
    // Stored first (the backends read it), then proven with one harmless call; a bad key rolls back to what was there before.
    const saved = this.save(draft, secret)
    try {
      if (p === 'klavis') await this.klavisBackend(saved).integrations()
      else if (p === 'pipedream') await this.pipedreamBackend(saved).apps('')
      else if (p === 'composio') await this.connectComposio(saved)
    } catch (e) {
      if (!prev) {
        this.repo().delete(saved.id)
        this.secrets.forget(saved.id)
      } else this.save(prev, this.secretOf(prev))
      throw e
    }
    return this.view(p, await this.managedStatus())
  }

  // ---- Klavis ----------------------------------------------------------------------------------------------------------

  /** Make (or extend) the person's Strata with these apps; returns the sign-in links (kept in memory; open them with `openLink`). */
  async klavisConnectApps(apps: string[]): Promise<{ platform: PlatformView; links: Array<{ app: string; kind: 'oauth' | 'api_key'; ready: boolean }> }> {
    const row = this.row('klavis')
    if (!row) throw new IntegrationError('not_connected', 'Connect Klavis first.')
    const names = [...new Set(apps.map((a) => klavisApp(a)?.name).filter((n): n is string => !!n))].slice(0, 30)
    if (names.length === 0) throw new IntegrationError('invalid', 'Pick at least one app.')
    const made = await this.klavisBackend(row).strata(names)
    // One connector: the Strata address is the whole credential. New apps change only the secret part of it.
    let connectorId = row.connectors['*']
    if (connectorId && this.deps.connectors.get(connectorId)) {
      await this.deps.connectors.replaceSecretAddress(connectorId, made.strataServerUrl)
    } else {
      connectorId = this.deps.connectors.add({ name: 'klavis', transport: 'http', url: made.strataServerUrl, secretUrl: true, catalogId: platformCatalogId('klavis'), trustReads: false }).id
    }
    const links: Array<{ app: string; kind: 'oauth' | 'api_key'; ready: boolean }> = []
    for (const app of names) {
      const oauth = authUrlFor(made.oauthUrls, app)
      const key = authUrlFor(made.apiKeyUrls, app)
      const url = oauth ?? key
      if (url) {
        this.links.set(`klavis:${app}`, { url, at: this.clock.now() })
        this.waiting.set(`klavis:${app}`, this.clock.now())
        links.push({ app, kind: oauth ? 'oauth' : 'api_key', ready: true })
      } else links.push({ app, kind: 'oauth', ready: false })
    }
    this.save({ ...row, apps: [...new Set([...row.apps, ...names])], connectors: { ...row.connectors, '*': connectorId } })
    await this.klavisStatus().catch(() => undefined)
    return { platform: this.view('klavis', await this.managedStatus()), links }
  }

  /** Is this Klavis app already set up (asked for / signed in) for the person? Used by the nudges to stay quiet. */
  klavisHas(app: string): boolean {
    const row = this.row('klavis')
    const name = klavisApp(app)?.name
    return !!row && !!name && (row.apps.includes(name) || this.authed.get(row.id)?.has(name) === true)
  }

  /** Re-reads which apps the vendor reports as signed in. */
  async klavisStatus(): Promise<PlatformView> {
    const row = this.row('klavis')
    if (!row) throw new IntegrationError('not_connected', 'Connect Klavis first.')
    const list = await this.klavisBackend(row).integrations()
    const ok = new Set(list.filter((i) => i.isAuthenticated).map((i) => klavisApp(i.name)?.name ?? i.name))
    this.authed.set(row.id, ok)
    for (const a of ok) {
      this.waiting.delete(`klavis:${a}`)
    }
    return this.view('klavis', await this.managedStatus())
  }

  async klavisSubmitKey(app: string, apiKey: string): Promise<PlatformView> {
    const row = this.row('klavis')
    if (!row) throw new IntegrationError('not_connected', 'Connect Klavis first.')
    const name = klavisApp(app)?.name
    if (!name) throw new IntegrationError('invalid', 'Pick an app.')
    if (!apiKey.trim() || apiKey.length > 4096) throw new IntegrationError('invalid', 'Paste the key for that app.')
    await this.klavisBackend(row).submitApiKey(name, apiKey.trim())
    this.links.delete(`klavis:${name}`)
    this.waiting.delete(`klavis:${name}`)
    return this.klavisStatus()
  }

  async klavisRemoveApp(app: string): Promise<PlatformView> {
    const row = this.row('klavis')
    if (!row) throw new IntegrationError('not_connected', 'Connect Klavis first.')
    const name = klavisApp(app)?.name
    if (!name) throw new IntegrationError('invalid', 'Pick an app.')
    await this.klavisBackend(row).removeServers([name])
    this.authed.get(row.id)?.delete(name)
    this.links.delete(`klavis:${name}`)
    this.save({ ...row, apps: row.apps.filter((a) => a !== name) })
    return this.view('klavis', await this.managedStatus())
  }

  // ---- Pipedream -------------------------------------------------------------------------------------------------------

  async pipedreamApps(q: string, after?: string): Promise<{ apps: Array<{ slug: string; name: string; description: string; logo?: string; connected: boolean }>; next?: string }> {
    const row = this.row('pipedream')
    if (!row) throw new IntegrationError('not_connected', 'Connect Pipedream first.')
    const out = await this.pipedreamBackend(row).apps(q.slice(0, 80), after)
    return { apps: out.apps.map((a) => ({ ...a, connected: !!row.connectors[a.slug] })), ...(out.next ? { next: out.next } : {}) }
  }

  /** The person pressed Connect on one app: open Pipedream's hosted connect page (kept to this action; the link is not stored). */
  async pipedreamConnectApp(app: string): Promise<{ opened: boolean }> {
    const row = this.row('pipedream')
    if (!row) throw new IntegrationError('not_connected', 'Connect Pipedream first.')
    if (!SLUG.test(app)) throw new IntegrationError('invalid', 'Pick an app.')
    const link = await this.pipedreamBackend(row).connectLink(app)
    this.waiting.set(`pipedream:${app}`, this.clock.now())
    if (!this.deps.openUrl) return { opened: false }
    await this.deps.openUrl(link.connectUrl)
    return { opened: true }
  }

  /** Checks whether the vendor now has an account for this app; if so the connector for it is created (and waits for the person's OK). */
  async pipedreamStatus(app: string): Promise<{ connected: boolean; connector?: ConnectorView; platform: PlatformView }> {
    const row = this.row('pipedream')
    if (!row) throw new IntegrationError('not_connected', 'Connect Pipedream first.')
    if (!SLUG.test(app)) throw new IntegrationError('invalid', 'Pick an app.')
    const be = this.pipedreamBackend(row)
    const accounts = await be.accounts(app)
    if (accounts.length === 0) {
      return { connected: !!row.connectors[app], platform: this.view('pipedream', await this.managedStatus()) }
    }
    this.waiting.delete(`pipedream:${app}`)
    let id = row.connectors[app]
    if (!id || !this.deps.connectors.get(id)) {
      const m = be.mcp(app)
      id = this.deps.connectors.add({ name: `pipedream-${app}`, transport: 'http', url: m.url, headers: m.headers, catalogId: platformCatalogId('pipedream'), trustReads: false }).id
    }
    this.save({ ...row, apps: [...new Set([...row.apps, app])], connectors: { ...row.connectors, [app]: id } })
    const connector = this.deps.connectors.get(id)
    return { connected: true, ...(connector ? { connector } : {}), platform: this.view('pipedream', await this.managedStatus()) }
  }

  async pipedreamRemoveApp(app: string): Promise<PlatformView> {
    const row = this.row('pipedream')
    if (!row) throw new IntegrationError('not_connected', 'Connect Pipedream first.')
    if (!SLUG.test(app)) throw new IntegrationError('invalid', 'Pick an app.')
    const be = this.pipedreamBackend(row)
    // The vendor-side sign-in goes first: a connector row without its account would only fail later.
    for (const a of await be.accounts(app)) await be.removeAccount(a.id)
    const id = row.connectors[app]
    if (id) await this.deps.connectors.remove(id).catch(() => undefined)
    const connectors = { ...row.connectors }
    delete connectors[app]
    this.save({ ...row, apps: row.apps.filter((a) => a !== app), connectors })
    return this.view('pipedream', await this.managedStatus())
  }

  // ---- Composio ---------------------------------------------------------------------------------------------------------

  private async connectComposio(row: PlatformRow): Promise<void> {
    const key = this.secretOf(row).apiKey ?? ''
    const s = await composioSession({ apiKey: key, userId: row.externalUserId ?? 'acira', ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}) })
    let id = row.connectors['*']
    if (id && this.deps.connectors.get(id)) {
      await this.deps.connectors.replaceSecretAddress(id, s.url, s.headers)
    } else {
      id = this.deps.connectors.add({ name: 'composio', transport: 'http', url: s.url, secretUrl: true, headers: s.headers, catalogId: platformCatalogId('composio'), trustReads: false }).id
    }
    this.save({ ...row, connectors: { ...row.connectors, '*': id } })
  }

  // ---- disconnect ------------------------------------------------------------------------------------------------------

  /** Removes the platform's connectors and forgets its credentials. Pipedream accounts are removed at the vendor too (best effort). */
  async disconnect(p: PlatformId): Promise<PlatformView> {
    const row = this.row(p)
    if (row) {
      if (p === 'pipedream') {
        try {
          const be = this.pipedreamBackend(row)
          for (const app of Object.keys(row.connectors)) for (const a of await be.accounts(app)) await be.removeAccount(a.id)
        } catch (e) {
          this.deps.log?.('warn', 'platform disconnect: vendor accounts not removed', { platform: p, error: safeMessage(e) })
        }
      }
      if (p === 'klavis' && row.apps.length) {
        try {
          await this.klavisBackend(row).removeServers(row.apps)
        } catch {
          /* the Strata address is dropped below either way */
        }
      }
      for (const id of Object.values(row.connectors)) await this.deps.connectors.remove(id).catch(() => undefined)
      this.repo().delete(row.id)
      this.secrets.forget(row.id)
      this.backends.delete(row.id)
      this.authed.delete(row.id)
    }
    for (const k of [...this.links.keys()]) if (k.startsWith(`${p}:`)) this.links.delete(k)
    for (const k of [...this.waiting.keys()]) if (k.startsWith(`${p}:`)) this.waiting.delete(k)
    return this.view(p, await this.managedStatus())
  }

  /** Opens the sign-in page the vendor gave for one app (only a link made in this session, only on the person's click). */
  async openLink(p: PlatformId, app: string): Promise<{ opened: boolean }> {
    const l = this.links.get(`${p}:${app}`)
    if (!l || this.clock.now() - l.at > 30 * 60_000) throw new IntegrationError('expired', 'That link has expired. Press Connect again.')
    if (!this.deps.openUrl) return { opened: false }
    await this.deps.openUrl(l.url)
    return { opened: true }
  }

  // ---- housekeeping ----------------------------------------------------------------------------------------------------

  /** A connector that was removed in the Connectors screen: forget it here so the platform does not point at a dead id. */
  forgetConnector(connectorId: string): void {
    for (const p of ['klavis', 'pipedream', 'composio'] as PlatformId[]) {
      const row = this.row(p)
      if (!row) continue
      const key = Object.entries(row.connectors).find(([, id]) => id === connectorId)?.[0]
      if (key === undefined) continue
      const connectors = { ...row.connectors }
      delete connectors[key]
      this.save({ ...row, connectors })
    }
  }
}

/** Used by the IPC layer to turn an expected failure into `{ok:false, code, message}`. */
export function platformErrorOf(e: unknown): { code: string; message: string } {
  if (e instanceof IntegrationError) return { code: e.code, message: e.message }
  if (e instanceof ConnectorError) return { code: e.code, message: e.message }
  return { code: 'internal', message: 'Something went wrong.' }
}
