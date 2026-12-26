// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7: what a connected app's tool does, in the families the plan card and the question model speak (read / create / update, and the floors delete / send / share / pay /
// account), plus which connected apps a task names. Pure; no model, no network. It reads the tool's OWN name and annotations (the vendor's words, untrusted), and every doubt goes
// the careful way: a name that says delete / send / pay / share / account is a floor whatever else it says; a tool nobody could place is `other` (asks, never auto-cleared).
//
//   read      the server annotates it read-only and its name does not change anything
//   create    add / create / write ... (a new page, issue, record, comment)
//   update    update / edit / set / save / move / assign ... (changes something that exists)
//   delete    delete / remove / archive / trash ...
//   send      send / post / reply / notify ... (words that reach other people)
//   share     share / publish / invite ... (reaches people outside the page or the workspace)
//   pay       pay / refund / charge / transfer / subscribe ...
//   account   permissions, roles, members, tokens, settings, billing ... (who can do what)
//   other     a change nobody could place: asks like any unknown change

import { toolKind } from './tool-kind'
import { catalogEntry } from './connector-catalog'

export type ConnectorFamily = 'read' | 'create' | 'update' | 'delete' | 'send' | 'share' | 'pay' | 'account' | 'other'

/** Families the person's request can clear for a run (the rest are floors, or unplaced). */
export const CLEARABLE_FAMILIES: ReadonlySet<ConnectorFamily> = new Set<ConnectorFamily>(['read', 'create', 'update'])
/** Families that always ask (or Block), whatever the card or the words say. */
export const FLOOR_CONNECTOR_FAMILIES: ReadonlySet<ConnectorFamily> = new Set<ConnectorFamily>(['delete', 'send', 'share', 'pay', 'account'])

const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

const CREATE = new Set(['create', 'add', 'new', 'insert', 'make', 'append', 'write', 'draft', 'compose', 'log', 'record', 'import', 'upload', 'duplicate', 'copy', 'clone', 'generate', 'comment', 'open', 'file', 'capture', 'start'])
const UPDATE = new Set(['update', 'edit', 'set', 'save', 'modify', 'change', 'move', 'rename', 'assign', 'transition', 'patch', 'replace', 'mark', 'tag', 'label', 'link', 'unlink', 'resolve', 'close', 'reopen', 'reorder', 'sort', 'toggle', 'complete', 'apply', 'select', 'put'])
const SHARE = new Set(['share', 'unshare', 'publish', 'invite'])
const ACCOUNT = new Set(['permission', 'permissions', 'role', 'roles', 'grant', 'access', 'member', 'members', 'admin', 'admins', 'setting', 'settings', 'password', 'passwords', 'billing', 'token', 'tokens', 'secret', 'secrets', 'webhook', 'webhooks', 'oauth', 'authorize', 'sso', 'domain', 'domains', 'owner', 'ownership', 'user', 'users', 'integration', 'integrations', 'credential', 'credentials', 'collaborator', 'collaborators'])

export interface FamilyInput {
  name: string
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
}

/**
 * The family of a tool. The server's `destructiveHint` alone never makes a tool a delete here ("save_issue" can overwrite and is how Linear creates an issue): only the name's own words do. A destructive
 * hint on a name that says nothing we know is `other` (it asks), not a free update.
 */
export function toolFamily(t: FamilyInput): ConnectorFamily {
  // the server's destructive hint is left out on purpose: the NAME decides what family a change is in (see above)
  const kind = toolKind({ name: t.name, ...(t.readOnlyHint !== undefined ? { readOnlyHint: t.readOnlyHint } : {}) })
  if (kind === 'read') return t.destructiveHint === true ? 'other' : 'read'
  if (kind === 'pay') return 'pay'
  if (kind === 'delete') return 'delete'
  const w = words(t.name)
  if (kind === 'send') return w.some((x) => SHARE.has(x)) ? 'share' : 'send'
  if (w.some((x) => ACCOUNT.has(x)) || (w.includes('api') && w.includes('key')) || w.includes('keys')) {
    // "create_user" / "update_member_role" / "set_permissions": who can do what, not the content of the app
    return 'account'
  }
  for (const x of w) {
    if (CREATE.has(x)) return 'create'
    if (UPDATE.has(x)) return 'update'
  }
  return 'other'
}

/**
 * LAND23: THE one question "is this tool a plain read?" for every surface (the directory's start and its details view, "Only read", the free-read test, the panel's grouping). A read needs BOTH
 * classifiers to say read (the family above and the tool-kind words below it): where they disagree the stricter one wins, and a tool neither could place is a change (it asks), never a read.
 */
export function isReadTool(t: FamilyInput): boolean {
  return toolFamily(t) === 'read' && toolKind({ name: t.name, ...(t.readOnlyHint !== undefined ? { readOnlyHint: t.readOnlyHint } : {}), ...(t.destructiveHint !== undefined ? { destructiveHint: t.destructiveHint } : {}) }) === 'read'
}

/** What the person sees a family as, in the row's verb ("create", "update", ...). */
export const FAMILY_VERB: Readonly<Record<ConnectorFamily, string>> = { read: 'read', create: 'create', update: 'update', delete: 'delete', send: 'send', share: 'share', pay: 'pay', account: 'account', other: 'change' }

/** The apps (connector names) the model is told about, with what the policy needs to know about each. Built by the connector manager from its own rows: never from the person's words or a page. */
export interface ConnectedApp {
  /** The connector's name as the server part of its tool names (`notion`, `linear`): the key everywhere. */
  slug: string
  /** What the person calls it ("Notion"). */
  name: string
  /** Other words the person uses for the same app ("jira", "confluence" for Atlassian). */
  aliases: string[]
  /** Checked by Acira: the address is the catalog's own, read from the vendor's page. Anything else starts every tool at Ask. */
  verified: boolean
  /** The person switched "Only read" on: no change tool is offered at all. */
  readOnly: boolean
  /** The families this app's tools are in (switched-off tools left out). */
  families: ConnectorFamily[]
  /** The vendor's word for what it holds ("pages", "issues"): used in a row, never as an instruction. */
  noun: string
  /** LAND23 (d): the ready-made list's id, set ONLY when the connection is Checked by Acira (catalog id + the pinned address, no directory origin): the one case a brand logo may be shown. */
  catalogId?: string
}

const ALIASES: Readonly<Record<string, readonly string[]>> = {
  atlassian: ['jira', 'confluence'],
  'google-docs': ['google doc', 'google docs'],
  'google-sheets': ['google sheet', 'google sheets'],
  'google-drive': ['google drive'],
  'google-calendar': ['google calendar'],
  monday: ['monday.com'],
  'cal-com': ['cal.com'],
  wordpress: ['wordpress.com'],
}

const NOUNS: Readonly<Record<string, string>> = {
  notion: 'pages', linear: 'issues', atlassian: 'issues and pages', sentry: 'issues', airtable: 'records', asana: 'tasks', clickup: 'tasks', github: 'issues', gitlab: 'issues', slack: 'messages',
  hubspot: 'contacts', attio: 'records', monday: 'items', figma: 'files', box: 'files', intercom: 'conversations', miro: 'boards', webflow: 'pages', supabase: 'projects', vercel: 'projects',
}

export function appAliases(slug: string, name: string): string[] {
  const out = new Set<string>([slug.replace(/[-_]+/g, ' '), name.toLowerCase(), ...(ALIASES[slug] ?? [])])
  return [...out].map((s) => s.trim()).filter((s) => s.length >= 3)
}

/** The vendor's word for what the app holds: a short table for the catalog apps, else the commonest last word of the tool names of the change families, else "items". */
export function appNoun(slug: string, toolNames: readonly string[]): string {
  const known = NOUNS[slug]
  if (known) return known
  const count = new Map<string, number>()
  for (const n of toolNames) {
    const w = words(n)
    const last = w[w.length - 1]
    if (!last || last.length < 3 || last.length > 16 || CREATE.has(last) || UPDATE.has(last) || /^(?:get|list|search|fetch|query|read|find|view)$/.test(last)) continue
    const plural = last.endsWith('s') ? last : `${last}s`
    count.set(plural, (count.get(plural) ?? 0) + 1)
  }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  return best?.[0] ?? 'items'
}

/**
 * "Checked by Acira": the connector was added from the catalog and still points at the catalog's own address, which was read from the vendor's own page. A connector with a different address
 * under a catalog id, a hand-typed one, a community one: not verified. A connector row may also carry `trust: 'verified'` once the directory marks it so.
 */
export function connectorVerified(row: { catalogId?: string; url?: string; trust?: string; origin?: unknown }): boolean {
  // LAND23 (b): a server that came from the open directory or was added by address (it carries an origin) is never "Checked by Acira", whatever its publisher label or its name says
  if (row.origin) return false
  if (row.trust === 'verified') return true
  if (!row.catalogId) return false
  const e = catalogEntry(row.catalogId)
  if (!e || e.urlStatus !== 'verified' || !e.url || !row.url) return false
  try {
    const a = new URL(e.url)
    const b = new URL(row.url)
    return a.origin === b.origin && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
  } catch {
    return false
  }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The connected apps the person's own words name (a whole word or phrase, case-insensitive), with where each was first written. Quoted text is the caller's business. */
export function appsNamedAt(text: string, apps: readonly ConnectedApp[]): Array<{ app: ConnectedApp; index: number }> {
  const t = text.toLowerCase()
  const out: Array<{ app: ConnectedApp; index: number }> = []
  for (const a of apps) {
    const names = [...new Set([...a.aliases, a.name.toLowerCase(), a.slug.replace(/[-_]+/g, ' ')])].filter((s) => s.length >= 3)
    let first = -1
    for (const n of names) {
      // a name followed by a dot and a letter is an address ("notion.so"), not the app
      const m = new RegExp(`(?<![\\p{L}\\p{N}.@/-])${escapeRe(n)}(?![\\p{L}\\p{N}@/-]|\\.[\\p{L}\\p{N}])`, 'iu').exec(t)
      if (m && (first < 0 || m.index < first)) first = m.index
    }
    if (first >= 0) out.push({ app: a, index: first })
  }
  return out.sort((x, y) => x.index - y.index)
}

export function appsNamedIn(text: string, apps: readonly ConnectedApp[]): ConnectedApp[] {
  return appsNamedAt(text, apps).map((x) => x.app)
}

/** Words that ask to put something into an app, or to change something in it (English and the commonest of the other languages). */
export const APP_CHANGE_WORDS = /\b(add|append|insert|write|create|make|draft|compose|log|record|save|put|update|edit|change|set|rename|move|mark|assign|comment|tag|label|prioriti[sz]e|close|reopen|resolve|transition|schedule|fill|import|upload|ajoute[rz]?|cr[ée]e[rz]?|modifie[rz]?|met[sz]?|a[ñn]ade|crea|escribe|actualiza|hinzuf[uü]gen|erstelle|[aä]ndere|aggiungi|crea|scrivi|adicion(?:e|ar)|crie|atualize)\b/iu

export type AppFloorWord = 'delete' | 'send' | 'share' | 'pay' | 'account'
/** The floors a task's words reach in an app ("delete the page", "invite Sam", "refund it", "change the permissions"): shown on the card as "Will ask first". */
export function floorsNamedIn(text: string): AppFloorWord[] {
  const t = text.toLowerCase()
  const out: AppFloorWord[] = []
  if (/\b(delete|remove|archive|trash|erase|discard|supprime[rz]?|elimina[r]?|l[öo]sche[n]?|cancel)\b/.test(t)) out.push('delete')
  if (/\b(send|post|reply|message|notify|forward|email|e-mail|envoie[rz]?|env[ií]a[r]?|senden?)\b/.test(t)) out.push('send')
  if (/\b(share|publish|invite|partage[rz]?|comparte|teile[n]?)\b/.test(t)) out.push('share')
  if (/\b(pay|refund|charge|transfer|purchase|buy|paye[rz]?|pagar|bezahle[n]?)\b/.test(t)) out.push('pay')
  if (/\b(permissions?|roles?|members?|admin|settings?|password|billing|access)\b/.test(t)) out.push('account')
  return out
}

const CREATE_WORDS = /\b(add|append|insert|write|create|make|draft|compose|log|record|put|comment|import|upload|ajoute[rz]?|cr[ée]e[rz]?|a[ñn]ade|crea|escribe|hinzuf[uü]gen|erstelle|aggiungi|scrivi|adicion(?:e|ar)|crie)\b/iu
const UPDATE_WORDS = /\b(update|edit|change|set|rename|move|mark|assign|tag|label|prioriti[sz]e|close|reopen|resolve|transition|fill|save|modifie[rz]?|actualiza|[aä]ndere|atualize)\b/iu

/**
 * What the person's own words clear in a connected app and which floors they reach there: the ONE function the plan card's app row and the question model's clearance both read, so the row
 * says exactly what the run will do. `change`: they asked to put something into it or change something in it (create / update); the row lists only the families the app has.
 */
export function appUseOf(text: string, app: Pick<ConnectedApp, 'families' | 'readOnly'>): { change: boolean; families: Array<'read' | 'create' | 'update'>; floors: AppFloorWord[] } {
  const has = (f: ConnectorFamily): boolean => app.families.includes(f)
  const families: Array<'read' | 'create' | 'update'> = []
  if (has('read')) families.push('read')
  const asked = APP_CHANGE_WORDS.test(text) && app.readOnly !== true
  if (asked) {
    const c = CREATE_WORDS.test(text)
    const u = UPDATE_WORDS.test(text)
    const both = !c && !u
    if (has('create') && (c || both)) families.push('create')
    if (has('update') && (u || both)) families.push('update')
  }
  const floors = floorsNamedIn(text).filter((x) => has(x))
  return { change: asked, families, floors }
}
