// SPDX-License-Identifier: AGPL-3.0-only
// Browse all (R101 MARKET): the shapes of the `connectors.directory*` answers (packages/agent-core/src/mcp/directory.ts) and the one place that turns an entry into plain words.
// Everything a server says about itself arrives here as TEXT (clipped and cleaned by the core); nothing in this file executes or fetches anything.
import { tr } from '../../ui/tr'
import type { CatalogItem } from './model'

export type Tier = 'checked' | 'verified' | 'community' | 'gateway'
export type EntryAuth = 'oauth' | 'oauth_client' | 'token' | 'headers' | 'url_secret' | 'none' | 'unknown'

export interface FieldSpec {
  id: string
  target: 'header' | 'url' | 'env'
  name: string
  label: string
  secret: boolean
  required: boolean
  choices?: string[]
  default?: string
}

export interface DirEntry {
  key: string
  source: 'acira' | 'registry' | 'pasted'
  tier: Tier
  name: string
  description: string
  letter: string
  group: string
  publisher: { kind: 'acira' | 'domain' | 'github' | 'you' | 'unknown'; label: string }
  runsOn: { kind: 'vendor' | 'third_party' | 'computer'; host: string }
  transport: 'remote' | 'local'
  url?: string
  auth: EntryAuth
  fields: FieldSpec[]
  catalogId?: string
  can?: { reads: string[]; changes: string[] }
  version?: string
  local?: { command: string; args: string[]; kind: string; pinned: boolean; commandLine: string }
  note?: string
  gateway?: boolean
  addedAs?: string
  /** Ours only: the ready-made entry for the existing connect sheet. */
  catalog?: CatalogItem
}

export interface LocalServers {
  enabled: boolean
  forbidden: boolean
}

export type DirList = {
  entries: DirEntry[]
  next?: string
  offline?: boolean
  tooShort?: boolean
  disabled?: 'policy'
  restricted?: boolean
  localServers?: LocalServers
}

export interface Probe {
  status: 'open' | 'oauth' | 'token' | 'not_mcp' | 'unreachable' | 'blocked'
  serverName?: string
  tools?: Array<{ name: string; kind: 'read' | 'write' | 'send' | 'delete' | 'pay' }>
  toolCount?: number
}

export const SHOW = ['all', 'checked', 'verified', 'community'] as const
export type Show = (typeof SHOW)[number]

export const GROUPS = ['finance', 'sales', 'work', 'dev', 'meetings', 'support', 'data', 'design', 'other'] as const

export const groupLabel = (g: string): string => {
  switch (g) {
    case 'finance': return tr('pn.connectors.Directory.groupFinance')
    case 'sales': return tr('pn.connectors.Directory.groupSales')
    case 'work': return tr('pn.connectors.Directory.groupWork')
    case 'dev': return tr('pn.connectors.Directory.groupDev')
    case 'meetings': return tr('pn.connectors.Directory.groupMeetings')
    case 'support': return tr('pn.connectors.Directory.groupSupport')
    case 'data': return tr('pn.connectors.Directory.groupData')
    case 'design': return tr('pn.connectors.Directory.groupDesign')
    default: return tr('pn.connectors.Directory.groupOther')
  }
}

export const tierLabel = (t: Tier): string =>
  t === 'checked' ? tr('pn.connectors.Directory.badgeChecked') : t === 'verified' ? tr('pn.connectors.Directory.badgeVerified') : t === 'gateway' ? tr('pn.connectors.Directory.badgeGateway') : tr('pn.connectors.Directory.badgeCommunity')

/** Who publishes it, in one sentence the person can weigh. */
export const publisherLine = (e: DirEntry): string => {
  switch (e.publisher.kind) {
    case 'acira': return tr('pn.connectors.Directory.publisherChecked')
    case 'domain': return e.runsOn.kind === 'third_party' ? tr('pn.connectors.Directory.publisherDomainElsewhere', { domain: e.publisher.label }) : tr('pn.connectors.Directory.publisherDomain', { domain: e.publisher.label })
    case 'github': return tr('pn.connectors.Directory.publisherGithub', { who: e.publisher.label.replace(/^GitHub:\s*/, '') })
    default: return tr('pn.connectors.Directory.publisherYou')
  }
}

/** Where it runs. */
export const runsLine = (e: DirEntry): string => {
  switch (e.runsOn.kind) {
    case 'vendor': return tr('pn.connectors.Directory.runsVendor', { host: e.runsOn.host })
    case 'third_party': return tr('pn.connectors.Directory.runsThird', { host: e.runsOn.host })
    default: return tr('pn.connectors.Directory.runsComputer')
  }
}

/** The one line under a name in the list: who, where. */
export const rowLine = (e: DirEntry): string => {
  if (e.source === 'acira') return e.description
  const who = e.publisher.kind === 'domain' ? e.publisher.label : e.publisher.kind === 'github' ? e.publisher.label : e.runsOn.host || tr('pn.connectors.Directory.runsComputer')
  return `${tr('pn.connectors.Directory.by', { who })} · ${e.runsOn.kind === 'computer' ? tr('pn.connectors.Directory.runsComputer') : e.runsOn.host}`
}

export const authLine = (e: DirEntry, probe?: Probe): string => {
  if (e.auth === 'headers') return tr('pn.connectors.Directory.authHeaders')
  if (e.auth === 'url_secret') return tr('pn.connectors.Directory.authUrl')
  if (e.auth === 'oauth' || e.auth === 'oauth_client') return tr('pn.connectors.Directory.authOauth')
  if (e.auth === 'none') return tr('pn.connectors.Directory.authOpen')
  if (e.auth === 'unknown') {
    if (probe?.status === 'oauth') return tr('pn.connectors.Directory.authOauth')
    if (probe?.status === 'open') return tr('pn.connectors.Directory.authOpen')
    if (probe?.status === 'token') return tr('pn.connectors.Directory.authToken')
    return tr('pn.connectors.Directory.authChoose')
  }
  return ''
}
