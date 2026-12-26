// SPDX-License-Identifier: AGPL-3.0-only
// The connector DIRECTORY (R101 MARKET, 24 Nov 2026): Settings > Connectors > Browse all.
//
// Sources, in this order of trust:
//   1. "Checked by Acira": our own catalog (connector-catalog.ts): a vendor-official address and sign-in method read from the vendor's own page. Ours always wins.
//   2. The official MCP Registry (registry.modelcontextprotocol.io, unauthenticated read-only API, CC0 data). It is queried per search (3+ characters, never crawled:
//      the registry asks for local copies and infrequent pulls), cached on disk for an hour, and what comes back is data, never instructions.
//      The registry verifies the NAMESPACE of a listing (reverse DNS by DNS or HTTP proof, io.github.<user> by GitHub login) and says in writing that it does NOT verify the
//      remote address and does no moderation. So the badge is computed here: "Verified publisher" = the namespace domain and the remote's host are the same registrable
//      domain and not a shared hosting suffix; everything else is "Community". Neither badge means Acira checked it.
//   3. An address / server.json / install link the person pastes (parse + probe).
//
// Nothing in this file connects, signs in or stores a secret: it only describes servers. Connecting goes through ConnectorManager.add (client.ts): the exact address is shown,
// the person confirms it, tokens and header values are stored encrypted and never shown. Anything that is not "Checked by Acira" is added with its reads NOT trusted: every tool
// asks first until the person changes that for that app. The organisation's allow-list / off switch (managed-setting.ts) is applied here and again at connect time.

import { createHash } from 'node:crypto'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { connectorHidden } from '../ours-only'
import { CAN } from './connector-can'
import { isRegistered } from './connector-registrations'
import { CATALOG, isListed, type CatalogEntry, type ConnectorOrigin } from './connector-catalog'
import { isLoopbackHost } from './loopback'
import { guardedFetch, isPrivateHost } from './oauth'
import { managedSetting } from './managed-setting'
import { sanitizeText } from './text'
import { toolKind, type ToolKind } from './tool-kind'
import { isReadTool } from './tool-family'

export const REGISTRY_URL = 'https://registry.modelcontextprotocol.io'
export const DIRECTORY_TTL_MS = 60 * 60_000
export const MIN_SEARCH_CHARS = 3
const PAGE = 30
const MAX_CACHE_KEYS = 24

export type Tier = 'checked' | 'verified' | 'community' | 'gateway'
export type GroupId = 'finance' | 'sales' | 'work' | 'dev' | 'meetings' | 'support' | 'data' | 'design' | 'other'
export type EntryAuth = 'oauth' | 'oauth_client' | 'token' | 'headers' | 'url_secret' | 'none' | 'unknown'

/** One thing the person types (always into a trusted panel field; secret ones are never echoed back). */
export interface FieldSpec {
  id: string
  target: 'header' | 'url' | 'env'
  /** header name, URL variable name or environment variable name */
  name: string
  label: string
  secret: boolean
  required: boolean
  choices?: string[]
  default?: string
  /** header only: the value is this text with {placeholders} replaced by what the person types */
  template?: string
}

export interface DirectoryEntry {
  /** acira:<catalog id> | registry:<registry name> | pasted:<hash> */
  key: string
  source: 'acira' | 'registry' | 'pasted'
  tier: Tier
  name: string
  description: string
  letter: string
  group: GroupId
  /** Who publishes it, and how that is known. */
  publisher: { kind: 'acira' | 'domain' | 'github' | 'you' | 'unknown'; label: string }
  /** Where it runs: the vendor's own server, a third party's server, this computer. */
  runsOn: { kind: 'vendor' | 'third_party' | 'computer'; host: string }
  transport: 'remote' | 'local'
  /** The address (remote). Variables stay as {name}. */
  url?: string
  auth: EntryAuth
  fields: FieldSpec[]
  catalogId?: string
  can?: { reads: string[]; changes: string[] }
  version?: string
  websiteHost?: string
  /** local: the exact command that would run (nothing runs until the person confirms it). */
  local?: { command: string; args: string[]; kind: 'npm' | 'pypi' | 'command'; pinned: boolean; commandLine: string }
  note?: string
  /** A third party handles the sign-ins and data. */
  gateway?: boolean
  /** The connector id when already added. */
  addedAs?: string
  /** Not allowed by the organisation (hidden from lists; only a pasted address can show this). */
  blocked?: 'policy'
  /** Ours only: the ready-made entry as the panel's existing connect sheet wants it (data only). */
  catalog?: CatalogEntry & { can?: { reads: string[]; changes: string[] }; addedAs?: string; registered?: boolean }
  /** Internal (never sent to the panel): header values the server declares as fixed text. */
  fixedHeaders?: Record<string, string>
}

export interface ProbeResult {
  status: 'open' | 'oauth' | 'token' | 'not_mcp' | 'unreachable' | 'blocked'
  serverName?: string
  serverVersion?: string
  httpStatus?: number
  /** An open server's own tool list (no sign-in needed to read it): what it can do, by what each tool does. Names only, clipped; never descriptions. */
  tools?: Array<{ name: string; kind: ToolKind }>
  toolCount?: number
}

export interface DirectoryCacheDoc {
  v: 1
  q: Record<string, { at: number; entries: DirectoryEntry[]; next?: string }>
}

export interface DirectoryCacheStore {
  read(): DirectoryCacheDoc | undefined
  write(doc: DirectoryCacheDoc): void
}

export interface ListQuery {
  query?: string
  group?: GroupId
  show?: 'all' | 'checked' | 'verified' | 'community'
  gateways?: boolean
  cursor?: string
  refresh?: boolean
}

export interface ListResult {
  ok: true
  entries: DirectoryEntry[]
  next?: string
  /** The public directory could not be reached: the cached (or only our own) results are shown. */
  offline?: boolean
  fetchedAt?: number
  /** The search was too short for the public directory (it is searched from 3 characters on). */
  tooShort?: boolean
  /** The organisation switched the directory off. */
  disabled?: 'policy'
  /** The organisation restricts what can be connected to a list. */
  restricted?: boolean
}

export interface DirectoryDeps {
  fetch?: FetchLike
  baseUrl?: string
  now?: () => number
  cache?: DirectoryCacheStore
  /** What is connected right now (to mark entries as added). */
  connected?: () => Array<{ id: string; catalogId?: string; origin?: { key?: string } }>
  catalog?: readonly CatalogEntry[]
  ttlMs?: number
  probeTimeoutMs?: number
  /** The person's advanced switch for programs on this computer: registry packages and pasted commands are listed only while it is on. */
  localEnabled?: () => boolean
}

// ---------------------------------------------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------------------------------------------

const clip = (s: unknown, max: number): string => sanitizeText(typeof s === 'string' ? s : '', { max }).replace(/\s+/g, ' ').trim()

/** Registrable domain, approximately: the last two labels (three under a known two-level suffix). Good enough to tell "same company domain" from "a customer's subdomain". */
const TWO_LEVEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.in', 'com.br', 'com.cn', 'com.mx', 'co.za', 'com.sg', 'com.tr', 'co.kr', 'com.ar', 'com.hk', 'com.tw'])
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const last2 = labels.slice(-2).join('.')
  return TWO_LEVEL.has(last2) ? labels.slice(-3).join('.') : last2
}

/** Hosting platforms where anybody gets a subdomain: owning such a subdomain says nothing about who is behind it. */
const SHARED_HOSTS = new Set([
  'netlify.app', 'vercel.app', 'vercel.dev', 'pages.dev', 'workers.dev', 'herokuapp.com', 'github.io', 'onrender.com', 'fly.dev', 'railway.app', 'replit.app', 'replit.dev', 'repl.co',
  'ngrok-free.app', 'ngrok.io', 'cloudfunctions.net', 'run.app', 'web.app', 'firebaseapp.com', 'azurewebsites.net', 'amazonaws.com', 'cloudfront.net', 'glitch.me', 'supabase.co',
  'deno.dev', 'val.run', 'trycloudflare.com', 'loca.lt', 'smithery.ai', 'gitpod.io', 'codespaces.dev', 'ts.net', 'vercel.sh', 'streamlit.app', 'hf.space', 'modal.run', 'lovable.app',
])

const SECRET_NAME = /token|key|secret|password|passwd|auth|credential|bearer/i
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'proxy-authorization', 'proxy-authenticate', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version'])
const ELEVATION = /^(sudo|doas|su|runas|pkexec|gsudo)$/i
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const NPM_ID = /^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i
const PYPI_ID = /^[A-Za-z0-9._-]+$/
const REG_NAME = /^[A-Za-z0-9.-]{1,120}\/[A-Za-z0-9._-]{1,120}$/

const GROUPS: Record<string, GroupId> = {
  stripe: 'finance', square: 'finance', brex: 'finance', ramp: 'finance', mercury: 'finance', xero: 'finance',
  hubspot: 'sales', attio: 'sales', zoominfo: 'sales', salesforce: 'sales', intercom: 'support',
  slack: 'work', notion: 'work', gmail: 'work', 'google-calendar': 'work', 'google-drive': 'work', 'google-docs': 'work', 'google-sheets': 'work', 'google-slides': 'work',
  asana: 'work', clickup: 'work', monday: 'work', airtable: 'work', box: 'work', dropbox: 'work', atlassian: 'work', linear: 'work',
  github: 'dev', gitlab: 'dev', sentry: 'dev', supabase: 'dev', neon: 'dev', vercel: 'dev', cloudflare: 'dev', netlify: 'dev', pagerduty: 'dev', postman: 'dev', jam: 'dev', resend: 'dev',
  granola: 'meetings', fireflies: 'meetings', circleback: 'meetings',
  posthog: 'data', mixpanel: 'data',
  figma: 'design', canva: 'design', miro: 'design', webflow: 'design',
}
export const GROUP_IDS: readonly GroupId[] = ['finance', 'sales', 'work', 'dev', 'meetings', 'support', 'data', 'design', 'other']
export const groupOf = (catalogId: string): GroupId => GROUPS[catalogId] ?? 'other'

const hash12 = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12)
const slugWord = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** What the person sees as the entry's name: the registry's title, else the part after the slash in plain words. */
function nameOf(title: unknown, regName: string): string {
  const t = clip(title, 60)
  if (t) return t
  const tail = regName.split('/')[1] ?? regName
  const words = tail.replace(/[-_.]+/g, ' ').replace(/\bmcp\b/gi, '').replace(/\s+/g, ' ').trim()
  return (words ? words[0]!.toUpperCase() + words.slice(1) : tail).slice(0, 60)
}

const letterOf = (name: string): string => (name.match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase()

/** https only, a real public host. A directory entry must never point at this computer, a private network or a cloud-metadata address. */
function publicHttps(raw: string): URL | undefined {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return undefined
    if (isPrivateHost(u.hostname)) return undefined
    return u
  } catch {
    return undefined
  }
}

const placeholders = (s: string): string[] => [...new Set([...s.matchAll(/\{([A-Za-z0-9_.-]{1,60})\}/g)].map((m) => m[1]!))]

// ---------------------------------------------------------------------------------------------------------------
// Publisher (who it is from, from the registry's own namespace) and where it runs
// ---------------------------------------------------------------------------------------------------------------

export interface PublisherInfo {
  kind: 'domain' | 'github' | 'unknown'
  label: string
  /** the namespace's domain (kind domain) */
  domain?: string
  /** the registry proved the namespace AND the remote is on that same domain (not a shared host) */
  sameDomain: boolean
}

export function publisherOf(registryName: string, remoteHost: string): PublisherInfo {
  const ns = registryName.split('/')[0] ?? ''
  if (/^io\.github\./i.test(ns)) return { kind: 'github', label: `GitHub: ${ns.slice(10)}`.slice(0, 80), sameDomain: false }
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(ns)) {
    const domain = ns.toLowerCase().split('.').reverse().join('.')
    const reg = registrableDomain(domain)
    const hostReg = registrableDomain(remoteHost)
    return { kind: 'domain', label: domain, domain, sameDomain: reg === hostReg && !SHARED_HOSTS.has(reg) && (domain === reg || domain.endsWith('.' + reg)) }
  }
  return { kind: 'unknown', label: ns.slice(0, 60) || '?', sameDomain: false }
}

// ---------------------------------------------------------------------------------------------------------------
// Registry item -> entry
// ---------------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

function headerFields(remote: Json): { fields: FieldSpec[]; fixed: Record<string, string> } {
  const fields: FieldSpec[] = []
  const fixed: Record<string, string> = {}
  for (const h of arr(remote.headers).slice(0, 12)) {
    if (!isObj(h) || typeof h.name !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(h.name) || FORBIDDEN_HEADERS.has(h.name.toLowerCase())) continue
    const name = h.name
    const required = h.isRequired === true
    const value = typeof h.value === 'string' ? h.value : ''
    const vars = isObj(h.variables) ? h.variables : {}
    const names = placeholders(value)
    if (names.length > 0) {
      for (const v of names.slice(0, 6)) {
        const def = isObj(vars[v]) ? (vars[v] as Json) : {}
        fields.push({ id: `header:${name}:${v}`, target: 'header', name, label: clip(def.description, 120) || `${name} (${v})`, secret: def.isSecret === true || SECRET_NAME.test(v) || SECRET_NAME.test(name), required: def.isRequired !== false, template: value.slice(0, 300), ...(typeof def.default === 'string' ? { default: clip(def.default, 100) } : {}) })
      }
    } else if (value) {
      fixed[name] = value.slice(0, 500)
    } else {
      fields.push({ id: `header:${name}`, target: 'header', name, label: clip(h.description, 120) || name, secret: h.isSecret === true || SECRET_NAME.test(name), required })
    }
  }
  return { fields, fixed }
}

function urlFields(url: string, remote: Json): FieldSpec[] {
  const vars = isObj(remote.variables) ? remote.variables : {}
  return placeholders(url).slice(0, 8).map((v) => {
    const def = isObj(vars[v]) ? (vars[v] as Json) : {}
    const choices = arr(def.choices).filter((c): c is string => typeof c === 'string').slice(0, 40).map((c) => clip(c, 60))
    return {
      id: `url:${v}`,
      target: 'url' as const,
      name: v,
      label: clip(def.description, 120) || v,
      secret: def.isSecret === true || SECRET_NAME.test(v),
      required: def.isRequired !== false,
      ...(choices.length ? { choices } : {}),
      ...(typeof def.default === 'string' ? { default: clip(def.default, 100) } : {}),
    }
  })
}

function localFromPackages(pkgs: unknown[]): { local: NonNullable<DirectoryEntry['local']>; fields: FieldSpec[] } | undefined {
  for (const p of pkgs.slice(0, 6)) {
    if (!isObj(p)) continue
    const transport = isObj(p.transport) ? p.transport : {}
    if (transport.type !== 'stdio' && transport.type !== undefined) continue
    const kind = p.registryType === 'npm' ? 'npm' : p.registryType === 'pypi' ? 'pypi' : undefined
    const id = typeof p.identifier === 'string' ? p.identifier : ''
    const version = typeof p.version === 'string' ? p.version : ''
    if (!kind || !EXACT_VERSION.test(version) || !(kind === 'npm' ? NPM_ID : PYPI_ID).test(id) || id.length > 120) continue
    // a package that needs its own required arguments is not offered (we would be guessing a command line)
    if ([...arr(p.packageArguments), ...arr(p.runtimeArguments)].some((a) => isObj(a) && a.isRequired === true)) continue
    const command = kind === 'npm' ? 'npx' : 'uvx'
    const args = kind === 'npm' ? ['--yes', `${id}@${version}`] : [`${id}==${version}`]
    return { local: { command, args, kind, pinned: true, commandLine: [command, ...args].join(' ') }, fields: [] }
  }
  return undefined
}

/** One answer of the registry (`{server, _meta}`) as a directory entry; undefined for what is not offered (deprecated, no usable remote or package, unsafe address). */
export function normalizeRegistryItem(item: unknown, source: DirectoryEntry['source'] = 'registry'): DirectoryEntry | undefined {
  if (!isObj(item) || !isObj(item.server)) return undefined
  const s = item.server
  const meta = isObj(item._meta) && isObj(item._meta['io.modelcontextprotocol.registry/official']) ? (item._meta['io.modelcontextprotocol.registry/official'] as Json) : undefined
  if (meta && meta.status !== undefined && meta.status !== 'active') return undefined
  const regName = typeof s.name === 'string' ? s.name : ''
  if (!REG_NAME.test(regName)) return undefined
  const name = nameOf(s.title, regName)
  const description = clip(s.description, 240)
  const version = clip(s.version, 40)
  const site = typeof s.websiteUrl === 'string' ? publicHttps(s.websiteUrl) : undefined
  const base = { source, name, description, letter: letterOf(name), group: 'other' as GroupId, ...(version ? { version } : {}), ...(site ? { websiteHost: site.host } : {}) }
  // remote first: streamable-http (the only remote kind Acira speaks); a server that offers only the older SSE kind is not offered
  const remotes = arr(s.remotes).filter(isObj)
  for (const r of remotes.filter((x) => x.type === 'streamable-http').slice(0, 4)) {
    const raw = typeof r.url === 'string' ? r.url.trim() : ''
    if (!raw || raw.length > 600) continue
    // validate the address with its variables filled with a neutral word, then keep the template
    const probe = publicHttps(raw.replace(/\{[^}]*\}/g, 'x'))
    if (!probe) continue
    const pub = publisherOf(regName, probe.hostname)
    const uf = urlFields(raw, r)
    const hf = headerFields(r)
    const fields = [...uf, ...hf.fields]
    const auth: EntryAuth = hf.fields.length > 0 ? 'headers' : uf.some((f) => f.secret) ? 'url_secret' : 'unknown'
    const tier: Tier = pub.sameDomain && source === 'registry' ? 'verified' : 'community'
    const publisher: DirectoryEntry['publisher'] = pub.kind === 'domain' ? { kind: 'domain', label: pub.label } : pub.kind === 'github' ? { kind: 'github', label: pub.label } : { kind: 'unknown', label: pub.label }
    return {
      ...base,
      key: source === 'registry' ? `registry:${regName}` : `pasted:${hash12(regName + raw)}`,
      tier,
      publisher,
      runsOn: { kind: pub.sameDomain ? 'vendor' : 'third_party', host: probe.hostname },
      transport: 'remote',
      url: raw,
      auth,
      fields,
      ...(Object.keys(hf.fixed).length ? { fixedHeaders: hf.fixed } : {}),
    }
  }
  if (remotes.length === 0) {
    const pk = localFromPackages(arr(s.packages))
    if (pk) {
      const pub = publisherOf(regName, 'none.invalid')
      return {
        ...base,
        key: source === 'registry' ? `registry:${regName}` : `pasted:${hash12(regName)}`,
        tier: 'community',
        publisher: pub.kind === 'domain' ? { kind: 'domain', label: pub.label } : pub.kind === 'github' ? { kind: 'github', label: pub.label } : { kind: 'unknown', label: pub.label },
        runsOn: { kind: 'computer', host: '' },
        transport: 'local',
        auth: 'none',
        fields: pk.fields,
        local: pk.local,
        note: 'local',
      }
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Organisation policy
// ---------------------------------------------------------------------------------------------------------------

export function directoryAllowed(): boolean {
  return managedSetting('connectors.directory') !== false
}

/** The organisation's allow-list, or undefined when it set none (an empty list means nothing may be connected). */
export function orgAllowList(): string[] | undefined {
  const v = managedSetting('connectors.allowList')
  if (!Array.isArray(v)) return undefined
  return v.filter((x): x is string => typeof x === 'string').map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 500)
}

export function localServersForbidden(): boolean {
  return managedSetting('connectors.localServers') === false
}

/** Does the organisation's list (if there is one) allow this server? Applied to every route that connects something. */
export function allowedByOrg(t: { registryName?: string; catalogId?: string; host?: string }): boolean {
  const list = orgAllowList()
  if (!list) return true
  const reg = t.registryName?.toLowerCase()
  const host = t.host?.toLowerCase().replace(/\.$/, '')
  for (const p of list) {
    if (p === 'acira:*' && t.catalogId) return true
    if (t.catalogId && p === `acira:${t.catalogId.toLowerCase()}`) return true
    if (reg && (p === reg || p === `${reg.split('/')[0]}/*` || reg.startsWith(`${p}/`))) return true
    if (host) {
      if (p === host) return true
      if (p.startsWith('*.') && host.endsWith(p.slice(1))) return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------------------------------------------
// Pasted input: an address, a server.json, a config with "mcpServers", an install link
// ---------------------------------------------------------------------------------------------------------------

export type ParseResult = { ok: true; entry: DirectoryEntry; more?: number } | { ok: false; code: string; message: string }
const bad = (message: string, code = 'invalid'): ParseResult => ({ ok: false, code, message })

function pastedTitle(u: URL): string {
  const host = u.hostname
  // an address of this computer or a bare IP has no name worth showing: say what it is
  if (isLoopbackHost(host) || /^[\d.:[\]]+$/.test(host)) return u.port ? `Local server ${u.port}` : 'Local server'
  const h = host.replace(/^(www|mcp|api)\./i, '').split('.')[0] ?? host
  return h ? h[0]!.toUpperCase() + h.slice(1) : host
}

/** Is `command args` a package runner call without an exact version? ("npx -y pkg" runs whatever is newest today and tomorrow.) */
function unpinnedRunner(command: string, args: string[]): boolean {
  const base = command.replace(/\\/g, '/').split('/').pop()!.toLowerCase().replace(/\.(cmd|exe|bat)$/, '')
  if (base === 'npx' || base === 'bunx' || base === 'pnpx') {
    const pkg = args.find((a) => !a.startsWith('-'))
    if (!pkg) return true
    const at = pkg.lastIndexOf('@')
    return at <= 0 || !EXACT_VERSION.test(pkg.slice(at + 1))
  }
  if (base === 'uvx' || base === 'pipx') {
    const pkg = args.find((a) => !a.startsWith('-'))
    return !pkg || !/==\d+\.\d+\.\d+/.test(pkg)
  }
  return false
}

function commandEntry(name: string, command: string, args: string[], source: 'pasted'): ParseResult {
  if (!command || command.length > 500 || /[\r\n\0]/.test(command)) return bad('That is not a program Acira can run.')
  if (ELEVATION.test(command.replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, ''))) return bad('Acira never runs a program with raised rights.', 'elevated')
  if (args.some((a) => ELEVATION.test(a) && args[0] === a)) return bad('Acira never runs a program with raised rights.', 'elevated')
  const unpinned = unpinnedRunner(command, args)
  if (unpinned) return bad('Add the exact version of the package (for example name@1.2.3), so what runs cannot change under you.', 'unpinned')
  const safeArgs = args.slice(0, 40).map((a) => String(a).slice(0, 500))
  const line = [command, ...safeArgs].join(' ')
  const title = clip(name, 60) || 'Program on this computer'
  return {
    ok: true,
    entry: {
      key: `pasted:${hash12(line)}`,
      source,
      tier: 'community',
      name: title,
      description: '',
      letter: letterOf(title),
      group: 'other',
      publisher: { kind: 'you', label: '' },
      runsOn: { kind: 'computer', host: '' },
      transport: 'local',
      auth: 'none',
      fields: [],
      local: { command, args: safeArgs, kind: 'command', pinned: true, commandLine: line },
    },
  }
}

function remoteEntry(name: string, rawUrl: string, headerNames: string[]): ParseResult {
  let u: URL
  try {
    u = new URL(rawUrl)
  } catch {
    return bad('That is not a web address.')
  }
  if (u.username || u.password) return bad('Do not put a password in the address. Add it as a header instead.')
  const loopback = u.protocol === 'http:' && isLoopbackHost(u.hostname)
  if (u.protocol !== 'https:' && !loopback) return bad('Only https addresses (or a server on this computer) can be connected.')
  if (!loopback && isPrivateHost(u.hostname)) return bad('That address is on a private network, not the internet.')
  const hostName = u.hostname
  const title = clip(name, 60) || pastedTitle(u)
  const secretQuery = [...u.searchParams.keys()].some((k) => SECRET_NAME.test(k))
  const headerFieldsList: FieldSpec[] = headerNames
    .filter((n) => /^[A-Za-z0-9-]{1,100}$/.test(n) && !FORBIDDEN_HEADERS.has(n.toLowerCase()))
    .slice(0, 8)
    .map((n) => ({ id: `header:${n}`, target: 'header' as const, name: n, label: n, secret: true, required: true }))
  return {
    ok: true,
    entry: {
      key: `pasted:${hash12(u.href)}`,
      source: 'pasted',
      tier: 'community',
      name: title,
      description: '',
      letter: letterOf(title),
      group: 'other',
      publisher: { kind: 'you', label: '' },
      runsOn: { kind: loopback ? 'computer' : 'third_party', host: hostName },
      transport: 'remote',
      url: u.href,
      auth: headerFieldsList.length ? 'headers' : secretQuery ? 'url_secret' : 'unknown',
      fields: headerFieldsList,
    },
  }
}

function fromConfigObject(name: string, cfg: Json): ParseResult {
  if (typeof cfg.url === 'string') return remoteEntry(name, cfg.url.trim(), isObj(cfg.headers) ? Object.keys(cfg.headers) : [])
  if (typeof cfg.command === 'string') return commandEntry(name, cfg.command.trim(), arr(cfg.args).filter((a): a is string => typeof a === 'string'), 'pasted')
  return bad('Acira could not find an address or a program in that text.')
}

/** Turns what the person pasted into one entry to show; never connects anything and never keeps a pasted secret (header and env VALUES are dropped, the person types them again). */
export function parsePasted(text: string): ParseResult {
  const raw = (text ?? '').trim()
  if (!raw) return bad('Paste an address, a server.json or an install link.')
  if (raw.length > 60_000) return bad('That text is too long.')
  // install links: cursor://anysphere.cursor-deeplink/mcp/install?name=..&config=<base64 json>  and  vscode:mcp/install?<url-encoded json>
  const link = /^(cursor|vscode|vscode-insiders):/i.exec(raw)
  if (link) {
    try {
      const u = new URL(raw.replace(/^(vscode(?:-insiders)?):mcp\/install\?/i, '$1://mcp/install?'))
      if (/^cursor/i.test(link[1]!)) {
        const cfg = JSON.parse(Buffer.from(u.searchParams.get('config') ?? '', 'base64').toString('utf8')) as unknown
        if (isObj(cfg)) return fromConfigObject(u.searchParams.get('name') ?? '', cfg)
      } else {
        const body = decodeURIComponent(raw.slice(raw.indexOf('?') + 1))
        const cfg = JSON.parse(body) as unknown
        if (isObj(cfg)) return fromConfigObject(typeof cfg.name === 'string' ? cfg.name : '', cfg)
      }
    } catch {
      /* fall through */
    }
    return bad('Acira could not read that install link.')
  }
  if (/^https?:\/\//i.test(raw)) return /\s/.test(raw) ? bad('That is not one web address.') : remoteEntry('', raw, [])
  if (raw[0] === '{') {
    let j: unknown
    try {
      j = JSON.parse(raw)
    } catch {
      return bad('That text is not valid JSON.')
    }
    if (!isObj(j)) return bad('That text is not a server description.')
    // a config with several servers: the first is shown, the number is told
    const servers = isObj(j.mcpServers) ? j.mcpServers : isObj(j.servers) ? j.servers : undefined
    if (servers) {
      const names = Object.keys(servers)
      if (names.length === 0 || !isObj(servers[names[0]!])) return bad('Acira could not find a server in that config.')
      const r = fromConfigObject(names[0]!, servers[names[0]!] as Json)
      return r.ok ? { ...r, more: names.length - 1 } : r
    }
    // a server.json of the registry: same checks as a registry answer, but pasted text proves nothing, so never a verified publisher
    if (isObj(j.server) || Array.isArray(j.remotes) || Array.isArray(j.packages)) {
      const e = normalizeRegistryItem(isObj(j.server) ? j : { server: j }, 'pasted')
      if (!e) return bad('That server.json has no remote address or pinned package Acira can use.')
      return { ok: true, entry: { ...e, tier: 'community', publisher: { kind: 'you', label: '' }, runsOn: e.runsOn.kind === 'vendor' ? { ...e.runsOn, kind: 'third_party' } : e.runsOn } }
    }
    if (typeof j.url === 'string' || typeof j.command === 'string') return fromConfigObject(typeof j.name === 'string' ? j.name : '', j)
    return bad('Acira could not find an address or a program in that text.')
  }
  return bad('Paste an address (https://...), a server.json or an install link.')
}

// ---------------------------------------------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------------------------------------------

function ourEntries(catalog: readonly CatalogEntry[], gateways: boolean): DirectoryEntry[] {
  const out: DirectoryEntry[] = []
  for (const c of catalog) {
    const isGateway = c.category === 'broker'
    if (isGateway !== gateways) continue
    // the ready-made list hides what the parity ruling hides; the gateway list (off by default, labelled) is the one place the services appear
    if (!isGateway && (connectorHidden(c.id) || !isListed(c))) continue
    const host = c.url ? new URL(c.url).host : ''
    out.push({
      key: `acira:${c.id}`,
      source: 'acira',
      tier: isGateway ? 'gateway' : 'checked',
      name: c.name,
      description: c.description,
      letter: c.letter,
      group: groupOf(c.id),
      publisher: { kind: 'acira', label: c.name },
      runsOn: isGateway ? { kind: 'third_party', host: c.urlHint ? new URL(c.urlHint).host : '' } : { kind: 'vendor', host },
      transport: 'remote',
      ...(c.url ? { url: c.url } : {}),
      auth: c.auth === 'personal_url' ? 'url_secret' : c.auth === 'token' ? 'token' : c.auth,
      fields: [],
      catalogId: c.id,
      ...(CAN[c.id] ? { can: CAN[c.id] } : {}),
      ...(c.note ? { note: c.note } : {}),
      ...(isGateway ? { gateway: true } : {}),
      catalog: { ...c, registered: isRegistered(c), ...(CAN[c.id] ? { can: CAN[c.id] } : {}) },
    })
  }
  return out
}

/** What goes to the panel: nothing internal. */
export function toView(e: DirectoryEntry): DirectoryEntry {
  const { fixedHeaders: _drop, ...rest } = e
  return rest
}

export class DirectoryService {
  private readonly fetchImpl: FetchLike
  private readonly base: string
  private readonly now: () => number
  private readonly ttl: number
  private readonly catalog: readonly CatalogEntry[]
  private readonly inflight = new Map<string, Promise<{ entries: DirectoryEntry[]; next?: string }>>()
  private memory: DirectoryCacheDoc = { v: 1, q: {} }

  constructor(private readonly deps: DirectoryDeps = {}) {
    this.fetchImpl = guardedFetch(deps.fetch ?? ((url, init) => fetch(url, init)))
    this.base = (deps.baseUrl ?? REGISTRY_URL).replace(/\/+$/, '')
    this.now = deps.now ?? Date.now
    this.ttl = deps.ttlMs ?? DIRECTORY_TTL_MS
    this.catalog = deps.catalog ?? CATALOG
    try {
      const d = deps.cache?.read()
      if (d && d.v === 1 && isObj(d.q)) this.memory = d
    } catch {
      /* a damaged cache is just a cold one */
    }
  }

  /** The person's view of the policy: what the panel needs to say. */
  policy(): { directory: boolean; restricted: boolean; localServersForbidden: boolean } {
    return { directory: directoryAllowed(), restricted: orgAllowList() !== undefined, localServersForbidden: localServersForbidden() }
  }

  private mark(entries: DirectoryEntry[]): DirectoryEntry[] {
    const rows = this.deps.connected?.() ?? []
    return entries.map((e) => {
      const row = rows.find((r) => (e.catalogId && r.catalogId === e.catalogId) || (r.origin?.key && r.origin.key === e.key))
      return row ? { ...e, addedAs: row.id, ...(e.catalog ? { catalog: { ...e.catalog, addedAs: row.id } } : {}) } : e
    })
  }

  /**
   * A registry entry that carries the NAME of an app we check (a "Stripe" or "Linear" published by somebody else, on another host) is never a "Verified publisher": the registry proves who
   * owns a domain, not that the name on the entry is theirs (the live registry has many wrappers called "<Vendor> MCP" under their authors' own domains). It is shown as Community, with its domain.
   */
  private adjust(e: DirectoryEntry): DirectoryEntry {
    if (e.tier !== 'verified' || e.source === 'acira') return e
    const words = ` ${slugWord(e.name)} `
    const clash = this.catalog.some((c) => c.category === 'app' && slugWord(c.name).length >= 4 && words.includes(` ${slugWord(c.name)} `))
    return clash ? { ...e, tier: 'community' } : e
  }

  private localListed(): boolean {
    return !localServersForbidden() && this.deps.localEnabled?.() === true
  }

  private allowed(e: DirectoryEntry): boolean {
    return allowedByOrg({ ...(e.source === 'registry' ? { registryName: e.key.slice('registry:'.length) } : {}), ...(e.catalogId ? { catalogId: e.catalogId } : {}), ...(e.runsOn.host ? { host: e.runsOn.host } : {}) })
  }

  async list(q: ListQuery = {}): Promise<ListResult> {
    const policy = this.policy()
    if (!policy.directory) return { ok: true, entries: [], disabled: 'policy', restricted: policy.restricted }
    const query = (q.query ?? '').trim()
    const words = slugWord(query).split(' ').filter(Boolean)
    const result: ListResult = { ok: true, entries: [], ...(policy.restricted ? { restricted: true } : {}) }
    const show = q.show ?? 'all'
    // 1. ours (checked), or the gateways when asked for
    let ours = ourEntries(this.catalog, false) // LAND23: no gateway list; `q.gateways` is ignored
    if (q.group) ours = ours.filter((e) => e.group === q.group)
    if (words.length) ours = ours.filter((e) => words.every((w) => slugWord(`${e.name} ${e.description} ${e.catalogId ?? ''} ${e.group}`).includes(w)))
    if (show === 'verified' || show === 'community') ours = []
    let theirs: DirectoryEntry[] = []
    // 2. the public directory: only for a real search (3+ characters), never for a category, never for the gateway list
    const wantsRegistry = show !== 'checked' && !q.group
    if (wantsRegistry && query.length >= MIN_SEARCH_CHARS) {
      try {
        const got = await this.registrySearch(query, q.cursor, q.refresh === true)
        theirs = got.entries
        if (got.next) result.next = got.next
        if (got.offline) result.offline = true
        if (got.fetchedAt) result.fetchedAt = got.fetchedAt
      } catch {
        result.offline = true
      }
    } else if (wantsRegistry && query.length > 0) {
      result.tooShort = true
    }
    // ours wins: drop a registry entry whose host (or name) is one of ours
    const oursHosts = new Set(this.catalog.filter((c) => c.url).map((c) => new URL(c.url!).host.toLowerCase()))
    const oursNames = new Set(this.catalog.map((c) => slugWord(c.name)))
    theirs = theirs.filter((e) => !(e.runsOn.host && oursHosts.has(e.runsOn.host.toLowerCase())) && !(e.tier !== 'verified' ? false : oursNames.has(slugWord(e.name))))
    theirs = theirs.map((e) => this.adjust(e))
    if (show === 'verified') theirs = theirs.filter((e) => e.tier === 'verified')
    if (show === 'community') theirs = theirs.filter((e) => e.tier === 'community')
    // verified publishers first
    theirs.sort((a, b) => Number(b.tier === 'verified') - Number(a.tier === 'verified'))
    // programs on this computer are only listed while the person's advanced switch is on (and the organisation does not forbid them)
    result.entries = this.mark([...ours, ...theirs].filter((e) => this.allowed(e) && (e.transport !== 'local' || this.localListed())).map(toView))
    return result
  }

  private cacheKey(query: string, cursor?: string): string {
    return `${query.toLowerCase()}|${cursor ?? ''}`
  }

  private async registrySearch(query: string, cursor: string | undefined, refresh: boolean): Promise<{ entries: DirectoryEntry[]; next?: string; offline?: boolean; fetchedAt?: number }> {
    const key = this.cacheKey(query, cursor)
    const hit = this.memory.q[key]
    const fresh = hit && this.now() - hit.at < this.ttl
    if (hit && fresh && !refresh) return { entries: hit.entries, ...(hit.next ? { next: hit.next } : {}), fetchedAt: hit.at }
    try {
      const got = await this.dedupe(key, async () => {
        const params = new URLSearchParams({ version: 'latest', limit: String(PAGE), search: query })
        if (cursor) params.set('cursor', cursor.slice(0, 300))
        const res = await this.getJson(`${this.base}/v0.1/servers?${params}`)
        const items = arr(isObj(res) ? res.servers : undefined)
        const seen = new Set<string>()
        const entries: DirectoryEntry[] = []
        for (const it of items.slice(0, 100)) {
          const e = normalizeRegistryItem(it)
          if (e && !seen.has(e.key)) {
            seen.add(e.key)
            entries.push(e)
          }
        }
        const meta = isObj(res) && isObj(res.metadata) ? res.metadata : {}
        return { entries, ...(typeof meta.nextCursor === 'string' && meta.nextCursor ? { next: meta.nextCursor.slice(0, 300) } : {}) }
      })
      this.remember(key, got)
      return { entries: got.entries, ...(got.next ? { next: got.next } : {}), fetchedAt: this.now() }
    } catch (e) {
      // offline or the registry is down: the last answer, however old, is better than nothing
      if (hit) return { entries: hit.entries, ...(hit.next ? { next: hit.next } : {}), offline: true, fetchedAt: hit.at }
      throw e
    }
  }

  private dedupe(key: string, run: () => Promise<{ entries: DirectoryEntry[]; next?: string }>): Promise<{ entries: DirectoryEntry[]; next?: string }> {
    const cur = this.inflight.get(key)
    if (cur) return cur
    const p = run().finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  private remember(key: string, got: { entries: DirectoryEntry[]; next?: string }): void {
    this.memory.q[key] = { at: this.now(), entries: got.entries.map((e) => toView(e)), ...(got.next ? { next: got.next } : {}) }
    const keys = Object.keys(this.memory.q)
    if (keys.length > MAX_CACHE_KEYS) for (const k of keys.sort((a, b) => this.memory.q[a]!.at - this.memory.q[b]!.at).slice(0, keys.length - MAX_CACHE_KEYS)) delete this.memory.q[k]
    try {
      this.deps.cache?.write(this.memory)
    } catch {
      /* the cache is a convenience */
    }
  }

  private async getJson(url: string): Promise<unknown> {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 12_000)
    try {
      const res = await this.fetchImpl(url, { headers: { accept: 'application/json' }, signal: ctl.signal })
      if (!res.ok) throw new Error(`The directory answered ${res.status}.`)
      const text = await readCapped(res, 3_000_000, 10_000)
      return JSON.parse(text)
    } finally {
      clearTimeout(timer)
    }
  }

  /** The entry for a key, as the registry (or our catalog) says NOW; falls back to what was cached when the registry cannot be reached. Never trusts the panel's copy. */
  async resolve(key: string): Promise<DirectoryEntry | undefined> {
    if (key.startsWith('acira:')) return ourEntries(this.catalog, false).concat(ourEntries(this.catalog, true)).find((e) => e.key === key)
    if (!key.startsWith('registry:')) return undefined
    const name = key.slice('registry:'.length)
    if (!REG_NAME.test(name)) return undefined
    try {
      const res = await this.getJson(`${this.base}/v0.1/servers/${encodeURIComponent(name)}/versions/latest`)
      const e = normalizeRegistryItem(res)
      if (e && e.key === key) return this.adjust(e)
    } catch {
      /* offline: the cache */
    }
    for (const v of Object.values(this.memory.q)) {
      const e = v.entries.find((x) => x.key === key)
      if (e) return this.adjust(e)
    }
    return undefined
  }

  /**
   * What a server says about itself without signing in: one `initialize` request, no credentials, no cookies, nothing from any page. Answers "open" (no sign-in),
   * "oauth" (it asks for a sign-in on its own page), "token" (it wants an access token), or why it did not work. Called only when the person opens an entry's details.
   */
  async probe(rawUrl: string): Promise<ProbeResult> {
    let u: URL
    try {
      u = new URL(rawUrl.replace(/\{[^}]*\}/g, 'x'))
    } catch {
      return { status: 'blocked' }
    }
    const loopback = u.protocol === 'http:' && isLoopbackHost(u.hostname)
    if (!loopback && (u.protocol !== 'https:' || isPrivateHost(u.hostname))) return { status: 'blocked' }
    // a template with secret variables is not probed (nothing real to ask yet)
    if (/\{[^}]*\}/.test(rawUrl)) return { status: 'unreachable' }
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.deps.probeTimeoutMs ?? 8000)
    try {
      const res = await this.fetchImpl(u.href, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'acira-probe', version: '1' } } }),
        signal: ctl.signal,
        credentials: 'omit',
      } as RequestInit)
      const httpStatus = res.status
      const www = res.headers.get('www-authenticate') ?? ''
      if (httpStatus === 401 || httpStatus === 403) {
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
        return { status: /resource_metadata|oauth|authorization_uri/i.test(www) ? 'oauth' : 'token', httpStatus }
      }
      if (!res.ok) {
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
        return { status: 'not_mcp', httpStatus }
      }
      const text = await readCapped(res, 32_768, 4000)
      const data = /^\s*event:|^\s*data:/m.test(text) ? (text.split(/\r?\n/).find((l) => l.startsWith('data:'))?.slice(5).trim() ?? '') : text
      let j: unknown
      try {
        j = JSON.parse(data)
      } catch {
        return { status: 'not_mcp', httpStatus }
      }
      const info = isObj(j) && isObj(j.result) && isObj(j.result.serverInfo) ? j.result.serverInfo : undefined
      if (!info) return { status: 'not_mcp', httpStatus }
      const listed = await listToolsAnon(this.fetchImpl, u.href, res.headers.get('mcp-session-id') ?? undefined, ctl.signal)
      return { status: 'open', httpStatus, ...(typeof info.name === 'string' ? { serverName: clip(info.name, 80) } : {}), ...(typeof info.version === 'string' ? { serverVersion: clip(info.version, 40) } : {}), ...(listed ? listed : {}) }
    } catch {
      return { status: 'unreachable' }
    } finally {
      clearTimeout(timer)
    }
  }
}

/** What a server answers to an anonymous tools/list after initialize (names and kinds only; any failure is just "no list"). */
async function listToolsAnon(fetchImpl: FetchLike, url: string, session: string | undefined, signal: AbortSignal): Promise<{ tools: Array<{ name: string; kind: ToolKind }>; toolCount: number } | undefined> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', ...(session && /^[\x21-\x7e]{1,200}$/.test(session) ? { 'mcp-session-id': session } : {}) }
  try {
    const n = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal, credentials: 'omit' } as RequestInit)
    try {
      await n.body?.cancel()
    } catch {
      /* ignore */
    }
    const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }), signal, credentials: 'omit' } as RequestInit)
    if (!res.ok) return undefined
    const text = await readCapped(res, 200_000, 4000)
    const data = /^\s*event:|^\s*data:/m.test(text) ? (text.split(/\r?\n/).find((l) => l.startsWith('data:'))?.slice(5).trim() ?? '') : text
    const j = JSON.parse(data) as unknown
    const list = isObj(j) && isObj(j.result) && Array.isArray(j.result.tools) ? j.result.tools : undefined
    if (!list) return undefined
    const tools = list
      .filter(isObj)
      .slice(0, 40)
      .map((t) => {
        const name = clip(t.name, 60)
        const a = isObj(t.annotations) ? t.annotations : {}
        const hint = { name, readOnlyHint: a.readOnlyHint === true, destructiveHint: a.destructiveHint === true }
        // LAND23 (a): the one classifier (tool-family.ts); where it and the kind words disagree the stricter wins, a tool nobody could place is a change
        const kind = toolKind(hint)
        return { name, kind: isReadTool(hint) ? ('read' as ToolKind) : kind === 'read' ? ('write' as ToolKind) : kind }
      })
      .filter((t) => t.name)
    return { tools, toolCount: list.length }
  } catch {
    return undefined
  }
}

/** Reads at most `max` characters / `ms` milliseconds of a response body (an event stream never ends). */
async function readCapped(res: Response, max: number, ms: number): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return (await res.text()).slice(0, max)
  const dec = new TextDecoder()
  let out = ''
  const deadline = Date.now() + ms
  try {
    while (out.length < max && Date.now() < deadline) {
      const left = deadline - Date.now()
      const chunk = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), Math.max(1, left)))])
      if (chunk.done) break
      out += dec.decode(chunk.value, { stream: true })
      // a JSON-RPC answer is one object; an event stream gives its first event
      if (/\n\n$|\r\n\r\n$/.test(out)) break
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* ignore */
    }
  }
  return out.slice(0, max)
}

// ---------------------------------------------------------------------------------------------------------------
// Entry + what the person typed -> a connector (the manager adds it; nothing starts)
// ---------------------------------------------------------------------------------------------------------------

export interface ConnectRequest {
  values?: Record<string, string>
  /** For an entry whose sign-in is unknown (the probe said): what the person chose. */
  auth?: 'oauth' | 'none' | 'token'
}

export interface BuiltConnector {
  name: string
  transport: 'http'
  url?: string
  headers?: Record<string, string>
  auth?: 'oauth'
  /** OAuth with an app the person's organisation registered (a service without dynamic registration). */
  oauthClientId?: string
  oauthClientSecret?: string
  secretUrl?: boolean
  trustReads: false
  origin: ConnectorOrigin
}

export type BuildResult = { ok: true; built: BuiltConnector } | { ok: false; code: string; message: string }
const fail = (message: string, code = 'invalid'): BuildResult => ({ ok: false, code, message })

const VAR_VALUE = /^[A-Za-z0-9._~%=+-]{1,500}$/

export function buildConnector(entry: DirectoryEntry, req: ConnectRequest, o: { localServersEnabled: boolean }): BuildResult {
  const values = req.values ?? {}
  const origin: ConnectorOrigin = { source: entry.source === 'registry' ? 'registry' : 'pasted', key: entry.key, tier: entry.tier === 'verified' ? 'verified' : 'community', publisher: entry.publisher.label.slice(0, 80), host: (entry.runsOn.host || '').slice(0, 120) }
  if (entry.transport === 'local' || entry.local) {
    if (localServersForbidden()) return fail('Your organization does not allow programs on this computer.', 'org_forbids_local')
    if (!o.localServersEnabled) return fail('Programs on this computer are turned off. Turn them on first, under Advanced.', 'local_off')
    // The directory never builds a program: a command comes ONLY from what the person typed or confirmed in the panel (stdio-spawn-source.test.ts; a package runner starts through the shell on Windows).
    // The sheet shows the exact command and fills the Add a connector form with it; the person presses Add there.
    return fail('A program on this computer is added by you, with its exact command, under Add a connector.', 'local_manual')
  }
  if (!entry.url) return fail('There is no address to connect to.')
  // address with its variables filled
  let url = entry.url
  let secretUrl = false
  for (const f of entry.fields.filter((x) => x.target === 'url')) {
    let v = (values[f.id] ?? '').trim() || f.default || ''
    if (!v) {
      if (f.required) return fail(`${f.label} is needed.`)
      v = ''
    }
    if (f.choices && v && !f.choices.includes(v)) return fail(`${f.label} is not one of the offered choices.`)
    if (v && !VAR_VALUE.test(v)) return fail(`${f.label} has characters an address cannot hold.`)
    if (f.secret && v) secretUrl = true
    url = url.split(`{${f.name}}`).join(v)
  }
  if (/\{[^}]*\}/.test(url)) return fail('The address still has an empty part.')
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return fail('That is not a web address.')
  }
  const loopback = u.protocol === 'http:' && isLoopbackHost(u.hostname)
  if (u.username || u.password || (u.protocol !== 'https:' && !loopback)) return fail('Only https addresses (or a server on this computer) can be connected.')
  if (!loopback && isPrivateHost(u.hostname)) return fail('That address is on a private network, not the internet.')
  // headers: typed values (trusted field, kept encrypted by the manager) + the server's fixed ones
  const headers: Record<string, string> = { ...(entry.fixedHeaders ?? {}) }
  const byHeader = new Map<string, FieldSpec[]>()
  for (const f of entry.fields.filter((x) => x.target === 'header')) byHeader.set(f.name, [...(byHeader.get(f.name) ?? []), f])
  for (const [hName, fs] of byHeader) {
    let value = fs[0]!.template ?? ''
    if (fs[0]!.template) {
      for (const f of fs) {
        const v = (values[f.id] ?? '').trim() || f.default || ''
        if (!v && f.required) return fail(`${f.label} is needed.`)
        value = value.split(`{${f.id.split(':').pop()}}`).join(v)
      }
    } else {
      value = (values[fs[0]!.id] ?? '').trim()
      if (!value) {
        if (fs[0]!.required) return fail(`${fs[0]!.label} is needed.`)
        continue
      }
    }
    if (value.length > 4096 || /[\r\n\0]/.test(value)) return fail(`${hName} is not valid.`)
    headers[hName] = value
  }
  if (req.auth === 'token' && entry.auth === 'unknown') {
    const t = (values.token ?? '').trim()
    if (!t) return fail('Paste the access token.')
    if (t.length > 4096 || /[\r\n\0]/.test(t)) return fail('That access token is not valid.')
    headers.Authorization = /^bearer\s/i.test(t) ? t : `Bearer ${t}`
  }
  const wantsOAuth = entry.auth === 'oauth' || entry.auth === 'oauth_client' || (entry.auth === 'unknown' && req.auth === 'oauth')
  if (wantsOAuth && u.protocol !== 'https:') return fail('A connector that signs in must use an https address.')
  const ownId = wantsOAuth ? (values['oauth:clientId'] ?? '').trim() : ''
  const ownSecret = wantsOAuth ? (values['oauth:clientSecret'] ?? '').trim() : ''
  if (ownId.length > 300 || ownSecret.length > 1000 || /[\r\n\0]/.test(ownId + ownSecret)) return fail('That client id is not valid.')
  const hasKeyInQuery = [...u.searchParams.keys()].some((k) => SECRET_NAME.test(k))
  return {
    ok: true,
    built: {
      name: entry.name,
      transport: 'http',
      url: u.href,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(wantsOAuth ? { auth: 'oauth' as const } : {}),
      ...(ownId ? { oauthClientId: ownId, ...(ownSecret ? { oauthClientSecret: ownSecret } : {}) } : {}),
      ...(secretUrl || entry.auth === 'url_secret' || hasKeyInQuery ? { secretUrl: true } : {}),
      trustReads: false,
      origin,
    },
  }
}
